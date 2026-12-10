import {
  CgAssetIdSchema, CommandResultSchema, PlayerSnapshotSchema,
  type PresentationCue, type StreamEvent,
} from "@xueluo/contracts/public";
import type { WorldState } from "@xueluo/contracts/internal";
import { templeMoveLabel } from "../domain/calendar.js";
import { canShowSuggestedAction } from "../domain/narrative.js";
import { projectStage } from "../domain/stage.js";
import { unlockedPlayerMaps } from "../domain/player-maps.js";
import { object } from "./records.js";
import type { Entry, Exposure } from "./transaction.js";

interface HistoryRows { branches: Entry[]; turns: Entry[]; candidates: Entry[] }

export function isLegacyOperation(value: unknown): boolean {
  const result = object(object(value).result);
  if (result.ok !== true) return false;
  const snapshot = object(result.snapshot);
  return !Object.hasOwn(snapshot, "stage") && !Object.hasOwn(snapshot, "seen_cg_asset_ids");
}

/** Older exposure notifications contain a cursor but no asset identifier. They and
 * the unique CG receipts were inserted together in the same order. Without a
 * one-to-one history, an old acknowledgement cannot disclose which CG was seen. */
function seenAtCursor(exposures: Exposure[], events: StreamEvent[]) {
  const receipts = exposures.map(row => CgAssetIdSchema.parse(row.asset_id));
  const cursors = events.filter(event => event.type === "cg_exposed").map(event => event.cursor);
  return (cursor: number): string[] => cursors.length === receipts.length
    ? receipts.slice(0, cursors.filter(receiptCursor => receiptCursor <= cursor).length)
    : [];
}

export function updateOperationDisplays(
  operations: Entry[], history: HistoryRows, exposures: Exposure[], events: StreamEvent[],
): Entry[] {
  if (operations.length === 0) return operations;
  const seenAt = seenAtCursor(exposures, events);
  const branches = new Map(history.branches.map(row => [row.id, object(row.value)]));
  const turns = new Map(history.turns.map(row => [row.id, object(row.value)]));
  const candidates = new Map(history.candidates.map(row => [row.id, object(row.value)]));
  return operations.map(entry => {
    const op = object(entry.value);
    const result = object(op.result);
    if (result.ok !== true) {
      CommandResultSchema.parse(result);
      return entry;
    }
    const snap = object(result.snapshot);
    // Look up the candidate actually visible in this historical acknowledgement.
    // A decision preview has no adopted state; its turn retains the prior history.
    const branch = branches.get(String(snap.branch_id));
    const turn = turns.get(String(snap.turn_id));
    if (!branch) throw new Error("Unknown snapshot branch");
    const blocks = Array.isArray(snap.latest_blocks) ? snap.latest_blocks : [];
    const visibleId = blocks.length ? object(blocks[blocks.length - 1]).candidate_id : null;
    const visible = candidates.get(String(visibleId));
    const priorId = Array.isArray(turn?.parent_history) ? turn.parent_history.at(-1) : null;
    const approved = visible?.ever_adopted === true ? visible : candidates.get(String(priorId));
    const state = (approved?.result_state ?? turn?.parent_state ?? branch.base_state) as WorldState;
    const cues = approved?.ever_adopted === true ? approved.cues as PresentationCue[] : [];
    const stage = projectStage(state, cues);
    const seen = seenAt(Number(snap.event_cursor));
    const legacy = isLegacyOperation(op);
    const saved = PlayerSnapshotSchema.parse(legacy ? { ...snap, stage, seen_cg_asset_ids: seen } : snap);
    const maps = unlockedPlayerMaps(state);
    const savedMaps = saved.unlocked_map_asset_ids;
    if (savedMaps && (savedMaps.length !== maps.length || maps.some(asset => !savedMaps.includes(asset)))) {
      throw new Error("Saved player maps disagree with the adopted scene");
    }
    if (!legacy) {
      if (saved.ending?.outcome !== (state.ending?.outcome ?? undefined) ||
          (saved.ending && saved.ending.phase !== state.ending?.phase)) {
        throw new Error("Saved ending disagrees with the adopted scene");
      }
      if (saved.seen_cg_asset_ids.length !== seen.length || saved.seen_cg_asset_ids.some(id => !seen.includes(id))) {
        throw new Error("Unrecorded CG or incomplete exposure history in saved operation");
      }
      if (saved.stage.background_asset_id !== stage.background_asset_id || saved.stage.character_asset_id !== stage.character_asset_id ||
          saved.stage.visibility_mode !== stage.visibility_mode) throw new Error("Saved stage disagrees with the adopted scene");
      const adoptedSuggestions = Array.isArray(approved?.suggested_actions) ? approved.suggested_actions : [];
      if (saved.suggested_actions?.some(action => !adoptedSuggestions.includes(action) || !canShowSuggestedAction(action, state)) ||
          (saved.suggested_actions?.length && (saved.pending_fate || saved.pending_decision ||
            saved.response_point.type === "decision_confirmation"))) {
        throw new Error("Saved suggestions disagree with the adopted scene");
      }
      CommandResultSchema.parse(result);
    }
    const label = templeMoveLabel(state.location, saved.scene_meta.location_label) ?? saved.scene_meta.location_label;
    if (!legacy && savedMaps && label === saved.scene_meta.location_label) return entry;
    const snapshot = { ...saved, unlocked_map_asset_ids: maps, scene_meta: { ...saved.scene_meta, location_label: label } };
    return { id: entry.id, value: { ...op, result: CommandResultSchema.parse({ ...result, snapshot }) } };
  });
}
