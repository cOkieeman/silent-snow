import type { StoryContext } from "@xueluo/contracts/internal";
import { adoptedMoments } from "./memory-order.js";
import { privateJournal } from "./private-journal.js";
import { recentNotes } from "./progress.js";
import { reviewPrefix } from "./recent-history.js";
import { labelRecords } from "./record-sources.js";

// The branch state determines which facts still exist. Only an exact match in
// that person's own record can attach a source. A record is not permission to
// read any other sentence from the same turn.
export function reviewMemory(ctx: StoryContext, related: readonly string[] = [], label = true) {
  const { state } = ctx;
  const moments = adoptedMoments({ ...ctx, history: reviewPrefix(ctx) });
  const known = new Map<string, Map<string, { candidate_id: string; order: number }>>();
  let order = 0;
  for (const { candidate_id, records } of moments) {
    for (const record of records ?? []) {
      for (const { npc, fact } of record.memories ?? []) {
        if (!known.has(npc)) known.set(npc, new Map());
        known.get(npc)!.set(fact, { candidate_id, order: order++ });
      }
    }
  }
  const priority = new Set(related);
  const rows = Object.entries(state.knowledge)
    .filter(([npc]) => npc !== "pianpian" && npc !== "guard")
    .flatMap(([npc, facts]) => facts.map(fact => ({
      npc, text: npc + "：" + fact, source: known.get(npc)?.get(fact),
    })));
  // Preserve the slots of undated legacy entries. For dated rows use actual
  // confirmation order across NPCs, including two records in a single turn.
  const dated = rows.filter(r => r.source).sort((a, b) => a.source!.order - b.source!.order);
  let next = 0;
  const ranked = rows.map(r => r.source ? dated[next++]! : r)
    .sort((a, b) => Number(priority.has(a.npc)) - Number(priority.has(b.npc)));
  const others = recentNotes(ranked.map(r => r.text), 2400);
  const selected = ranked.slice(ranked.length - others.length);
  const notes = state.host?.notes ?? [];
  const pending = label ? privateJournal(notes, notes, notes, 0).待办事项 ?? [] : [];
  // Include the labels in the cost of the comparison, even if the live
  // request had too little room for them.
  if (label) labelRecords({ ...ctx, history_moments: moments }, {
    player: [], shared: [], witnessed: [], guard: [], others, notes: pending,
  }, Infinity);
  return {
    pending, others,
    sources: selected.map(r => ({ npc: r.npc, candidate_id: r.source?.candidate_id })),
  };
}
