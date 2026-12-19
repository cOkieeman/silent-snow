import { expect, it } from "vitest";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { buildStoryContext, createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { prepareDynamicWriter } from "../../packages/engine/src/narrative/dynamic-context.js";
import { batchedRecallEncoder } from "../../packages/engine/src/narrative/evidence-recall.js";
import { modelRuling } from "../../packages/engine/src/narrative/writer.js";
import { storyMoment } from "../../packages/engine/src/domain/story-clock.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex, manualPath, charactersPath } from "../../packages/engine/src/retrieval/index.js";
import { dynamicTrial } from "../support/dynamic-replay.js";
import { continuityContext, continuityTrials } from "../support/continuity-trials.js";
import { memorySecrets, legacyStorySource as storySource } from "../support/game.js";
import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";

const index = createStoryIndex(storySource);
const book = await storySource.readText(manualPath);
const lines = book.split(/(?<=\n)/u);
const characters = await storySource.readText(charactersPath);
const answer = (text: string, minutes = 1) => ({ blocks: [{ kind: "dialogue", text, speaker: "pianpian" }],
  ruling: { minutes, suggested_actions: [] } });

async function narrator(...replies: unknown[]) {
  const calls: { system: string; data: {
    近期经过: { 范围?: string }[]; 本轮输入: string; 旧事原文?: unknown[];
    主持记录: { 待办事项: string[] }; 上一份回复未通过校验: string[];
  }; length: number }[] = [];
  const models = createModelService({ async request({ body }) {
    const [system, user] = JSON.parse(body!).messages.map((row: { content: string }) => row.content);
    calls.push({ system, data: JSON.parse(user), length: system.length + user.length });
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(replies.shift()) } },
    ] }) };
  } }, memorySecrets());
  const settings = await models.save({ provider: "openai_compatible", model: "test",
    base_url: "https://example.test", api_key: "test" }, null);
  const create = (encoder?: RecallEncoder) => createModelNarrator(models, index, async () => settings,
    undefined, undefined, undefined, undefined, true, encoder);
  return { calls, host: create(), create };
}

it("limits Chunxing's errand to the invitation and leaves the reason for the meeting", async () => {
  const { ctx } = await dynamicTrial("theatre");
  const { writer } = await buildStoryContext(index, ctx);
  const [note] = JSON.parse(writer.user).主持记录.待办事项;
  expect(note).toContain("只转达邀约，请方公子今晚戌初到柳桥边一见（缘由留待当面谈）");
  expect(note).not.toMatch(/只邀方公子|独自|一人/u);
});

it("prices the actual selected manual, restores a requested scene, and keeps both the errand and the full cast", async () => {
  const { ctx } = await dynamicTrial("theatre");
  ctx.state.calendar!.clock = storyMoment(2, 15, 8);
  const before = structuredClone(ctx);
  const built = await buildStoryContext(index, ctx);
  expect(ctx).toEqual(before);
  const scene = lines.slice(1052, 1084).join("");
  for (const prompt of [built, built.writerPrompt(["再核对一次。"])]) {
    expect(prompt.trace.omitted_sections).toEqual(["T1", "T1b", "T2", "T5", "T6"]);
    expect(prompt.chapterRefs).not.toContain(manualPath + "#二月十四　戏院");
    expect(prompt.writer.system.includes(scene)).toBe(false);
    expect(prompt.writer.system.includes(characters)).toBe(true);
    expect(prompt.writer.system.includes(lines.slice(1090, 1113).join(""))).toBe(true);
    const manual = prompt.writer.segments.filter(s => s.kind === "manual");
    expect(prompt.trace.sources.find(s => s.ref === manualPath)!.characters).toBe(manual.reduce((n, s) => n + s.characters, 0));
    const data = JSON.parse(prompt.writer.user);
    expect(data.本轮事件核对).toContainEqual(expect.objectContaining({ kind: "delivery", stage: "entrusted" }));
    expect(data.主持记录.待办事项).toHaveLength(1);
    expect(data.主持记录.待办事项[0]).toContain("散戏再约一");
    expect(prompt.writer.user).not.toContain("candidate_id");
  }
  expect(JSON.stringify(built.extractor)).not.toMatch(/代收|已托出|主持记录|本轮事件核对/u);
  const action = { ...ctx.command, command_type: "player_action" as const, payload: { text: "回想鸣玉园里那场戏。" } };
  const restored = await buildStoryContext(index, { ...ctx, command: action });
  expect(restored.writer.system.includes(scene)).toBe(true);
  expect(restored.chapterRefs).toContain(manualPath + "#二月十四　戏院");
  const source = createStoryIndex({ ...storySource, readText: async p => p === manualPath ? book + " " : storySource.readText(p) });
  expect((await buildStoryContext(source, ctx)).trace.context_mode).toBe("segmented");
  const broken = book.replace('id="manual"', 'id="lost"');
  const fallback = await buildStoryContext(createStoryIndex({ ...storySource,
    readText: async p => p === manualPath ? broken : storySource.readText(p) }), ctx);
  expect(fallback.writer.system.includes(broken)).toBe(true);
  expect(fallback.trace.context_mode).toBe("full_document");
  expect(JSON.parse(fallback.writer.user).本轮事件核对).toContainEqual(expect.objectContaining({ stage: "entrusted" }));
  expect(fallback.trace.omitted_sections).toBeUndefined();
  const ooc = await buildStoryContext(index, { ...ctx, command: { ...action, command_type: "ooc_question" } });
  expect(ooc.writer.system.includes(characters)).toBe(false);
  expect(ooc.writer.user).not.toMatch(/本轮事件核对|主持记录|已托出|幕后人物记忆|旧事原文/u);
});

