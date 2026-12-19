import { expect, it, vi } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { batchedRecallEncoder, recallEvidence, type EvidenceOptions, type EvidenceSource } from "../../packages/engine/src/narrative/evidence-recall.js";
import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";

// Synthetic comparisons based on 纸上留雪. The role and topic labels are
// independent of retrieval, and the source text lives only in the log.
function replay() {
  const { initial_state, commands } = internalFixtures.S01;
  const ctx: StoryContext = { story_version: STORY_VERSION, campaign_id: "trial", branch_id: "main",
    turn_id: "now", generation_attempt_id: "attempt", state_version: 0, session_revision: 0,
    state: { ...initial_state, visibility: "face_to_face", identity_known: true,
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, 14, 12) } },
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我还欠你什么？" } },
    history: [], history_moments: [] };
  const sources: EvidenceSource[] = [];
  function add(n: number, text: string, metadata: Partial<EvidenceSource> = {},
    kind: StoryContext["history"][number]["kind"] = "dialogue") {
    const candidate_id = "c" + n;
    const block_id = candidate_id + "_" + ctx.history.length;
    ctx.history.push({ kind, text, candidate_id, block_id, turn_id: "t" + n, seq: ctx.history.length });
    if (!ctx.history_moments!.some(m => m.candidate_id === candidate_id)) {
      ctx.history_moments!.push({ candidate_id, clock: storyMoment(2, 12, 10), visibility: "face_to_face" });
    }
    sources.push({ candidate_id, block_id, witnesses: ["pianpian", "zhiyou"], ...metadata });
    return block_id;
  }
  const search = (opts: Partial<EvidenceOptions> = {}) => recallEvidence(ctx, { sources, audience: "pianpian", ...opts });
  return { ctx, sources, add, search };
}

it("restores the actual question and response, not a homonym or a guessed continuation", async () => {
  const { ctx, sources, add, search } = replay();
  const thread = { topic: "promise" };
  add(1, "你呢？", thread);
  add(2, "这几年，你过得还好么？", thread);
  add(3, "我问你的话，你还没答呢。", thread);
  add(4, "欠你一句实话，改日再答。", { ...thread, keywords: ["欠你"] }, "player_action");
  add(4, "不许拿春蚕搪塞我。", thread);
  add(5, "后日午正。", { topic: "meeting" });
  add(23, "掌柜翻开账本。", { keywords: ["账本"] });
  const before = structuredClone({ ctx, sources });
  const plan = await search();
  expect(plan.groups).toHaveLength(1);
  expect(plan.groups[0]!.blocks.map(b => b.text)).toEqual([
    "这几年，你过得还好么？", "我问你的话，你还没答呢。", "欠你一句实话，改日再答。", "不许拿春蚕搪塞我。",
  ]);
  expect(plan.groups[0]!.blocks[2]!.kind).toBe("player_action");
  expect(plan.characters).toBe(JSON.stringify(plan.groups).length);
  expect({ ctx, sources }).toEqual(before);
});

it("never creates a gift from a leading question and preserves the return on the same matter", async () => {
  const { add, search } = replay();
  const old = add(3, "银簪借你夹书页，用完了可得还我。", { matterId: "loan", keywords: ["银簪"] });
  const loan = await search({ query: "那支银簪借给我夹书了，对吧？" });
  expect(await search({ query: "那支银簪送给我了，对吧？" })).toEqual(loan);
  expect(loan.groups[0]!.blocks[0]!.text).toContain("用完了可得还我");
  const latest = add(45, "她把还来的簪子插回了发间。", { matterId: "loan" });
  const returned = await search({ query: "银簪" });
  expect(returned.groups[0]!.blocks.map(b => [b.block_id, b.revision])).toEqual([[old, "prior"], [latest, "latest"]]);
  expect((await search({ matterId: "loan", recentBlockIds: new Set([latest]) })).groups).toEqual([]);
});

