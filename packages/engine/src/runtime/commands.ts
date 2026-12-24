import { PlayerCommandSchema } from "@xueluo/contracts";
import type { CommandResult, PlayerCommand, ResponsePoint } from "@xueluo/contracts";
import type { WorldEvent } from "@xueluo/contracts/internal";
import { inputRule } from "../domain/content-guard.js";
import { reduceEvent, reduceEvents } from "../domain/reducer.js";
import { lockRoll, makeDecision } from "../domain/rules.js";
import { assertNoReservedPhrases } from "../domain/narrative.js";
import { fastForwardBudget } from "../domain/fast-forward.js";
import { displayBlocks } from "../domain/expression.js";
import type { SqliteRepository, StoryTransaction } from "../storage/index.js";
import { replaySavedCandidate } from "../storage/archive.js";
import { canLeaveQuestion, canNarrate, canRegenerateTurn, canReplacePendingTurn, failure, GameRuntimeError, isGenerating,
  loadBranch, loadCampaign, loadCandidate, loadDecision, loadTurn, snapshot } from "./projection.js";
import type { BranchRow, CampaignRow, CandidateRow, JobRow, OperationRow, TurnRow } from "./records.js";
import { canonicalJson, newId } from "./records.js";
import { commitDirect, emit, invalidateJob, newTurn, queueJob, updateBranch, writeDomainEvents } from "./transitions.js";
import type { JobRunner } from "./jobs.js";
import { editFromHistory } from "./fact-edit.js";
import { sha256 } from "./save-archive.js";
import { inheritExpressionRevisions, tryReviseExpression } from "./expression.js";
import { ensureFateChoice, handleFateRoll } from "./fate.js";
import { retryBusy, runtimeFailure } from "./recovery.js";

type Dispatch = { turn: TurnRow | null; scheduled?: string; cancelled?: string };

function commandText(command: PlayerCommand): string | undefined {
  switch (command.command_type) {
    case "player_action":
    case "ooc_question":
    case "edit_fact":
    case "revise_expression":
      return command.payload.text;
    case "fast_forward":
      return command.payload.until;
    default:
      return undefined;
  }
}

async function replayOperation(tx: StoryTransaction, cid: string, previous: OperationRow) {
  const { result } = previous;
  if (!result.ok || result.status !== "accepted" || !result.turn_id) return { result, scheduled: undefined };
  const job = await tx.get<JobRow>("jobs", cid, result.turn_id);
  const queued = job?.status === "queued" && job.anchor_session === result.snapshot.session_revision;
  return { result, scheduled: queued ? job.turn_id : undefined };
}