it("bounds old obligations outside the journal, preserves structured work and continues issuing prompts", async () => {
  const { ctx } = await dynamicTrial("relay");
  const pending = Array.from({ length: 5 }, (_, i) => "【待办·差事" + i + "】" + "甲".repeat(650));
  ctx.state.host!.notes.push(...pending, "【已结·差事三】无事", "【已结·差事1】已经办完",
    ...Array(20).fill("旧事".repeat(400)));
  const prompt = await buildStoryContext(index, ctx);
  const rows = JSON.parse(prompt.writer.user).主持记录.待办事项 as string[];
  expect(rows).toHaveLength(5);
  expect(rows).not.toContain(pending[1]);
  expect(rows).toContain(pending[0]);
  const { calls, host } = await narrator({ blocks: [{ kind: "narration", text: "掌柜应了一声。" }], ruling: { suggested_actions: [] } });
  ctx.state.host!.appointments = [{ id: "约", stage: "agreed", note: "明日码头",
    updated_clock: ctx.state.calendar!.clock }];
  ctx.state.host!.notes.push(...Array.from({ length: 30 }, (_, i) => "【待办·长话" + i + "】" + "乙".repeat(2500)));
  const reduced = await buildStoryContext(index, ctx);
  expect(reduced.repair_attempts.some(a => a.reason.includes("旧待办"))).toBe(true);
  const record = JSON.parse(reduced.writer.user).主持记录;
  expect(record.appointments[0]).toEqual({ id: "约", stage: "agreed", note: "明日码头" });
  expect(ctx.state.host!.appointments[0]).toHaveProperty("updated_clock");
  expect(record.待办事项.join("")).toContain("长话29");
  expect(record.待办事项.join("")).not.toContain("长话0");
  expect(record.待办事项.join("").length).toBeLessThanOrEqual(13_000);
  await host.propose(ctx);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.length).toBeLessThanOrEqual(180_000);
});

it("keeps the next exact stop even when a thousand old appointments compete for the wire budget", async () => {
  const { ctx } = await dynamicTrial("overnight");
  ctx.state.host!.notes.push(...Array.from({ length: 999 }, (_, i) =>
    "【待办·约见旧" + i + "】已约｜2-11 08:00｜东门"));
  ctx.state.host!.appointments = [{ id: "午茶", stage: "agreed", note: "过午谈茶价",
    updated_clock: ctx.state.calendar!.clock, at: storyMoment(2, 14, 13) }];
  const before = structuredClone(ctx);
  const prompt = await buildStoryContext(index, ctx);
  const checks = JSON.parse(prompt.writer.user).本轮事件核对;
  expect(checks).toContainEqual(expect.objectContaining({ matter_id: "约见一" }));
  expect(checks).toContainEqual(expect.objectContaining({ matter_id: "午茶" }));
  expect(prompt.repair_attempts.some(r => r.reason.includes("旧档事项核对"))).toBe(true);
  expect(prompt.writer.user.length + prompt.writer.system.length).toBeLessThanOrEqual(180_000);
  expect(() => prompt.review!({ blocks: [{ kind: "narration", text: "天亮了。" }], events: [],
    ruling: { minutes: 901 }, response_point: { type: "free_action" }, sources: [] })).toThrow();
  expect(ctx).toEqual(before);
});

