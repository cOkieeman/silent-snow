import type { CampaignSummary, JobStatus, PendingDecision, PlayerCommand, PresentationCue, ResponsePoint, RuntimeErrorDto, StoryBlock, TurnPhase, CommandResult } from "@xueluo/contracts";
import type { DecisionProposal, FateRecord, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import type { ExpressionRevision } from "../domain/expression.js";

export interface CampaignRow extends CampaignSummary {}
export interface BranchRow {
  campaign_id: string; branch_id: string; label: string; parent_branch_id: string | null; fork_turn_id: string | null;
  state_version: number; base_state: WorldState; state: WorldState; head_turn_id: string | null;
  pending_turn_id: string | null; history: string[];
  expression_revisions?: ExpressionRevision[];
}
export interface TurnRow {
  // Older saves may describe a revision to AI prose. Read it for archive validation only.
  fact_edit?: import("@xueluo/contracts/internal").StoryContext["fact_edit"];
  replay_decision_id?: string;
  fate?: FateRecord;
  campaign_id: string; branch_id: string; turn_id: string; command: PlayerCommand; phase: TurnPhase;
  parent_state: WorldState; parent_history: string[]; decision_id: string | null; preview_id: string | null;
  adopted_id: string | null; response_point: ResponsePoint; error: RuntimeErrorDto | null;
}
export interface DecisionRow extends PendingDecision {
  campaign_id: string; branch_id: string; proposal: DecisionProposal;
}
export interface CandidateRow {
  campaign_id: string; branch_id: string; turn_id: string; candidate_id: string;
  blocks: StoryBlock[]; cues: PresentationCue[]; events: WorldEvent[]; result_state: WorldState | null;
  suggested_actions?: string[];
  kind: "decision_preview" | "result"; ever_adopted: boolean;
}
export interface JobRow {
  campaign_id: string; branch_id: string; turn_id: string; job_id: string;
  status: JobStatus; token: string | null; attempt_id: string | null;
  anchor_state: number; anchor_session: number; mode: "action" | "decision_result" | "regenerate";
}
export interface AttemptRow {
  campaign_id: string; job_id: string; turn_id: string; generation_attempt_id: string;
  status: "running" | "superseded" | "succeeded" | "cancelled" | "failed";
  internal_reason?: string;
  diagnostics?: import("../narrative/generation-run.js").AttemptDiagnostics;
  prompt_trace?: import("./development-checkpoints.js").TurnSourceTrace;
}
export interface OperationRow {
  campaign_id: string; operation_id: string; fingerprint: string; result: CommandResult;
}

export function newId(prefix: string): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return prefix + Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, field]) => JSON.stringify(key) + ":" + canonicalJson(field)).join(",") + "}";
  }
  return JSON.stringify(value);
}
