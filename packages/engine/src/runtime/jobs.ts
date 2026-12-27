import type { TurnRepairAttempt, TurnSourceTrace } from "./development-checkpoints.js";
import type { StoryIndex } from "../retrieval/index.js";
import { ZodError } from "zod";
import { maxStoryBlocks } from "@xueluo/contracts/internal";
import type { GameRuntimePort, StreamEvent } from "@xueluo/contracts";
import type { GenerationStage, NarrativeProposal, StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { failureCategory, GenerationRun, TurnTimeout, type TimedNarrator } from "../narrative/generation-run.js";
import type { SqliteDriver } from "@xueluo/contracts/ports";
import type { SqliteRepository, StoryTransaction } from "../storage/index.js";
import { approveNarrative, InvalidProposal, projectBlocks } from "../domain/narrative.js";
import { guardProposal } from "../domain/guard-proposal.js";
import { approveCues } from "../domain/presentation.js";
import { displayBlocks, displayResponsePoint } from "../domain/expression.js";
import { reduceEvent, reduceEvents } from "../domain/reducer.js";
import { makeDecision, resolveFateRoll } from "../domain/rules.js";
import { ModelError } from "../providers/index.js";
import { summarizeZodIssues } from "../narrative/diagnostics.js";
import { earlierContact, recordedProgress } from "../narrative/progress.js";
import { orderedMemory } from "../narrative/memory-order.js";
import { isStoryBlock } from "../narrative/recent-history.js";
import { storyHistoryCharacters } from "../narrative/writer.js";
import { reportedKnowledge, reviewNarrativeBoundaries } from "../narrative/perspective.js";
import { manualPath, ruleSources } from "../retrieval/index.js";
import { ensureFateChoice } from "./fate.js";
import { isStoryFailure, retryBusy, runtimeFailure, sqliteFault } from "./recovery.js";
import { decisionView, failure, GameRuntimeError, loadBranch, loadCandidate, loadDecision, loadTurn, readingResponse } from "./projection.js";
import { canonicalJson, newId } from "./records.js";
import type { AttemptRow, BranchRow, CampaignRow, CandidateRow, DecisionRow, JobRow, TurnRow } from "./records.js";
import { emit, invalidateJob, queueJob, updateBranch, writeDomainEvents } from "./transitions.js";

// One final public passage, never a restart or a second host turn. Some
// writers echo the invitation despite the protocol. Keep only the scene.
function withInvitation(proposal: NarrativeProposal, paragraphs: string[]): NarrativeProposal {
  const blocks = [...proposal.blocks];
  const start = blocks.findIndex(b => b.text.includes(paragraphs[0]!));
  if (start >= 0) {
    const block = blocks[start]!;
    const before = block.text.slice(0, block.text.indexOf(paragraphs[0]!)).trimEnd();
    blocks.splice(start);
    if (before) blocks.push({ ...block, text: before });
  }
  if (!/^(?:---|——)$/u.test(blocks.at(-1)?.text.trim() ?? "")) blocks.push({ kind: "narration", text: "——" });
  for (const text of paragraphs) blocks.push({ kind: "narration", text });
  return { ...proposal, blocks };
}

interface ClaimedJob {
  job: JobRow;
  context: StoryContext;
  requestState: StoryContext["state"];
  displayedResponse: StoryContext["state"]["response_point"];
  previewOnly: boolean;
}
interface Listener {
  campaignId: string;
  cursor: number;
  notify: (ev: StreamEvent) => void;
  active: boolean;
  busy: boolean;
  dirty: boolean;
}

interface LiveJobs {
  claims: Map<string, { token: string; controller: AbortController }>;
  listeners: Set<Listener>;
}

// A host can rebuild its story runtime while keeping the same open connection.
// A different connection still uses durable recovery and the SQLite claim token.
const liveJobsByDriver = new WeakMap<SqliteDriver, LiveJobs>();

function appendAttemptReason(attempt: AttemptRow, reason: string): string {
  const summary = reason.slice(0, 600);
  attempt.internal_reason = attempt.internal_reason ? attempt.internal_reason + "\n" + summary : summary;
  return summary;
}

function warnAttempt(attemptId: string, code: string, summary: string): void {
  console.warn(`[xueluo] ${attemptId} ${code} ${summary}`);
}

export async function recordRejectedProposal(repo: SqliteRepository, context: StoryContext, reason: string): Promise<boolean> {
  const { campaign_id, turn_id, generation_attempt_id } = context;
  const summary = await repo.transaction(async tx => {
    const attempt = await tx.get<AttemptRow>("attempts", campaign_id, generation_attempt_id);
    if (attempt?.status !== "running" || attempt.turn_id !== turn_id) return;
    const detail = appendAttemptReason(attempt, reason);
    await tx.put("attempts", campaign_id, generation_attempt_id, attempt);
    return detail;
  });
  if (!summary) return false;
  warnAttempt(generation_attempt_id, "INVALID_PROPOSAL", summary);
  return true;
}

export class JobRunner {
  private readonly live: LiveJobs;

  constructor(private readonly repo: SqliteRepository, private readonly narrator: TimedNarrator, driver: SqliteDriver,
    private readonly story: Pick<StoryIndex, "banquetAfterword" | "heInvitation" | "fullBookWithRefs" | "loadManifest">, private readonly tracePrompts = false,
    private readonly progressReminders = true,
    private readonly flags: Pick<StoryContext, "record_times" | "witness_sources" | "stable_item_refs"> = {},
    private readonly injected = false) {
    this.live = liveJobsByDriver.get(driver) ?? { claims: new Map(), listeners: new Set() };
    liveJobsByDriver.set(driver, this.live);
  }

  subscribe: GameRuntimePort["subscribeEvents"] = (campaignId, afterCursor, notify) => {
    const listener = { campaignId, cursor: afterCursor, notify, active: true, busy: false, dirty: false };
    this.live.listeners.add(listener);
    this.wake(campaignId);
    // Separate engine instances can share the same local database. Poll the durable local outbox
    // while subscribed so a peer's commit can also be observed.
    const timer = globalThis.setInterval(() => this.wake(campaignId), 250);
    return () => {
      listener.active = false;
      this.live.listeners.delete(listener);
      globalThis.clearInterval(timer);
    };
  };

  wake(campaignId: string): void {
    for (const listener of this.live.listeners) {
      if (listener.campaignId !== campaignId) continue;
      listener.dirty = true;
      if (!listener.busy) void this.deliver(listener);
    }
  }

  private notifyStage(claim: ClaimedJob, stage: GenerationStage): void {
    const { campaign_id, branch_id, turn_id, anchor_state, anchor_session } = claim.job;
    for (const listener of this.live.listeners) {
      if (!listener.active || listener.campaignId !== campaign_id) continue;
      try {
        listener.notify({
          cursor: Math.max(1, listener.cursor),
          campaign_id,
          branch_id,
          turn_id,
          state_version: anchor_state,
          session_revision: anchor_session,
          type: "turn_status",
          phase: "generating",
          stage,
        });
      } catch { /* A client callback cannot abort generation. */ }
    }
  }

  private async deliver(listener: Listener): Promise<void> {
    listener.busy = true;
    try {
      while (listener.active && listener.dirty) {
        listener.dirty = false;
        const events = await this.repo.transaction((tx) => tx.eventsAfter(listener.campaignId, listener.cursor));
        for (const event of events) {
          if (!listener.active) return;
          listener.cursor = event.cursor;
          try { listener.notify(event); } catch { /* A client callback cannot undo a commit. */ }
        }
      }
    } catch { /* The durable cursor remains replayable following a failed read. */ }
    finally { listener.busy = false; }
  }

  cancellationFor(campaignId: string, turnId: string): (() => void) | undefined {
    const controller = this.live.claims.get(campaignId + ":" + turnId)?.controller;
    return controller ? () => controller.abort() : undefined;
  }

  schedule(campaignId: string, turnId: string, anchorSession: number): void {
    void this.perform(campaignId, turnId, anchorSession).catch(() => this.wake(campaignId));
  }

  async recover(campaignId?: string): Promise<void> {
    const work = await this.repo.transaction(async (tx) => {
      const campaigns = campaignId ?
        [await tx.getCampaign<CampaignRow>(campaignId)].filter((row): row is CampaignRow => row !== null) :
        await tx.listCampaigns<CampaignRow>();
      const result: Array<[string, string, number]> = [];
      for (const campaign of campaigns) {
        const branch = await loadBranch(tx, campaign.campaign_id, campaign.active_branch_id);
        const turnId = branch.pending_turn_id;
        if (!turnId) continue;
        const job = await tx.get<JobRow>("jobs", campaign.campaign_id, turnId);
        if (!job || !["queued", "running", "needs_recovery"].includes(job.status)) continue;
        if (job.status === "running") {
          const local = this.live.claims.get(campaign.campaign_id + ":" + turnId);
          if (local?.token === job.token) continue;
          await invalidateJob(tx, await loadTurn(tx, campaign.campaign_id, turnId), "needs_recovery");
        }
        result.push([campaign.campaign_id, turnId, job.anchor_session]);
      }
      return result;
    });
    for (const [cid, tid, anchorSession] of work) this.schedule(cid, tid, anchorSession);
  }

  private async claim(campaignId: string, turnId: string, anchorSession: number, controller: AbortController, run: GenerationRun): Promise<ClaimedJob | null> {
    let prepared: ClaimedJob | undefined;
    const acquire = (failed?: { error: unknown }) => this.repo.transaction(async (tx) => {
      const campaign = await tx.getCampaign<CampaignRow>(campaignId);
      const job = await tx.get<JobRow>("jobs", campaignId, turnId);
      if (!campaign || !job || campaign.active_branch_id !== job.branch_id || campaign.session_revision !== anchorSession ||
          job.anchor_session !== anchorSession) return null;
      const branch = await loadBranch(tx, campaignId, job.branch_id);
      if (branch.state_version !== job.anchor_state || branch.pending_turn_id !== turnId) return null;
      // A lost COMMIT acknowledgement can leave this exact claim durably running.
      if (prepared && job.status === "running" && job.token === prepared.job.token) return prepared;
      if (job.status !== "queued" && job.status !== "needs_recovery") return null;
      const turn = await loadTurn(tx, campaignId, turnId);
      if (failed) {
        job.status = "failed";
        job.token = null;
        turn.phase = turn.adopted_id ? "committed" : "failed";
        if (turn.adopted_id) branch.pending_turn_id = null;
        campaign.session_revision++;
        const detail = runtimeFailure(failed.error, "claim");
        turn.error = detail.retryable && !turn.adopted_id
          ? { ...detail, recovery: "get_turn", message: "本轮未能开始。可重试本轮，已锁定的骰点会保留。" }
          : detail;
        await tx.put("jobs", campaignId, job.job_id, job);
        await tx.put("turns", campaignId, turnId, turn);
        await updateBranch(tx, campaign, branch);
        await emit(tx, campaign, branch, "turn_status", turn);
        return null;
      }
      const generation_attempt_id = newId("attempt_");
      const attempt: AttemptRow = { campaign_id: campaignId, generation_attempt_id, job_id: job.job_id, turn_id: turnId, status: "running" };
      attempt.diagnostics = run.snapshot();
      if (this.tracePrompts) attempt.prompt_trace = {
        turn_id: turnId, branch_id: branch.branch_id, status: "generating", created_at: new Date().toISOString(),
        sources: [], history_omitted: 0, repair_attempts: [],
      };
      const decision = await loadDecision(tx, campaignId, turn);
      const ooc = turn.command.command_type === "ooc_question";
      const history: StoryContext["history"] = ooc
        ? await tx.recentPublicStory(campaignId, turn.parent_history, candidate => displayBlocks(branch, candidate)) : [];
      const moments: NonNullable<StoryContext["history_moments"]> = [];
      const previousId = turn.parent_history.at(-1);
      const previous = previousId && branch.expression_revisions?.length
        ? await loadCandidate(tx, campaignId, previousId) : null;
      // The database is the evidence store. Retrieve adopted prose and changes,
      // not the accumulated world snapshot at each turn. Only the selected
      // suffix and matching evidence will enter the actual model request.
      const story = ooc ? [] : await tx.adoptedStory(campaignId, turn.parent_history);
      let turnIndex = 0;
      let visibility = branch.base_state.visibility;
      for (const candidate of story) {
        history.push(...displayBlocks(branch, candidate));
        const start = visibility;
        visibility = candidate.visibility;
        if (!candidate.blocks.some(isStoryBlock)) continue;
        turnIndex++;
        if (!candidate.clock) continue;
        const point = displayResponsePoint(branch, candidate, candidate.point);
        moments.push({ candidate_id: candidate.candidate_id, turn_index: turnIndex, clock: candidate.clock, visibility: candidate.visibility,
          location_label: candidate.location_label,
          ...earlierContact(candidate.events, start, visibility),
          ...(point.type === "npc_question_pending" && { question: point.question }),
          ...recordedProgress(candidate.events, this.progressReminders) });
      }
      const state = turn.parent_state;
      const shared = new Set([...state.facts, ...(state.shared_knowledge ?? [])]);
      const unattributed = [...new Set(Object.values(state.knowledge).flat())].filter(fact => !shared.has(fact));
      const previouslyDisclosed = ooc ? [] : await tx.disclosedLegacyKnowledge(campaignId, story.map(c => c.candidate_id), unattributed);
      const ordered = orderedMemory(state, ooc
        ? [{ facts: await tx.playerFactOrder(campaignId, turn.parent_history, state.facts) }]
        : moments.flatMap(m => m.records ?? []));
      // Old checkpoints may keep a witnessed fact but no attributable
      // exchange in the transcript. Reuse the already loaded prefix, never
      // another branch or a second SQL pass. Real quotations take priority.
      const earlier: NonNullable<StoryContext["earlier_witnesses"]> = [];
      if (this.progressReminders && turn.command.command_type === "player_action" &&
          state.identity_known && state.visibility === "face_to_face") {
        let remaining = storyHistoryCharacters;
        const beyond = new Set<string>();
        for (let i = story.length - 1; i >= 0; i--) {
          const candidate = story[i]!;
          if (remaining > 0) {
            for (const block of candidate.blocks) if (isStoryBlock(block)) remaining -= block.text.length;
          } else if (!candidate.blocks.some(b => b.kind === "dialogue" &&
              b.speaker?.identity_confirmed && b.speaker.speaker_id === "pianpian")) {
            beyond.add(candidate.candidate_id);
          }
        }
        for (const m of moments) {
          if (!beyond.has(m.candidate_id)) continue;
          for (const row of m.progress ?? []) for (const fact of row.witnessed) earlier.push({ fact, clock: m.clock });
        }
      }
      const requestState = ooc ? { ...state, facts: ordered.facts } : ordered;
      job.attempt_id = generation_attempt_id;
      job.token = newId("claim_");
      job.status = "running";
      // Register before the transaction commits so a concurrent hot reload sees its live owner.
      this.live.claims.set(campaignId + ":" + turnId, { token: job.token, controller });
      if (turn.phase === "accepted") turn.phase = "generating";
      // Claiming changes the displayed phase but leaves the same player controls valid.
      await tx.put("jobs", campaignId, job.job_id, job);
      await tx.put("attempts", campaignId, generation_attempt_id, attempt);
      await tx.put("turns", campaignId, turnId, turn);
      await updateBranch(tx, campaign, branch);
      await emit(tx, campaign, branch, "turn_status", turn);
      const displayedResponse = await readingResponse(tx, branch, turn.parent_history, previous, turn.parent_state.response_point);
      prepared = { job, displayedResponse, requestState, previewOnly: job.mode === "regenerate" && turn.adopted_id !== null, context: {
        story_version: campaign.story_version, campaign_id: campaignId, branch_id: branch.branch_id, turn_id: turnId,
        generation_attempt_id, state_version: branch.state_version, session_revision: campaign.session_revision,
        command: turn.command, state, history, ...this.flags,
        ...(earlier.length && { earlier_witnesses: earlier.slice(-1000) }),
        ...(!ooc && moments.length ? { history_moments: moments } : {}),
        ...(previouslyDisclosed.length ? { previously_disclosed: previouslyDisclosed.slice(-1000) } : {}),
        ...(decision?.raw_roll != null ? { decision: decisionView(decision),
          ...(decision.proposal.banquet_check ? { banquet_check: decision.proposal.banquet_check } : {}) } : {}),
        ...(turn.fate?.raw_roll != null ? { fate: { survived: resolveFateRoll(turn.fate.raw_roll) === "survives" } } : {}),
      } };
      return prepared;
    });
    try { return await retryBusy(() => acquire()); }
    catch {
      // Reconcile a missing acknowledgement with the original token before failing the turn.
      try { return await acquire(); }
      catch (error) { return acquire({ error }); }
    }
  }

  private async withClaim(claim: ClaimedJob, work: (tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, turn: TurnRow, job: JobRow, attempt: AttemptRow) => Promise<void>): Promise<void> {
    const { campaign_id, turn_id, branch_id, token, anchor_state, anchor_session } = claim.job;
    await retryBusy(() => this.repo.transaction(async (tx) => {
      const campaign = await tx.getCampaign<CampaignRow>(campaign_id);
      const job = await tx.get<JobRow>("jobs", campaign_id, turn_id);
      if (!campaign || !job || job.status !== "running" || job.token !== token ||
          campaign.active_branch_id !== branch_id || campaign.session_revision !== anchor_session) return;
      const branch = await loadBranch(tx, campaign_id, branch_id);
      if (branch.state_version !== anchor_state || branch.pending_turn_id !== turn_id) return;
      const turn = await loadTurn(tx, campaign_id, turn_id);
      const attempt = await tx.get<AttemptRow>("attempts", campaign_id, claim.context.generation_attempt_id);
      if (!attempt || attempt.status !== "running") return;
      await work(tx, campaign, branch, turn, job, attempt);
    }));
  }

  private async perform(campaignId: string, turnId: string, anchorSession: number): Promise<void> {
    const key = campaignId + ":" + turnId;
    const controller = new AbortController();
    const release = () => {
      if (this.live.claims.get(key)?.controller === controller) this.live.claims.delete(key);
    };
    const run = new GenerationRun();
    const claim = await this.claim(campaignId, turnId, anchorSession, controller, run).catch((error: unknown) => {
      release();
      throw error;
    });
    if (!claim) { release(); this.wake(campaignId); return; }
    this.wake(campaignId);
    // Checkpoint before network waits. A delayed write can only update its
    // own still-running attempt, never a replacement or a terminal result.
    run.checkpoint = data => {
      const id = claim.context.generation_attempt_id;
      void this.repo.transaction(async tx => {
        const attempt = await tx.get<AttemptRow>("attempts", campaignId, id);
        if (attempt?.status !== "running" || (attempt.diagnostics?.elapsed_ms ?? 0) > data.elapsed_ms) return;
        attempt.diagnostics = data;
        await tx.put("attempts", campaignId, id, attempt);
      }).catch(() => { /* Diagnostics must not fail a turn. */ });
    };
    const warnings: TurnRepairAttempt[] = [];
    const amendTrace = (attempt: AttemptRow, patch: Partial<TurnSourceTrace>) => {
      if (!attempt.prompt_trace) return;
      attempt.prompt_trace = { ...attempt.prompt_trace, ...patch,
        repair_attempts: [...(attempt.prompt_trace.repair_attempts ?? []), ...warnings] };
    };
    try {
      const candidateId = newId("result_");
      const { command } = claim.context;
      const prepare = (proposal: NarrativeProposal, warn?: (reason: string) => void) => {
        const planned = approveNarrative(claim.context, guardProposal(proposal), warn ?? (reason => {
          if (!warnings.some(entry => entry.reason === reason)) warnings.push({ attempt: 0, stage: "validating", reason });
        }));
        if (claim.previewOnly && planned.proposal.decision) throw new InvalidProposal("Regeneration cannot reopen a committed decision");
        const resultState = reduceEvents(claim.context.state, planned.events);
        if (proposal.ruling?.authored_passage && (claim.previewOnly || command.command_type === "ooc_question" ||
            planned.proposal.decision || resultState.ending?.outcome !== "PE" ||
            !["afterword", "finished"].includes(resultState.ending.phase))) {
          throw new InvalidProposal("Unavailable authored passage");
        }
        const blocks = projectBlocks(planned.proposal, claim.context, candidateId, resultState, planned.events);
        const closingReopenInvitation = command.command_type !== "ooc_question" && claim.context.state.ending?.phase !== "finished" &&
          (resultState.ending?.outcome === "HE" || resultState.ending?.outcome === "UNNAMED") && resultState.ending.phase === "finished";
        return { proposal, planned, blocks, closingReopenInvitation, resultState };
      };
      const checked: { result?: ReturnType<typeof prepare> } = {};
      let accepted: ReturnType<typeof prepare>;
      try {
        const proposed = await run.bounded(controller, () => this.narrator.propose({
          ...claim.context, state: { ...claim.requestState, response_point: claim.displayedResponse },
        }, controller.signal, (proposal, warn) => {
          run.mark("validating");
          checked.result = prepare(proposal, warn);
        }, stage => {
          if (controller.signal.aborted) return;
          run.mark(stage);
          this.notifyStage(claim, stage);
        }, run));
        run.mark("validating");
        // Fixed or injected narrators may not call the validation hook.
        accepted = checked.result?.proposal === proposed ? checked.result : prepare(proposed);
        if (proposed.ruling?.authored_passage) {
          // A host requests a verbatim passage. Workbench overrides still cross the same public-text boundary.
          const paragraphs = await this.story.banquetAfterword(proposed.ruling.authored_passage === "banquet_afterword_part_one");
          // Both editions of the authored coda move the scene to Guilin. A custom
          // replacement set elsewhere retains the host's own location.
          const ruling = paragraphs.some(text => text.includes("桂林")) && !proposed.ruling.location_label?.includes("桂林")
            ? { ...proposed.ruling, location_label: "桂林" } : proposed.ruling;
          accepted = prepare({ ...proposed, ruling, blocks: paragraphs.map(text => ({ kind: "narration", text })) });
        } else if (accepted.closingReopenInvitation) {
          const invitation = await this.story.heInvitation();
          if (invitation.length) {
            const combined = withInvitation(accepted.planned.proposal, invitation);
            if (combined.blocks.length <= maxStoryBlocks) {
              accepted = prepare(combined);
            } else {
              // A full-length host turn is already approved. Check the additional
              // author text separately and project both with one set of events.
              prepare({ ...proposed, blocks: invitation.map(text => ({ kind: "narration", text })) });
              accepted.blocks = projectBlocks(guardProposal(combined), claim.context, candidateId,
                accepted.resultState, accepted.planned.events);
            }
          }
        }
        if (this.injected && command.command_type !== "ooc_question") {
          const proposal = accepted.planned.proposal;
          const book = reportedKnowledge(proposal).length
            ? (await this.story.fullBookWithRefs(await this.story.loadManifest() ? ruleSources.dance.path : manualPath)).text : "";
          reviewNarrativeBoundaries(claim.context, proposal, book);
        }
      } catch (error) {
        await this.failJob(claim, error, "Narration", amendTrace, run);
        return;
      }
      const { planned, blocks } = accepted;
      run.mark("commit");
      let resumeLockedAt: number | undefined;
      await this.withClaim(claim, async (tx, campaign, branch, turn, job, attempt) => {
        amendTrace(attempt, {
          status: "completed", error_message: null,
          ...(attempt.prompt_trace?.suggestions && { suggestions: { ...attempt.prompt_trace.suggestions,
            filtered: attempt.prompt_trace.suggestions.received - (planned.suggested_actions?.length ?? 0) } }),
          assistant_blocks: blocks.filter(block => !["player_action", "ooc_question"].includes(block.kind)).map(({ kind, text, speaker }) => ({
            kind, text, ...(speaker ? { speaker: speaker.display_name } : {}),
          })),
        });
        if (planned.proposal.decision) {
          const raw = planned.proposal.decision;
          const row: DecisionRow = {
            ...makeDecision(newId("decision_"), turnId, raw, branch.state.player_specialty),
            campaign_id: campaignId, branch_id: branch.branch_id, proposal: raw,
          };
          const preview: CandidateRow = {
            campaign_id: campaignId, branch_id: branch.branch_id, turn_id: turnId, candidate_id: candidateId,
            blocks, cues: [], events: [], result_state: null, kind: "decision_preview", ever_adopted: false,
          };
          turn.decision_id = row.decision_id;
          turn.preview_id = candidateId;
          turn.phase = branch.state.player_specialty === null ? "needs_character_setup" : "awaiting_decision_confirmation";
          turn.response_point = { type: "decision_confirmation", decision_id: row.decision_id };
          await tx.put("decisions", campaignId, row.decision_id, row);
          await tx.put("candidates", campaignId, candidateId, preview);
          await this.finish(tx, campaign, branch, turn, job, attempt, run, "turn_status");
          if (turn.replay_decision_id) {
            const prior = await tx.get<DecisionRow>("decisions", campaignId, turn.replay_decision_id);
            const sameStakes = prior?.action_summary === row.action_summary && prior.success_stakes === row.success_stakes &&
              prior.failure_stakes === row.failure_stakes;
            // A host replay need not know the legacy scene tag. Keep it on the saved
            // check if all mechanical details and consequences still match.
            if (prior?.raw_roll != null && sameStakes && prior.proposal.kind === raw.kind &&
                (!raw.banquet_check || canonicalJson(prior.proposal.banquet_check ?? null) === canonicalJson(raw.banquet_check)) &&
                prior.difficulty_dc === row.difficulty_dc && prior.specialty_key === row.specialty_key && prior.bonus === row.bonus) {
              const locked: DecisionRow = {
                ...row, proposal: prior.proposal, status: "rolled_locked", raw_roll: prior.raw_roll, total: prior.total,
                succeeded: prior.succeeded, roll_source: prior.roll_source, source_disclosure: prior.source_disclosure,
              };
              await tx.put("decisions", campaignId, row.decision_id, locked);
              turn.phase = "decision_locked_pending_narration";
              await queueJob(tx, campaign, branch, turn, "decision_result");
              resumeLockedAt = campaign.session_revision;
            }
          }
          return;
        }
        const previewOnly = claim.previewOnly;
        let resultState = reduceEvents(turn.parent_state, planned.events);
        const cueVersion = branch.state_version + (planned.events.length > 0 ? 1 : 0);
        // A receipt can arrive while the model is running. Check again inside the commit.
        const exposed = new Set(await tx.listExposures(campaignId));
        const cues = approveCues(planned.proposal, claim.context, blocks, cueVersion, resultState, exposed, approval => {
          if (attempt.prompt_trace) attempt.prompt_trace.cg = {
            candidates: attempt.prompt_trace.cg?.candidates ?? [], ...approval,
          };
        });
        const expression = cues.find(cue => cue.channel === "character_stage")?.asset_id;
        const events = [...planned.events];
        if (expression && expression !== resultState.active_stage) {
          const stageEvent = { type: "stage_expression_set", asset_id: expression } as const;
          resultState = reduceEvent(resultState, stageEvent);
          events.push(stageEvent);
        }
        const candidate: CandidateRow = {
          campaign_id: campaignId, branch_id: branch.branch_id, turn_id: turnId, candidate_id: candidateId,
          blocks, cues, events, result_state: resultState, kind: "result", ever_adopted: !previewOnly,
          ...(planned.suggested_actions === undefined ? {} : { suggested_actions: planned.suggested_actions }),
        };
        await tx.put("candidates", campaignId, candidateId, candidate);
        branch.pending_turn_id = null;
        turn.phase = "committed";
        if (!previewOnly) {
          if (events.length) branch.state_version++;
          branch.state = resultState;
          branch.head_turn_id = turnId;
          branch.history = [...turn.parent_history, candidateId];
          turn.response_point = planned.response;
          turn.adopted_id = candidateId;
          const decision = await loadDecision(tx, campaignId, turn);
          if (decision?.status === "rolled_locked") {
            decision.status = "resolved";
            await tx.put("decisions", campaignId, decision.decision_id, decision);
          }
          await writeDomainEvents(tx, branch, turn, candidate, events);
        }
        await this.finish(tx, campaign, branch, turn, job, attempt, run, previewOnly ? "turn_status" : "turn_committed");
        if (!previewOnly && command.command_type !== "ooc_question") await ensureFateChoice(tx, campaign, branch);
      });
      if (resumeLockedAt !== undefined) this.schedule(campaignId, turnId, resumeLockedAt);
    } catch (error) {
      // If the transaction failed before COMMIT, expose a recoverable failure. After COMMIT
      // the token is already retired, so failJob leaves the committed result in place.
      await this.failJob(claim, error, "Commit", amendTrace, run);
    } finally {
      release();
      this.wake(campaignId);
    }
  }

  private async finish(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, turn: TurnRow,
    job: JobRow, attempt: AttemptRow, run: GenerationRun, notice: StreamEvent["type"]): Promise<void> {
    campaign.session_revision++;
    job.status = "succeeded";
    job.token = null;
    attempt.status = "succeeded";
    // Persist together with the adopted result. If the transaction rolls back,
    // the live run remains at "commit" for the recoverable error record.
    attempt.diagnostics = { ...run.snapshot(true), stage: "done" };
    await this.persistFinish(tx, campaign, branch, turn, job, attempt, notice);
  }

  private async failJob(claim: ClaimedJob, error: unknown, stage: "Narration" | "Commit",
    amendTrace: (attempt: AttemptRow, patch: Partial<TurnSourceTrace>) => void, run: GenerationRun): Promise<void> {
    const external = error && typeof error === "object" && "code" in error ? error.code : undefined;
    const local = isStoryFailure(error) || sqliteFault(error)
      ? runtimeFailure(error, stage === "Commit" ? "commit" : "narration") : undefined;
    const code = local ? local.code : error instanceof GameRuntimeError ? error.detail.code :
      error instanceof InvalidProposal || external === "INVALID_PROPOSAL" ? "INVALID_PROPOSAL" :
      external === "MODEL_NOT_CONFIGURED" || external === "MODEL_NETWORK_ERROR" ? external : "GENERATION_FAILED";
    let summary: string | undefined;
    await this.withClaim(claim, async (tx, campaign, branch, turn, job, attempt) => {
      if (code === "INVALID_PROPOSAL" || code === "GENERATION_FAILED") {
        // These messages originate in engine validation. Never record arbitrary
        // provider, transport, filesystem or SQLite exception text.
        const reason = error instanceof InvalidProposal ? error.internalReason :
          error instanceof ModelError && error.internalReason ? error.internalReason :
          error instanceof ZodError ? `${stage} schema: ${summarizeZodIssues(error.issues)}` :
          `${stage} failed with an unexpected error`;
        summary = appendAttemptReason(attempt, reason);
      }
      campaign.session_revision++;
      turn.phase = claim.previewOnly ? "committed" : "failed";
      if (claim.previewOnly) branch.pending_turn_id = null;
      turn.error = local ? { ...local, state_version: branch.state_version, session_revision: campaign.session_revision }
        : failure(code, campaign, branch);
      attempt.diagnostics = run.snapshot(true, failureCategory(error, code === "STORAGE_ERROR", code === "INVALID_PROPOSAL"));
      if (error instanceof TurnTimeout) {
        turn.error.message = "本轮等待时间过长，已停止自动重试。可重新生成本轮，已锁定的骰点会保留。";
      }
      if (local?.retryable && !claim.previewOnly) {
        turn.error.recovery = "get_turn";
        if (code === "STORAGE_ERROR") turn.error.message = "本轮未能保存。请重试本轮，已锁定的骰点会保留。";
      }
      job.status = "failed";
      job.token = null;
      attempt.status = "failed";
      amendTrace(attempt, { status: "failed", error_message:
        (error instanceof ModelError ? error.internalReason : undefined) ?? summary ?? code });
      await this.persistFinish(tx, campaign, branch, turn, job, attempt, "turn_status");
    });
    if (summary) warnAttempt(claim.context.generation_attempt_id, code, summary);
  }

  private async persistFinish(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, turn: TurnRow,
    job: JobRow, attempt: AttemptRow, notice: StreamEvent["type"]): Promise<void> {
    const cid = campaign.campaign_id;
    await tx.put("turns", cid, turn.turn_id, turn);
    await tx.put("jobs", cid, job.job_id, job);
    await tx.put("attempts", cid, attempt.generation_attempt_id, attempt);
    await updateBranch(tx, campaign, branch);
    await emit(tx, campaign, branch, notice, turn);
  }
}
