import { StoryBlockSchema, STORY_VERSION } from "@xueluo/contracts";
import type { PlayerCommand, StreamEvent, StoryBlock } from "@xueluo/contracts";
import type { WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { reduceEvents } from "../domain/reducer.js";
import type { StoryTransaction } from "../storage/index.js";
import type { AttemptRow, BranchRow, CampaignRow, CandidateRow, JobRow, TurnRow } from "./records.js";
import { newId } from "./records.js";

export function newCampaign(title: string, state: WorldState) {
  const campaign_id = newId("game_");
  const branch_id = newId("route_");
  const campaign: CampaignRow = { campaign_id, active_branch_id: branch_id, session_revision: 0, story_version: STORY_VERSION, title,
    updated_at: new Date().toISOString() };
  const branch: BranchRow = {
    campaign_id, branch_id, label: "最初的路线", parent_branch_id: null, fork_turn_id: null,
    state_version: 0, base_state: state, state, head_turn_id: null, pending_turn_id: null, history: [],
  };
  return { campaign, branch };
}

export function newTurn(branch: BranchRow, command: PlayerCommand, phase: TurnRow["phase"]): TurnRow {
  return {
    campaign_id: branch.campaign_id, branch_id: branch.branch_id, turn_id: newId("turn_"), command, phase,
    parent_state: branch.state, parent_history: branch.history, decision_id: null, preview_id: null, adopted_id: null,
    response_point: branch.state.response_point, error: null,
  };
}

export async function updateBranch(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow): Promise<void> {
  campaign.updated_at = await tx.activityTime();
  await tx.putCampaign(campaign.campaign_id, campaign);
  await tx.put("branches", campaign.campaign_id, branch.branch_id, branch);
}

export function emit(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, type: StreamEvent["type"], turn?: TurnRow | null): Promise<number> {
  return tx.appendOutbox(campaign.campaign_id, {
    campaign_id: campaign.campaign_id, branch_id: branch.branch_id, state_version: branch.state_version,
    session_revision: campaign.session_revision, turn_id: turn?.turn_id ?? null, type, phase: turn?.phase ?? null,
  });
}

export async function writeDomainEvents(tx: StoryTransaction, branch: BranchRow, turn: TurnRow, candidate: CandidateRow | null, events: WorldEvent[]): Promise<void> {
  if (!events.length) return;
  // Reselecting a candidate restores its facts. Keep one batch on this branch
  // and update its adoption version so archive replay still orders later control events.
  const existing = candidate && await tx.candidateEventIds(branch.campaign_id, branch.branch_id, turn.turn_id, candidate.candidate_id);
  for (const [seq, event] of events.entries()) {
    const event_id = existing?.get(seq) ?? newId("fact_");
    await tx.put("events", branch.campaign_id, event_id, {
      event_id, campaign_id: branch.campaign_id, branch_id: branch.branch_id, turn_id: turn.turn_id,
      candidate_id: candidate?.candidate_id ?? null,
      state_version: branch.state_version, reducer_version: 1, seq, event,
    });
  }
}

export async function commitDirect(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, command: PlayerCommand, kind: "intro_fixed" | "narration", text: string, events: WorldEvent[]): Promise<TurnRow> {
  const turn = newTurn(branch, command, "committed");
  const candidate_id = newId("result_");
  const block: StoryBlock = StoryBlockSchema.parse({ block_id: newId("block_"), turn_id: turn.turn_id, candidate_id, seq: 0, kind, text });
  const state = reduceEvents(branch.state, events);
  const candidate: CandidateRow = {
    campaign_id: branch.campaign_id, branch_id: branch.branch_id, turn_id: turn.turn_id, candidate_id,
    blocks: [block], cues: [], events, result_state: state, kind: "result", ever_adopted: true,
  };
  turn.adopted_id = candidate_id;
  turn.response_point = state.response_point;
  branch.state = state;
  branch.head_turn_id = turn.turn_id;
  branch.history = [...branch.history, candidate_id];
  if (events.length) { branch.state_version++; campaign.session_revision++; }
  await tx.put("turns", campaign.campaign_id, turn.turn_id, turn);
  await tx.put("candidates", campaign.campaign_id, candidate_id, candidate);
  await updateBranch(tx, campaign, branch);
  await writeDomainEvents(tx, branch, turn, candidate, events);
  await emit(tx, campaign, branch, "turn_committed", turn);
  return turn;
}

export async function queueJob(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow, turn: TurnRow, mode: JobRow["mode"]): Promise<void> {
  campaign.session_revision++;
  branch.pending_turn_id = turn.turn_id;
  const job: JobRow = {
    campaign_id: campaign.campaign_id, branch_id: branch.branch_id, turn_id: turn.turn_id, job_id: turn.turn_id,
    status: "queued", token: null, attempt_id: null, anchor_state: branch.state_version, anchor_session: campaign.session_revision, mode,
  };
  turn.error = null;
  await tx.put("turns", campaign.campaign_id, turn.turn_id, turn);
  await tx.put("jobs", campaign.campaign_id, job.job_id, job);
  await updateBranch(tx, campaign, branch);
  await emit(tx, campaign, branch, "turn_status", turn);
}

export async function invalidateJob(tx: StoryTransaction, turn: TurnRow, status: "cancelled" | "needs_recovery"): Promise<void> {
  const job = await tx.get<JobRow>("jobs", turn.campaign_id, turn.turn_id);
  if (!job || (job.status !== "running" && job.status !== "queued" && job.status !== "needs_recovery")) return;
  if (job.attempt_id) {
    const attempt = await tx.get<AttemptRow>("attempts", turn.campaign_id, job.attempt_id);
    if (attempt?.status === "running") {
      attempt.status = status === "cancelled" ? "cancelled" : "superseded";
      if (attempt.diagnostics) {
        const now = new Date();
        attempt.diagnostics.finished_at = now.toISOString();
        attempt.diagnostics.failure = "cancelled";
        // Recovery may be days later. Do not count time when the app was closed.
        if (status === "cancelled") attempt.diagnostics.elapsed_ms = Math.max(
          attempt.diagnostics.elapsed_ms, now.getTime() - Date.parse(attempt.diagnostics.started_at));
      }
      await tx.put("attempts", turn.campaign_id, job.attempt_id, attempt);
    }
  }
  job.status = status;
  job.token = null;
  await tx.put("jobs", turn.campaign_id, job.job_id, job);
}