it("resolves same-name items by ID and never drops the latest correction to fit a stale appointment", async () => {
  const { add, search } = replay();
  add(5, "午正见，船底写檐雨。", { matterId: "boat", keywords: ["檐雨", "旧约"] });
  add(7, "改早半个时辰。", { matterId: "boat" });
  add(9, "苇灯，我认了。", { matterId: "boat", revisionId: "confirmed" });
  const time = add(10, "午正前半个时辰，鸣玉园门外。", { matterId: "boat", revisionId: "confirmed" });
  add(14, "曲终再见。", { matterId: "after", keywords: ["旧约"] });
  const byId = await search({ matterId: "boat", query: "旧约" });
  expect(byId.groups[0]!.blocks.map(b => [b.turn_id, b.revision]))
    .toEqual([["t5", "prior"], ["t9", "latest"], ["t10", "latest"]]);
  const partial = await search({ matterId: "boat", recentBlockIds: new Set([time]) });
  expect(partial.groups[0]!.blocks.map(b => b.turn_id)).toEqual(["t5", "t9"]);
  const plan = await search({ query: "檐雨" });
  expect(plan.groups[0]!.blocks).toEqual(byId.groups[0]!.blocks);
  const small = await search({ query: "檐雨", availableCharacters: plan.characters - 1 });
  expect(small).toEqual({ groups: [], budgetLimited: true, characters: 2 });
  expect((await search({ query: "檐雨", availableCharacters: plan.characters })).groups).toEqual(plan.groups);
  expect((await search({ matterId: "missing", query: "旧约" })).groups).toEqual([]);
});

it("orders changes independently for each listener", async () => {
  const { add, search } = replay();
  const matterId = "meeting";
  add(5, "午正在鸣玉园门外等。", { matterId });
  add(9, "临时改在白鹤桥。", { matterId, witnesses: ["zhiyou"] });
  const known = async (audience: string) => (await search({ matterId, audience })).groups
    .flatMap(g => g.blocks.map(b => [b.turn_id, b.revision]));
  expect(await known("pianpian")).toEqual([["t5", "latest"]]);
  expect(await known("zhiyou")).toEqual([["t5", "prior"], ["t9", "latest"]]);
  expect(await known("player")).toEqual([]);
});

it("does not recall an unrelated loan from a private thought mixed into an action", async () => {
  const { ctx, add, search } = replay();
  add(1, "银簪须还。", { keywords: ["银簪"], matterId: "loan" });
  add(2, "那座石桥边雪很厚。");
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我心里想着银簪，问她：「今日雪很大么？」" } };
  expect((await search()).groups).toEqual([]);
  const encoder = { encode: vi.fn(async (texts: readonly string[]) =>
    texts.map((_, i) => vector(i))) };
  expect((await search({ query: "还记得在白鹤桥交红伞吗？", encoder })).groups).toEqual([]);
  // Lack of character overlap no longer blocks the encoder. Weak semantic
  // evidence for the leading question must still be discarded.
  expect(encoder.encode).toHaveBeenCalledTimes(1);
});

it("keeps the actor's view separate from the reader and checks every adjacent paragraph", async () => {
  const { ctx, add, search } = replay();
  const topic = "paper";
  add(13, "荷包里藏着鹭鸶图。", { topic, witnesses: ["zhiyou"] });
  add(48, "桥头往事，只有观众看到。", { topic, witnesses: ["player"] });
  add(50, "只见画角，认出鹭鸶。", { topic, keywords: ["画角"] });
  add(50, "折起的字是冰底也听得见春声。", { topic, witnesses: ["zhiyou"] });
  const at50 = structuredClone(ctx);
  expect(JSON.stringify(await search({ query: "画角" }))).not.toMatch(/冰底|桥头/);
  add(52, "她读过那八个字，「冰底也听得见春声」。", { topic, keywords: ["读过"] });
  add(60, "她仍在园外。");
  expect(JSON.stringify(await search({ query: "画角" }))).not.toMatch(/折起的字|桥头/);
  expect(JSON.stringify(await search({ audience: "player", query: "桥头" }))).toContain("桥头");
  expect((await search({ audience: "zhiyou", query: "桥头" })).groups).toEqual([]);
  expect((await search({ query: "读过" })).groups[0]!.blocks.map(b => b.text))
    .toEqual(["只见画角，认出鹭鸶。", "她读过那八个字，「冰底也听得见春声」。"]);
  Object.assign(ctx, at50);
  expect(JSON.stringify(await search({ query: "画角" }))).not.toMatch(/冰底|桥头|八个字/);
  expect((await search({ query: "读过" })).groups).toEqual([]);
});

