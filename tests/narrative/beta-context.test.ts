import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { HostChange, StoryContext } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { recordedProgress } from "../../packages/engine/src/narrative/progress.js";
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
    "二月十二 巳正(10:00)·当面", undefined, "二月十二 午初(11:00)·不同场",
    "二月十三 巳正(10:00)·不同场", undefined, "二月十四 巳正(10:00)·当面",
  ]);
  expect(writer.user).not.toMatch(/旧文3|history_moments|candidate_id/);
  expect(data.这一幕的注意处.join("")).not.toContain("同去仍当面");
  expect(JSON.stringify(extractor)).not.toMatch(/二月十二|同去仍当面/);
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

it("reports only the current clock on ordinary turns, including just before midnight", async () => {
  const ctx = context();
  ctx.state.calendar!.clock = storyMoment(2, 14, 23.5);
  const prompt = await prompted(ctx);
  expect(prompt.当前场景).toMatchObject({ 时日: "顺治六年二月十四", 时刻: "23:30", 时辰: "子初二刻" });
  expect(prompt.当前场景.时刻换算).toBeUndefined();
  expect(prompt.最晚等到).toBeUndefined();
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

it("leaves the original dialogue in place without singling out quotes even when both know the line", async () => {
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
  expect(await recall()).toBeUndefined();
  expect((await prompted(ctx)).近期经过).toEqual([{ 内容: quote, 说话者: "林翩翩" }]);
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
  expect((await prompt()).本轮收付前的物件原名).toBeUndefined();
  expect((await prompt()).主持记录.旧档只读背景).toEqual(ctx.state.inventory);
  ctx.state.inventory.push(...Array.from({length: 30}, (_, i) => "书稿第" + i + "册"));
  const large = await prompt();
  expect(large.本轮收付前的物件原名).toBeUndefined();
  expect(large.主持记录.旧档只读背景).toEqual(ctx.state.inventory);
  ctx.state.inventory[0] = "布包（尚未打开）";
  expect((await prompt()).本轮交出对照).toBeUndefined();
  expect(Object.values((await prompt()).主持记录.旧档只读背景)).toEqual(ctx.state.inventory);
  ctx.state.inventory = ["布包（尚未打开）", "布包（已打开）", "物1·布包"];
  expect((await prompt()).本轮交出对照).toBeUndefined();
  ctx.state.inventory = Array.from({ length: 8 }, (_, i) => "布包（" + "蓝".repeat(72) + i + "）");
  expect((await prompt()).本轮交出对照).toBeUndefined();
  expect(Object.values((await prompt()).主持记录.旧档只读背景)).toEqual(ctx.state.inventory);
});

function record(ctx: StoryContext, change: HostChange) {
  const n = ctx.history.length;
  const candidate_id = "chosen" + n;
  ctx.history.push({ block_id: "b" + n, seq: 0, candidate_id, turn_id: "t" + n, kind: "narration", text: "灯花轻轻一跳。" });
  ctx.history_moments!.push({ candidate_id, clock: storyMoment(2, 14, 10),
    visibility: "face_to_face", ...recordedProgress([{ type: "host_recorded", change }]) });
}

const boat = "两人在石桥纸燕的左翅上写下缺月二字。";
const shared = (fact: string) => ({ npc: "pianpian", shared: true, fact });
const cue = "我问翩翩，还记得石桥纸燕上的字么？";

function distant(facts: string[] = [boat]) {
  const ctx = context();
  // Measure recall alone. Request-local labels have a separate budget test.
  ctx.record_times = ctx.witness_sources = false;
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: cue } };
  for (const fact of facts) record(ctx, { memories: [shared(fact)] });
  const newer = Array.from({ length: 72 }, (_, i) => "第" + i + "页记的是" + "清晨的河水涨了些。".repeat(6));
  for (const fact of newer) {
    record(ctx, { memories: [shared(fact)] });
    ctx.history.at(-1)!.text = "帘外响起檐雨。".repeat(100);
  }
  // Real chronological end stamps, independent of dialogue or its content.
  ctx.history_moments!.forEach((m, i) => { m.clock = { ...storyMoment(2, 14), minute_of_day: 600 + i }; });
  ctx.state.calendar!.clock = ctx.history_moments!.at(-1)!.clock;
  ctx.state.knowledge = { pianpian: [...facts, ...newer] };
  ctx.state.shared_knowledge = [...facts, ...newer];
  return ctx;
}

