import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { HostChange, StoryContext } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { nearbyTimes } from "../../packages/engine/src/narrative/continuity.js";
import { progressExcerpts, recordedProgress } from "../../packages/engine/src/narrative/progress.js";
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
    "前日二月十二 巳正(10:00)·当面", undefined, "前日二月十二 午初(11:00)·不同场",
    "昨日二月十三 巳正(10:00)·不同场", undefined, "今日二月十四 巳正(10:00)·当面",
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
  expect(nearbyTimes({ ...storyMoment(2, 14), minute_of_day: 505 })).toContain("午初11:00再过155分(一个时辰两刻余)");
});

it("supplies an exact authorized waiting endpoint without making the wait happen", async () => {
  const ctx = context();
  ctx.state.intro_pending = false;
  ctx.state.response_point = { type: "free_action" };
  ctx.state.calendar!.clock = { ...storyMoment(3, 29), minute_of_day: 23 * 60 + 57 };
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes: 363, until: "次日卯正" } };
  const before = structuredClone(ctx);
  const data = JSON.parse((await buildStoryContext(index, ctx)).writer.user);
  expect(data.当前场景).toMatchObject({ 时日: "顺治六年三月廿九", 时辰: "子初三刻", 时刻: "23:57" });
  expect(data.最晚等到).toBe("顺治六年四月初一 卯正");
  expect(data.获准等候上限分钟).toBe(363);
  expect(ctx).toEqual(before);
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "这会儿什么时辰？" } };
  const ooc = JSON.parse((await buildStoryContext(index, ctx)).writer.user);
  expect(ooc.当前场景.时辰).toBe("子初三刻");
  expect(ooc.最晚等到).toBeUndefined();
  expect(ooc.主持记录).toBeUndefined();
  expect(ctx.state).toEqual(before.state);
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
  ctx.state.inventory[0] = "布包（尚未打开）";
  expect((await prompt()).本轮交出对照).toBeUndefined();
  ctx.state.inventory = ["布包（尚未打开）", "物1·布包"];
  expect((await prompt()).本轮交出对照).toBeUndefined();
  ctx.state.inventory = Array.from({ length: 8 }, (_, i) => "布包（" + "蓝".repeat(72) + i + "）");
  expect((await prompt()).本轮交出对照).toBeUndefined();
  expect((await prompt()).主持记录.随身物件).toEqual(ctx.state.inventory);
});

function record(ctx: StoryContext, change: HostChange) {
  const n = ctx.history.length;
  const candidate_id = "chosen" + n;
  ctx.history.push({ block_id: "b" + n, seq: 0, candidate_id, turn_id: "t" + n, kind: "narration", text: "灯花轻轻一跳。" });
  ctx.history_moments!.push({ candidate_id, clock: storyMoment(2, 14, 10 + n / 2),
    visibility: "face_to_face", ...recordedProgress([{ type: "host_recorded", change }]) });
}

it("retrieves earlier shared evidence alongside a later handoff without retelling a private contradiction", async () => {
  const ctx = context();
  const seen = "知宥当面展开纸，她看过鹭鸶和八字，却没收纸。";
  const received = "她收下小船，纸仍由知宥带着。";
  const mistaken = "鹭鸶八字纸尚未给她看";
  const shared = (fact: string) => ({ npc: "pianpian", shared: true, fact });
  record(ctx, { memories: [shared(seen)] });
  record(ctx, { notes: [mistaken], memories: [shared(received)], items_given: ["纸船"] });
  ctx.state.host = { notes: [mistaken], maps: [] };
  ctx.state.knowledge = { pianpian: [seen, received] };
  ctx.state.shared_knowledge = [seen, received];
  const before = structuredClone(ctx);
  const { writer, extractor } = await buildStoryContext(index, ctx);
  const data = JSON.parse(writer.user);
  expect(data.主持记录摘记.经过).toEqual([
    "二月十四 巳正(10:00) 两人共有见闻 " + seen, "二月十四 巳正二刻(10:30) 两人共有见闻 " + received,
    "二月十四 巳正二刻(10:30) 知宥收付 交出或耗用「纸船」",
  ]);
  expect(data.主持记录.notes).toEqual([mistaken]);
  expect(JSON.stringify(extractor)).not.toMatch(/主持记录摘记|鹭鸶|进展记法/u);
  expect(ctx).toEqual(before);
  const off = JSON.parse((await buildStoryContext(index, ctx, new Set(), false)).writer.user);
  const { 主持记录摘记, ...base } = data;
  expect(base).toEqual(off);
  expect(off.当前场景.时刻换算).toContain("午正12:00再过120分(一个时辰)");
  expect(off.当前场景.时辰).toBe("巳正");
  expect(writer.user).not.toMatch(/故意装忘|旧债|进展记法|玩笑不立约|照人物原意演/);
});