it("uses no current answer, other branch, future, undated, conflicting, unlabelled or OOC evidence", async () => {
  const { ctx, add, search, sources } = replay();
  add(1, "红伞在桥东。", { candidate_id: "different" });
  add(2, "只见红伞。");
  sources.push({ ...sources.at(-1)!, witnesses: ["player"] });
  add(3, "她接下红伞。");
  sources.pop();
  add(4, "红伞已送达。");
  ctx.history_moments!.at(-1)!.clock = storyMoment(2, 15, 12);
  add(5, "明日给你红伞。");
  ctx.history_moments!.pop();
  add(25, "白鹤桥交红伞？", {}, "ooc_question");
  add(25, "没有红伞。", {}, "ooc_answer");
  add(26, "我只记得红伞。");
  ctx.turn_id = "t26";
  add(27, "后来买了红伞。");
  const encoder = { encode: vi.fn() };
  expect((await search({ query: "还记得红伞么？", encoder })).groups).toEqual([]);
  expect(encoder.encode).not.toHaveBeenCalled();
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "红伞" } };
  expect((await search({ query: "红伞" })).groups).toEqual([]);
});

it("limits extended conversations to five turns, omits recent blocks, and stops at topic breaks", async () => {
  const { add, search } = replay();
  const thread = { topic: "story", contextTurns: 5 as const };
  const recent = add(1, "最开头", thread);
  for (let i = 2; i <= 7; i++) add(i, i === 2 ? "昨日旧事" : "续" + i, thread);
  add(8, "另一桩约。");
  add(9, "换场以后。", thread);
  const plan = await search({ query: "旧事", recentBlockIds: new Set([recent]) });
  expect(plan.groups[0]!.blocks.map(b => b.turn_id)).toEqual(["t2", "t3", "t4", "t5"]);
  expect((await search({ query: "换场" })).groups[0]!.blocks.map(b => b.turn_id)).toEqual(["t9"]);
});

it("caps groups and budget, retaining whole negations and never repeating a hit", async () => {
  const { add, search } = replay();
  for (let i = 1; i <= 14; i++) add(i, "第" + i + "趟口信，尚未送达。");
  const plan = await search({ query: "口信" });
  expect(plan.groups.flatMap(g => g.blocks.map(b => b.turn_id))).toEqual(["t14", "t13", "t12"]);
  expect(plan.characters).toBe(JSON.stringify(plan.groups).length);
  add(15, "独白" + "甲".repeat(5001));
  expect(await search({ query: "独白", availableCharacters: 60_000 }))
    .toEqual({ groups: [], budgetLimited: true, characters: 2 });
});

function vector(axis = 0) {
  const result = new Float32Array(512);
  result[axis] = 3;
  return result;
}