export async function submit(repo: SqliteRepository, jobs: JobRunner, cid: string, input: PlayerCommand,
  gateNarration: () => Promise<string>): Promise<CommandResult> {
  const parsed = PlayerCommandSchema.safeParse(input);
  if (!parsed.success || parsed.data.campaign_id !== cid) return { ok: false, error: failure("INVALID_INPUT") };
  const command = parsed.data;
  const { campaign_id, ...scoped } = command;
  try {
    const fingerprint = await sha256(canonicalJson(scoped));
    let cancelCommitted: (() => void) | undefined;
    const attempt = () => repo.transaction(async (tx) => {
      const campaign = await loadCampaign(tx, cid);
      const branch = await loadBranch(tx, cid, campaign.active_branch_id);
      const previous = await tx.get<OperationRow>("operations", cid, command.operation_id);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new GameRuntimeError(failure("IDEMPOTENCY_PAYLOAD_MISMATCH", campaign, branch));
        return replayOperation(tx, cid, previous);
      }
      const reject = (code: Parameters<typeof failure>[0]): never => { throw new GameRuntimeError(failure(code, campaign, branch)); };
      if (command.branch_id !== branch.branch_id) reject("STATE_CONFLICT");
      const target = command.command_type === "stop_generation" ?
        await tx.get<TurnRow>("turns", cid, command.payload.turn_id) : null;
      const alreadyCommitted = target?.phase === "committed" && target.adopted_id !== null && branch.history.includes(target.adopted_id);
      if (!alreadyCommitted && (command.expected_state_version !== branch.state_version || command.expected_session_revision !== campaign.session_revision)) reject("STATE_CONFLICT");

      const text = commandText(command);
      if (text && inputRule(text)) {
        throw new GameRuntimeError({
          ...failure("FORBIDDEN", campaign, branch),
          message: "本作不展开色情描写。请换一种方式行动。",
        });
      }
      const dispatched = alreadyCommitted ? { turn: target } : await dispatch(tx, campaign, branch, command, reject, gateNarration);
      const active = campaign.active_branch_id === branch.branch_id ? branch : await loadBranch(tx, cid, campaign.active_branch_id);
      const result: CommandResult = {
        ok: true, operation_id: command.operation_id, turn_id: dispatched.turn?.turn_id ?? null,
        status: dispatched.scheduled ? "accepted" : "completed", snapshot: await snapshot(tx, campaign, active),
      };
      await tx.put<OperationRow>("operations", cid, command.operation_id, { campaign_id: cid, operation_id: command.operation_id, fingerprint, result });
      if (dispatched.cancelled) cancelCommitted = jobs.cancellationFor(cid, dispatched.cancelled);
      return { result, scheduled: dispatched.scheduled };
    }).catch(async (error: unknown) => {
      if (error instanceof GameRuntimeError) throw error;
      // A bridge can lose the transaction acknowledgement after SQLite has committed.
      // Reconcile against the receipt before notifying the client or starting a worker.
      return repo.transaction(async tx => {
        const receipt = await tx.get<OperationRow>("operations", cid, command.operation_id);
        if (!receipt || receipt.fingerprint !== fingerprint) throw error;
        return replayOperation(tx, cid, receipt);
      });
    });
    // Reuse the exact operation id, fingerprint and expected versions. Even if the
    // acknowledgement was lost, the receipt is checked before any new dispatch.
    // A not-yet-committed GM roll can draw random numbers. Reconcile its receipt
    // as above, but never dispatch a fresh random draw automatically.
    const { result, scheduled } = await (command.command_type === "confirm_decision_gm_roll"
      ? attempt() : retryBusy(attempt));
    cancelCommitted?.();
    if (scheduled && result.ok) jobs.schedule(cid, scheduled, result.snapshot.session_revision);
    jobs.wake(cid);
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof GameRuntimeError ? error.detail : runtimeFailure(error, "command") };
  }
}