async function prompted(ctx: StoryContext) {
  return JSON.parse((await buildStoryContext(index, ctx)).writer.user);
}

it("recovers a missing shared fact older than 64 turns with no loss of history, sources or author text", async () => {
  const ctx = distant();
  const before = structuredClone(ctx);
  const on = await buildStoryContext(index, ctx);
  const off = await buildStoryContext(index, ctx, new Set(), false);
  expect(on.trace.history_omitted).toBeGreaterThan(0);
  expect(on.trace).toEqual(off.trace);
  expect(on.writer.system).toEqual(off.writer.system);
  expect(off.writer.user).not.toContain(boat);
  const { 主持记录摘记, ...rest } = JSON.parse(on.writer.user);
  expect(rest).toEqual(JSON.parse(off.writer.user));
  expect(主持记录摘记?.经过).toEqual(["二月十四 巳正(10:00) " + boat]);
  expect(on.writer.user).not.toMatch(/candidate_id|history_moments|earlier_witnesses/);
  expect(on.writer.user.length + on.writer.system.length).toBeLessThanOrEqual(180_000);
  expect(JSON.stringify(on.extractor)).not.toContain(boat);
  expect(ctx).toEqual(before);
});

it("does not duplicate exchanges still in history, either short window, facts or host notes", async () => {
  const whole = distant();
  for (const b of whole.history) b.text = "一阵小雨。";
  expect((await prompted(whole)).主持记录摘记).toBeUndefined();
  for (const where of ["heard", "shared", "facts", "notes", "recent"] as const) {
    const ctx = distant();
    if (where === "heard") ctx.state.knowledge.pianpian = [boat];
    if (where === "shared") ctx.state.shared_knowledge = [boat];
    if (where === "facts") ctx.state.facts = [boat];
    if (where === "notes") ctx.state.host = { notes: [boat], maps: [] };
    if (where === "recent") ctx.history.at(-1)!.text = "她记得，" + boat;
    const request = await prompted(ctx);
    expect(JSON.stringify(request)).toContain(boat);
    expect(request.主持记录摘记).toBeUndefined();
  }
});

it("never repeats private or transfer notes as joint evidence, even if the same string occurs in both pools", async () => {
  const ctx = distant();
  const witness = recordedProgress([{ type: "host_recorded", change: {
    memories: [{ npc: "guard", shared: true, fact: boat }, { npc: "pianpian", fact: boat }],
    notes: [boat], items_received: [boat], items_given: [boat],
  } }]);
  expect(witness.progress).toBeUndefined();
  expect(witness.records).toEqual([{ memories: [{ npc: "guard", shared: true, fact: boat },
    { npc: "pianpian", fact: boat }], notes: [boat], items_received: [boat], items_given: [boat] }]);
  delete ctx.history_moments![0]!.progress;
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.history_moments![0]!.progress = [{ witnessed: [boat] }];
  ctx.history[0]!.candidate_id = "abandoned";
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.history[0]!.candidate_id = "chosen0";
  ctx.history[0]!.kind = "ooc_answer";
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
});

it("requires both current knowledge lists, face-to-face recognition and an actual player action", async () => {
  const ctx = distant();
  ctx.state.knowledge.pianpian!.shift();
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.state.knowledge.pianpian!.unshift(boat);
  ctx.state.shared_knowledge!.shift();
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.state.shared_knowledge!.unshift(boat);
  ctx.state.identity_known = false;
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.state.identity_known = true;
  for (const visibility of ["behind_wall", "offstage", "unknown_voice"] as const) {
    ctx.state.visibility = visibility;
    expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  }
  ctx.state.visibility = "face_to_face";
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes: 30, until: cue } };
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "continue_narration", payload: {} };
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: cue } };
  expect(JSON.stringify(await prompted(ctx))).not.toMatch(/缺月|主持记录摘记/);
});

it("uses only this player's cue, never recent private notes, a shared name alone, or an incomplete negation", async () => {
  for (const input of ["我只听听。", "纸燕还在？", "我望着窗外。"]) {
    const ctx = distant();
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: input } };
    ctx.state.host = { notes: ["石桥纸燕谁在收着"], maps: [] };
    ctx.history_moments!.at(-1)!.progress = [{ witnessed: ["石桥纸燕没有变"] }];
    expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  }
  const ctx = distant(["石桥纸燕" + "说好".repeat(80) + "并未交给她。", "石桥纸燕\n隐去一行。"]);
  expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
});

