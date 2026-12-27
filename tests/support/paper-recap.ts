import { expect } from "vitest";
import type { EpisodeRecap, StoryContext } from "@xueluo/contracts/internal";
import { recordHostChange } from "../../packages/engine/src/domain/host.js";
import { compactMemory } from "../../packages/engine/src/narrative/memory-compaction.js";
import { recentTurnLimit } from "../../packages/engine/src/narrative/recent-history.js";

type Row = { turn: number; together: boolean; shared: string; blocks: { kind: string; text: string }[] };

// An offline stand-in for the optional extractor. It sees neither the trial
// name nor the current question. Keep whole shared facts and two short lines,
// preferring a direct question and a commitment. The reflection is synthetic.
function extract(rows: Row[], system: string) {
  const joint = rows.filter(r => r.together);
  const speech = [...new Set(joint.flatMap(r => r.blocks.filter(b => b.kind === "dialogue" &&
    b.text.length >= 8 && b.text.length <= 60).map(b => b.text)))];
  const anchors = [...new Set([
    speech.find(s => /知宥.*？/u.test(s)) ?? speech[0],
    speech.find(s => /记下|说好|定下|答应|依你|依我|应你/u.test(s)) ?? speech.at(-1),
  ].filter((s): s is string => !!s))];
  let shared = "";
  for (const row of joint) {
    if (!row.shared) continue;
    const text = shared ? shared + "；" + row.shared : row.shared;
    if (text.length <= 260) shared = text;
  }
  const date = /pianpian_reflection[，\s]+开头用(【[^】]+】)/u.exec(system)?.[1];
  return {
    shared: shared || "本段无新增共同见闻",
    ...(anchors.length && { anchors }),
    ...(date && anchors.length && { pianpian_reflection: date + (rows[0]?.turn === 1
      ? "她对知宥的近况还有疑问，愿意留待下次亲耳听他回答。"
      : "她愿意继续与知宥交谈，未说定的事仍须听双方的意思。") }),
  };
}

// Reproduce just the private memory changes. Each historical checkpoint
// already contains the authoritative state of all other fields.
export function paperMemory() {
  let cards: EpisodeRecap[] = [];
  let reflection: string[] = [];
  function apply(ctx: StoryContext): StoryContext {
    expect(ctx.state.host?.episode_recaps ?? []).toEqual([]);
    expect(ctx.state.reflection).toEqual([]);
    return cards.length ? { ...ctx, state: { ...ctx.state, reflection,
      host: { notes: [], maps: [], ...ctx.state.host, episode_recaps: cards } } } : ctx;
  }

  async function advance(ctx: StoryContext, excluded: ReadonlySet<string>) {
    let expected: ReturnType<typeof extract> | undefined;
    const change = await compactMemory(ctx, excluded, async (system, user) => {
      expected = extract(JSON.parse(user), system);
      return JSON.stringify(expected);
    });
    if (!change) return;
    const card = change.episode_recap;
    const moments = ctx.history_moments!;
    expect(card.from_turn).toBe((cards.at(-1)?.to_turn ?? 0) + 1);
    expect(card.to_turn).toBeLessThanOrEqual(moments.length - recentTurnLimit);
    if (expected?.anchors) {
      expect(change.reflection_notes).toEqual(expected.pianpian_reflection ? [expected.pianpian_reflection] : undefined);
      expect(card.anchors).toEqual(expected.anchors);
    }
    // Validate outside the extractor. Its errors would otherwise be caught
    // by the normal graceful fallback and could invalidate the comparison.
    const ids = new Set(moments.slice(card.from_turn - 1, card.to_turn).map(m => m.candidate_id));
    for (const quote of card.anchors ?? []) {
      expect(ctx.history.some(b => ids.has(b.candidate_id) && !excluded.has(b.block_id) &&
        b.kind === "dialogue" && b.speaker?.identity_confirmed && b.speaker.speaker_id === "pianpian" &&
        b.text.includes(quote))).toBe(true);
    }
    const next = recordHostChange(ctx.state, change);
    cards = next.host!.episode_recaps!;
    reflection = next.reflection;
  }
  return { apply, advance };
}
