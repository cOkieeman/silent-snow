import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { HostChange, StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { recordedProgress } from "../../packages/engine/src/narrative/progress.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { storySource } from "../support/game.js";

const index = createStoryIndex(storySource);
const night = { ...storyMoment(3, 29), minute_of_day: 1439 };
const now = { ...storyMoment(4, 1), minute_of_day: 5 };
const beforeMidnight = "三月廿九 子初三刻(23:59)轮末记·已跨1日";
const afterMidnight = "四月初一 子正(0:05)轮末记";
const fact = "灯芯上结了花。";

function context(): StoryContext {
  const fixture = internalFixtures.S01;
  return { story_version: STORY_VERSION, campaign_id: "case", branch_id: "b", turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [], history_moments: [],
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我且听着。" } },
    state: { ...fixture.initial_state, visibility: "face_to_face", identity_known: true,
      calendar: { ...calendarFor(fixture.initial_state), clock: now } } };
}

function record(ctx: StoryContext, clock: typeof now, change: HostChange, olderEvents: WorldEvent[] = []) {
  const id = "turn" + ctx.history_moments!.length;
  ctx.history.push({ candidate_id: id, turn_id: id, block_id: id, seq: 0, kind: "narration", text: "檐下雨声未停。" });
  ctx.history_moments!.push({ candidate_id: id, clock, visibility: "face_to_face",
    ...recordedProgress([...olderEvents, { type: "host_recorded", change }]) });
}

async function prompt(ctx: StoryContext) {
  return JSON.parse((await buildStoryContext(index, ctx)).writer.user);
}

it("uses the recorded turn end across midnight and a lunar month, never a later clock or a near match", async () => {
  const ctx = context();
  ctx.state.facts = [fact, "灯芯上结了花", "又添了灯油。", "天亮了。"];
  record(ctx, night, { facts: [fact, "不在当前事实清单。"] });
  record(ctx, { ...now, minute_of_day: 6 }, { facts: [fact, "又添了灯油。"] });
  record(ctx, storyMoment(4, 2), { facts: ["天亮了。"] });
  const before = structuredClone(ctx);
  const built = await buildStoryContext(index, ctx);
  const data = JSON.parse(built.writer.user);
  expect(data.当前场景["至今跨夜数（以子正换日）"]).toEqual({ 三月廿九: 1 });
  expect(JSON.stringify(data.近期经过)).not.toContain("四月初二");
  expect(data.知宥已知事实).toEqual(["【" + beforeMidnight + "·知宥所知】" + fact, ...ctx.state.facts.slice(1)]);
  expect(built.writer.user).not.toContain("不在当前事实清单。");
  expect(data.本轮输入).toBe("我且听着。");
  expect(JSON.stringify(built.extractor)).not.toMatch(/轮末记|history_moments|records/);
  expect(built.writerPrompt().writer).toEqual(built.writer);
  expect(ctx).toEqual(before);
});

it("counts midnight boundaries independently of dialogue, including two nights since the twelfth", async () => {
  const ctx = context();
  ctx.state.calendar!.clock = storyMoment(2, 14, 12);
  for (const day of [12, 12, 13, 14]) record(ctx, storyMoment(2, day, 11), { notes: ["只过了一夜。"] });
  expect((await prompt(ctx)).当前场景["至今跨夜数（以子正换日）"]).toEqual({ 二月十二: 2, 二月十三: 1 });
  ctx.record_times = false;
  expect((await prompt(ctx)).当前场景["至今跨夜数（以子正换日）"]).toBeUndefined();
});

it("distinguishes identical words known separately by the player, guard, Pianpian and a third person", async () => {
  const ctx = context();
  ctx.state.facts = [fact];
  ctx.state.knowledge = { guard: [fact], pianpian: [fact], 掌柜: [fact] };
  ctx.state.shared_knowledge = [fact];
  ctx.state.reflection = [fact];
  record(ctx, night, {}, [
    { type: "player_observed", fact },
    { type: "npc_learned", npc: "guard", fact, source: "heard_from_player" },
  ]);
  record(ctx, now, { memories: [{ npc: "pianpian", fact }, { npc: "掌柜", fact }] });
  const data = await prompt(ctx);
  expect(data.知宥已知事实).toEqual(["【" + beforeMidnight + "·知宥所知】" + fact]);
  expect(data.前情纪要).toEqual(["【" + beforeMidnight + "·知宥与守卫】" + fact]);
  expect(data.幕后人物记忆).toMatchObject({
    她已听到或见到: ["【" + afterMidnight + "·翩翩所知】" + fact],
    当值守卫所知: data.前情纪要,
    其他人物所知: ["【" + afterMidnight + "·掌柜所知】掌柜：" + fact],
    她的心境: [fact],
  });
  expect(data.主持记录摘记).toBeUndefined();
});

it("does not turn compressed matching lists into evidence of a joint encounter", async () => {
  const ctx = context();
  const lines = Array.from({ length: 20 }, (_, i) => "灯铺第" + i + "盏灯上都画着两只飞燕和一轮弯月。");
  ctx.state.shared_knowledge = [...lines];
  ctx.state.knowledge = { pianpian: [...lines], guard: [lines[0]!] };
  record(ctx, night, { memories: [{ npc: "guard", shared: true, fact: lines[0]! }] });
  record(ctx, now, { memories: [{ npc: "pianpian", fact: lines[0]! }] });
  const data = await prompt(ctx);
  expect(data.前情纪要).toContain("知情来源各自为准");
  expect(data.幕后人物记忆.她已听到或见到).toEqual(["【" + afterMidnight + "·翩翩所知】" + lines[0], ...lines.slice(1)]);
  expect(data.幕后人物记忆.当值守卫所知).toEqual(["【" + beforeMidnight + "·知宥与守卫】" + lines[0]]);
});

it("uses the latest known fact but assigns repeated private notes to their own occurrences", async () => {
  const ctx = context();
  ctx.state.host = { notes: [fact, fact, "灯火已灭。", fact], maps: [] };
  ctx.state.facts = [fact];
  record(ctx, night, { notes: [fact], facts: [fact] });
  record(ctx, now, { notes: [fact], facts: [fact] });
  const data = await prompt(ctx);
  expect(data.主持记录.notes).toEqual([
    fact, "【" + beforeMidnight + "·主持私记】" + fact, "灯火已灭。", "【" + afterMidnight + "·主持私记】" + fact,
  ]);
  expect(data.知宥已知事实).toEqual(["【" + afterMidnight + "·知宥所知】" + fact]);
});

it("takes the clock from the adopted event when the host imitates a label on a new private record", async () => {
  const ctx = context();
  record(ctx, night, { notes: ["掌柜借灯。"] });
  const guessed = "【二月十三 申正三刻后(约17:00)轮末记·主持私记】";
  const stamp = "【" + beforeMidnight + "·知宥与翩翩】";
  const text = "【小记】昨儿她借了一盏灯。";
  const ruling = { notes: [guessed + fact, text], memories: [{ npc: "pianpian", fact: stamp + fact }], facts: [stamp + fact] };
  const blocks = [{ kind: "narration" as const, text }];
  const approved = hostProposal(ctx, blocks, ruling);
  expect(approved.ruling).toEqual({ notes: [fact, text], memories: [{ npc: "pianpian", fact }], facts: [fact] });
  expect(approved.blocks).toEqual(blocks);
  expect(ruling.notes[0]).toBe(guessed + fact);
  ctx.state.host = { maps: [], notes: approved.ruling!.notes! };
  record(ctx, now, approved.ruling!);
  const data = await prompt(ctx);
  expect(data.主持记录.notes[0]).toBe("【" + afterMidnight + "·主持私记】" + fact);
  expect(data.主持记录.用途).toContain("私记不代表翩翩已听说");
  expect(hostProposal({ ...ctx, record_times: false }, blocks, ruling).ruling).toEqual(ruling);
});

it("ignores discarded and OOC sources and keeps even valid private labels out of an OOC request", async () => {
  const ctx = context();
  ctx.state.facts = [fact, "灯灭了。"];
  record(ctx, night, { facts: [fact] });
  ctx.history.pop();
  for (const kind of ["ooc_question", "ooc_answer"] as const) {
    record(ctx, night, { facts: [fact] });
    ctx.history.at(-1)!.kind = kind;
  }
  record(ctx, now, { facts: ["灯灭了。"] });
  expect((await prompt(ctx)).知宥已知事实).toEqual([fact, "【" + afterMidnight + "·知宥所知】灯灭了。"]);
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "现在什么时辰？" } };
  const data = await prompt(ctx);
  expect(data.知宥已知事实).toEqual(ctx.state.facts);
  expect(data.主持记录).toBeUndefined();
  expect(JSON.stringify(data)).not.toContain("轮末记");
});