it("drops only the optional replay at the ceiling and updates the actual retry's chapter list", async () => {
  const { ctx } = await dynamicTrial("theatre");
  ctx.state.calendar!.clock = storyMoment(2, 15, 8);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "回想酒车与鸣玉园的戏。" } };
  const first = await buildStoryContext(index, ctx);
  expect(first.trace.recalled_packs).toEqual(["T1", "T2"]);
  const correction = "核".repeat(184_000 - first.writer.user.length - first.writer.system.length);
  const retry = first.writerPrompt([correction]);
  expect(retry.writer.systemParts?.stable === first.writer.systemParts?.stable).toBe(true);
  expect(retry.writer.systemParts?.active === first.writer.systemParts?.active).toBe(true);
  expect(retry.trace.recalled_packs).toEqual([]);
  expect(retry.trace.omitted_packs).toContain("T2");
  expect(retry.chapterRefs).not.toContain(manualPath + "#二月十四　戏院");
  expect(retry.writer.system.length + retry.writer.user.length).toBeLessThanOrEqual(180_000);
  expect(retry.repair_attempts.some(a => a.reason.includes("往期台本"))).toBe(true);
  expect(JSON.parse(retry.writer.user).本轮输入).toBe(ctx.command.payload.text);
  expect(first.writerPrompt().trace.recalled_packs).toEqual(["T1", "T2"]);
});

it.each([
  "请翩翩复述原句。「还记着做衣裳咔嚓咔嚓响如虫儿嚼桑吗？」",
  "请逐字复述她答复原句。「还记着做衣裳咔嚓咔嚓如虫儿嚼桑吗？」",
])("distinguishes an old reply from the player's question when quoting a semantic match: %s", async text => {
  const { ctx } = await dynamicTrial("wall");
  const fact = "知宥说起裁缝铺里剪子落在绸缎上的声响，拿蚕吃叶子作比。";
  const question = "裁缝铺的剪子落在绸缎上，像蚕吃叶子。你听听，这比方好不好？";
  const reply = "蚕吃叶子是沙沙的，一大片一起响。剪子可就一口一口地咬了。";
  ctx.state.knowledge.pianpian = [fact];
  ctx.state.shared_knowledge = [fact];
  ctx.history_moments![0]!.records = [{ memories: [{ npc: "pianpian", shared: true, fact }] }];
  const first = ctx.history[0]!;
  first.text = reply;
  first.seq = 1;
  ctx.history.unshift({ ...first, block_id: "question", seq: 0, kind: "player_action", speaker: undefined,
    text: "我问翩翩：「" + question + "」" });
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
  const plain = await buildStoryContext(index, ctx);
  expect(JSON.parse(plain.writer.user).旧事原文).toBeUndefined();
  const encoder: RecallEncoder = {
    async encode(texts) { return texts.map(() => new Float32Array(512).fill(1)); },
  };
  const built = await buildStoryContext(index, ctx, new Set(), true, encoder);
  for (const prompt of [built, built.writerPrompt(["再核对一次。"])]) {
    expect(prompt.writer.system === plain.writer.system).toBe(true);
    const [group] = JSON.parse(prompt.writer.user).旧事原文;
    expect(group).toMatchObject({ match: "semantic", blocks: [
      { kind: "player_action", text: question }, { kind: "dialogue", speaker: "林翩翩", text: reply },
    ] });
    expect(group.谈话发生时间).toContain("距今跨1日");
    expect(group.当时在场).toEqual(["知宥", "翩翩"]);
    expect(group.谈话发生地点).toBe("未确认，勿借台词提及地名推定");
    expect(group.引用说明).toMatch(/dialogue.*原句/u);
    expect(group.引用说明.length).toBeLessThanOrEqual(50);
    expect(JSON.stringify(group)).not.toMatch(/candidate_id|block_id|turn_id|private_gm_notes|主持私记/u);
  }
  const located = structuredClone(ctx);
  for (const moment of located.history_moments!) moment.turn_index = (moment.turn_index ?? 1) + 1;
  const original = located.history_moments![0]!;
  original.location_label = "前殿檐下";
  original.visibility = "face_to_face";
  located.history_moments!.unshift({ candidate_id: "previous", turn_index: 1,
    clock: original.clock, visibility: "face_to_face", location_label: original.location_label });
  located.history.unshift({ ...first, candidate_id: "previous", block_id: "early", turn_id: "early",
    kind: "narration", speaker: undefined, text: "檐前雨落。" });
  const proof = JSON.parse((await buildStoryContext(index, located, new Set(), true, encoder)).writer.user).旧事原文[0];
  expect(proof.谈话发生地点).toBe("前殿檐下");
  expect(proof.谈话发生时间).toContain("跨1日");
  expect(JSON.stringify(proof)).not.toContain(first.candidate_id);
  expect(plain.writer.user).toContain("无记录就保留不确定");
  const { calls, create } = await narrator(answer(question), answer("当时说的是这句。" + reply));
  const adopted = await create(encoder).propose(ctx);
  expect(calls).toHaveLength(2);
  expect(calls[1]!.data.上一份回复未通过校验.join("")).toMatch(/dialogue.*player_action/u);
  expect(calls[1]!.data.本轮输入).toBe(text);
  expect(adopted.blocks[0]!.text).toBe("当时说的是这句。" + reply);
});

