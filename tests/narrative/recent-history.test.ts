import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { planRecentHistory } from "../../packages/engine/src/narrative/recent-history.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { storySource } from "../support/game.js";

function context(turns: number): StoryContext {
  const fixture = internalFixtures.S01;
  const ctx: StoryContext = {
    story_version: STORY_VERSION, campaign_id: "case", branch_id: "route", turn_id: "now",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0,
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我下楼喝茶。" } },
    state: { ...fixture.initial_state,
      calendar: { ...calendarFor(fixture.initial_state), clock: storyMoment(2, 14, 10) } },
    history: [], history_moments: [],
  };
  for (let i = 1; i <= turns; i++) {
    const ids = { turn_id: "t" + i, candidate_id: "c" + i };
    ctx.history.push(
      { ...ids, block_id: "p" + i, seq: 0, kind: "player_action", text: "我问起第" + i + "件事。" },
      { ...ids, block_id: "d" + i, seq: 1, kind: "dialogue", text: "第" + i + "件事还没说好呢。",
        speaker: { identity_confirmed: true, display_name: "林翩翩", speaker_id: "pianpian" } },
    );
    ctx.history_moments!.push({ candidate_id: ids.candidate_id, clock: storyMoment(2, 14, 9), visibility: "face_to_face" });
  }
  return ctx;
}

it("measures the writer's exact serialized history including escapes, contact and midnight markers", async () => {
  const ctx = context(4);
  ctx.history_moments![0]!.clock = storyMoment(2, 13, 23.5);
  ctx.history_moments![2]!.visibility = "behind_wall";
  ctx.history[0]!.text = '灯上画着"春"。\n我把灯收好。';
  ctx.history.splice(2, 0,
    { turn_id: "aside", candidate_id: "aside", block_id: "q", seq: 0, kind: "ooc_question", text: "谁知道？" },
    { turn_id: "aside", candidate_id: "aside", block_id: "a", seq: 1, kind: "ooc_answer", text: "无从核实。" },
  );
  const before = structuredClone(ctx);
  const result = planRecentHistory(ctx, 10_000);
  const writer = (await buildStoryContext(createStoryIndex(storySource), ctx)).writer;
  const actual = JSON.parse(writer.user).近期经过;
  expect(result.history).toEqual(actual);
  expect(result.characters).toBe(JSON.stringify(actual).length);
  expect(result.requiredCharacters).toEqual(result.characters);
  expect(result.turnIds).toEqual(["t1", "t2", "t3", "t4"]);
  expect(result.candidateIds).toEqual(["c1", "c2", "c3", "c4"]);
  expect(ctx).toEqual(before);
});

it("keeps a continuous suffix of whole exchanges at both sides of a one character shortfall", () => {
  const ctx = context(6);
  const all = planRecentHistory(ctx, 10_000);
  expect(planRecentHistory(ctx, all.characters)).toEqual(all);
  const five = planRecentHistory(ctx, all.characters - 1);
  expect(five.turnIds).toEqual(["t2", "t3", "t4", "t5", "t6"]);
  expect(five.history).toEqual(all.history.slice(2));
  expect(five.characters).toEqual(JSON.stringify(five.history).length);
  const four = planRecentHistory(ctx, all.requiredCharacters);
  expect(four.fits).toBe(true);
  expect(four.history).toEqual(all.history.slice(4));
  expect(planRecentHistory(ctx, all.requiredCharacters - 1)).toEqual({ ...four, fits: false });
});

it("reserves the actual short history, including a standalone continuation and a resolved check", () => {
  const ctx = context(2);
  ctx.history[0]!.kind = "decision_result";
  ctx.history[0]!.text = "判定成功。";
  ctx.history.push({ turn_id: "wait", candidate_id: "wait", block_id: "wait", seq: 0,
    kind: "narration", text: "楼下门轴轻响。" });
  ctx.history_moments = undefined;
  const result = planRecentHistory(ctx, 0);
  expect(result.fits).toBe(false);
  expect(result.turnIds).toEqual(["t1", "t2", "wait"]);
  expect(result.requiredCharacters).toBe(result.characters);
  expect(result.history[0]).toEqual({ 内容: "判定成功。" });
  expect(result.history.at(-1)).toEqual({ 内容: "楼下门轴轻响。" });
  expect(planRecentHistory(context(0), 2)).toEqual({
    fits: true, requiredCharacters: 2, characters: 2, turnIds: [], candidateIds: [], history: [],
  });
});

it("keeps a long exchange intact even over the soft budget and rejects a hard shortfall", () => {
  const ctx = context(12);
  ctx.history.at(-1)!.text = "长".repeat(10_000) + "她没有答应。";
  const result = planRecentHistory(ctx, 10_000);
  expect(result.fits).toBe(false);
  expect(result.turnIds).toEqual(["t9", "t10", "t11", "t12"]);
  expect(result.history.at(-1)!.内容.endsWith("她没有答应。")).toBe(true);
  expect(planRecentHistory(ctx, result.requiredCharacters)).toEqual({ ...result, fits: true });
  expect(planRecentHistory(ctx, 30_000).turnIds).toHaveLength(12);
});

it("never skips a long older turn to include a shorter, less recent one", () => {
  const ctx = context(10);
  ctx.history[11]!.text = "长".repeat(10_000);
  const result = planRecentHistory(ctx, 10_000);
  expect(result.fits).toBe(true);
  expect(result.turnIds).toEqual(["t7", "t8", "t9", "t10"]);
});

it("uses the actual serialized allowance even beyond twenty turns", () => {
  const ctx = context(30);
  const counts = [0, 800, 2_000, 9_999, 10_000, 100_000].map(space => planRecentHistory(ctx, space).turnIds.length);
  expect(counts).toEqual([...counts].sort((a, b) => a - b));
  expect(counts.slice(-3)).toEqual([30, 30, 30]);
  expect(planRecentHistory(ctx, 10_000).candidateIds[0]).toBe("c1");
});

it("excludes the pending request, explicitly future candidates and non-story records from the trial", () => {
  const ctx = context(4);
  ctx.history_moments![1]!.clock = storyMoment(2, 15, 10);
  ctx.turn_id = "t3";
  for (const kind of ["intro_fixed", "decision_proposal", "system_notice"] as const) {
    ctx.history.push({ turn_id: kind, candidate_id: kind, block_id: kind, seq: 0, kind, text: "不参与。" });
  }
  const result = planRecentHistory(ctx, 10_000);
  expect(result.turnIds).toEqual(["t1"]);
  expect(result.history).toHaveLength(2);
});