async function dispatch(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, command: PlayerCommand,
  reject: (code: Parameters<typeof failure>[0]) => never, gateNarration: () => Promise<string>): Promise<Dispatch> {
  async function enterGate() {
    const narration = await gateNarration();
    assertNoReservedPhrases(narration);
    return commitDirect(tx, campaign, branch, command, "narration", narration, [{ type: "intro_entered" }]);
  }
  const cid = campaign.campaign_id;
  const pending = branch.pending_turn_id ? await loadTurn(tx, cid, branch.pending_turn_id) : null;
  const decision = await loadDecision(tx, cid, pending);

  switch (command.command_type) {
    case "skip_intro":
    case "confirm_intro": {
      if (!branch.state.intro_pending || (pending && !canLeaveQuestion(pending, decision))) reject("FORBIDDEN");
      branch.pending_turn_id = null;
      const turn = await enterGate();
      return { turn };
    }
    case "select_specialty": {
      if (!pending || pending.phase !== "needs_character_setup" || !decision || branch.state.player_specialty) return reject("FORBIDDEN");
      const event: WorldEvent = { type: "specialty_selected", specialty: command.payload.specialty_key };
      const state = reduceEvent(branch.state, event);
      const updated = { ...decision, ...makeDecision(decision.decision_id, pending.turn_id, decision.proposal, state.player_specialty) };
      campaign.session_revision++;
      branch.state_version++;
      branch.state = state;
      pending.parent_state = state;
      pending.phase = "awaiting_decision_confirmation";
      await tx.put("decisions", cid, updated.decision_id, updated);
      await tx.put("turns", cid, pending.turn_id, pending);
      await updateBranch(tx, campaign, branch);
      await writeDomainEvents(tx, branch, pending, null, [event]);
      await emit(tx, campaign, branch, "turn_status", pending);
      return { turn: pending };
    }
    case "choose_player_self_roll":
    case "submit_player_roll":
    case "confirm_decision_gm_roll":
    case "cancel_decision": {
      if (pending?.fate) return handleFateRoll(tx, campaign, branch, pending, command, reject);
      if (!pending || !decision || decision.decision_id !== command.payload.decision_id ||
          (command.turn_id && command.turn_id !== pending.turn_id)) {
        const prior = await tx.get<{ raw_roll: number | null }>("decisions", cid, command.payload.decision_id);
        if (prior?.raw_roll != null || (await tx.lockedFate(cid))?.decision_id === command.payload.decision_id) return reject("DECISION_ALREADY_RESOLVED");
        return reject("FORBIDDEN");
      }
      if (decision.raw_roll !== null) return reject("DECISION_ALREADY_RESOLVED");
      if (pending.phase !== "awaiting_decision_confirmation") return reject("FORBIDDEN");
      if (command.command_type === "cancel_decision") {
        await cancelUnrolled(tx, campaign, branch, pending, decision);
        return { turn: pending };
      }
      if (command.command_type === "choose_player_self_roll") {
        if (decision.status !== "proposed") return reject("FORBIDDEN");
        decision.status = "awaiting_player_roll";
        campaign.session_revision++;
        await updateBranch(tx, campaign, branch);
        await tx.put("decisions", cid, decision.decision_id, decision);
        await emit(tx, campaign, branch, "turn_status", pending);
        return { turn: pending };
      }
      if (command.command_type === "confirm_decision_gm_roll" && decision.status !== "proposed") return reject("FORBIDDEN");
      const { campaign_id, branch_id, proposal, ...publicDecision } = decision;
      const result = lockRoll(publicDecision, command.command_type === "submit_player_roll" ? command.payload.raw_roll : undefined);
      await tx.put("decisions", cid, result.decision_id, { ...result, campaign_id, branch_id, proposal });
      pending.phase = "decision_locked_pending_narration";
      pending.parent_state = branch.state;
      await queueJob(tx, campaign, branch, pending, "decision_result");
      return { turn: pending, scheduled: pending.turn_id };
    }
    case "fast_forward": {
      if (pending) return reject("TURN_IN_PROGRESS");
      if (fastForwardBudget(branch.state, command.payload.minutes) <= 0) return reject("FORBIDDEN");
      const turn = newTurn(branch, command, "accepted");
      await queueJob(tx, campaign, branch, turn, "action");
      return { turn, scheduled: turn.turn_id };
    }
    case "player_action":
    case "ooc_question":
    case "continue_narration": {
      if (pending) {
        const replaceAction = command.command_type === "player_action" && canReplacePendingTurn(pending, decision);
        const replaceQuestion = command.command_type === "ooc_question" && canLeaveQuestion(pending, decision);
        if (!replaceAction && !replaceQuestion) return reject("TURN_IN_PROGRESS");
        if (decision) await cancelUnrolled(tx, campaign, branch, pending, decision);
        else branch.pending_turn_id = null;
      }
      if (!canNarrate(branch.state, command.command_type)) return reject("FORBIDDEN");
      if (branch.state.intro_pending && command.command_type === "player_action") {
        await enterGate();
      }
      const turn = newTurn(branch, command, "accepted");
      await queueJob(tx, campaign, branch, turn, "action");
      return { turn, scheduled: turn.turn_id };
    }
    case "stop_generation": {
      if (!pending || pending.turn_id !== command.payload.turn_id || !isGenerating(pending)) return reject("FORBIDDEN");
      await stopPending(tx, campaign, branch, pending);
      return { turn: pending, cancelled: pending.turn_id };
    }
    case "regenerate_latest": {
      const turn = pending ?? (branch.head_turn_id ? await loadTurn(tx, cid, branch.head_turn_id) : null);
      if (!turn || turn.turn_id !== command.payload.turn_id || !canRegenerateTurn(branch, turn)) return reject("FORBIDDEN");
      const locked = await loadDecision(tx, cid, turn);
      turn.phase = locked?.raw_roll != null || turn.fate?.raw_roll != null ? "decision_locked_pending_narration" : "accepted";
      await queueJob(tx, campaign, branch, turn, "regenerate");
      return { turn, scheduled: turn.turn_id };
    }
    case "activate_branch": {
      const target = await loadBranch(tx, cid, command.payload.branch_id);
      if (target.branch_id === branch.branch_id) return { turn: pending ?? (branch.head_turn_id ? await loadTurn(tx, cid, branch.head_turn_id) : null) };
      if (pending && isGenerating(pending)) await stopPending(tx, campaign, branch, pending);
      const turn = await activate(tx, campaign, target);
      return { turn, ...(pending ? { cancelled: pending.turn_id } : {}) };
    }
    case "edit_fact":
    case "revise_expression": {
      if (pending) return reject("TURN_IN_PROGRESS");
      const prefix = await historyThrough(tx, branch, command.payload.turn_id);
      if (!prefix) return reject("FORBIDDEN");
      if (command.command_type === "revise_expression") {
        return tryReviseExpression(tx, campaign, branch, command, prefix.candidate);
      }
      return editFromHistory(tx, campaign, branch, prefix, command);
    }
    case "backtrack_to_turn": {
      const prefix = await historyThrough(tx, branch, command.payload.turn_id);
      if (!prefix) return reject("FORBIDDEN");
      if (pending && isGenerating(pending)) await stopPending(tx, campaign, branch, pending);
      const target = await fork(tx, branch, prefix.candidate, prefix.history, command.payload.label);
      const turn = await activate(tx, campaign, target);
      return { turn, ...(pending ? { cancelled: pending.turn_id } : {}) };
    }
    case "adopt_candidate": {
      if (pending) return reject("TURN_IN_PROGRESS");
      const candidate = await loadCandidate(tx, cid, command.payload.candidate_id);
      const prefix = await historyThrough(tx, branch, candidate.turn_id);
      if (!prefix || !candidate.result_state || candidate.kind !== "result") return reject("FORBIDDEN");
      if (prefix.candidate.candidate_id === candidate.candidate_id) return { turn: await loadTurn(tx, cid, candidate.turn_id) };
      const turn = await loadTurn(tx, cid, candidate.turn_id);
      const oldHistory = prefix.history.slice(0, -1);
      // A cancelled first check can leave a committed choice after this head.
      // Carry it across prose changes only, never back to an earlier turn.
      const specialty = branch.state.player_specialty;
      const setup: WorldEvent[] = branch.head_turn_id === candidate.turn_id && specialty && !candidate.result_state.player_specialty
        ? [{ type: "specialty_selected", specialty }] : [];
      candidate.ever_adopted = true;
      await tx.put("candidates", cid, candidate.candidate_id, candidate);
      if (branch.head_turn_id !== candidate.turn_id || turn.branch_id !== branch.branch_id) {
        const target = await fork(tx, branch, candidate, [...oldHistory, candidate.candidate_id]);
        await writeDomainEvents(tx, target, turn, candidate, candidate.events);
        if (setup.length) {
          // An inherited head forks on adoption. The new branch needs its own control record.
          target.state = reduceEvents(target.state, setup);
          target.state_version++;
          await writeDomainEvents(tx, target, turn, null, setup);
        }
        return { turn: await activate(tx, campaign, target) };
      }
      branch.history = [...oldHistory, candidate.candidate_id];
      await relocateCursors(tx, branch, prefix.candidate, candidate);
      branch.state = reduceEvents(replayCandidate(turn, candidate), setup);
      branch.state_version++;
      campaign.session_revision++;
      turn.adopted_id = candidate.candidate_id;
      turn.response_point = candidate.result_state.response_point;
      await tx.put("turns", cid, turn.turn_id, turn);
      await updateBranch(tx, campaign, branch);
      await writeDomainEvents(tx, branch, turn, candidate, candidate.events);
      await emit(tx, campaign, branch, "turn_committed", turn);
      await ensureFateChoice(tx, campaign, branch);
      return { turn };
    }
    default: return reject("UNSUPPORTED_OPERATION");
  }
}

