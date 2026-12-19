// Only used by the three bounded 0.9.7 probes. One process, one counter file
// across restarts. Reserve each request before fetch, including provider retries.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { StoryContext } from "@xueluo/contracts/internal";
import type { BranchRow, CandidateRow } from "../../packages/engine/src/runtime/records.js";
import { storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { recentTurnLimit } from "../../packages/engine/src/narrative/adopted-history.js";
import { recordedProgress } from "../../packages/engine/src/narrative/progress.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";

export const probes = {
  P1: [
    "我说：「我想约你明日辰初在前殿檐下见，念新故事给你听。先别答我，我还没讲完。你听，这风铃好响。」",
    "我问：「辰初会不会太早了？你也提个自己中意的时辰吧，咱们先不定。」",
    "我问：「午后我得出门。我改提明日巳初，还是前殿檐下，我念新故事给你听。你肯吗？若肯，咱们便说定了。」",
  ],
  P2: [
    "我说：「是我提议明日到桥头看灯。咱们还没说定，你先别应允，等看过天气再说。」",
  ],
};
export type Probe = keyof typeof probes | "P3";
export function reserve(kind: "turn" | "post", probe: Probe) {
  const path = process.env.SNOW_097_BUDGET!;
  const counts = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, "")) as { turn: number; post: number };
  if (![counts.turn, counts.post].every(n => Number.isSafeInteger(n) && n >= 0) ||
      counts.turn > 8 || counts.post > 20 || ++counts[kind] > (kind === "turn" ? 8 : 20))
    throw Error("Exhausted probe allowance " + probe);
  writeFileSync(path, JSON.stringify(counts));
  console.log("RESERVED", probe, kind, counts.turn, counts.post);
}

export function restore(step: "B7" | "B23", path: string): BranchRow {
  copyFileSync(process.env["SNOW_097_" + step]!, path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT payload FROM xl_branches WHERE rowid=1").get();
    return JSON.parse(String(row?.payload));
  } finally { db.close(); }
}

// Change only the first provisional ledger. Neither the writer's blocks nor
// the reviewer output are scripted. The private canary must not reach review.
const canary = "松墨匣里夹着一封密信";
export function seedMismatch(raw: string) {
  const response = JSON.parse(raw);
  const msg = response.choices[0].message;
  const draft = decodeModelOutput(msg.content, false) as { ruling: Record<string, unknown> };
  const original = draft.ruling.appointments ?? null;
  const injected = { id: "bridge", stage: "agreed", proposer: "zhiyou", place: "桥头",
    note: "翩翩已应允知宥明日同去桥头看灯" };
  draft.ruling.appointments = [injected];
  draft.ruling.notes = [canary];
  msg.content = JSON.stringify(draft);
  return { text: JSON.stringify(response), original, injected };
}
export function inspectLedger(user: string) {
  const request = JSON.parse(user);
  const summary = request.拟入库记录;
  if (user.includes(canary) || (summary && Object.keys(summary).some(k =>
    !["memories", "items_given", "items_received", "appointments"].includes(k))) ||
    /"(?:notes|reflection_notes|private_gm_notes|id)"\s*:/u.test(JSON.stringify(summary) ?? ""))
    throw Error("Private ledger field in review request");
  return { fields: Object.keys(summary ?? {}), appointments: summary?.appointments, safe: true };
}

// Age only the isolated review context. The synthetic suffix contains no
// facts or speech, stays outside the batch, and never enters the saved game.
export function ageForCompaction(ctx: StoryContext, last: CandidateRow) {
  if (!last.result_state?.calendar) throw Error("Missing adopted checkpoint");
  const state = structuredClone(last.result_state);
  const moments = ctx.history_moments!;
  const { clock } = state.calendar!;
  moments.push({ candidate_id: last.candidate_id, turn_index: moments.length + 1,
    visibility: state.visibility, clock, location_label: state.scene.location_label, ...recordedProgress(last.events) });
  ctx.history.push(...last.blocks);
  ctx.turn_id = "compaction-check";
  const next = storyMoment(2, 13, 6);
  state.calendar!.clock = next;
  ctx.state = state;
  for (let i = 0; i < recentTurnLimit; i++) {
    const id = "tail-" + i;
    moments.push({ candidate_id: id, turn_index: moments.length + 1, clock: next, visibility: "offstage" });
    ctx.history.push({ candidate_id: id, block_id: id, turn_id: id, kind: "narration", seq: 0, text: "天亮了。" });
  }
  return ctx;
}
