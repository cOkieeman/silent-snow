import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { evidenceConflict, reviewSources } from "../../packages/engine/src/narrative/continuity-review.js";

const answer = { kind: "dialogue", speaker: "掌柜", text: "我哪说过？灯笼旁边放着一把铜壶。" } as const;
const tail = ["有人进来。", "他掸掸衣角。", "门帘垂落。", "灶火响了几声。", "杯子搁下了。"];
const keeper = { identity_confirmed: true, display_name: "掌柜" } as const;
const other = { identity_confirmed: true, display_name: "车夫" } as const;
type HistoryBlock = StoryContext["history"][number];

function scene(input: string) {
  const fixture = internalFixtures.S01;
  const ctx = { story_version: STORY_VERSION, campaign_id: "story", branch_id: "main", turn_id: "current",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0, state: fixture.initial_state,
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: input } },
    history: [], history_moments: [] } as StoryContext;
  function add(turn: string, text: string, speaker?: HistoryBlock["speaker"], kind: HistoryBlock["kind"] = speaker ? "dialogue" : "narration") {
    if (ctx.history.at(-1)?.candidate_id !== turn) ctx.history_moments!.push({
      candidate_id: turn, clock: { date: { year: 1649, month: 2, day: 10 }, minute_of_day: 0 }, visibility: "face_to_face",
    });
    const block_id = "block-" + ctx.history.length;
    ctx.history.push({ block_id, seq: ctx.history.length, text, speaker, kind, candidate_id: turn, turn_id: turn });
    return block_id;
  }
  for (let i = 0; i < 6; i++) add("background", "灯笼旁边放着一把铜壶，壶上有第" + i + "道刻痕。");
  return { ctx, add, finish() { tail.forEach(line => add("last", line)); } };
}

it("recovers a disclaimed utterance even when the draft only refers to it indirectly", () => {
  const { ctx, add, finish } = scene("我问他：「方才你念了那一句，是谁教你的？」");
  add("promise", "初雪前我便歇业。", keeper);
  for (const line of ["吃点什么？", "坐吧。", "茶水免费。"]) add("interlude", line, keeper);
  finish();
  const prior = reviewSources(ctx, [answer]);
  expect(prior).toHaveLength(9);
  expect(prior.slice(-5)).toEqual(tail.map(s => "旁白·" + s));
  expect(prior.filter(line => line.includes("刻痕"))).toHaveLength(2);
  expect(prior.indexOf("掌柜·初雪前我便歇业。")).toBeGreaterThanOrEqual(0);
  // The source is retained. A disputed recollection alone no longer
  // warrants an automatic rewrite by the optional reviewer.
  for (const kind of ["speaker", "time"]) {
    expect(evidenceConflict({ conflict: { kind, quote: "我哪说过", against: "初雪前我便歇业" } },
      [answer], prior)).toBeUndefined();
  }
});

it("prioritizes the person corrected by the player over the person now answering", () => {
  const { ctx, add, finish } = scene("我纠正掌柜：「那句话是车夫说的，你记反了。」");
  add("start", "镇北有个渡口。", other);
  add("second", "门槛高。", keeper);
  add("third", "今晚住店？", keeper);
  finish();
  expect(reviewSources(ctx, [answer])).toContain("车夫·镇北有个渡口。");
});

it("uses details in the question to favor the relevant line within an exchange", () => {
  const { ctx, add, finish } = scene("我问掌柜：「你先前提过的铜铃，落在谁手里了？」");
  add("topic", "我收过一只铜铃。", keeper);
  add("topic", "窗外下雨了。", keeper);
  finish();
  expect(reviewSources(ctx, [answer])).toContain("掌柜·我收过一只铜铃。");
});

it("does not displace physical evidence on an unrelated request or revive distant speech", () => {
  const { ctx, add, finish } = scene("我随意看看屋内的摆设。");
  add("old", "去年只卖茶。", keeper);
  for (let i = 0; i < 6; i++) add("pause-" + i, "风吹过窗棂。");
  add("interlude", "我去后院。", keeper);
  finish();
  expect(reviewSources(ctx, [answer]).filter(line => line.includes("刻痕"))).toHaveLength(4);
  if (ctx.command.command_type === "player_action") ctx.command.payload.text = "我问掌柜方才那句话的意思。";
  expect(reviewSources(ctx, [answer]).join("")).not.toContain("去年只卖茶");
});

it("ranks only eligible history, without forwarding inputs, OOC, future or excluded text", () => {
  const { ctx, add, finish } = scene("我问掌柜方才说的密语是什么。");
  add("a", "密语是山茶。", undefined, "player_action");
  add("a", "密语是栀子。", undefined, "ooc_answer");
  const excluded = add("a", "密语是梨花。", keeper);
  add("b", "我只知有封信。", keeper);
  finish();
  add("current", "密语是海棠。", keeper);
  const prior = reviewSources(ctx, [answer], new Set([excluded]));
  expect(prior).toContain("掌柜·我只知有封信。");
  expect(prior.join("")).not.toMatch(/密语|block-|current/);
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "刚才那句话呢？" } };
  expect(reviewSources(ctx, [answer])).toEqual([]);
});