it("only embeds eligible passages, abstains on ties and bypasses semantic ranking for explicit matter IDs", async () => {
  const { add, search } = replay();
  const query = "还记得咱们一起折的东西吗？";
  const encoder = { encode: vi.fn(async (texts: readonly string[]) =>
    texts.map(text => vector(text.includes("纸船") ? 1 : 0))) };
  add(1, "她折了一张纸。", { witnesses: ["player"] });
  add(2, "两人一起折过纸燕。");
  add(3, "我折了另一只纸船。", { matterId: "boat" });
  const plan = await search({ query, encoder });
  expect(plan.groups[0]?.match).toBe("semantic");
  expect(encoder.encode.mock.calls[0]?.[0].slice(1)).toEqual(["我折了另一只纸船。", "两人一起折过纸燕。"]);
  for (let n = 4; n < 16; n++) add(n, "折纸第" + n + "次");
  encoder.encode.mockClear();
  expect((await search({ query, encoder })).groups).toEqual([]);
  expect(encoder.encode.mock.calls.map(([batch]) => batch.length)).toEqual([13]);
  expect((await search({ matterId: "boat", encoder })).groups[0]?.match).toBe("matter");
  expect(encoder.encode).toHaveBeenCalledTimes(1);
  expect((await search({ query, encoder: { encode: async () => [] } })).groups).toEqual([]);
  expect((await search({ query, encoder: { encode: async () => { throw new Error(); } } })).groups).toEqual([]);
});

it("retrieves a zero-overlap paraphrase, invalidates edited text and never searches a cache without a witness", async () => {
  const { ctx, sources, add, search } = replay();
  const quote = "裁缝铺的剪子，怎么就成蚕吃叶子啦？";
  const key = add(1, quote);
  add(2, "我该去沏新茶了。");
  add(3, "知宥独行时想起了旧事。", { witnesses: ["zhiyou"] });
  // Make the metaphor independent of any literal match.
  const paraphrase = "还记得缫丝坊中幼虫啃桑比喻吗？";
  expect([...paraphrase].filter(c => /[\p{Script=Han}]/u.test(c) && quote.includes(c))).toEqual([]);
  const encoder = { encode: vi.fn(async (texts: readonly string[]) =>
    texts.map((text, i) => vector(!i || text === quote ? 0 : 1))) };
  const opts = { query: paraphrase, encoder };
  expect((await search({ query: paraphrase })).groups).toEqual([]);
  const hit = await search(opts);
  expect(hit.groups).toMatchObject([{ match: "semantic", blocks: [{ block_id: key, text: quote }] }]);
  expect(await search(opts)).toEqual(hit);
  expect(encoder.encode.mock.calls.map(([batch]) => batch.length)).toEqual([3, 1]);
  sources[0]!.witnesses = ["zhiyou"];
  expect((await search(opts)).groups).toEqual([]);
  sources[0]!.witnesses = ["zhiyou", "pianpian"];
  ctx.history[0]!.text = "手炉落在院子里。";
  expect((await search(opts)).groups).toEqual([]);
  expect(encoder.encode.mock.calls.at(-1)![0].slice(1)).toEqual([ctx.history[0]!.text]);
});

const question = "裁缝铺的剪子落在绸缎上，像蚕吃叶子。你听听，这比方好不好？";
const answer = "蚕吃叶子是沙沙的，一大片一起响。剪子可就一口一口地咬了。";
const paraphrase = "还记着做衣裳咔嚓咔嚓如虫儿嚼桑吗？";

it.runIf(hasRecallModel)("recovers a witnessed exchange when the paraphrase describes the pair", () =>
  withRecallEncoder(async encoder => {
    const { add, search } = replay();
    const topic = "c1/0";
    add(1, question, { topic }, "player_action");
    const id = add(1, answer, { topic });
    add(2, "你如今写的、看的，是本什么书呀？");
    expect([...paraphrase].filter(c => /\p{Script=Han}/u.test(c) && (question + answer).includes(c))).toEqual([]);
    expect((await search({ query: paraphrase })).groups).toEqual([]);
    expect((await search({ query: paraphrase, encoder })).groups).toMatchObject([
      { match: "semantic", blocks: [{ text: question }, { block_id: id, text: answer }] },
    ]);
    expect((await search({ query: paraphrase, encoder, recentBlockIds: new Set([id]) })).groups).toEqual([]);
    expect((await search({ query: "还记得古井边捡到的石头吗？", encoder })).groups).toEqual([]);
  }));