const exactWall = "请翩翩复述原句。「还记得咱们说起摆渡钱吗？」";
const missingReply = expect.objectContaining({ internalReason: expect.stringContaining("requested reply not quoted") });
const storyReply = (text: string, speaker?: "guard" | "pianpian"): NarrativeProposal => ({
  blocks: speaker ? [{ kind: "dialogue", speaker, text }] : [{ kind: "narration", text }],
  events: [], sources: [], response_point: { type: "free_action" },
});

it.each(continuityTrials.filter(t => t.verbatim && t.recall).flatMap(t => [t, { ...t, name: "recent", turns: t.turns.slice(0, 1) }]))(
  "distinguishes an original reading from its listener's reply in $name", async trial => {
  const ctx = continuityContext(trial);
  const encoder: RecallEncoder = { async encode(texts) { return texts.map(() => new Float32Array(512).fill(1)); } };
  const { calls, create } = await narrator(answer(ctx.history[1]!.text), answer("我念给你听。「" + trial.verbatim + "」"));
  const result = await create(encoder).propose(ctx);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.data.本轮输入).toBe(trial.input);
  expect(calls[1]!.data.上一份回复未通过校验.join("")).toContain("玩家原输入");
  expect(result.blocks[0]!.text).toContain(trial.verbatim!);
});

it("does not force player words from a private action or a witness record that only supports the listener's reply", async () => {
  for (const trial of continuityTrials.filter(t => t.verbatim)) {
    const ctx = continuityContext(trial);
    if (trial.recall) ctx.history[0]!.text = "我在心里默念：「" + trial.verbatim + "」";
    const built = await buildStoryContext(index, ctx);
    expect(() => built.review!(storyReply("那句话，我记不太清。", "pianpian"))).not.toThrow();
    expect(JSON.stringify(JSON.parse(built.writer.user).旧事原文 ?? [])).not.toContain(trial.verbatim!);
  }
});

it.runIf(hasRecallModel && ["1", "all"].includes(process.env.SNOW_REVIEW_PAPER ?? ""))(
  "checks the original SQLite semantic reply with offline BGE and no writer network", () =>
    withRecallEncoder(async encoder => {
      const { ctx } = await dynamicTrial("semantic");
      const built = await buildStoryContext(index, ctx, new Set(), true, batchedRecallEncoder(encoder));
      const [group] = JSON.parse(built.writer.user).旧事原文;
      expect(group.match).toBe("semantic");
      const [ask, reply] = group.blocks;
      expect(ask.kind).toBe("player_action");
      expect(reply.kind).toBe("dialogue");
      expect(() => built.review!(storyReply(ask.text, "pianpian"))).toThrow(missingReply);
      expect(() => built.review!(storyReply(reply.text, "pianpian"))).not.toThrow();
    }));