async function cancelUnrolled(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, turn: TurnRow,
  decision: NonNullable<Awaited<ReturnType<typeof loadDecision>>>): Promise<void> {
  decision.status = "cancelled_before_confirm";
  turn.phase = "stopped";
  turn.response_point = branch.state.response_point;
  branch.pending_turn_id = null;
  campaign.session_revision++;
  await tx.put("decisions", campaign.campaign_id, decision.decision_id, decision);
  await tx.put("turns", campaign.campaign_id, turn.turn_id, turn);
  await updateBranch(tx, campaign, branch);
  await emit(tx, campaign, branch, "turn_status", turn);
}

async function stopPending(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, turn: TurnRow): Promise<void> {
  await invalidateJob(tx, turn, "cancelled");
  turn.phase = turn.adopted_id ? "committed" : "stopped";
  campaign.session_revision++;
  if (turn.adopted_id) branch.pending_turn_id = null;
  await tx.put("turns", campaign.campaign_id, turn.turn_id, turn);
  await updateBranch(tx, campaign, branch);
  await emit(tx, campaign, branch, "turn_status", turn);
}

async function historyThrough(tx: StoryTransaction, branch: BranchRow, turnId: string): Promise<{candidate: CandidateRow; history: string[]} | null> {
  for (const [index, candidateId] of branch.history.entries()) {
    const candidate = await loadCandidate(tx, branch.campaign_id, candidateId);
    if (candidate.turn_id === turnId && candidate.result_state) return { candidate, history: branch.history.slice(0, index + 1) };
  }
  return null;
}

