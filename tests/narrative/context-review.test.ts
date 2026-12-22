import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { buildFullStoryContext, buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { reviewStoryContext, type ReviewOptions } from "../../packages/engine/src/narrative/context-review.js";
import { reviewManual, splitManual } from "../../packages/engine/src/narrative/manual-review.js";
import { charactersPath, createStoryIndex, manualPath } from "../../packages/engine/src/retrieval/index.js";
import { legacyStorySource as storySource } from "../support/game.js";

const index = createStoryIndex(storySource);
const manual = await storySource.readText(manualPath);
const characters = await storySource.readText(charactersPath);
function context(): StoryContext {
  const { initial_state, commands } = internalFixtures.S01;
  return { story_version: STORY_VERSION, campaign_id: "trial", branch_id: "main", turn_id: "now",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0,
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我下楼喝茶。" } },
    state: { ...initial_state, intro_pending: false, gate_queue: false, location: "city_street",
      response_point: { type: "free_action" },
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, 16, 9) } },
    history: [], history_moments: [] };
}
function add(ctx: StoryContext, candidate_id: string, day: number, text = "他点了点头。") {
  ctx.history.push({ block_id: candidate_id, candidate_id, turn_id: candidate_id,
    seq: ctx.history.length, kind: "narration", text });
  const row = { candidate_id, clock: storyMoment(2, day, 20), visibility: "face_to_face" as const };
  ctx.history_moments!.push(row);
  return ctx.history_moments!.at(-1)!;
}
async function compare(ctx: StoryContext, options?: ReviewOptions) {
  const result = await reviewStoryContext(index, ctx, options);
  if (result.status === "skipped" || result.status === "source-mismatch") throw new Error(result.status);
  return result;
}

it("round-trips every raw byte and keeps each cross-day supplement next to its heading", () => {
  const parts = splitManual(manual)!;
  expect(parts.map(s => s.text).join("") === manual).toBe(true);
  const totals: Record<string, number> = {};
  for (const part of parts) totals[part.id] = (totals[part.id] ?? 0) + part.text.length;
  expect(totals).toEqual({ TOC: 6_774, CORE: 47_291, T1: 6_502, T1b: 1_199, T2: 2_237,
    T3: 8_376, T4: 9_751, T5: 9_809, T6: 2_294 });
  const selected = reviewManual(context(), manual, characters);
  const titles = parts.filter(p => p.title);
  expect(titles).toHaveLength(3);
  let raw = selected.core;
  for (const { title, text } of titles) {
    expect(raw.includes(title + "\n" + text)).toBe(true);
    raw = raw.replace(title + "\n", "");
  }
  expect(raw === parts.filter(p => p.id === "CORE").map(p => p.text).join("")).toBe(true);
  expect(selected.core).toContain("已有约就照约见");
  expect(selected.core).toContain("当天下午便去");
});

it("preserves edited bytes and falls back only the manual for absent, duplicated or reordered boundaries", () => {
  const revised = manual.replace("第五章", "第五章（修订）").replaceAll("\n", "\r\n");
  const review = reviewManual(context(), revised, characters + "\n新批注");
  expect(review.verified).toBe(true);
  expect(splitManual(revised)!.map(s => s.text).join("") === revised).toBe(true);
  const anchor = '<a id="banquet-after"></a>';
  // The cut order alone cannot detect an anchor that drifted within a
  // chapter. Never mistake the first four chapters for the website index.
  const misplaced = manual.replace('<a id="manual"></a>', "")
    .replace("# 第五章 场景与调查", '<a id="manual"></a>\n\n# 第五章 场景与调查');
  for (const changed of [misplaced, manual.replace(anchor, ""), manual + "\n" + anchor,
    manual.replace("banquet-after\"></a>", "TEMP").replace("banquet-15\"></a>", "banquet-after\"></a>").replace("TEMP", "banquet-15\"></a>"),
    manual.replace("## 5.5 老林头的初遇与十五以后", ""), manual.replace("放弃或失手，记作没听到", "")]) {
    const fallback = reviewManual(context(), changed, characters);
    expect(fallback).toMatchObject({ verified: false, active: "", recalled: "", omittedPacks: [], removed: 0 });
    expect(fallback.core === changed && fallback.kept === changed).toBe(true);
  }
});