it("requires the old speaker's own dialogue, preserves the literal sentence, and caps retries", async () => {
  const { ctx } = await dynamicTrial("wall");
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: exactWall } };
  const original = ctx.history[0]!.text;
  const built = await buildStoryContext(index, ctx);
  expect(JSON.parse(built.writer.user).旧事原文[0].blocks[0].text).toBe(original);
  const unsigned = storyReply(original, "pianpian");
  delete unsigned.blocks[0]!.speaker;
  for (const draft of [storyReply(original), unsigned, storyReply(original.slice(1), "pianpian")]) {
    expect(() => built.review!(draft)).toThrow(missingReply);
  }
  expect(() => built.review!(storyReply(original, "guard"))).toThrow("INVALID_PROPOSAL");
  expect(() => built.review!(storyReply(original, "pianpian"))).not.toThrow();
  const reply = answer("我只记得咱们说过这个。");
  const { calls, host } = await narrator(reply, reply, reply);
  await expect(host.propose(ctx)).rejects.toMatchObject({ internalReason: expect.stringContaining("retries exhausted") });
  expect(calls).toHaveLength(3);
  expect(calls.every(call => call.data.本轮输入 === exactWall)).toBe(true);
});

it.each([
  undefined, "请翩翩复述我的原话。「还记得咱们说起摆渡钱吗？」", "请翩翩复述掌柜的原话。「还记得咱们说起摆渡钱吗？」",
  "翩翩不必复述原句。「还记得咱们说起摆渡钱吗？」", "请翩翩复述那段摆渡钱的故事。",
  "我逐字复述她的原句。「还记得咱们说起摆渡钱吗？」", "我把翩翩的原话逐字复述。「还记得咱们说起摆渡钱吗？」",
  "请复述原句。「还记得咱们说起摆渡钱吗？」",
])("does not require a verbatim answer to an open question or a request for someone else's words (%s)", async text => {
  const { ctx } = await dynamicTrial("wall");
  if (text) ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
  const { calls, host } = await narrator(answer("那时可是说笑的。"));
  await host.propose(ctx);
  expect(calls).toHaveLength(1);
  if (!text) expect(JSON.stringify(calls[0]!.data.旧事原文)).toContain("保留原有标点");
});

it("abstains on multiple replies, withheld evidence and a retry that dropped its source", async () => {
  const { ctx } = await dynamicTrial("wall");
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: exactWall } };
  const uncertain = storyReply("记不清了。", "pianpian");
  const built = await buildStoryContext(index, ctx);
  const tight = built.writerPrompt(["核".repeat(180_000)]);
  expect(JSON.parse(tight.writer.user).旧事原文).toBeUndefined();
  expect(() => built.review!(uncertain, tight.writer)).not.toThrow();
  expect(() => built.review!(uncertain, built.writer)).toThrow(missingReply);
  const first = ctx.history[0]!;
  ctx.history.splice(1, 0, { ...first, seq: 1, block_id: "later", text: "摆渡钱若是不够，拿春风抵也成。" });
  const several = await buildStoryContext(index, ctx);
  expect(JSON.parse(several.writer.user).旧事原文[0].blocks).toHaveLength(2);
  expect(() => several.review!(uncertain)).not.toThrow();
  ctx.history.splice(1, 1);
  ctx.history_moments![0]!.records![0]!.memories![0]!.shared = false;
  const hidden = await buildStoryContext(index, ctx);
  expect(JSON.parse(hidden.writer.user).旧事原文).toBeUndefined();
  expect(() => hidden.review!(uncertain)).not.toThrow();
  ctx.history_moments![0]!.records![0]!.memories![0]!.shared = true;
  ctx.state.visibility = "offstage";
  const absent = await buildStoryContext(index, ctx);
  expect(JSON.parse(absent.writer.user).旧事原文).toBeUndefined();
  expect(() => absent.review!(storyReply("风吹过墙头。"))).not.toThrow();
});

it("does not request an exact quotation for a general retelling", async () => {
  const { ctx } = await dynamicTrial("wall");
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "请翩翩复述那段摆渡钱的故事。" } };
  const prompt = await buildStoryContext(index, ctx);
  expect(JSON.parse(prompt.writer.user).旧事原文[0].引用说明).toBeUndefined();
});