async function fork(tx: StoryTransaction, branch: BranchRow, candidate: CandidateRow, history: string[], label?: string): Promise<BranchRow> {
  if (!candidate.result_state) throw new GameRuntimeError(failure("FORBIDDEN"));
  const turn = await loadTurn(tx, branch.campaign_id, candidate.turn_id);
  const created: BranchRow = {
    ...branch, branch_id: newId("route_"), parent_branch_id: branch.branch_id, fork_turn_id: candidate.turn_id,
    state_version: 0, state: replayCandidate(turn, candidate), head_turn_id: candidate.turn_id, pending_turn_id: null,
    history, label: label ?? "新路线",
  };
  inheritExpressionRevisions(branch, created);
  await tx.put("branches", branch.campaign_id, created.branch_id, created);
  return created;
}


async function relocateCursors(tx: StoryTransaction, branch: BranchRow, previous: CandidateRow, next: CandidateRow): Promise<void> {
  const byBlock = new Map(previous.blocks.map((block, index) => [block.block_id, index]));
  const displayed = displayBlocks(branch, next);
  for (const { id, value } of await tx.entries("reading_cursors", branch.campaign_id)) {
    const cursor = value as { branch_id: string; block_id: string; block_offset?: number };
    if (cursor.branch_id !== branch.branch_id) continue;
    const index = byBlock.get(cursor.block_id);
    if (index === undefined) continue;
    const block = displayed[Math.min(index, displayed.length - 1)];
    if (block) await tx.put("reading_cursors", branch.campaign_id, id, {
      ...cursor, block_id: block.block_id, block_offset: Math.min(cursor.block_offset ?? 0, block.text.length),
    });
  }
}

function replayCandidate(turn: TurnRow, candidate: CandidateRow) {
  const restored = replaySavedCandidate(turn.parent_state, candidate.events, candidate.result_state);
  if (!restored) throw new GameRuntimeError(failure("STORAGE_ERROR"));
  return restored;
}

async function activate(tx: StoryTransaction, campaign: CampaignRow, target: BranchRow): Promise<TurnRow | null> {
  campaign.active_branch_id = target.branch_id;
  campaign.session_revision++;
  await updateBranch(tx, campaign, target);
  await ensureFateChoice(tx, campaign, target);
  const turnId = target.pending_turn_id ?? target.head_turn_id;
  const turn = turnId ? await loadTurn(tx, campaign.campaign_id, turnId) : null;
  await emit(tx, campaign, target, "branch_changed", turn);
  return turn;
}