it("selects the two newest complete matches, records an A to B to A change in order and drops unrelated material", async () => {
  const a = "石桥纸燕按原约在巳时送到";
  const b = "石桥纸燕改在午时送到";
  const ctx = distant(["石桥纸燕先放在掌柜处", a, b, a, "桥下停了一只画舫"]);
  const lines = (await prompted(ctx)).主持记录摘记?.经过;
  expect(lines).toEqual([expect.stringContaining(b), expect.stringContaining(a)]);
  expect(lines[1]).toContain("(10:03)");
  expect(JSON.stringify(lines).length).toBeLessThanOrEqual(480);
});

it("does not revive an old appointment when the current windows already cover its cue", async () => {
  const original = "石桥纸燕约在巳时送到。";
  const change = "石桥纸燕改在午时送到。";
  const other = "茶铺荷叶灯约在酉时点起。";
  const ctx = distant([original, other]);
  ctx.state.shared_knowledge!.push(change);
  ctx.state.knowledge.pianpian!.push(change);
  const prompt = await prompted(ctx);
  expect(prompt.主持记录摘记).toBeUndefined();
  expect(prompt.幕后人物记忆.她已听到或见到).toContain(change);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "石桥纸燕和茶铺荷叶灯呢？" } };
  expect((await prompted(ctx)).主持记录摘记?.经过).toEqual([expect.stringContaining(other)]);
});

it("ignores common attribution, checks later mentions and leaves the input verbatim", async () => {
  const ctx = distant(["我问翩翩，石桥纸燕的约定还算不算。", "林翩翩说她不喜欢甜的。"]);
  for (const text of ["我问翩翩，茶还烫吗？", "林翩翩说什么了？"]) {
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    expect((await prompted(ctx)).主持记录摘记).toBeUndefined();
  }
  const text = "石桥上的灯已经点上两盏了，那只石桥纸燕呢？";
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
  const prompt = await prompted(ctx);
  expect(prompt.本轮输入).toBe(text);
  expect(prompt.主持记录摘记?.经过).toEqual([expect.stringContaining("石桥纸燕的约定")]);
});

it("recomputes available room on repair without sacrificing a block for a reminder", async () => {
  const ctx = distant();
  const on = await buildStoryContext(index, ctx);
  const off = await buildStoryContext(index, ctx, new Set(), false);
  expect(JSON.parse(on.writer.user).主持记录摘记).toBeDefined();
  const empty = off.writerPrompt(["甲"]);
  const free = 180_000 - empty.writer.system.length - empty.writer.user.length;
  expect(free).toBeGreaterThan(0);
  const correction = ["甲".repeat(free + 1)];
  const retry = on.writerPrompt(correction);
  expect(retry.writer.system.length + retry.writer.user.length).toBe(180_000);
  expect(retry.writer).toEqual(off.writerPrompt(correction).writer);
  expect(JSON.parse(retry.writer.user).主持记录摘记).toBeUndefined();
});

it("keeps only the newest complete fact when there is room for one and preserves its negation", async () => {
  const recent = "石桥纸燕并未交给她。";
  const ctx = distant([boat, recent]);
  const on = await buildStoryContext(index, ctx);
  const off = await buildStoryContext(index, ctx, new Set(), false);
  const spare = (writer: typeof on.writer) => 180_000 - writer.system.length - writer.user.length;
  // Move just past a history boundary so the two reminders have room regardless
  // of the manuscript length. Keep that same history for all three limits.
  const seed = "甲";
  const padding = seed.length + spare(off.writerPrompt([seed]).writer) + 1;
  const baseline = on.writerPrompt(["甲".repeat(padding)]);
  const check = (length: number, expected: string[]) => {
    const result = on.writerPrompt(["甲".repeat(length)]);
    expect(result.trace.history_omitted).toBe(baseline.trace.history_omitted);
    const lines = JSON.parse(result.writer.user).主持记录摘记?.经过;
    expect(lines).toEqual(expected.length ? expected.map(fact => expect.stringContaining(fact)) : undefined);
    return spare(result.writer);
  };
  const both = padding + spare(baseline.writer);
  expect(check(both, [boat, recent])).toBe(0);
  const oneRemaining = check(both + 1, [recent]);
  const one = both + 1 + oneRemaining;
  expect(check(one, [recent])).toBe(0);
  expect(check(one + 1, [])).toBeGreaterThanOrEqual(0);
});