it.each([
  [true, true, "【" + beforeMidnight + "·知宥与翩翩】"],
  [true, false, "【" + beforeMidnight + "】"],
  [false, true, "【知宥与翩翩】"],
  [false, false, ""],
] as const)("independently switches record times (%s) and witness sources (%s)", async (times, owners, prefix) => {
  const ctx = context();
  ctx.record_times = times;
  ctx.witness_sources = owners;
  ctx.state.shared_knowledge = [fact];
  ctx.state.knowledge = { pianpian: [fact] };
  record(ctx, night, { memories: [{ npc: "pianpian", shared: true, fact }] });
  const data = await prompt(ctx);
  expect(data.前情纪要).toEqual([prefix + fact]);
  expect(data.幕后人物记忆.她已听到或见到).toEqual([prefix + fact]);
});

it("fits only whole labels on a repair without spending a source, history block or fact", async () => {
  const ctx = context();
  const newer = "灯芯并未剪过。";
  ctx.state.facts = [fact, newer];
  record(ctx, night, { facts: [fact] });
  record(ctx, now, { facts: [newer] });
  const before = structuredClone(ctx);
  const on = await buildStoryContext(index, ctx);
  const off = await buildStoryContext(index, { ...ctx, record_times: false, witness_sources: false });
  const baseline = off.writerPrompt(["甲"]).writer;
  const free = 180_000 - baseline.system.length - baseline.user.length;
  const prefix = "【" + afterMidnight + "·知宥所知】";
  for (const room of [0, prefix.length - 1, prefix.length]) {
    const correction = ["甲".repeat(free + 1 - room)];
    const retry = on.writerPrompt(correction);
    const plain = off.writerPrompt(correction);
    expect(retry.trace).toEqual(plain.trace);
    expect(retry.writer.system.length + retry.writer.user.length).toBeLessThanOrEqual(180_000);
    if (room < prefix.length) expect(retry.writer).toEqual(plain.writer);
    else expect(JSON.parse(retry.writer.user)).toEqual({ ...JSON.parse(plain.writer.user), 知宥已知事实: [fact, prefix + newer] });
  }
  expect(ctx).toEqual(before);
});
