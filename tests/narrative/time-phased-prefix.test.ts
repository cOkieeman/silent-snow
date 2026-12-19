import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { buildStoryContext, createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { charactersPath, createStoryIndex, manualPath, supplementRulesPath, worldbookPath } from "../../packages/engine/src/retrieval/index.js";
import type { TurnSourceTrace } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { memorySecrets, legacyStorySource as storySource } from "../support/game.js";

const manual = await storySource.readText(manualPath);
const characters = await storySource.readText(charactersPath);
const index = createStoryIndex(storySource);
function context(day: number, hour: number, text = "我看看天色。"): StoryContext {
  const { initial_state, commands } = internalFixtures.S01;
  return {
    story_version: STORY_VERSION, campaign_id: "trial", branch_id: "main", turn_id: "now",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [], history_moments: [],
    command: { ...commands[0]!, command_type: "player_action", payload: { text } },
    state: { ...initial_state, location: day === 10 ? "yongding_gate" : "city_street",
      intro_pending: false, gate_queue: day === 10, response_point: { type: "free_action" },
      host: { notes: [], maps: [], story_flags: day > 10 ? ["first_dream_done"] : [] },
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, day, hour) } },
  };
}
function adopt(ctx: StoryContext, text: string, kind: StoryContext["history"][number]["kind"] = "player_action") {
  const id = "turn" + ctx.history.length;
  ctx.history.push({ block_id: id, candidate_id: id, turn_id: id, seq: ctx.history.length, text, kind });
  ctx.history_moments!.push({ candidate_id: id, clock: ctx.state.calendar!.clock, visibility: "offstage" });
}

// Exact line ranges here are an independent oracle for this release only.
// The runtime segmentation uses ordered anchors and Markdown headings.
it("preserves the eleven mandatory passages and the complete unmodified character book in every act", async () => {
  const excerpts = (book: string, ranges: [number, number][]) => {
    const lines = book.split(/(?<=\n)/u);
    return ranges.map(([first, last]) => lines.slice(first - 1, last).join(""));
  };
  const permanent = [
    ...excerpts(manual, [[202, 335], [336, 482], [483, 539], [648, 758], [2285, 2341], [2342, 2401], [2538, 2623]]),
    ...excerpts(characters, [[851, 890], [891, 1103], [1104, 1229], [1, 9]]),
  ];
  expect(characters.length).toBe(49_295);
  expect(permanent.join("").length).toBe(35_196);
  let first: string | undefined;
  for (const [day, hour] of [[10, 18], [11, 12], [12, 14], [13, 9], [14, 17], [14, 18], [15, 21],
    [16, 7], [17, 15], [18, 8], [21, 12], [26, 22]] as const) {
    const ctx = context(day, hour);
    if (day === 26) ctx.state.location = "outside_beijing";
    const { trace, writer } = await buildStoryContext(index, ctx);
    const stable = writer.system.slice(0, trace.static_core_characters);
    if (process.env.SNOW_DYNAMIC_REPLAY === "v2") {
      console.log("PREFIX_SIZE " + JSON.stringify({ day, hour, active: trace.active_packs,
        stable: stable.length, system: writer.system.length, user: writer.user.length, total: writer.system.length + writer.user.length }));
    }
    first ??= stable;
    expect(stable === first).toBe(true);
    expect(stable === writer.systemParts?.stable).toBe(true);
    expect(stable.includes(characters)).toBe(true);
    expect(stable.indexOf(characters)).toBeLessThan(stable.indexOf("# 哀鸿：雪落无声"));
    for (const passage of permanent) expect(stable.includes(passage)).toBe(true);
    if (day === 10) {
      expect(trace.active_packs).toEqual(["T1", "T1b"]);
      expect(writer.system.length + writer.user.length).toBeLessThan(135_000);
    }
    if (day === 26) expect(trace.active_packs).toContain("T6");
  }
});