it("spends the last spare characters on timestamps, without squeezing out a turn or its older reply", async () => {
  const { ctx } = await dynamicTrial("wall");
  // Exercise sparse ordinal numbering, as in a legacy opening without a clock.
  for (const m of ctx.history_moments!) m.turn_index! += 2;
  const facts = Array.from({ length: 28 }, (_, i) => "门前有第" + i + "级台阶。");
  ctx.state.facts.push(...facts);
  ctx.history_moments!.at(-1)!.records = [{ facts }];
  const options = { reminders: true, material: { excerpts: [], history: [],
    standing: [{ ref: manualPath, text: book }, { ref: charactersPath, text: characters }] } };
  const without = await prepareDynamicWriter({ ...ctx, record_times: false, witness_sources: false }, { ...options, limit: 180_000 });
  const control = without.initial.writer;
  const baseline = JSON.parse(control.user);
  // Match a few characters of variation in the optional owner reminder,
  // leaving less than the cost of the shortest label.
  const ceiling = control.system.length + control.user.length + 10;
  expect(baseline.旧事原文[0].blocks[0]).toMatchObject({ 轮次: 3, 距今跨日: 1 });
  const before = structuredClone(ctx);
  const { initial } = await prepareDynamicWriter(ctx, { ...options, limit: ceiling });
  const limited = JSON.parse(initial.writer.user);
  expect(initial.history.turnIds).toHaveLength(16);
  expect(limited.近期经过).toEqual(baseline.近期经过);
  expect(limited.旧事原文).toEqual(baseline.旧事原文);
  expect(limited.知宥已知事实.join("")).not.toContain("轮末记");
  expect(initial.writer.system.length + initial.writer.user.length).toBeLessThanOrEqual(ceiling);
  const spare = await prepareDynamicWriter(ctx, { ...options, limit: ceiling + 140 });
  const labeled = JSON.parse(spare.initial.writer.user);
  expect(labeled.旧事原文).toEqual(limited.旧事原文);
  expect(labeled.近期经过).toEqual(limited.近期经过);
  expect(labeled.知宥已知事实.join("")).toContain("轮末记");
  expect(spare.initial.writer.system.length + spare.initial.writer.user.length).toBeLessThanOrEqual(ceiling + 140);
  expect(ctx).toEqual(before);
});

it("counts only eligible in-story blocks in the history and its truncation trace", async () => {
  const { ctx } = await dynamicTrial("theatre");
  for (const kind of ["intro_fixed", "system_notice", "decision_proposal", "ooc_question", "ooc_answer"] as const) {
    ctx.history.push({ block_id: kind, turn_id: kind, candidate_id: kind, kind, seq: 0, text: "无关资料" });
  }
  const prompt = await buildStoryContext(index, ctx);
  expect(prompt.trace.history_omitted).toBe(0);
  expect(prompt.writer.segments.find(s => s.id === "history")?.truncated).toBe(false);
  expect(prompt.writer.user).not.toContain("无关资料");
  expect(JSON.parse(prompt.writer.user).近期经过).toHaveLength(1);
});

const secret = "隔窗听豆开";
async function privateTurn() {
  const { ctx } = await dynamicTrial("theatre");
  ctx.state.visibility = "face_to_face";
  ctx.state.identity_known = true;
  const id = "written";
  ctx.history.unshift({ block_id: "draft", candidate_id: id, turn_id: id, kind: "player_action", seq: 0,
    text: "我独自坐在窗前，在笺上试写一句「" + secret + "」，折好收在袖中。" });
  ctx.history_moments!.unshift({ candidate_id: id, clock: ctx.history_moments![0]!.clock, visibility: "offstage" });
  ctx.history.push({ block_id: "wrong", candidate_id: "before", turn_id: "prior", kind: "dialogue", seq: 1,
    text: "方公子，" + secret + "。", speaker: { speaker_id: "pianpian", identity_confirmed: true, display_name: "林翩翩" } });
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我只给她看封皮，字还压在下面。" } };
  return ctx;
}

it("gives a soft reminder about a concealed work and permits a paraphrased memory after display", async () => {
  const ctx = await privateTurn();
  const prior = await buildStoryContext(index, ctx);
  expect(prior.writer.user).toContain("私下藏起的作品");
  expect(JSON.parse(prior.writer.user).旧事原文).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我展开信笺给她看。" } };
  const draft = answer("这几个字，倒像窗外那阵响动。");
  const { calls, host } = await narrator({ ...draft, ruling: { ...draft.ruling,
    memories: [{ npc: "pianpian", fact: "知宥给她看了亲笔写的一句小诗。", shared: true }] } });
  await host.propose(ctx);
  expect(calls).toHaveLength(1);
});