it("keeps both errands after the performance without counting a relay as delivery", async () => {
  const ctx = context();
  add(ctx, "inn", 11);
  add(ctx, "after", 14);
  const opts: ReviewOptions = {
    events: [{ kind: "gate", candidate_id: "inn", matter_id: "first", stage: "intermediary" },
      { kind: "theatre", candidate_id: "after", matter_id: "second", stage: "entrusted" }],
  };
  const result = await compare(ctx, opts);
  expect(result.checks.map(c => [c.kind, c.matter_id])).toEqual([["relay", "first"], ["delivery", "second"]]);
  expect(result.omittedPacks).toContain("T2");
  ctx.state.response_point = { type: "npc_question_pending", question: "你去不去？" };
  expect((await compare(ctx, opts)).removed).toBe(result.removed);
  ctx.state.response_point = { type: "free_action" };
  ctx.fate = { survived: true };
  expect((await compare(ctx, opts)).removed).toBe(result.removed);
});

it("keeps an interrupted dance and ignores a later answer from the input log", async () => {
  const ctx = context();
  add(ctx, "early", 14);
  add(ctx, "paused", 15);
  add(ctx, "now", 15, "玩家还未作出的决定");
  add(ctx, "later", 15, "未来的答复与酒车");
  const result = await compare(ctx, {
    events: [{ kind: "dance", stage: "interrupted", candidate_id: "paused", matter_id: "dance" },
      { kind: "dance", stage: "declined", candidate_id: "later", matter_id: "dance" }],
  });
  expect(result.checks[0]?.stage).toBe("interrupted");
  expect(result.activePacks).toContain("T4");
  expect(result.recalledPacks).toEqual([]);
  expect(result.recent.turnIds).toEqual(["early", "paused"]);
});

it("matches the serialized full-book control and accounts for every label, quote, line feed and optional field", async () => {
  const ctx = context();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "老王说起旧桥了吗？" } };
  add(ctx, "old", 11, "明日我在“旧桥”候你。");
  for (let i = 1; i <= 7; i++) add(ctx, "long" + i, 11, "风".repeat(10_000));
  for (let i = 1; i <= 21; i++) add(ctx, "c" + i, 12, '原文"\n' + i);
  const before = structuredClone(ctx);
  const result = await compare(ctx, {
    recall: { audience: "pianpian", query: "旧桥", sources: [
      { block_id: "old", candidate_id: "old", witnesses: ["pianpian"] },
      { block_id: "c21", candidate_id: "c21", witnesses: ["pianpian"], keywords: ["旧桥"] },
    ] },
  });
  expect(result.status).toBe("ready");
  expect(result.recent.turnIds).toContain("c1");
  expect(result.recent.turnIds.length).toBeGreaterThanOrEqual(result.baseline.completeTurns);
  expect(result.recent.turnIds).not.toContain("old");
  expect(result.recall?.groups[0]?.blocks.map(b => b.candidate_id)).toEqual(["old"]);
  const { writer } = await buildFullStoryContext(index, ctx);
  expect(result.baseline).toMatchObject({ books: 143_528,
    characters: writer.system.length + writer.user.length });
  const proposed = JSON.stringify({ ...JSON.parse(writer.user), 近期经过: result.recent.history, 旧事原文: result.recall!.groups });
  const live = await buildStoryContext(index, ctx);
  expect(result.recalledPacks).toEqual(["T1"]);
  expect(live.writer.system).toContain("#4b");
  expect(result.removed).toBe(writer.system.length - live.writer.system.length);
  expect(result.proposed).toBe(live.writer.system.length + proposed.length);
  expect(result.spare + result.proposed).toBe(180_000);
  expect(ctx).toEqual(before);
  expect(writer.system.includes(manual) && writer.system.includes(characters)).toBe(true);
  expect(writer.user).not.toMatch(/旧事原文|本轮事件核对/u);
});

it("returns unused evidence space to recent history without repeating an already visible exchange", async () => {
  const ctx = context();
  for (let i = 1; i <= 30; i++) add(ctx, "c" + i, 12, "旧桥" + i);
  const result = await compare(ctx, { recall: { audience: "pianpian", query: "旧桥",
    sources: [{ block_id: "c1", candidate_id: "c1", witnesses: ["pianpian"] }] } });
  expect(result.baseline.completeTurns).toBe(30);
  expect(result.recent.turnIds).toHaveLength(30);
  expect(result.recall?.groups).toEqual([]);
  expect(result.proposed).toBe((await compare(ctx)).proposed);
});

