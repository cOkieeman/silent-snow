import type { StoryContext, WorldState } from "@xueluo/contracts/internal";
import { compareStoryMoments, getStoryMoment } from "../domain/story-clock.js";

type Moment = NonNullable<StoryContext["history_moments"]>[number];
type RecordChange = NonNullable<Moment["records"]>[number];

// Older checkpoints may lack ordinals, start at zero or leave gaps where
// no clock was saved. Preserve gaps and never assign two turns the same id.
export function turnPositions(moments: readonly Moment[] = []) {
  const positions = new Map<string, number>();
  let turn = 0;
  for (const moment of moments) {
    turn = Math.max(turn + 1, moment.turn_index ?? 0);
    positions.set(moment.candidate_id, turn);
  }
  return positions;
}

// The selected parent chain defines order even for two turns at the same
// minute. OOC, unchosen candidates and future clocks provide no evidence.
export function adoptedMoments(ctx: StoryContext) {
  const now = getStoryMoment(ctx.state);
  const byId = new Map(ctx.history_moments?.map(m => [m.candidate_id, m]));
  const ordered: Moment[] = [];
  for (const block of ctx.history) {
    if (block.kind === "ooc_question" || block.kind === "ooc_answer") continue;
    const moment = byId.get(block.candidate_id);
    if (!moment) continue;
    byId.delete(block.candidate_id);
    if (compareStoryMoments(moment.clock, now) <= 0) ordered.push(moment);
  }
  return ordered;
}

// Saved knowledge is a set in first-insertion order. Rebuild recency only
// for the request, before taking any size-limited window. A → B → A must
// finish on A. Never import a fact from another listener or restore a
// dropped entry, even if the same words occur elsewhere in the archive.
export function orderedMemory(state: WorldState, records: readonly RecordChange[]): WorldState {
  if (!records.length) return state;
  const player = new Set<string>();
  const shared = new Set<string>();
  const people = new Map<string, Set<string>>();
  const touch = (list: Set<string>, fact: string) => {
    list.delete(fact);
    list.add(fact);
  };
  for (const record of records) {
    for (const fact of record.facts ?? []) touch(player, fact);
    for (const { npc, fact, shared: joint } of record.memories ?? []) {
      if (joint) touch(shared, fact);
      if (!Object.hasOwn(state.knowledge, npc)) continue;
      if (!people.has(npc)) people.set(npc, new Set());
      touch(people.get(npc)!, fact);
    }
  }
  // Legacy entries without an attributable turn keep their exact slots.
  // Moving every dated line past them could hide a more recent correction.
  const reorder = (saved: string[], order: Set<string>) => {
    if (order.size < 2) return saved;
    const present = new Set(saved);
    const lines = [...order].filter(text => present.has(text));
    if (present.size !== saved.length || lines.length < 2) return saved;
    let index = 0;
    return saved.map(text => order.has(text) ? lines[index++]! : text);
  };
  const knowledge = { ...state.knowledge };
  for (const [npc, facts] of people) knowledge[npc] = reorder(state.knowledge[npc]!, facts);
  return { ...state, facts: reorder(state.facts, player), knowledge,
    ...(state.shared_knowledge && { shared_knowledge: reorder(state.shared_knowledge, shared) }) };
}