it("owns recap creation, normalizes reflection and strips empty fields in a roll preview", () => {
  const decision = { kind: "ordinary", action_summary: "走过木桥", difficulty_dc: 12, specialty_key: "physique",
    success_stakes: "过桥", failure_stakes: "落水" };
  const fields = { decision, story_flags: [], dispatches: [], appointments: [], reflection_notes: [],
    reflection_note: "", episode_recap: { shared: "伪造历史" } };
  expect(modelRuling.parse(fields)).toEqual({ decision });
  const note = "她虽知道他已经解释过，仍不愿立刻相信。";
  expect(modelRuling.parse({ reflection_note: note })).toEqual({ reflection_notes: [note] });
  expect(modelRuling.parse({ reflection_note: "我喜欢你" })).toEqual({});
});

it("checks the proposed elapsed time and sends an appointment repair to the writer", async () => {
  const { ctx } = await dynamicTrial("overnight");
  const wait = (minutes: number) => ({ blocks: [{ kind: "narration", text: "窗外飘起了雪。" }],
    ruling: { minutes, suggested_actions: [] } });
  const { calls, host } = await narrator(wait(930), wait(30));
  const result = await host.propose(ctx);
  expect(calls).toHaveLength(2);
  expect(calls[1]!.data.上一份回复未通过校验.join("")).toContain("约见一");
  expect(result.ruling?.minutes).toBe(30);
});

it("only releases the matching intermediary's message when actually delivered, and never from notes alone", async () => {
  const { ctx } = await dynamicTrial("relay");
  const text = ctx.state.mansion!.messages!.at(-1)!.word;
  const proposal: NarrativeProposal = { blocks: [{ kind: "dialogue", text, speaker: "掌柜" }],
    ruling: { minutes: 2, notes: ["【已结·府门传话0】已送达｜掌柜当面传话。"], facts: ["掌柜传话，" + text] },
    events: [], sources: [], response_point: { type: "free_action" } };
  const before = structuredClone(ctx);
  expect(() => approveNarrative(ctx, proposal)).not.toThrow();
  expect(ctx).toEqual(before);
  expect(() => approveNarrative(ctx, { ...proposal, ruling: { minutes: 1, facts: [text] } })).toThrow("Private");
  expect(() => approveNarrative(ctx, { ...proposal, blocks: [{ kind: "narration", text }] })).toThrow("Private");
  expect(() => approveNarrative(ctx, { ...proposal, blocks: [{ kind: "dialogue", text, speaker: "守卫" }] })).toThrow();
  ctx.state.scene.location_label = "另一间客店";
  expect(() => approveNarrative(ctx, proposal)).toThrow("Private");
});

it.each(["明日午正再来。", "拿两年前的话岔我。", "我也不晓得，恰巧就说出那句话了。"])(
  "does not veto ordinary dialogue over an earlier thought or an imprecise recollection: %s", async text => {
    const ctx = await privateTurn();
    ctx.history[0]!.text = "我心想：「明日午正去看看」";
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "你当时怎么说的？" } };
    const { calls, host } = await narrator(answer(text));
    expect((await host.propose(ctx)).blocks[0]!.text).toBe(text);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.data)).not.toContain("私下藏起的作品");
  });

it("keeps player-only intercuts distinct from visible action in the same scene", async () => {
  const { ctx } = await dynamicTrial("dance");
  const data = JSON.parse((await buildStoryContext(index, ctx)).writer.user);
  const rows: { 内容: string; 范围?: string }[] = data.近期经过;
  expect(rows.find(r => r.内容.includes("端茶的小丫头"))?.范围).toContain("仅玩家");
  expect(rows.some(r => !r.范围 && r.内容.includes("笛子吹了头一句"))).toBe(true);
  expect(rows.some(r => !r.范围 && r.内容.includes("鞋也恰恰落了地"))).toBe(true);
  expect(JSON.stringify(data.知宥已知事实)).not.toContain("端茶的小丫头");
  const built = await buildStoryContext(index, ctx);
  const learned = { blocks: [{ kind: "narration" as const, text: "你想起她在房里试着下腰。" }],
    ruling: { facts: ["她在房里试着下腰。"] }, events: [], response_point: { type: "free_action" as const }, sources: [] };
  expect(() => built.review!(learned)).toThrow();
  const unseen = "她在房里试着下腰。";
  const neutral = [{ kind: "narration" as const, text: "你望着水面。" }];
  expect(() => built.review!({ ...learned, blocks: neutral,
    ruling: { memories: [{ npc: "pianpian", fact: unseen, shared: true }] } })).toThrow();
  expect(() => built.review!({ ...learned, blocks: neutral, ruling: {},
    events: [{ type: "npc_learned", npc: "pianpian", fact: unseen, source: "heard_from_player" }] })).toThrow();
  expect(() => built.review!({ ...learned, blocks: neutral,
    ruling: { memories: [{ npc: "pianpian", fact: unseen, shared: false }] } })).not.toThrow();
  expect(() => built.review!({ ...learned, ruling: {}, blocks: [
    { kind: "narration", text: "你记得她仰身时，那缕乌发拂过台面。" },
  ] })).not.toThrow();
});