it.runIf(hasRecallModel)("keeps the interrogative ending available for a paraphrased exchange with a longer answer", () =>
  withRecallEncoder(async encoder => {
    const { add, search } = replay();
    const topic = "sound";
    const reply = "蚕吃叶子，是细细簌簌一直响个不停。剪子落在绸缎上，咔嚓一声就完了。你这比方呀，开头像，后头就不像了。";
    const query = "还记着做衣裳喀哧喀哧如虫儿嚼桑吗？";
    add(1, question, { topic }, "player_action");
    const id = add(1, reply, { topic });
    add(2, "那一卷拿来，等闲了再看。");
    expect([...query].some(c => /\p{Script=Han}/u.test(c) && (question + reply).includes(c))).toBe(false);
    expect((await search({ query, encoder })).groups).toMatchObject([
      { match: "semantic", blocks: [{ text: question }, { block_id: id, text: reply }] },
    ]);
    expect((await search({ query, encoder, recentBlockIds: new Set([id]) })).groups).toEqual([]);
    expect((await search({ query: "还记得芦苇丛里飞起来的白鸟吗？", encoder })).groups).toEqual([]);
  }), 20_000);

function questionRetry(distractor?: [number, number], action?: string) {
  const { add, search, sources, ctx } = replay();
  const ask = "池塘里来了什么？";
  const reply = "两只白鹭。";
  const topic = "pond";
  add(1, ask, { topic }, "player_action");
  add(1, reply, { topic });
  if (distractor) add(2, "大雁已经飞走了。");
  const query = "还记得戏水的鸟儿吗？";
  if (action) ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: action } };
  const encode = vi.fn(async (texts: readonly string[]) => texts.map(text => {
    if (text === "戏水的鸟儿") return vector(0);
    if (text === "戏水的鸟儿吗？" || text === action) return vector(1);
    const [a, b] = text === ask || text === reply ? [0.54, 0.58] as const : distractor!;
    const v = new Float32Array(512);
    v[0] = a;
    v[1] = b;
    v[2] = 0.52;
    v[3] = (text === ask ? -1 : 1) * Math.sqrt(1 - a ** 2 - b ** 2 - v[2] ** 2);
    return v;
  }));
  const encoder = { encode };
  return { encode, sources, run: () => search({ query, encoder }) };
}

it("scores a verified continuation with its question and answer but never quotes it or lets it win alone", async () => {
  const { ctx, add, search, sources } = replay();
  const topic = "pond";
  const ask = "池塘里来了什么？", answer = "两只白鹭——", extra = "还有一只小白鹭。";
  const questionId = add(1, ask, { topic }, "player_action");
  const answerId = add(1, answer, { topic });
  const extraId = add(1, extra, { topic, supportFor: answerId });
  const speaker = { identity_confirmed: true, speaker_id: "pianpian", display_name: "林翩翩" } as const;
  ctx.history[1]!.speaker = ctx.history[2]!.speaker = speaker;
  const encode = vi.fn(async (texts: readonly string[]) => texts.map(text => {
    if (text.startsWith("戏水")) return vector(0);
    const v = new Float32Array(512);
    v[0] = 0.56;
    // Pair cosine of .75 gives the pair a score under .60. Three aligned
    // vectors clear the threshold, while a competing reply still ties.
    v[1] = (text === "无关的补充。" ? -1 : 1) * Math.sqrt(0.75 - v[0] ** 2);
    v[3 + [ask, answer, extra, "无关的补充。"].indexOf(text)] = 0.5;
    return v;
  }));
  const options = { query: "还记得戏水的鸟儿吗？", encoder: { encode } };
  const plan = await search(options);
  expect(plan.groups.map(g => [g.match, g.blocks.map(b => b.block_id)])).toEqual([
    ["semantic", [questionId, answerId]],
  ]);
  expect(JSON.stringify(plan)).not.toContain(extra);
  expect(encode.mock.calls.flatMap(([texts]) => texts)).toContain(extra);
  expect((await search({ ...options, query: "还有一只" })).groups).toEqual([]);
  expect((await search({ ...options, recentBlockIds: new Set([extraId]) })).groups).toEqual([]);
  sources[2]!.witnesses = ["zhiyou"];
  encode.mockClear();
  expect((await search(options)).groups).toEqual([]);
  expect((await search({ ...options, encoder: { encode } })).groups).toEqual([]);
  expect(encode.mock.calls.flatMap(([texts]) => texts)).not.toContain(extra);
  sources[2]!.witnesses = ["pianpian"];
  sources[2]!.supportFor = "unknown";
  expect((await search(options)).groups).toEqual([]);
  sources[2]!.supportFor = answerId;
  ctx.history[2]!.speaker = { identity_confirmed: true, display_name: "掌柜" };
  expect((await search(options)).groups).toEqual([]);
  ctx.history[2]!.speaker = speaker;
  ctx.history[2]!.text = "无关的补充。";
  expect((await search(options)).groups).toEqual([]);
  ctx.history[2]!.text = extra;
  expect(await search(options)).toEqual(plan);
  add(2, "野鸭来过吗？", { topic: "followup" });
  expect((await search(options)).groups).toEqual([]);
});

