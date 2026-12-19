import { DecisionProposalSchema, FactEditSchema, FateRecordSchema, WorldEventSchema, WorldStateSchema } from "@xueluo/contracts/internal";
import {
  CampaignSummarySchema, CgAssetIdSchema, CommandResultSchema, JobStatusSchema, PendingDecisionSchema, PlayerCommandSchema,
  PresentationCueSchema, ReadingCursorSchema, ResponsePointSchema, RuntimeErrorSchema, StoryBlockSchema,
  StreamEventSchema, SuggestedActionsSchema, TurnPhaseSchema, type PendingDecision, type StoryBlock, type StreamEvent,
} from "@xueluo/contracts/public";
import { storageTables, type StorageTable } from "../../migrations/001-story-storage";
import { unknownActivityTime } from "../../migrations/003-campaign-activity";
import { reduceEvents } from "../domain/reducer";
import { editableExpression, preservesAuthoredWords, sameExpression } from "../domain/expression.js";
import { shouldRollFate } from "../domain/ending.js";
import { resolveFateRoll } from "../domain/rules.js";
import type { BanquetCheck, FateRecord, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { encode, identifier, object, validateCampaign, validateRow, type RecordValue } from "./records";
import type { Entry, Exposure } from "./transaction";
import { updateOperationDisplays } from "./legacy-display.js";

export interface ArchiveData {
  schema_version: 1;
  content_hash: string;
  campaign: RecordValue;
  tables: Record<StorageTable, Entry[]>;
  outbox: StreamEvent[];
  exposures: Exposure[];
}

function exact(value: unknown, keys: readonly string[], optional: readonly string[] = []): RecordValue {
  const obj = object(value);
  if (keys.some(key => !Object.hasOwn(obj, key)) || Object.keys(obj).some(key => !keys.includes(key) && !optional.includes(key))) {
    throw new Error("Unexpected save format");
  }
  return obj;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Missing save records");
  return value;
}

function natural(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Invalid record version");
  return value;
}

function nullableId(value: unknown): string | null {
  return value === null ? null : identifier(value);
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
  const other = right as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(other).length &&
    Object.entries(left).every(([key, value]) => Object.hasOwn(other, key) && sameJson(value, other[key]));
}

/** Reconstruct the exact saved shape for both branch navigation and archive import. */
export function replaySavedCandidate(parent: WorldState, events: readonly WorldEvent[], saved: WorldState | null): WorldState | null {
  if (!saved) return null;
  const restored = reduceEvents(parent, events);
  // Before v0.6 a player's words were recorded in knowledge and npc_learned
  // without the derived shared list. Preserve that shape; the active branch's
  // adopted events provide disclosure provenance when preparing the next turn.
  if (parent.shared_knowledge === undefined && saved.shared_knowledge === undefined &&
      restored.shared_knowledge !== undefined && !restored.host &&
      events.some(e => e.type === "npc_learned" && e.source === "heard_from_player") &&
      !events.some(e => e.type === "npc_learned" && e.publicly_known !== undefined)) {
    const { shared_knowledge: _derived, ...historical } = restored;
    return sameJson(historical, saved) ? historical : null;
  }
  return sameJson(restored, saved) ? restored : null;
}

function validateBranches(branches: Entry[], candidateIds: Set<string>): void {
  const parents = new Map<string, string | null>();
  for (const entry of branches) {
    const { expression_revisions, ...fields } = object(entry.value);
    const row = exact(fields, ["campaign_id","branch_id","parent_branch_id","label","fork_turn_id",
      "head_turn_id","state_version","state","base_state","pending_turn_id","history"]);
    if (expression_revisions !== undefined) array(expression_revisions);
    WorldStateSchema.parse(row.state);
    WorldStateSchema.parse(row.base_state);
    if (typeof row.label !== "string") throw new Error("Invalid branch label");
    nullableId(row.head_turn_id);
    nullableId(row.fork_turn_id);
    nullableId(row.pending_turn_id);
    parents.set(entry.id, nullableId(row.parent_branch_id));
    const history = array(row.history).map(identifier);
    if (history.length !== new Set(history).size || history.some(id => !candidateIds.has(id))) {
      throw new Error("Invalid branch history");
    }
  }
  const complete = new Set<string>();
  for (const branchId of parents.keys()) {
    const path = new Set<string>();
    let current: string | null = branchId;
    while (current !== null && !complete.has(current)) {
      if (path.has(current) || !parents.has(current)) throw new Error("Invalid branch ancestry");
      path.add(current);
      current = parents.get(current)!;
    }
    path.forEach(id => complete.add(id));
  }
}

type IdSets = Record<StorageTable, Set<string>>;
type Tables = ArchiveData["tables"];
type AdoptedCandidate = { turn: string; state: WorldState; events: WorldEvent[] };
type ResolvedDecision = { view: PendingDecision; banquetCheck?: BanquetCheck };

// Once a sibling draft has been adopted on another route, ever_adopted alone
// cannot authorize it here. Verify every stored sequence, including a stopped
// or pending turn that may be retried. Its length and immediate predecessor
// identify each link without comparing all nested prefixes again.
function validateParentChains(data: Tables, candidates: Map<string, RecordValue>) {
  const turns = new Map(data.turns.map(({ id, value }) => [id, object(value)]));
  for (const row of candidates.values()) {
    const turn = turns.get(identifier(row.turn_id));
    if (!turn || row.branch_id !== turn.branch_id) throw new Error("Candidate does not belong to its source turn");
  }
  const verify = (history: unknown[], branch?: string) => {
    for (let i = 0; i < history.length; i++) {
      const candidate = candidates.get(identifier(history[i]));
      if (!candidate || candidate.kind !== "result" || candidate.ever_adopted !== true) {
        throw new Error("History contains an unadopted candidate");
      }
      const source = turns.get(identifier(candidate.turn_id))!;
      const prefix = array(source.parent_history);
      if (prefix.length !== i || prefix.at(-1) !== history[i - 1]) throw new Error("Inconsistent adopted parent chain");
      // An inherited turn can have a different winning candidate on a fork.
      if (source.branch_id === branch && source.adopted_id !== history[i]) throw new Error("Inconsistent branch adoption");
    }
  };
  for (const [id, turn] of turns) {
    verify(array(turn.parent_history));
    if (turn.adopted_id !== null) {
      const adopted = candidates.get(identifier(turn.adopted_id));
      if (adopted?.turn_id !== id || adopted.kind !== "result" || adopted.ever_adopted !== true) {
        throw new Error("Invalid turn adoption");
      }
    }
  }
  for (const { id, value } of data.branches) {
    const branch = object(value);
    const history = array(branch.history);
    verify(history, id);
    if (branch.pending_turn_id === null) continue;
    const pending = turns.get(identifier(branch.pending_turn_id));
    // Regeneration retains the current result while proposing an alternative.
    if (!pending || pending.branch_id !== id ||
        (pending.adopted_id !== null && history.at(-1) !== pending.adopted_id) ||
        !sameJson(pending.parent_history, pending.adopted_id === null ? history : history.slice(0, -1))) {
      throw new Error("Pending turn is outside its branch");
    }
  }
}

function validateTurns(data: Tables, cid: string, ids: IdSets) {
  const parents = new Map<string, WorldState>();
  const fates = new Map<string, FateRecord>();
  const branchesByFateTurn = new Map<string, string>();
  const decisionsByTurn = new Map<string, ResolvedDecision>();
  let locked: FateRecord | undefined;
  const forks = new Map(data.branches.map(({id, value}) => [id, object(value).fork_turn_id]));
  const candidates = new Map(data.candidates.map(({id, value}) => [id, object(value)]));
  const decisions = new Map(data.decisions.map(({id, value}) => [id, object(value)]));
  for (const { value } of data.turns) {
    const { fate: rawFate, fact_edit, replay_decision_id, ...rest } = object(value);
    const turn = exact(rest, ["campaign_id","branch_id","turn_id","command","phase","parent_state","parent_history",
      "decision_id","preview_id","adopted_id","response_point","error"]);
    const parent = WorldStateSchema.parse(turn.parent_state);
    parents.set(identifier(turn.turn_id), parent);
    const command = PlayerCommandSchema.parse(turn.command);
    const phase = TurnPhaseSchema.parse(turn.phase);
    const originTurn = forks.get(identifier(turn.branch_id));
    if (fact_edit !== undefined) {
      const edit = FactEditSchema.parse(fact_edit);
      const source = candidates.get(edit.candidate_id);
      const original = source && array(source.blocks).map(object).find(b => b.block_id === edit.block_id);
      if (!original || original.kind !== edit.kind || original.text !== edit.original || !sameJson(original.speaker, edit.speaker) ||
          source?.ever_adopted !== true || source.turn_id !== originTurn) throw new Error("Unknown historical correction source");
    }
    if (replay_decision_id !== undefined) {
      const prior = decisions.get(identifier(replay_decision_id));
      if (prior?.raw_roll == null || prior.turn_id !== originTurn) throw new Error("Unknown historical roll");
      if (fact_edit !== undefined) {
        const copy = decisions.get(identifier(turn.decision_id));
        if (copy?.raw_roll !== prior.raw_roll || copy.total !== prior.total || copy.roll_source !== prior.roll_source ||
            !sameJson(copy.proposal, prior.proposal)) throw new Error("Historical correction changes its locked roll");
      }
    }
    if (rawFate !== undefined || shouldRollFate(parent)) {
      const fate = FateRecordSchema.parse(rawFate);
      if (!shouldRollFate(parent) || command.command_type !== "continue_narration" || turn.decision_id !== null ||
          turn.preview_id !== null || (fate.raw_roll === null && phase !== "awaiting_decision_confirmation") ||
          (phase === "awaiting_decision_confirmation" && !sameJson(turn.response_point,
            {type:"decision_confirmation", decision_id:fate.decision_id}))) throw new Error("Invalid fate checkpoint");
      if (fate.raw_roll !== null) {
        if (locked && (locked.raw_roll !== fate.raw_roll || locked.source !== fate.source ||
            locked.decision_id !== fate.decision_id)) throw new Error("Conflicting fate checkpoint");
        locked = fate;
      }
      fates.set(identifier(turn.turn_id), fate);
      branchesByFateTurn.set(identifier(turn.turn_id), identifier(turn.branch_id));
    }
    ResponsePointSchema.parse(turn.response_point);
    if (turn.error !== null) RuntimeErrorSchema.parse(turn.error);
    if (command.campaign_id !== cid || !ids.branches.has(command.branch_id) || command.branch_id !== turn.branch_id) {
      throw new Error("Invalid turn identity");
    }
    nullableId(turn.decision_id);
    nullableId(turn.preview_id);
    nullableId(turn.adopted_id);
  }
  validateParentChains(data, candidates);
  for (const { id, value } of data.branches) {
    const branch = object(value);
    if (shouldRollFate(WorldStateSchema.parse(branch.state)) && branchesByFateTurn.get(String(branch.pending_turn_id)) !== id) {
      throw new Error("Departure is missing its pending fate checkpoint");
    }
  }
  for (const { value } of data.decisions) {
    const { campaign_id, branch_id, proposal, ...decision } = object(value);
    const parsed = DecisionProposalSchema.parse(proposal);
    const view = PendingDecisionSchema.parse(decision);
    if (parsed.banquet_check) {
      const parent = parents.get(view.turn_id);
      if (!parent || view.specialty_key !== parsed.specialty_key) throw new Error("Invalid saved banquet check");
    }
    if (view.status === "resolved") decisionsByTurn.set(view.turn_id, { view, banquetCheck: parsed.banquet_check });
  }
  return { parents, fates, decisionsByTurn };
}

function validateCandidates(data: Tables, cid: string, parents: Map<string, WorldState>, fates: Map<string, FateRecord>,
  decisionsByTurn: Map<string, ResolvedDecision>) {
  const committed = new Map<string, AdoptedCandidate>();
  const blocksById = new Map<string, StoryBlock>();
  for (const { value } of data.candidates) {
    const row = exact(value, ["campaign_id","branch_id","turn_id","candidate_id","blocks","cues","events","result_state","kind","ever_adopted"], ["suggested_actions"]);
    if ((row.kind !== "decision_preview" && row.kind !== "result") || typeof row.ever_adopted !== "boolean") {
      throw new Error("Unexpected candidate kind");
    }
    SuggestedActionsSchema.optional().parse(row.suggested_actions);
    const blocks = new Set<string>();
    for (const raw of array(row.blocks)) {
      const block = StoryBlockSchema.parse(raw);
      if (block.candidate_id !== row.candidate_id || block.turn_id !== row.turn_id || blocksById.has(block.block_id)) {
        throw new Error("Inconsistent candidate block");
      }
      if (block.decision_snapshot && (row.kind !== "result" || block.kind !== "decision_result" ||
          !sameJson(block.decision_snapshot, decisionsByTurn.get(block.turn_id)?.view))) {
        throw new Error("Saved result block differs from the locked die");
      }
      blocks.add(block.block_id);
      blocksById.set(block.block_id, block);
    }
    for (const cue of array(row.cues).map(raw => PresentationCueSchema.parse(raw))) {
      if (cue.campaign_id !== cid || cue.branch_id !== row.branch_id ||
          cue.turn_id !== row.turn_id || !blocks.has(cue.anchor_block_id)) throw new Error("Inconsistent cue anchor");
    }
    const events = array(row.events).map(event => WorldEventSchema.parse(event));
    const resolved = decisionsByTurn.get(identifier(row.turn_id));
    const banquet = events.filter(event => event.type === "banquet_check_resolved");
    const host = events.some(event => event.type === "host_recorded");
    if (host && events.some(event => !["host_recorded", "response_point_set", "tutorial_used",
        "stage_expression_set", "fate_resolved"].includes(event.type))) {
      throw new Error("Mixed host and legacy story records");
    }
    if (!host && row.kind === "result" && resolved?.banquetCheck
      ? banquet.length !== 1 || !sameJson(banquet[0]!.check, resolved.banquetCheck) || banquet[0]!.succeeded !== resolved.view.succeeded
      : banquet.length > 0) throw new Error("Saved banquet outcome differs from the locked die");
    const fate = fates.get(identifier(row.turn_id));
    const resolutions = events.filter(event => event.type === "fate_resolved");
    if (fate ? (fate.raw_roll === null || row.kind !== "result" || resolutions.length !== 1 ||
        resolutions[0]!.survived !== (resolveFateRoll(fate.raw_roll) === "survives")) : resolutions.length > 0) {
      throw new Error("Saved fate outcome differs from the locked die");
    }
    if (row.kind === "decision_preview") {
      if (row.result_state !== null || events.length || row.ever_adopted) throw new Error("Preview changes saved facts");
    } else {
      const turn = identifier(row.turn_id);
      const parent = parents.get(turn);
      const state = WorldStateSchema.parse(row.result_state);
      if (!parent || !replaySavedCandidate(parent, events, state)) throw new Error("Result snapshot differs from its facts");
      if (row.ever_adopted) committed.set(identifier(row.candidate_id), { turn, state, events });
    }
  }
  return { committed, blocksById };
}

function validateJobsAndOperations(data: Tables, cid: string, blocksById: Map<string, StoryBlock>): void {
  for (const { value } of data.jobs) {
    const job = exact(value, ["campaign_id","branch_id","turn_id","job_id","status","token","attempt_id","anchor_state","anchor_session","mode"]);
    JobStatusSchema.parse(job.status);
    nullableId(job.token);
    nullableId(job.attempt_id);
    natural(job.anchor_state);
    natural(job.anchor_session);
    if (!["action","decision_result","regenerate"].includes(String(job.mode))) throw new Error("Unknown job mode");
  }
  for (const { value } of data.attempts) {
    const attempt = exact(value, ["campaign_id","turn_id","job_id","generation_attempt_id","status"]);
    if (!["running","superseded","succeeded","cancelled","failed"].includes(String(attempt.status))) {
      throw new Error("Unknown attempt status");
    }
  }
  for (const { value } of data.operations) {
    const op = exact(value, ["campaign_id","operation_id","fingerprint","result"]);
    const result = CommandResultSchema.parse(op.result);
    if (typeof op.fingerprint !== "string" || !op.fingerprint ||
        (result.ok && (result.operation_id !== op.operation_id || result.snapshot.campaign_id !== cid))) {
      throw new Error("Invalid saved operation");
    }
    if (result.ok && result.snapshot.latest_blocks.some(block => block.decision_snapshot &&
        !sameJson(block.decision_snapshot, blocksById.get(block.block_id)?.decision_snapshot))) {
      throw new Error("Saved operation differs from the locked die");
    }
  }
}

function validateSnapshots(data: Tables, committed: Map<string, AdoptedCandidate>): void {
  const controls = new Map<string, Array<{ version: number; turn: string; event: WorldEvent }>>();
  const stopped = new Map(data.turns.filter(({ value }) => object(value).phase === "stopped").map(({ id, value }) => [id, object(value)]));
  const lastAdoption = new Map<string, number>();
  const groups = new Map<string, { candidate: AdoptedCandidate; seen: Set<number> }>();
  const recorded = new Set<string>();
  for (const { value } of data.events) {
    const row = exact(value, ["event_id","campaign_id","branch_id","turn_id","candidate_id","state_version","reducer_version","seq","event"]);
    if (row.reducer_version !== 1) throw new Error("Unsupported event reducer version");
    const seq = natural(row.seq);
    const version = natural(row.state_version);
    const branch = identifier(row.branch_id);
    const candidate = nullableId(row.candidate_id);
    const event = WorldEventSchema.parse(row.event);
    if (candidate === null) {
      if (event.type !== "specialty_selected") throw new Error("Story records require an adopted candidate");
      const prior = controls.get(branch) ?? [];
      prior.push({ version, turn: identifier(row.turn_id), event });
      controls.set(branch, prior);
    } else {
      const adopted = committed.get(candidate);
      if (!adopted || adopted.turn !== row.turn_id || !sameJson(adopted.events[seq], event)) {
        throw new Error("Domain event differs from adopted candidate");
      }
      const commit = JSON.stringify([branch, candidate, version]);
      recorded.add(candidate);
      const group = groups.get(commit) ?? { candidate: adopted, seen: new Set<number>() };
      if (group.seen.has(seq)) throw new Error("Duplicate domain event in commit");
      group.seen.add(seq);
      groups.set(commit, group);
      const key = JSON.stringify([branch, candidate]);
      lastAdoption.set(key, Math.max(lastAdoption.get(key) ?? 0, version));
    }
  }
  for (const { candidate, seen } of groups.values()) {
    if (seen.size !== candidate.events.length) throw new Error("Incomplete formal commit");
  }
  for (const [id, candidate] of committed) {
    if (candidate.events.length && !recorded.has(id)) throw new Error("Missing formal events for an adopted candidate");
  }
  for (const { id, value } of data.branches) {
    const row = object(value);
    const history = array(row.history).map(identifier);
    if (history.some(candidate => !committed.has(candidate))) throw new Error("Branch contains an unadopted candidate");
    const headId = history.at(-1);
    const head = headId ? committed.get(headId) : undefined;
    if (row.head_turn_id !== (head?.turn ?? null)) throw new Error("Inconsistent branch head");
    const seed = head?.state ?? WorldStateSchema.parse(row.base_state);
    if (!sameJson(seed, row.state)) {
      // Specialty selection can survive cancelling an as-yet unadopted turn.
      const floor = lastAdoption.get(JSON.stringify([id, headId])) ?? 0;
      const limit = natural(row.state_version);
      const extra = (controls.get(id) ?? []).filter(item => {
        if (item.version > limit) return false;
        if (item.version > floor) return true;
        // Switching prose advances the adoption version past the cancelled check.
        // Its specialty still belongs to this head, even if the chosen candidate changed.
        if (!head || seed.player_specialty || item.event.type !== "specialty_selected") return false;
        const check = stopped.get(item.turn);
        if (!check || check.branch_id !== id || object(check.parent_state).player_specialty !== item.event.specialty) return false;
        const previous = array(check.parent_history).at(-1);
        return typeof previous === "string" && committed.get(previous)?.turn === head.turn;
      });
      const state = reduceEvents(seed, extra.sort((a, b) => a.version - b.version).map(item => item.event));
      if (!sameJson(state, row.state)) throw new Error("Branch snapshot differs from its checkpoint and facts");
    }
  }
}

function validateExpressionRevisions(data: Tables, blocks: Map<string, StoryBlock>,
  committed: Map<string, AdoptedCandidate>, maxRevision: number) {
  const byBranch = new Map<string, Map<string, string>>();
  const byVersion = new Map<number, { blockId: string; text: string }>();
  const adoptions = new Map<string, Set<string>>();
  for (const entry of data.events) {
    const event = object(entry.value);
    if (event.candidate_id === null) continue;
    const branchId = identifier(event.branch_id);
    const local = adoptions.get(branchId) ?? new Set<string>();
    local.add(identifier(event.candidate_id));
    adoptions.set(branchId, local);
  }
  for (const { id, value } of data.branches) {
    const branch = object(value);
    const history = array(branch.history).map(identifier);
    // A branch may have switched its adopted candidate for an existing turn.
    const turns = new Set(history.map(candidate => committed.get(candidate)?.turn));
    const available = new Set([...history, ...(adoptions.get(id) ?? [])]);
    const activeText = new Map<string, string>();
    let priorRevision = 0;
    for (const raw of array(branch.expression_revisions ?? [])) {
      const revision = exact(raw, ["candidate_id", "block_id", "session_revision", "text"]);
      const version = natural(revision.session_revision);
      const block = blocks.get(identifier(revision.block_id));
      if (version <= priorRevision || version > maxRevision || !block || !editableExpression(block) ||
          !available.has(block.candidate_id) || !turns.has(block.turn_id) || block.candidate_id !== revision.candidate_id) {
        throw new Error("Invalid expression revision target or version");
      }
      const previous = activeText.get(block.block_id) ?? block.text;
      const text = StoryBlockSchema.shape.text.parse(revision.text);
      if (!text.trim() || text.length > 4096 || text === previous || !sameExpression(previous, text) ||
          !preservesAuthoredWords(previous, text)) throw new Error("Invalid expression revision text");
      const inherited = byVersion.get(version);
      if (inherited && (inherited.blockId !== block.block_id || inherited.text !== text)) {
        throw new Error("Conflicting copies of an inherited expression revision");
      }
      byVersion.set(version, { blockId: block.block_id, text });
      activeText.set(block.block_id, text);
      priorRevision = version;
    }
    byBranch.set(id, activeText);
  }
  return byBranch;
}

function validateReading(data: Tables, blocksById: Map<string, StoryBlock>, revisions: Map<string, Map<string, string>>): void {
  for (const { value } of data.reading_cursors) {
    const { campaign_id, device_id, ...reading } = object(value);
    const cursor = ReadingCursorSchema.parse(reading);
    const text = revisions.get(cursor.branch_id)?.get(cursor.block_id) ?? blocksById.get(cursor.block_id)?.text;
    const length = text?.length;
    if (length === undefined || (cursor.block_offset ?? 0) > length) throw new Error("Reading cursor references unavailable text");
  }
}

export function parseArchive(raw: unknown): ArchiveData {
  const envelope = exact(raw, ["schema_version","content_hash","campaign","tables","outbox","exposures"]);
  if (envelope.schema_version !== 1) throw new Error("Unsupported storage version");
  if (typeof envelope.content_hash !== "string" || !/^[a-f0-9]{64}$/.test(envelope.content_hash)) {
    throw new Error("Invalid story content fingerprint");
  }
  const campaign = { updated_at: unknownActivityTime, ...object(envelope.campaign) } as RecordValue;
  const cid = identifier(campaign.campaign_id);
  validateCampaign(campaign, cid);
  CampaignSummarySchema.parse(campaign);
  const rawTables = exact(envelope.tables, storageTables);
  const tables = {} as Record<StorageTable, Entry[]>;
  const ids = {} as Record<StorageTable,Set<string>>;
  for (const table of storageTables) {
    ids[table] = new Set();
    tables[table] = array(rawTables[table]).map(rawEntry => {
      const entry = exact(rawEntry, ["id","value"]);
      const id = identifier(entry.id);
      if (ids[table].has(id)) throw new Error("Duplicate story row in save");
      validateRow(table, entry.value, cid, id);
      ids[table].add(id);
      return { id, value: entry.value };
    });
  }
  validateBranches(tables.branches, ids.candidates);
  const { parents, fates, decisionsByTurn } = validateTurns(tables, cid, ids);
  const { committed, blocksById } = validateCandidates(tables, cid, parents, fates, decisionsByTurn);
  validateSnapshots(tables, committed);
  const revisions = validateExpressionRevisions(tables, blocksById, committed, natural(campaign.session_revision));
  validateReading(tables, blocksById, revisions);
  const outbox = array(envelope.outbox).map(row => StreamEventSchema.parse(row));
  let priorCursor = 0;
  for (const event of outbox) {
    if (event.campaign_id !== cid || event.cursor <= priorCursor || !ids.branches.has(event.branch_id) ||
        (event.turn_id !== null && !ids.turns.has(event.turn_id))) {
      throw new Error("Invalid notification sequence or reference");
    }
    priorCursor = event.cursor;
  }
  const exposures = array(envelope.exposures).map(rawExposure => {
    const row = exact(rawExposure, ["asset_id","cue_id"]);
    return { asset_id: CgAssetIdSchema.parse(row.asset_id), cue_id: identifier(row.cue_id) };
  });
  tables.operations = updateOperationDisplays(tables.operations, tables, exposures, outbox);
  validateJobsAndOperations(tables, cid, blocksById);
  // Scan all nested objects before importing even a single row.
  encode(envelope);
  return { schema_version: 1, content_hash: envelope.content_hash, campaign, tables, outbox, exposures };
}