it("does not assign another witness, an unshared thought, or an abandoned turn to the pair", async () => {
  const ctx = context();
  const shared = "她在桥头听到两声敲门";
  record(ctx, { memories: [
    { npc: "guard", fact: "守卫认得门后的声音", shared: true },
    { npc: "pianpian", fact: "无人知道她袖中的短笺" },
    { npc: "pianpian", fact: shared, shared: true },
  ] });
  ctx.state.knowledge = { pianpian: [shared] };
  expect(progressExcerpts(ctx)).toEqual([]);
  ctx.state.shared_knowledge = [shared];
  expect(progressExcerpts(ctx)).toEqual(["二月十四 巳正(10:00) 两人共有见闻 " + shared]);
  ctx.state.identity_known = false;
  expect(progressExcerpts(ctx)).toEqual([]);
  ctx.state.identity_known = true;
  ctx.state.visibility = "behind_wall";
  expect(progressExcerpts(ctx)).toEqual([]);
  ctx.state.visibility = "face_to_face";
  ctx.history[0]!.candidate_id = "different";
  expect(progressExcerpts(ctx)).toEqual([]);
  ctx.history[0]!.candidate_id = "chosen0";
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "我能改约吗？" } };
  expect(progressExcerpts(ctx)).toEqual([]);
  expect((await buildStoryContext(index, ctx)).writer.user).not.toMatch(/进展记法|主持记录摘记|桥头听到/);
});

it("never interprets a player's hypothetical, resurfacing only whole, attributable excerpts", async () => {
  const ctx = context();
  const note = "这次他只提议改去槐花铺，她说尚待考虑";
  const long = "这趟确实谈过此事".repeat(24) + "但她没有同意";
  ctx.state.host = { notes: ["早先另有隐情", note, long], maps: [] };
  record(ctx, { notes: ["早先另有隐情"] });
  record(ctx, { notes: [note, long] });
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我笑说要是早先另有隐情，明天便送你天上的月亮。" } };
  expect(progressExcerpts(ctx)).toEqual(["二月十四 巳正二刻(10:30) 主持私记 " + note]);
  record(ctx, {});
  expect(progressExcerpts(ctx)).toEqual([]);
  const unknown = await buildStoryContext(index, { ...ctx, history_moments: undefined });
  expect(JSON.parse(unknown.writer.user).主持记录摘记).toBeUndefined();
});

it("keeps even older lines ahead of an optional recap under pressure", async () => {
  const ctx = context();
  for (let i = 0; i < 22; i++) record(ctx, {});
  ctx.state.host = { notes: ["掌柜还在保管纸鸢"], maps: [] };
  record(ctx, { notes: ctx.state.host.notes });
  const { writer, writerPrompt } = await buildStoryContext(index, ctx);
  expect(JSON.parse(writer.user).主持记录摘记).toBeDefined();
  const retry = writerPrompt(["甲".repeat(180000 - writer.system.length - writer.user.length)]);
  expect(JSON.parse(retry.writer.user).主持记录摘记).toBeUndefined();
  expect(JSON.parse(retry.writer.user).近期经过).toHaveLength(23);
});

it("drops the entire progress reminder before displacing a recent exchange on retry", async () => {
  const ctx = context();
  ctx.state.host = { notes: ["纸鸢由掌柜代为收着"], maps: [] };
  record(ctx, { notes: ctx.state.host.notes });
  const { writer, writerPrompt } = await buildStoryContext(index, ctx);
  const fill = 180_000 - writer.system.length - writer.user.length;
  expect(fill).toBeGreaterThan(0);
  const retry = writerPrompt(["甲".repeat(fill)]);
  expect(retry.writer.user).not.toMatch(/进展记法|主持记录摘记/);
  expect(JSON.parse(retry.writer.user).近期经过).toHaveLength(1);
  expect(retry.writer.system.length + retry.writer.user.length).toBeLessThanOrEqual(180_000);
});

it("distinguishes seeing a drawing, reading a line, and taking custody without guessing from a repeated word", () => {
  const ctx = context();
  const drawing = "她只看见纸角的鹭鸶，未见折痕里的字";
  const read = "她看了鹭鸶，读了八字，纸仍放在桌上";
  const kept = "她收下小船，知宥收起鹭鸶八字纸";
  const unrelated = "她说从前曾吃了两个热汤团";
  const add = (s: string) => {
    ctx.state.knowledge.pianpian = [...ctx.state.knowledge.pianpian ?? [], s];
    ctx.state.shared_knowledge = [...ctx.state.shared_knowledge ?? [], s];
    record(ctx, { memories: [{ npc: "pianpian", fact: s, shared: true }] });
  };
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我写的两个字，她可曾见过？" } };
  add(unrelated);
  add(drawing);
  expect(progressExcerpts(ctx)).toEqual([expect.stringContaining(drawing)]);
  add(read);
  add(kept);
  const lines = progressExcerpts(ctx);
  expect(lines).toContainEqual(expect.stringContaining(read));
  expect(lines.at(-1)).toContain(kept);
  expect(lines.join("")).not.toContain(unrelated);
});

it("keeps the newest whole evidence inside the cap when earlier records are long", () => {
  const ctx = context();
  const notes = ["已收取", "已归还", "只是在玩笑，并未再次交付"].map(t => "寄存木牌".repeat(34) + t);
  ctx.state.knowledge.pianpian = notes;
  ctx.state.shared_knowledge = notes;
  for (const fact of notes) record(ctx, { memories: [{ npc: "pianpian", fact, shared: true }] });
  const lines = progressExcerpts(ctx);
  expect(JSON.stringify(lines).length).toBeLessThanOrEqual(480);
  expect(lines.at(-1)).toContain(notes[2]);
  for (const line of lines) expect(notes.some(s => line.endsWith(s))).toBe(true);
});