it("keeps the largest complete suffix when an oversized legacy exchange defeats the four-turn floor", async () => {
  const { ctx } = await dynamicTrial("theatre");
  const add = (id: string, count: number) => {
    ctx.history.push({ turn_id: id, candidate_id: id, block_id: id + "_0", seq: 0, kind: "player_action", text: id },
      { turn_id: id, candidate_id: id, block_id: id + "_1", seq: 1, kind: "narration", text: "雪".repeat(count) });
  };
  for (let i = 0; i < 4; i++) add("old" + i, 16000);
  add("newer", 12500);
  add("latest", 12500);
  const prompt = await buildStoryContext(index, ctx);
  for (const copy of [prompt, prompt.writerPrompt(["再核对一遍。"])]) {
    const recent = JSON.parse(copy.writer.user).近期经过;
    expect(copy.trace.active_packs).toEqual(["T2", "T3", "T4"]);
    const actions = recent.filter((b: { 来源?: string }) => b.来源);
    expect(actions.slice(-2).map((b: { 内容: string }) => b.内容)).toEqual(["newer", "latest"]);
    expect(recent.length).toBe(2 * actions.length);
    expect(actions.length).toBeLessThan(4);
    expect(copy.repair_attempts.some(a => a.reason.includes(actions.length + " 个完整回合"))).toBe(true);
    expect(copy.writer.system.length + copy.writer.user.length).toBeLessThanOrEqual(180_000);
  }
});

it("keeps only complete recent exchanges through retries and removes current, future and OOC records", async () => {
  const { ctx } = await dynamicTrial("relay");
  const add = (id: string, kind: StoryContext["history"][number]["kind"], text: string) => {
    ctx.history.push({ turn_id: id, candidate_id: id, block_id: "b" + ctx.history.length, seq: 0, kind, text });
  };
  for (let i = 0; i < 64; i++) {
    add("t" + i, "player_action", "第" + i + "回");
    add("t" + i, "narration", "风声".repeat(224) + "并未交给她。");
  }
  add("outside", "ooc_question", "场外泄露");
  add(ctx.turn_id, "narration", "偷看答案");
  add("future", "dialogue", "未来台词");
  const prompt = await buildStoryContext(index, ctx);
  for (const result of [prompt, prompt.writerPrompt(["补正".repeat(690)])]) {
    const rows = JSON.parse(result.writer.user).近期经过;
    expect(rows.length).toBe(32);
    expect(result.trace.history_omitted).toBe(97);
    expect(rows.length % 2).toBe(0);
    expect(rows[0].来源).toBe("玩家原输入");
    expect(rows.at(-1).内容.endsWith("并未交给她。")).toBe(true);
    expect(result.writer.user).not.toMatch(/场外泄露|偷看答案|未来台词/u);
    expect(result.writer.system.length + result.writer.user.length).toBeLessThanOrEqual(180_000);
  }
});

it("checks punctuation on full quotations while keeping open recollections free", async () => {
  const { ctx } = await dynamicTrial("wall");
  const original = ctx.history[0]!.text;
  const built = await buildStoryContext(index, ctx);
  expect(() => built.review!(storyReply("那会儿我是跟你开玩笑呢。", "pianpian"))).not.toThrow();
  expect(() => built.review!(storyReply("我说「" + original + "」", "pianpian"))).not.toThrow();
  expect(() => built.review!(storyReply(original.replace("，", "——"), "pianpian"))).toThrow("INVALID_PROPOSAL");
  expect(() => built.review!(storyReply(original.slice(original.indexOf("，") + 1), "pianpian"))).toThrow("INVALID_PROPOSAL");
  expect(() => built.review!(storyReply("我当时提到过「" + original.slice(-6) + "」呀。", "pianpian"))).not.toThrow();
});
