import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";
import { expect, it, vi } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { semanticMatches } from "../../packages/engine/src/narrative/semantic-recall.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { storySource } from "../support/game.js";

const index = createStoryIndex(storySource);
const swallow = "两人在石桥边一起折了一只纸燕，左翅写着缺月。";
const boat = "两人在客店一起折了一只纸船，船底题了飞絮。";
const crane = "两人在城北一起折过一只纸鹤。";
const question = "还记得咱们之前一起折的那个东西吗？";
const padding = Array.from({ length: 72 }, (_, i) => "戏报第" + i + "页，" + "清晨的河水涨了些。".repeat(6));
function distant(facts = [swallow], text = question): StoryContext {
  const fx = internalFixtures.S01;
  const shared = [...facts, ...padding];
  return { story_version: STORY_VERSION, campaign_id: "trial", branch_id: "b", turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [],
    command: { ...fx.commands[0]!, command_type: "player_action", payload: { text } },
    earlier_witnesses: facts.map((fact, i) => ({ fact, clock: storyMoment(2, 12, i % 24) })),
    state: { ...fx.initial_state, visibility: "face_to_face", identity_known: true,
      shared_knowledge: [...shared], knowledge: { pianpian: [...shared] },
      calendar: { ...calendarFor(fx.initial_state), clock: storyMoment(2, 14, 12) } } };
}
const tied = { encode: vi.fn(async (texts: readonly string[]) => texts.map(() => new Float32Array(512).fill(1))) };
const prompt = (ctx: StoryContext, encoder: RecallEncoder = tied) => buildStoryContext(index, ctx, new Set(), true, encoder);

it("only adds the two dated alternatives, preserving the question, system, archive, extraction and repair budget", async () => {
  const ctx = distant([swallow, boat], "我向前一步，问她：「" + question + "」");
  const before = structuredClone(ctx);
  const off = await buildStoryContext(index, ctx);
  const on = await prompt(ctx);
  expect(on.writer.system).toEqual(off.writer.system);
  expect(on.trace).toEqual(off.trace);
  expect(on.extractor).toEqual(off.extractor);
  const { 主持记录摘记, ...rest } = JSON.parse(on.writer.user);
  expect(rest).toEqual(JSON.parse(off.writer.user));
  expect(主持记录摘记.用途).toContain("尚未确认所指");
  expect(主持记录摘记.经过).toEqual([expect.stringContaining(swallow), expect.stringContaining(boat)]);
  const n = 180000 - off.writer.user.length - off.writer.system.length;
  const correction = ["甲".repeat(n - 130)];
  const repaired = on.writerPrompt(correction).writer;
  expect(repaired).toEqual(off.writerPrompt(correction).writer);
  expect(repaired.user.length + repaired.system.length).toBeLessThanOrEqual(180000);
  expect(ctx).toEqual(before);
});

it("does not start a search for ordinary play, private/future sources, a recent event or a revised appointment", async () => {
  const silent = { encode: vi.fn(tied.encode) };
  const future = distant();
  future.earlier_witnesses![0]!.clock = storyMoment(2, 15, 10);
  const hidden = distant();
  hidden.state.visibility = "behind_wall";
  const anonymous = distant();
  anonymous.state.identity_known = false;
  const recent = distant();
  recent.state.knowledge.pianpian = [swallow];
  const change = distant(["两人说好在石桥碰头。", "两人改约在茶室。", "两人说好在石桥碰头。"],
    "还记得咱们上回定在哪儿见面吗？");
  const privateOnly = distant();
  privateOnly.earlier_witnesses = [];
  for (const ctx of [future, hidden, anonymous, recent, privateOnly, change, distant([swallow], "我折上一只小船。"),
    distant([swallow], "还记得那件事吗？"), distant([swallow], "我想起之前一起折的纸，问她：「茶凉了么？」")]) {
    expect((await prompt(ctx, silent)).writer).toEqual((await buildStoryContext(index, ctx)).writer);
  }
  expect(silent.encode).not.toHaveBeenCalled();
});