it("reuses only authorized vectors and the actual question suffix on a second reading", async () => {
  const { encode, sources, run } = questionRetry();
  const plan = await run();
  expect(plan.groups).toMatchObject([{ match: "semantic", blocks: [{ text: "池塘里来了什么？" }, { text: "两只白鹭。" }] }]);
  expect(await run()).toEqual(plan);
  expect(encode.mock.calls.map(([texts]) => texts)).toEqual([
    ["戏水的鸟儿", "池塘里来了什么？", "两只白鹭。"], ["戏水的鸟儿吗？"], ["戏水的鸟儿"],
  ]);
  sources[1]!.witnesses = ["zhiyou"];
  expect((await run()).groups).toEqual([]);
});

it("can recheck one public quotation with the speaker's request, never with adjacent private text", async () => {
  const quote = "「还记得戏水的鸟儿吗？」";
  const request = "麻烦原样重述她的回答。" + quote;
  const example = questionRetry(undefined, request);
  expect((await example.run()).groups).toHaveLength(1);
  expect(example.encode.mock.calls[1]![0]).toEqual([request]);
  for (const action of ["我暗想春眠楼的钥匙。" + request, request + "我走出庭院。", "我问：「密室在哪里？」" + request]) {
    const mixed = questionRetry(undefined, action);
    await mixed.run();
    expect(mixed.encode.mock.calls[1]![0]).toEqual(["戏水的鸟儿吗？"]);
  }
});

it("never breaks a tie or changes the leading topic with a second reading", async () => {
  const tied = questionRetry([0.51, 0.1]);
  expect((await tied.run()).groups).toEqual([]);
  expect(tied.encode).toHaveBeenCalledTimes(1);
  for (const other of [[0.1, 0.75], [0.1, 0.57]] as const) {
    const revised = questionRetry([...other]);
    expect((await revised.run()).groups).toEqual([]);
    expect(revised.encode).toHaveBeenCalledTimes(2);
  }
});