it.each([13, 14])("unloads T1 after both location fields reflect the move to the teahouse on day %i", async day => {
  const ctx = context(day, 10, "我要一壶茶。");
  ctx.state.scene = { ...ctx.state.scene, location_label: "前门大街茶铺" };
  ctx.state.location = "pox_temple";
  const stale = await buildStoryContext(index, ctx);
  expect(stale.trace.active_packs).toContain("T1");
  ctx.state.location = "city_street";
  const { trace, writer } = await buildStoryContext(index, ctx);
  expect(trace.active_packs).toEqual(["T2", "T3"]);
  expect(trace.omitted_packs).toContain("T1");
  expect(writer.systemParts?.stable.split("\n").find(line => line.includes("location_label")))
    .toMatch(/同时更新.*location_label.*location.*茶铺.*改 location 为 city_street/u);
});

it("keeps a past script and worldbook for three exchanges, with no future, OOC or branch bleed", async () => {
  const local = createStoryIndex({ async readText(path) {
    return path === worldbookPath ? JSON.stringify({ version: 1, entries: [{
      id: "cart", title: "前日送酒", enabled: true, keywords: ["酒车"], content: "车轮边的旧印。",
    }] }) : storySource.readText(path);
  } });
  const question = "问掌柜还记得那辆酒车吗？";
  const ctx = context(14, 10, question);
  const first = await buildStoryContext(local, ctx);
  expect(first.trace.recalled_packs).toEqual(["T1"]);
  expect(first.writer.systemParts?.recalled).toContain("## 5.1 永定门排队");
  expect(first.chapterRefs).toContain(manualPath + "#5.1 永定门排队");
  expect(first.writer.user).toContain("车轮边的旧印。");
  adopt(ctx, question);
  adopt(ctx, "这是什么规则？", "ooc_question");
  adopt(ctx, "只是个例子。", "ooc_answer");
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "那赶车人当时神色如何？" } };
  const second = await buildStoryContext(local, ctx);
  expect(second.writer.system === first.writer.system).toBe(true);
  expect(second.writer.user).toContain("车轮边的旧印。");
  adopt(ctx, "掌柜挠了挠耳朵。", "narration");
  ctx.command.payload.text = "再来一碗茶。";
  expect((await buildStoryContext(local, ctx)).writer.system === first.writer.system).toBe(true);
  adopt(ctx, "翻过一页。", "narration");
  adopt(ctx, "酒车", "ooc_answer");
  const expired = await buildStoryContext(local, ctx);
  expect(expired.writer.user).not.toContain("车轮边的旧印。");
  expect(expired.trace.recalled_packs).toEqual([]);
  expect(expired.writer.system === [first.writer.systemParts!.stable, first.writer.systemParts!.active].join("\n\n")).toBe(true);
  expect(expired.chapterRefs).not.toContain(manualPath + "#5.1 永定门排队");
  const fork = await buildStoryContext(local, { ...ctx, history: [], branch_id: "other" });
  expect(fork.writer.system === expired.writer.system).toBe(true);
  expect(fork.writer.user).not.toContain("车轮边的旧印。");
});

