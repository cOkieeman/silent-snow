import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { StoryContext } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { nearbyTimes } from "../../packages/engine/src/narrative/continuity.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { storySource } from "../support/game.js";

const index = createStoryIndex(storySource);
function context(): StoryContext {
  const fixture = internalFixtures.S01;
  return { story_version: STORY_VERSION, campaign_id: "case", branch_id: "b", turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0,
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我只听听。" } },
    state: { ...fixture.initial_state, visibility: "face_to_face", identity_known: true,
      calendar: { ...calendarFor(fixture.initial_state), clock: storyMoment(2, 14, 10) } },
    history: [], history_moments: [] };
}

it("marks only the end of a retained exchange on a new day or changed contact", async () => {
  const ctx = context();
  ctx.history_moments = [
    { candidate_id: "first", visibility: "face_to_face", clock: storyMoment(2, 12, 10) },
    { candidate_id: "part", visibility: "offstage", clock: storyMoment(2, 12, 11) },
    { candidate_id: "skipped", visibility: "behind_wall", clock: storyMoment(2, 12, 12) },
    { candidate_id: "day", visibility: "offstage", clock: storyMoment(2, 13, 10) },
    { candidate_id: "same", visibility: "offstage", clock: storyMoment(2, 13, 12) },
    { candidate_id: "meet", visibility: "face_to_face", clock: storyMoment(2, 14, 10) },
  ];
  ctx.history = ["first", "part", "part", "skipped", "day", "same", "meet"].map((candidate_id, seq) => ({
    kind: candidate_id === "skipped" ? "ooc_answer" : "narration", text: "旧文" + seq,
    candidate_id, seq, turn_id: "t" + seq, block_id: "b" + seq,
  }));
  const { writer, extractor } = await buildStoryContext(index, ctx);
  const data = JSON.parse(writer.user);
  expect(data.近期经过.map((b: {轮末?: string}) => b.轮末)).toEqual([
    "前日二月十二 10:00·当面", undefined, "前日二月十二 11:00·不同场",
    "昨日二月十三 10:00·不同场", undefined, "今日二月十四 10:00·当面",
  ]);
  expect(writer.user).not.toMatch(/旧文3|history_moments|candidate_id/);
  expect(data.这一幕的注意处.join("")).toContain("同去仍当面");
  expect(JSON.stringify(extractor)).not.toMatch(/前日二月十二|同去仍当面/);
  const ooc = await buildStoryContext(index, { ...ctx, command: { ...ctx.command,
    command_type: "ooc_question", payload: { text: "方才是谁？" } } });
  expect(ooc.writer.user).not.toMatch(/轮末|见闻核对|时刻换算|同去仍当面|幕后人物记忆/);
});

it("does not infer witnesses or meeting times from text, absent metadata or a different branch", async () => {
  const ctx = context();
  ctx.state.visibility = "offstage";
  ctx.state.identity_known = false;
  ctx.history = [{ candidate_id: "adopted", turn_id: "t1", seq: 0, block_id: "b",
    kind: "player_action", text: "我心里想着改日再来，没说出口。" }];
  ctx.history_moments = [{ candidate_id: "discarded", clock: storyMoment(2, 12, 23), visibility: "face_to_face" }];
  const before = structuredClone(ctx);
  const first = await buildStoryContext(index, ctx);
  const rest = { ...ctx, history_moments: undefined };
  expect(first.writer.user).toEqual((await buildStoryContext(index, rest)).writer.user);
  expect(first.writer.user).not.toContain("同去仍当面");
  expect(JSON.parse(first.writer.user).近期经过).toEqual([{ 内容: ctx.history[0]!.text, 来源: "玩家原输入" }]);
  expect(ctx).toEqual(before);
});

it("keeps each character's evidence separate and only compacts matching shared lists", async () => {
  const ctx = context();
  const facts = Array.from({length: 32}, (_, i) => "当面说过的第" + i + "件小事");
  ctx.state.knowledge = { pianpian: facts, guard: ["守卫所见"] };
  ctx.state.shared_knowledge = [...facts];
  ctx.state.facts = ["独处时写过的字"];
  const all = JSON.parse((await buildStoryContext(index, ctx)).writer.user);
  expect(all.前情纪要).toContain("见「她已听到或见到」");
  expect(all.幕后人物记忆.她已听到或见到).toEqual(facts);
  expect(all.幕后人物记忆.当值守卫所知).toEqual(["守卫所见"]);
  expect(all.知宥已知事实).toEqual(["独处时写过的字"]);
  ctx.state.shared_knowledge[0] = "另外托人传过的话";
  const partial = JSON.parse((await buildStoryContext(index, ctx)).writer.user);
  expect(partial.前情纪要).toEqual(ctx.state.shared_knowledge);
  expect(partial.幕后人物记忆.她已听到或见到).toEqual(facts);
});

it("computes nearby double-hour boundaries from the story clock, including midnight", () => {
  expect(nearbyTimes({ ...storyMoment(2, 14), minute_of_day: 575 })).toContain("午初11:00再过85分");
  expect(nearbyTimes(storyMoment(2, 14, 12))).toContain("午正12:00此刻");
  expect(nearbyTimes(storyMoment(2, 14, 23.5))).toContain("次日子正0:00再过30分");
});

it("surfaces verbatim short dialogue only with confirmed speaker and shared evidence, including a re-read", async () => {
  const ctx = context();
  const sentence = "清泉石上有归舟";
  const quote = "「" + sentence + "……」";
  const heard = "她念过" + sentence;
  ctx.state.shared_knowledge = [heard];
  ctx.state.knowledge = { pianpian: [heard] };
  const b = { text: quote, block_id: "q", turn_id: "t1", candidate_id: "c1", seq: 1,
    kind: "dialogue", speaker: { identity_confirmed: true, display_name: "林翩翩", speaker_id: "pianpian" } } as const;
  const recall = async () => JSON.parse((await buildStoryContext(index, ctx)).writer.user).她此前亲口说过的原话;
  ctx.history = [{...b, kind: "narration", speaker: undefined}];
  expect(await recall()).toBeUndefined();
  ctx.history = [{...b, speaker: {...b.speaker, speaker_id: "visitor"}}];
  expect(await recall()).toBeUndefined();
  ctx.history = [b];
  expect(await recall()).toEqual([quote]);
  ctx.state.shared_knowledge = [];
  expect(await recall()).toBeUndefined();
  ctx.state.shared_knowledge = [heard];
  ctx.state.knowledge.pianpian = [];
  expect(await recall()).toBeUndefined();
  ctx.state.knowledge.pianpian = [heard];
  ctx.state.visibility = "offstage";
  expect(await recall()).toBeUndefined();
});

it("never truncates an inventory into a misleading short list", async () => {
  const ctx = context();
  ctx.state.inventory = ["两卷线", "小木梳"];
  const prompt = async () => JSON.parse((await buildStoryContext(index, ctx)).writer.user);
  expect((await prompt()).本轮收付前的物件原名).toEqual(ctx.state.inventory);
  ctx.state.inventory.push(...Array.from({length: 30}, (_, i) => "书稿第" + i + "册"));
  const large = await prompt();
  expect(large.本轮收付前的物件原名).toBeUndefined();
  expect(large.主持记录.随身物件).toEqual(ctx.state.inventory);
});