it("abstains on a malformed, stalled or cancelled local result", async () => {
  const ctx = distant();
  for (const bad of [[], [new Float32Array(512)], [new Float32Array(511), new Float32Array(511)],
    [new Float32Array(512).fill(NaN), new Float32Array(512)]]) {
    expect(await semanticMatches(ctx, { encode: async () => bad }, new Set(), "")).toBeNull();
  }
  const stalled = { encode: () => new Promise<Float32Array[]>(() => {}) };
  vi.useFakeTimers();
  try {
    const timer = semanticMatches(ctx, stalled, new Set(), "");
    await vi.advanceTimersByTimeAsync(1800);
    expect(await timer).toBeNull();
    const controller = new AbortController();
    const cancelled = semanticMatches(ctx, stalled, new Set(), "", controller.signal);
    controller.abort();
    expect(await cancelled).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("uses a deterministic bounded shortlist and never searches cached text from other saves", async () => {
  const encode = vi.fn(async (texts: readonly string[]) => texts.map(() => new Float32Array(512).fill(1)));
  const ctx = distant(Array.from({ length: 35 }, (_, i) => "两人在第" + i + "处一起折了一只纸鹤。"));
  const encoder = { encode };
  expect(await semanticMatches(ctx, encoder, new Set(), "")).toEqual([]);
  expect(encode.mock.calls.map(args => args[0].length)).toEqual([8, 8]);
  expect(await semanticMatches(ctx, encoder, new Set(), "")).toEqual([]);
  expect(encode.mock.calls.at(-1)![0]).toHaveLength(1);
  expect(await semanticMatches(distant([boat]), encoder, new Set(), "")).toEqual([boat]);
});

it.runIf(hasRecallModel)("evaluates ambiguous Chinese references and distractors with the shipped BGE weights", () =>
  withRecallEncoder(async client => {
    const rain = "二人在茶铺避雨。";
    const kite = "两人一同放过纸鸢。";
    const shop = "两人一起逛过药房。";
    const breakfast = "两人一同用过早膳。";
    const distractors = ["两人一起折回客栈。", "她给他折过一支迎春花。", "知宥把字纸折了几折揣进袖子。",
      "两人曾给石桥纸燕的左翅题了「缺月」二字，右翅留白。", "两人把折扇递给掌柜。"];
    const examples: [string, string[], string[]][] = [
      [question, distractors, []], [question, [swallow, ...distractors], [swallow]],
      [question, [swallow, boat], [swallow, boat]], [question, [swallow, boat, crane], []],
      ["还记得我们上回一块儿叠的那玩意儿吗？", [swallow, ...distractors], [swallow]],
      ["还记得咱们上回一起躲雨的地方吗？", [rain, shop, swallow], [rain]],
      ["还记得上次一起放的风筝吗？", [kite, shop, rain], [kite]],
      ["还记得一起去过的药铺吗？", [shop, rain, boat], [shop]],
      ["还记得咱们一起吃的早饭吗？", [breakfast, shop, kite], [breakfast]],
    ];
    for (const [text, facts, wanted] of examples) {
      const ctx = distant(facts, text);
      const off = await buildStoryContext(index, ctx);
      expect(JSON.parse(off.writer.user).主持记录摘记, text).toBeUndefined();
      const on = await prompt(ctx, client);
      const rows = JSON.parse(on.writer.user).主持记录摘记?.经过 ?? [];
      expect.soft(rows, text).toEqual(wanted.map(f => expect.stringContaining(f)));
    }
    const other = "两人在客店一起折的纸船。";
    const partial = distant([swallow, other]);
    const original = (await buildStoryContext(index, partial)).writer;
    expect(JSON.parse(original.user).主持记录摘记.经过).toEqual([expect.stringContaining(other)]);
    expect((await prompt(partial, { encode: async () => { throw Error("offline"); } })).writer).toEqual(original);
    expect(JSON.parse((await prompt(partial, client)).writer.user).主持记录摘记.经过)
      .toEqual([expect.stringContaining(swallow), expect.stringContaining(other)]);
    const spurious = distant(["咱俩一起捡的那个东西在原处。", ...distractors]);
    expect(JSON.parse((await prompt(spurious, client)).writer.user).主持记录摘记).toBeUndefined();
  }), 20_000);