it("shares the exact trace prefix through an NPC question, a fate result and an act change on the wire", async () => {
  const requests: { system: { text: string; cache_control?: object }[] }[] = [];
  const models = createModelService({ async request({ body }) {
    requests.push(JSON.parse(body!));
    const text = JSON.stringify({ blocks: [{ kind: "narration", text: "檐下的水珠一滴一滴落了下来。" }],
      ruling: { minutes: 0, suggested_actions: [] } });
    return { status: 200, headers: {}, text: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text }] }) };
  } }, memorySecrets());
  const settings = await models.save({ provider: "anthropic", base_url: "https://example.test", model: "model", api_key: "test" }, null);
  let last: TurnSourceTrace | undefined;
  const narrator = createModelNarrator(models, index, async () => settings, undefined, undefined, async (_ctx, trace) => { last = trace; });
  const capture = async (ctx: StoryContext): Promise<TurnSourceTrace> => {
    await narrator.propose(ctx);
    const trace = last!;
    const wire = requests.at(-1)!.system;
    expect(trace.context_mode).toBe("segmented");
    expect(trace.raw_system === wire.map(b => b.text).join("\n\n")).toBe(true);
    expect(trace.static_core_characters).toBe(wire[0]!.text.length);
    expect(wire.filter(b => b.cache_control)).toHaveLength(2);
    expect(trace.total_characters).toBe(trace.raw_system!.length + trace.raw_user!.length);
    return trace;
  };
  const ctx = context(12, 14);
  const first = await capture(ctx);
  ctx.state.response_point = { type: "npc_question_pending", question: "还要再坐会儿么？" };
  const pending = await capture(ctx);
  expect(pending.raw_system === first.raw_system).toBe(true);
  expect(pending.raw_user).toContain("还要再坐会儿么？");
  ctx.state.response_point = { type: "free_action" };
  ctx.fate = { survived: true };
  expect((await buildStoryContext(index, ctx)).writer.system === first.raw_system).toBe(true);
  const fourteen = await capture(context(14, 11));
  const sixteen = await capture(context(16, 11));
  const recall = await capture(context(16, 11, "我问问永定门的酒车。"));
  const core = (t: TurnSourceTrace) => t.raw_system!.slice(0, t.static_core_characters);
  expect(core(first) === core(fourteen) && core(fourteen) === core(sixteen)).toBe(true);
  expect(first.raw_system !== fourteen.raw_system && fourteen.raw_system !== sixteen.raw_system).toBe(true);
  expect(recall.raw_system!.startsWith(sixteen.raw_system!)).toBe(true);
  expect(requests.at(-1)!.system).toHaveLength(3);
  expect(requests.at(-1)!.system[2]).not.toHaveProperty("cache_control");
});

it("keeps the active prefix for edits to 03, and incorporates edited 01 and broken 00 without stale cuts", async () => {
  const edits = new Map<string, string>();
  const local = createStoryIndex({ async readText(path) { return edits.get(path) ?? storySource.readText(path); } });
  const ctx = context(14, 10);
  const first = await buildStoryContext(local, ctx);
  edits.set(supplementRulesPath, "本次补充写在末尾。");
  const updated = await buildStoryContext(local, ctx);
  expect(updated.writer.system === first.writer.system).toBe(true);
  expect(Object.keys(JSON.parse(updated.writer.user)).slice(-2)).toEqual(["编剧补充规则", "本轮输入"]);
  expect(updated.writer.user).toContain("本次补充写在末尾。");
  const characterEdit = characters.replace("一", "二") + "\n新的附注。\n";
  edits.set(charactersPath, characterEdit);
  const changed = await buildStoryContext(local, ctx);
  expect(changed.trace.context_mode).toBe("segmented");
  expect(changed.writer.systemParts!.stable.includes(characterEdit)).toBe(true);
  expect(changed.trace.active_packs).toEqual(first.trace.active_packs);
  const broken = manual.replace('<a id="palace-house"></a>', "");
  edits.set(manualPath, broken);
  const full = await buildStoryContext(local, ctx);
  expect(full.trace).toMatchObject({ context_mode: "full_document", omitted_packs: [] });
  expect(full.writer.system.includes(broken)).toBe(true);
  expect(full.writer.systemParts?.active).toBeUndefined();
  expect(JSON.parse(full.writer.user).本轮事件核对).toEqual(JSON.parse(first.writer.user).本轮事件核对);
  expect(JSON.parse(full.writer.user).本轮事件核对.length).toBeGreaterThan(0);
  edits.clear();
  expect((await buildStoryContext(local, ctx)).writer.system === first.writer.system).toBe(true);
});