it("does not spend the newly freed space on a duplicate, or leave a superseded promise on its own", async () => {
  const ctx = context();
  for (let i = 1; i <= 90; i++) add(ctx, "c" + i, 12, "桥".repeat(400));
  const maximum = await compare(ctx);
  expect(maximum.recent.turnIds.length).toBeGreaterThan(maximum.baseline.completeTurns);
  const latest = maximum.recent.candidateIds[0]!;
  const result = await compare(ctx, { recall: { audience: "pianpian", matterId: "boat",
    sources: ["c1", latest].map(id => ({ block_id: id, candidate_id: id, matterId: "boat", witnesses: ["pianpian"] })) } });
  expect(result.recent.turnIds).toEqual(maximum.recent.turnIds);
  expect(result.recall?.groups).toEqual([]);
  expect(result.proposed).toBe(maximum.proposed);
});

it("rescues long-lived open matters only and dates the latest named NPC across people", async () => {
  const ctx = context();
  const pending = Array.from({ length: 12 }, (_, i) => "【待办·差事" + i + "】" + "远".repeat(160));
  ctx.state.host = { maps: [], notes: [...pending, "【已结·差事0】已转交",
    ...Array.from({ length: 10 }, () => "账".repeat(1000))] };
  const fact = "掌柜已代收，尚未交给本人。";
  const other = "旧话".repeat(1198);
  ctx.state.knowledge = { chunxing: [fact], other: [other] };
  add(ctx, "old", 11).records = [{ memories: [{ npc: "other", fact: other }] }];
  add(ctx, "new", 14).records = [{ memories: [{ npc: "chunxing", fact }] }];
  const result = await compare(ctx);
  expect(result.baseline.pending).toBeLessThan(11);
  expect(result.memory.pending).toHaveLength(11);
  expect(result.memory.pending.join()).not.toContain("差事0】");
  expect(result.memory.sources).toEqual([{ npc: "chunxing", candidate_id: "new" }]);
  expect(result.memory.others[0]).toContain("chunxing：" + fact);
});

it("reports an actual shortfall rather than hiding it by cutting a protected turn or a question", async () => {
  const ctx = context();
  ctx.state.response_point = { type: "npc_question_pending", question: "答应么？" };
  for (let i = 1; i <= 5; i++) add(ctx, "c" + i, 14, "整".repeat(16_000));
  const result = await compare(ctx);
  expect(result.status).toBe("over-budget");
  expect(result.recent.turnIds).toEqual(["c2", "c3", "c4", "c5"]);
  expect(result.spare).toBeLessThan(0);
  expect(result.recall).toBeUndefined();
});

it("keeps both editable books, checks the full fallback and skips OOC before reading any book", async () => {
  const ctx = context();
  for (const book of [manualPath, charactersPath]) {
    const changed = createStoryIndex({ ...storySource, async readText(path) {
      const original = await storySource.readText(path);
      return path === book ? original.replace("一", "二") : original;
    } });
    expect(await reviewStoryContext(changed, ctx)).toMatchObject({ status: "ready", segmented: true });
  }
  const broken = createStoryIndex({ ...storySource, async readText(path) {
    const original = await storySource.readText(path);
    return path === manualPath ? original.replace('<a id="fan-12"></a>', "") : original;
  } });
  expect(await reviewStoryContext(broken, ctx)).toMatchObject({ status: "ready", segmented: false, removed: 0 });
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "春杏送信了吗？" } };
  const deny = createStoryIndex({ ...storySource, async readText() { throw new Error("OOC"); } });
  expect(await reviewStoryContext(deny, ctx)).toEqual({ status: "skipped" });
});

it("cuts the expanded HE and unnamed heading after the anchor", () => {
  const revised = manual.replace("#### 只在 HE", "#### 只在 HE 与无名结局");
  const parts = splitManual(revised)!;
  expect(parts.some(p => p.id === "T6" && p.text.trimStart().startsWith("#### 只在 HE 与无名结局"))).toBe(true);
  expect(parts.map(p => p.text).join("")).toBe(revised);
});