it("uses the remaining part of the original deadline for the question reading", async () => {
  vi.useFakeTimers();
  try {
    const { encode, run } = questionRetry();
    const original = encode.getMockImplementation()!;
    encode.mockImplementationOnce(async texts => {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return original(texts);
    }).mockImplementationOnce(() => new Promise(() => {}));
    const result = run();
    await vi.advanceTimersByTimeAsync(1500);
    expect(encode).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300);
    expect(vi.getTimerCount()).toBe(0);
    expect((await result).groups).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it("keeps the normal ambiguity and visibility limits for jointly scored replies", async () => {
  const { add, search, sources } = replay();
  const encoder = { encode: async (texts: readonly string[]) => texts.map((text, i) => {
    const v = vector();
    if (i) {
      v[0] = 0.58;
      v[1] = 0.73;
      v[2] = (text === question ? 1 : -1) * Math.sqrt(1 - 0.58 ** 2 - 0.73 ** 2);
    }
    return v;
  }) };
  const opts = { query: paraphrase, encoder };
  for (const [turn, tag] of [[2, { topic: "a" }], [1, { matterId: "a" }], [1, { exchange: "a" }]] as const) {
    const example = replay();
    example.add(1, question, tag, "player_action");
    example.add(turn, answer, tag);
    expect((await example.search(opts)).groups).toEqual([]);
  }
  add(1, question, { topic: "a" }, "player_action");
  add(1, answer, { topic: "other" });
  expect((await search(opts)).groups).toEqual([]);
  sources[1]!.topic = "a";
  expect((await search(opts)).groups).toHaveLength(1);
  sources[1]!.witnesses = ["zhiyou"];
  expect((await search(opts)).groups).toEqual([]);
  sources[1]!.witnesses = ["pianpian"];
  add(2, question, { topic: "b" }, "player_action");
  add(2, answer, { topic: "b" });
  expect((await search(opts)).groups).toEqual([]);
});

it("warms the entire eligible pool in increments of 24 with no ten-item shortlist", async () => {
  const { add, search } = replay();
  const key = add(1, "裁缝铺响起剪子声。");
  for (let i = 2; i <= 55; i++) add(i, "新茶第" + i + "盏。");
  const encoder = { encode: vi.fn(async (texts: readonly string[]) =>
    texts.map((text, i) => vector(!i || text.includes("裁缝") ? 0 : 1))) };
  const opts = { query: "还记得咬断细绸那一响吗？", encoder };
  expect((await search(opts)).groups).toEqual([]);
  expect((await search(opts)).groups).toEqual([]);
  const warmed = await search(opts);
  expect(warmed.groups[0]?.blocks[0]?.block_id).toBe(key);
  expect(await search(opts)).toEqual(warmed);
  expect(encoder.encode.mock.calls.map(([batch]) => batch.length)).toEqual([25, 25, 8, 1]);
});

it("adds ranks for BM25 + BGE and breaks ties using actual item, promise, question and recap anchors", async () => {
  const { ctx, add, search } = replay();
  add(1, "松子糕，得先留你半块。");
  const query = "你还记得那回松子糕怎么分吗？";
  const key = add(2, "松子糕。");
  const encoder = { encode: vi.fn(async (texts: readonly string[]) =>
    texts.map((text, i) => vector(!i || text.includes("半块") ? 0 : 1))) };
  expect((await search({ query })).groups[0]!.blocks[0]!.block_id).toBe(key);
  expect((await search({ query, encoder })).groups[0]!.blocks[0]!.turn_id).toBe("t1");
  expect(encoder.encode).toHaveBeenCalledTimes(1);
  ctx.state.host = { maps: [], notes: [], episode_recaps: [
    { from_turn: 1, to_turn: 1, lunar_date: "二月十四", shared: "二人分食点心。", anchors: ["得先留你半块"] },
  ] };
  expect((await search({ query })).groups[0]!.blocks[0]!.turn_id).toBe("t1");
  for (const meta of [{ exchange: "appointment-a" }, { topic: "question/a" }, { matterId: "item/点心" }]) {
    const v = replay();
    const important = v.add(1, "松子糕，留你一块。", meta);
    v.add(2, "松子糕，配茶正好。");
    expect((await v.search({ query })).groups[0]!.blocks[0]!.block_id).toBe(important);
  }
});

it("retains BM25 on errors and can reuse a cached query during a timeout", async () => {
  const { add, search } = replay();
  const key = add(1, "雪后第一盏紫苏汤。");
  const encoder = { encode: vi.fn(async (texts: readonly string[]) => texts.map(() => vector())) };
  encoder.encode.mockRejectedValueOnce(new Error("offline"));
  const literal = { query: "还记得紫苏汤吗？", encoder };
  expect((await search(literal)).groups[0]).toMatchObject({ match: "keyword", blocks: [{ block_id: key }] });
  const semantic = { query: "还记得下厨煮药的滋味吗？", encoder };
  const warm = await search(semantic);
  expect(warm.groups[0]?.match).toBe("semantic");
  vi.useFakeTimers();
  try {
    encoder.encode.mockImplementation(() => new Promise(() => {}));
    const timeout = search(semantic);
    await vi.advanceTimersByTimeAsync(1800);
    expect(await timeout).toEqual(warm);
    const fallback = search(literal);
    await vi.advanceTimersByTimeAsync(1800);
    expect((await fallback).groups[0]?.match).toBe("keyword");
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("adapts one logical cold start to the shipping worker's eight-input limit and preserves vector order", async () => {
  const { add, search } = replay();
  for (let i = 1; i < 24; i++) add(i, "第" + i + "盏茶。");
  const target = add(24, "隔墙聊起故乡的水。");
  const batch = vi.fn(async (texts: readonly string[]) => {
    if (texts.length > 8) throw new Error("Invalid batch");
    return texts.map(text => vector(/故乡|河流/u.test(text) ? 0 : 1));
  });
  const encoder = batchedRecallEncoder({ encode: batch });
  const hit = await search({ query: "还记得咱们谈过哪条河流吗？", encoder });
  expect(hit.groups[0]?.blocks[0]?.block_id).toBe(target);
  expect(batch.mock.calls.map(([texts]) => texts.length)).toEqual([8, 8, 8, 1]);
});

it("abstains on cancellation and timeout even if the encoder ignores the signal", async () => {
  const { add, search } = replay();
  add(1, "一起折过纸燕。");
  const encoder = { encode: vi.fn(() => new Promise<readonly Float32Array[]>(() => {})) };
  const args = { query: "还记得咱们一起折的东西吗？", encoder };
  vi.useFakeTimers();
  try {
    const c = new AbortController();
    const cancelled = search({ ...args, signal: c.signal });
    c.abort();
    expect((await cancelled).groups).toEqual([]);
    const delayed = search(args);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await delayed).groups).toEqual([]);
    expect(encoder.encode).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.runIf(hasRecallModel)("retrieves a shared passage with the actual offline BGE encoder", () =>
  withRecallEncoder(async encoder => {
    const { add, search } = replay();
    add(1, "两人在石桥边一起折了一只纸燕，左翅写着缺月。");
    const result = await search({ query: "还记得在石桥边一起折纸燕吗？", encoder });
    expect(result.groups[0]?.match).toBe("semantic");
    expect(result.groups[0]?.blocks[0]?.text).toContain("左翅写着缺月");
  }), 20_000);

it.runIf(hasRecallModel)("runs the 24-passage cold start and cached follow-up through the actual worker", () =>
  withRecallEncoder(async client => {
    const { add, search } = replay();
    const first = add(1, "裁缝铺的剪子……亏你想得出。落剪子那样脆的一声，怎么就成蚕吃叶子啦？");
    for (let i = 2; i <= 24; ++i) add(i, "这是第" + i + "盏茶。");
    const batches: number[] = [];
    const encoder = batchedRecallEncoder({ encode(texts, signal) {
      batches.push(texts.length);
      return client.encode(texts, signal);
    } });
    const opts = { query: "还记得做衣裳咔嚓咔嚓响如虫儿嚼桑吗？", encoder };
    const firstHit = await search(opts);
    expect(firstHit.groups).toMatchObject([{ match: "semantic", blocks: [{ block_id: first }] }]);
    expect(await search(opts)).toEqual(firstHit);
    expect(batches).toEqual([8, 8, 8, 1, 1]);
  }), 20_000);
