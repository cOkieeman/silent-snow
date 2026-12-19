import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { automaticEvidence } from "../../packages/engine/src/narrative/automatic-evidence.js";
import { recallEvidence } from "../../packages/engine/src/narrative/evidence-recall.js";
import { readReviewTurn } from "../../packages/engine/src/runtime/review-history.js";
import { StoryTransaction } from "../../packages/engine/src/storage/transaction.js";
import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";

function sample() {
  const { initial_state, commands } = internalFixtures.S01;
  const state = { ...initial_state, visibility: "face_to_face" as const, identity_known: true,
    calendar: { ...calendarFor(initial_state), clock: storyMoment(2, 14, 12) },
    knowledge: { pianpian: [] as string[] }, shared_knowledge: [] as string[] };
  const ctx: StoryContext = { story_version: STORY_VERSION, campaign_id: "c", branch_id: "b",
    turn_id: "now", generation_attempt_id: "attempt", state_version: 0, session_revision: 0,
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我问起山茶花。" } },
    state, history: [], history_moments: [] };
  type Record = NonNullable<NonNullable<StoryContext["history_moments"]>[number]["records"]>[number];
  function add(text: string, fact: string, record: Record = {}, kind: "player_action" | "dialogue" = "dialogue") {
    const id = "c" + ctx.history.length;
    ctx.history.push({ kind, text, candidate_id: id, block_id: "b" + id, turn_id: "t" + id, seq: 0,
      ...(kind === "dialogue" && { speaker: { speaker_id: "pianpian", identity_confirmed: true, display_name: "林翩翩" } }) });
    state.knowledge.pianpian.push(fact);
    state.shared_knowledge.push(fact);
    ctx.history_moments!.push({ candidate_id: id, clock: storyMoment(2, 13, 10), visibility: "face_to_face",
      records: [{ memories: [{ npc: "pianpian", fact, shared: true }], ...record }] });
  }
  return { ctx, add };
}

async function search(ctx: StoryContext, query?: string) {
  const options = automaticEvidence(ctx);
  return options ? (await recallEvidence(ctx, { ...options, query: query ?? options.query })).groups.flatMap(g => g.blocks) : [];
}

// The host may leave memories empty even though an addressed speaker
// demonstrably answered. No test-only tags or manufactured memory entries.
function directExchange() {
  const { ctx } = sample();
  const sameTurn = { candidate_id: "spoken", turn_id: "past" };
  const speaker = { speaker_id: "pianpian", identity_confirmed: true, display_name: "林翩翩" } as const;
  ctx.history.push(
    { ...sameTurn, seq: 0, block_id: "ask", kind: "player_action", text: "我对翩翩说：「山茶花开在南窗下，你瞧过吗？」" },
    { ...sameTurn, seq: 1, block_id: "aside", kind: "narration", text: "你心中暗想，密室暗号是东风。" },
    { ...sameTurn, seq: 2, block_id: "answer", kind: "dialogue", text: "山茶花……", speaker },
    { ...sameTurn, seq: 3, block_id: "next", kind: "dialogue", text: "你后来去了哪里？", speaker: { ...speaker } },
  );
  ctx.history_moments!.push({ candidate_id: sameTurn.candidate_id, clock: storyMoment(2, 13, 10), visibility: "face_to_face" });
  return ctx;
}

it("retrieves just the quoted speech and its first confirmed reply when no memory was recorded", async () => {
  const ctx = directExchange();
  const before = structuredClone(ctx);
  const result = await search(ctx);
  expect(result.map(b => [b.kind, b.text, b.speaker])).toEqual([
    ["player_action", "山茶花开在南窗下，你瞧过吗？", undefined], ["dialogue", "山茶花……", "林翩翩"],
  ]);
  expect(await search(ctx, "密室暗号")).toEqual([]);
  const options = automaticEvidence(ctx)!;
  expect((await recallEvidence(ctx, { ...options, audience: "guard" })).groups).toEqual([]);
  expect(ctx).toEqual(before);
  ctx.history[0]!.text = "我问林翩翩：“昨夜南窗下的山茶花谢了吗？”";
  ctx.history[2]!.text = "山茶花还在枝头呢。";
  expect((await search(ctx)).map(b => b.text)).toEqual(["昨夜南窗下的山茶花谢了吗？", "山茶花还在枝头呢。"]);
});

it.each(["「山茶花……」", "『山茶花？』", "“山茶花开了。”", "‘山茶花。’", '"山茶花！"'])(
  "preserves a single enclosing pair of quotation marks on an attributed reply: %s", async text => {
    const ctx = directExchange();
    ctx.history[2]!.text = text;
    const result = await search(ctx);
    expect(result.map(b => b.text)).toEqual(["山茶花开在南窗下，你瞧过吗？", text]);
    expect(result[1]).toMatchObject({ speaker: "林翩翩", kind: "dialogue", block_id: "answer" });
    const fact = "两个人谈起南窗下的山茶花。";
    ctx.state.knowledge.pianpian = [fact];
    ctx.state.shared_knowledge = [fact];
    ctx.history_moments![0]!.records = [{ memories: [{ npc: "pianpian", fact, shared: true }] }];
    expect(await search(ctx)).toEqual(result);
  });

it("rejects nested, incomplete, reported, private and split quotations as direct replies", () => {
  const ctx = directExchange();
  for (const text of [
    "「山茶花……」她暗想。", "「山茶花？」又道：「还在。」", "「山茶花……”", "“山茶花……",
    "「有人答『山茶花。』」", "「山茶花藏着“暗号”。」", "「山茶花？我没听清。」", "掌柜说：「山茶花。」",
  ]) {
    ctx.history[2]!.text = text;
    expect(automaticEvidence(ctx), text).toBeUndefined();
  }
});

it("retains only the spoken pair when the host recorded neutral bookkeeping without a witness entry", async () => {
  const ctx = directExchange();
  const speech = await search(ctx);
  expect(speech.map(b => b.block_id)).toEqual(["ask", "answer"]);
  ctx.history_moments![0]!.records = [
    { facts: [], memories: [], notes: ["她笑着点了点头，喜欢窗台上那只小风车。"], relationship: "none" },
    { facts: ["街角新开了家酒楼。"] },
  ];
  expect(await search(ctx)).toEqual(speech);
  expect(await search(ctx, "小风车")).toEqual([]);
  expect(await search(ctx, "街角新开")).toEqual([]);
  ctx.history[2]!.text = "别的呢？";
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it.each([
  "翩翩并没有听清你刚才的问题。",
  "她离得太远，没听见你喊什么，走近来岔开话题。",
  "风在两人中间打着旋儿，听不清你说的话。",
  "她听错了你说的地名。",
])("never lets a matching phrase override a narrated hearing failure: %s", async text => {
  const ctx = directExchange();
  ctx.history[0]!.text = "我向林翩翩说：「蓝瓦茶楼失火，快去帮忙！」";
  ctx.history[1]!.text = text;
  ctx.history[2]!.text = "蓝瓦茶楼在前面。";
  expect(await search(ctx, "蓝瓦茶楼")).toEqual([]);
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.history[1]!.text = "她点点头，抬手指向巷口。";
  expect((await search(ctx, "蓝瓦茶楼")).map(b => b.block_id)).toEqual(["ask", "answer"]);
});

it("respects a denial immediately after the apparent reply without treating later events as part of it", () => {
  const ctx = directExchange();
  ctx.history[3]!.seq = 4;
  const follow = { ...ctx.history[1]!, seq: 3, block_id: "after", text: "她其实没听见你的问话。" };
  ctx.history.splice(3, 0, follow);
  expect(automaticEvidence(ctx)).toBeUndefined();
  follow.seq = 5;
  ctx.history.push(ctx.history.splice(3, 1)[0]!);
  expect(automaticEvidence(ctx)?.sources.map(s => s.block_id)).toEqual(["ask", "answer"]);
});

it("separates an addressed question and its reply from a new subject summarized in the same memory", async () => {
  const ctx = directExchange();
  ctx.history[3]!.text = "街角药铺还卖茉莉丸么？";
  const fact = "她听知宥问起南窗下的山茶花，随后问他街角药铺还有没有茉莉丸。";
  ctx.state.knowledge.pianpian = [fact];
  ctx.state.shared_knowledge = [fact];
  ctx.history_moments![0]!.records = [{ memories: [{ npc: "pianpian", shared: true, fact }] }];
  expect((await search(ctx, "山茶花")).map(b => b.block_id)).toEqual(["ask", "answer"]);
  expect((await search(ctx, "茉莉丸")).map(b => b.block_id)).toEqual(["next"]);
  expect(await search(ctx, "密室暗号")).toEqual([]);
  ctx.state.shared_knowledge = [];
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it("seeks a direct reply while keeping elaborations searchable on their own", async () => {
  const ctx = directExchange();
  ctx.history[2]!.text = "南窗下的山茶花还没开呢。";
  ctx.history[3]!.text = "南窗下的山茶花倒是长了两片新叶。";
  const fact = "她听知宥问起南窗下的山茶花，答说还没开，长了两片新叶。";
  ctx.state.knowledge.pianpian = [fact];
  ctx.state.shared_knowledge = [fact];
  ctx.history_moments![0]!.records = [{ memories: [{ npc: "pianpian", shared: true, fact }] }];
  const ids = (text: string) => {
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    return automaticEvidence(ctx)?.sources.filter(s => !s.supportFor).map(s => s.block_id);
  };
  const direct = "请还原她当时的回答。「窗边的花呢？」";
  expect(ids(direct)).toEqual(["ask", "answer"]);
  expect(automaticEvidence(ctx)?.sources.at(-1)).toMatchObject({ block_id: "next", supportFor: "answer" });
  expect(await search(ctx, "两片新叶")).toEqual([]);
  expect(ids("她说过两片新叶吗？")).toEqual(["ask", "answer", "next"]);
  expect((await search(ctx, "两片新叶")).map(b => b.block_id)).toEqual(["next"]);
  ctx.history[3]!.text = "你见过南窗下的山茶花吗？";
  expect(ids(direct)).toEqual(["ask", "answer", "next"]);
  ctx.history[3]!.text = "两片新叶落到了水里。";
  expect(ids(direct)).toEqual(["ask", "answer", "next"]);
});

it("requires an uninterrupted attributed continuation and multiple cues from the same remembered question", () => {
  const ctx = directExchange();
  const ask = "请还原她当时的回答。「窗边的花呢？」";
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: ask } };
  const reply = ctx.history[2]!, extra = ctx.history[3]!;
  reply.text = "山茶花还没开——";
  extra.text = "不过南窗下那两枝山茶倒也不差。";
  extra.seq = 4;
  const aside = { ...ctx.history[1]!, seq: 3, block_id: "pause", text: "她说到「没开」时顿了顿。" };
  ctx.history.splice(3, 0, aside);
  const fact = "她听到南窗下的山茶花，答说还没开，又说两枝山茶倒也不差。";
  ctx.state.knowledge.pianpian = [fact];
  ctx.state.shared_knowledge = [fact];
  const moment = ctx.history_moments![0]!;
  moment.records = [{ memories: [{ npc: "pianpian", shared: true, fact }] }];
  const support = () => automaticEvidence(ctx)?.sources.find(s => s.block_id === "next")?.supportFor;
  expect(support()).toBe("answer");
  const original = extra.text;
  for (const text of ["不过那两枝山茶倒也不差。", "山茶花倒也不差。", "不对，南窗下的山茶花开了。",
    "南窗下那两枝山茶呢？", "对了，南窗下的山茶花倒也不差。",
    "不过南窗下那两枝山茶是不是开了？", "不过南窗下那两枝山茶是没说出口的念头。"]) {
    extra.text = text;
    expect(support(), text).toBeUndefined();
  }
  extra.text = original;
  reply.text = "山茶花还没开。";
  expect(support()).toBeUndefined();
  reply.text = "山茶花还没开——";
  const pause = aside.text;
  for (const text of ["邻桌有人喊「等一等」。", "她忽然换了话题。", "她的话你却听不清。"]) {
    aside.text = text;
    expect(support(), text).toBeUndefined();
  }
  aside.text = pause;
  const unrelated = "南窗下两枝山茶倒也不差。";
  ctx.state.shared_knowledge.push(unrelated);
  ctx.state.knowledge.pianpian!.push(unrelated);
  moment.records = [{ memories: [unrelated, fact].map(f => ({ npc: "pianpian", shared: true, fact: f })) }];
  expect(support()).toBeUndefined();
  moment.records = [{ memories: [{ npc: "pianpian", shared: true, fact }] }];
  expect(support()).toBe("answer");
  extra.speaker = { identity_confirmed: true, display_name: "守卫", speaker_id: "guard" };
  expect(support()).toBeUndefined();
});

it("does not use neutral notes to bypass private or conflicting records or revive a state change", () => {
  const ctx = directExchange();
  const moment = ctx.history_moments![0]!;
  const records: NonNullable<typeof moment.records> = [
    { facts: ["她没有听清那句话。"] }, { notes: ["隔着帘子听不见。"] },
    { notes: ["【待办·花会】给邻家送山茶花。"] }, { relationship: "agreed" },
    { items_received: ["山茶花"] }, { items_given: ["山茶花"] },
    { memories: [{ npc: "pianpian", fact: "山茶花", shared: false }] },
    { memories: [{ npc: "pianpian", fact: "山茶花", shared: true }] },
    { memories: [{ npc: "guard", fact: "山茶花", shared: true }] },
  ];
  for (const record of records) {
    moment.records = [{ notes: ["日头西沉。"], relationship: "none" }, record];
    expect(automaticEvidence(ctx)).toBeUndefined();
  }
});

it.each([
  "我暗想：「山茶花开在南窗下。」", "我原想对翩翩说：「山茶花开在南窗下。」",
  "我对翩翩说：「山茶花开在南窗下。」其实没说出口。", "我向她说：「山茶花开在南窗下。」",
  "我对掌柜说：「山茶花开在南窗下。」", "我对翩翩和掌柜说：「山茶花开在南窗下。」",
  "我问翩翩：「掌柜，南窗下的山茶花呢？」", "我说：「山茶花开在南窗下。」",
  "我写给翩翩：「山茶花开在南窗下。」", "我问翩翩：「山茶花还在吗？」又问掌柜：「暗号呢？」",
  "我告诉翩翩：「山茶花是『密室暗号』。」", "我问翩翩：「咱们约定山茶花开时见面吗？」",
])("requires a single unambiguous spoken address, without attributing %s", text => {
  const ctx = directExchange();
  ctx.history[0]!.text = text;
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it("never uses an echo to override missing identity, an explicit record, or the adopted history boundary", () => {
  const cases: ((ctx: StoryContext) => void)[] = [
    c => { c.history[2]!.speaker!.identity_confirmed = false; },
    c => { c.history[2]!.speaker = { identity_confirmed: true, display_name: "掌柜" }; },
    c => { c.history[3]!.speaker = { identity_confirmed: true, display_name: "掌柜" }; },
    c => { c.history[2]!.turn_id = "another"; },
    c => { c.history[2]!.candidate_id = "unadopted"; },
    c => { c.history[2]!.kind = "ooc_answer"; },
    c => { c.history[2]!.text = "我没听清。"; },
    c => { c.history[2]!.text = "山茶花旁写着「密室暗号」。"; },
    c => { c.history[2]!.text = "山茶花是我没说出口的念头。"; },
    c => { c.history[0]!.turn_id = c.turn_id; },
    c => { c.history_moments![0]!.visibility = "behind_wall"; },
    c => { c.history_moments![0]!.clock = storyMoment(2, 15, 0); },
    c => { c.history_moments![0]!.records = [{ memories: [{ npc: "pianpian", fact: "山茶花", shared: false }] }]; },
    c => { c.history_moments![0]!.records = [{ memories: [{ npc: "pianpian", fact: "山茶花", shared: true }] }]; },
    c => { c.history_moments![0]!.records = [{ memories: [{ npc: "guard", fact: "山茶花", shared: true }] }]; },
    c => { c.state.identity_known = false; },
    c => { c.state.visibility = "offstage"; },
  ];
  for (const change of cases) {
    const ctx = directExchange();
    change(ctx);
    expect(automaticEvidence(ctx), String(change)).toBeUndefined();
  }
});

it.runIf(hasRecallModel)("finds a direct exchange semantically without indexing the private narration", () =>
  withRecallEncoder(async encoder => {
    const ctx = directExchange();
    ctx.history_moments![0]!.records = [{ memories: [], notes: ["她对窗外的景象很感兴趣。"], relationship: "none" }];
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "还记得窗边的茶花吗？" } };
    const options = automaticEvidence(ctx)!;
    expect((await recallEvidence(ctx, options)).groups).toEqual([]);
    const plan = await recallEvidence(ctx, { ...options, encoder });
    expect(plan.groups).toMatchObject([{ match: "semantic", blocks: [
      { kind: "player_action", text: "山茶花开在南窗下，你瞧过吗？" },
      { kind: "dialogue", speaker: "林翩翩", text: "山茶花……" },
    ] }]);
  }), 20_000);

it("selects verbatim speech confirmed in that listener's current and adopted records", async () => {
  const { ctx, add } = sample();
  add("心里想着密室暗号。我说：「山茶花也开了。」我把钱藏回袖子。", "他说山茶花也开了", {}, "player_action");
  add("山茶花开在暗格里。", "山茶花开在暗格里", { memories: [{ npc: "pianpian", fact: "山茶花开在暗格里", shared: false }] });
  add("山茶花明日才开。", "山茶花明日才开", { memories: [{ npc: "guard", fact: "山茶花明日才开", shared: true }] });
  add("未出示的纸上有山茶花。", "她听到了鼓声");
  const before = structuredClone(ctx);
  expect((await search(ctx)).map(p => p.text)).toEqual(["山茶花也开了。"]);
  expect(await search(ctx, "密室暗号")).toEqual([]);
  expect(ctx).toEqual(before);
  ctx.state.knowledge.pianpian!.shift();
  expect(await search(ctx)).toEqual([]);
});

it.each([
  "我避开翩翩，悄声对掌柜说：「山茶花也开了，密室暗号是东风。」回去对翩翩说：「山茶花也开了。」",
  "我对林翩翩说：“山茶花也开了。”又回头对他说：“山茶花也开了，密室暗号是东风。”",
  "「掌柜，山茶花也开了，密室暗号是东风。」我转向翩翩：「山茶花也开了。」",
  "我对她说：\"山茶花也开了，密室暗号是东风。\"随后告诉翩翩：\"山茶花也开了。\"",
])("attributes just the addressed quote when two listeners share a phrase in %s", async line => {
  const { ctx, add } = sample();
  add(line, "山茶花也开了", {}, "player_action");
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我问翩翩：「山茶花还开着吗？」" } };
  expect((await search(ctx)).map(b => b.text)).toEqual(["山茶花也开了。"]);
  expect(await search(ctx, "密室暗号")).toEqual([]);
});

it("withholds quotes with conflicting, uncertain or third-party listeners even when their words match", async () => {
  const { ctx, add } = sample();
  for (const line of [
    "我避开翩翩，悄声问掌柜：「山茶花也开了，密室暗号是东风。」",
    "掌柜对我说：「山茶花也开了，密室暗号是东风。」",
    "我对翩翩和掌柜说：「山茶花也开了，密室暗号是东风。」",
    "我转向翩翩：「掌柜，山茶花也开了，密室暗号是东风。」",
    "我问掌柜：「茶还热吗？」又对她说：「山茶花也开了，密室暗号是东风。」",
    "我对他说：「山茶花也开了，密室暗号是东风。」",
    "我看着翩翩，转头对他说：「山茶花也开了，密室暗号是东风。」",
    "「茶凉了。」我对翩翩说。「山茶花也开了，密室暗号是东风。」我对掌柜说。",
    "我回忆起翩翩说过：「山茶花也开了，密室暗号是东风。」",
  ]) add(line, "山茶花也开了", {}, "player_action");
  const fact = "山茶花也开了";
  add("我说：「山茶花也开了，密室暗号是东风。」", fact, { memories: [
    { npc: "pianpian", fact, shared: true }, { npc: "guard", fact, shared: true },
  ] }, "player_action");
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it("does not fall back to Pianpian when another person is addressed but absent", () => {
  const { ctx, add } = sample();
  add("山茶花也开了。", "山茶花也开了");
  ctx.state.knowledge["陈伯"] = ["山茶花也开了"];
  for (const text of [
    "我对掌柜说：「山茶花还开着吗？」", "「掌柜，山茶花还开着吗？」", "我问守卫，山茶花如何了？",
    "我向陈伯打听山茶花。", "我抬起头，“春杏，山茶花还开着吗？”", "我问他，山茶花如何了？",
    "我叫来掌柜：「山茶花还开着吗？」",
    "我问翩翩和掌柜，山茶花如何了？", "我问翩翩：「你还记得么？」又问他：「山茶花还开着吗？」",
  ]) {
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    expect(automaticEvidence(ctx), text).toBeUndefined();
  }
});

it("cannot use an undelivered note, other speaker, OOC, unknown identity, future or current answer", async () => {
  const { ctx, add } = sample();
  const fact = "山茶花在院里";
  add(fact, "收下一封信", { notes: ["【待办·园丁】" + fact] });
  add(fact, fact);
  ctx.history.at(-1)!.speaker!.identity_confirmed = false;
  add(fact, fact);
  ctx.history.at(-1)!.kind = "ooc_answer";
  add(fact, fact);
  ctx.history_moments!.at(-1)!.clock = storyMoment(2, 15, 0);
  add(fact, fact);
  ctx.history.at(-1)!.turn_id = ctx.turn_id;
  add(fact, fact);
  expect(await search(ctx)).toEqual([]);
  ctx.history[0]!.turn_id = "past";
  ctx.state.identity_known = false;
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it("never supplies an unshared inscription that occurs alongside a shared phrase", async () => {
  const { ctx, add } = sample();
  add("山茶花也开了。还有那句「竹外桃花三两枝」。", "她谈起山茶花也开了");
  add("掌柜说过：「山茶花也开了，密室暗号是东风。」", "她谈起山茶花也开了");
  add("我心里暗想：「山茶花也开了，改叫红豆吧。」", "山茶花也开了", {}, "player_action");
  add("山茶花也开了。", "山茶花也开了");
  expect((await search(ctx)).map(b => b.text)).toEqual(["山茶花也开了。"]);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我默念：「山茶花也开了。」" } };
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.command.payload.text = "我心想：「山茶花也开了。」我开口问：「吃饭了么？」";
  expect(await search(ctx)).toEqual([]);
});

it("does not leak a different witness's words when a supporting character is addressed", async () => {
  const { ctx, add } = sample();
  add("山茶花也开了。", "山茶花也开了");
  const guard = "城门外那株山茶花还在。";
  add(guard, guard, { memories: [{ npc: "guard", fact: guard, shared: true }] });
  ctx.state.knowledge.guard = [guard];
  ctx.history.at(-1)!.speaker = { speaker_id: "guard", display_name: "守卫", identity_confirmed: true };
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我问守卫，山茶花如何了？" } };
  const options = automaticEvidence(ctx)!;
  expect(options.audience).toBe("guard");
  expect((await search(ctx)).map(b => b.text)).toEqual([guard]);
  expect((await recallEvidence(ctx, { ...options, audience: "pianpian" })).groups).toEqual([]);
  ctx.command.payload.text = "我对翩翩说：「守卫说的山茶花还在吗？」";
  expect(automaticEvidence(ctx)?.audience).toBe("pianpian");
  expect(await search(ctx)).not.toContainEqual(expect.objectContaining({ text: guard }));
  ctx.command.payload.text = "我问翩翩，转头又问守卫，山茶花如何了？";
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.command.payload.text = "我对她说：「山茶花如何了？」";
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.command.payload.text = "我问守卫，山茶花如何了？";
  delete ctx.state.knowledge.guard;
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it("recalls an unquoted question about writing through the wall only for a known listener", async () => {
  const { ctx, add } = sample();
  const text = "你在纸上写下的是半阕词。";
  add(text, "两人谈起知宥在纸上写下的半阕词");
  ctx.state.visibility = "behind_wall";
  ctx.command = { ...ctx.command, command_type: "player_action",
    payload: { text: "我问翩翩还记得我在纸上写下的那句话吗" } };
  expect((await search(ctx)).map(b => b.text)).toEqual([text]);
  ctx.command.payload.text = "还记得我在纸上写下的那句话吗？";
  expect(automaticEvidence(ctx)?.audience).toBe("pianpian");
  ctx.state.identity_known = false;
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.state.identity_known = true;
  ctx.state.visibility = "unknown_voice";
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.state.visibility = "face_to_face";
  ctx.command.payload.text = "我心里想起在纸上写下的半阕词。";
  expect(automaticEvidence(ctx)).toBeUndefined();
  ctx.command.payload.text = "我默念：「还记得我在纸上写下的那句话吗？」";
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it.each(["掌柜", "老林头", "春杏"])("resumes a conversation with %s after a narration-only turn", async npc => {
  const { ctx, add } = sample();
  add("山茶花开在隔壁院里。", "山茶花开在隔壁院里");
  const fact = "前院的山茶花开了。";
  add(fact, fact, { memories: [{ npc, fact, shared: true }] });
  ctx.history.at(-1)!.speaker = { display_name: npc, identity_confirmed: true };
  ctx.state.knowledge[npc] = [fact];
  add("天边露了些鱼肚白。", "天边露了些鱼肚白", { memories: [] });
  const narration = ctx.history.at(-1)!;
  narration.kind = "narration";
  delete narration.speaker;
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我问" + npc + "，山茶花如何了？" } };
  expect(automaticEvidence(ctx)?.audience).toBe(npc);
  expect((await search(ctx)).map(b => b.text)).toEqual([fact]);
  delete ctx.state.knowledge[npc];
  expect(automaticEvidence(ctx)).toBeUndefined();
});

it("indexes each transfer in the same paragraph and suppresses only the untraceable item's old ownership", async () => {
  const { ctx, add } = sample();
  const first = "她将紫檀木匣寄放在你这里。";
  const second = "她又递给你一支素银扁簪。";
  add(first + second, "她将紫檀木匣寄存给知宥，又交给他素银扁簪。", { items_received: ["紫檀木匣", "素银扁簪"] });
  const narration = ctx.history.at(-1)!;
  narration.kind = "narration";
  delete narration.speaker;
  const options = automaticEvidence(ctx)!;
  expect(options.sources.map(s => s.matterId)).toEqual(["item/紫檀木匣", "item/素银扁簪"]);
  expect((await search(ctx, "你还记得那只木匣吗？")).map(b => b.text)).toEqual([first]);
  expect((await search(ctx, "那支银簪呢？")).map(b => b.text)).toEqual([second]);
  add("已经没事了。", "木匣已归还。", { items_given: ["紫檀木匣"] });
  expect(await search(ctx, "木匣")).toEqual([]);
  expect((await search(ctx, "扁簪")).map(b => b.text)).toEqual([second]);
});

it.each([
  ["你背着她将密信压到砖下，随后把铜铃交给她。", "随后把铜铃交给她。"],
  ["她还在门外，你把写着暗号秋雁的纸塞入怀中，等她回来才把铜铃递给她。", "等她回来才把铜铃递给她。"],
  ["你把铜铃交给她，暗自记下账册里的数目。", "你把铜铃交给她"],
  ["你取出铜铃，递给她。", "你取出铜铃，递给她。"],
  ["你把铜铃，轻轻放到她掌心。", "你把铜铃，轻轻放到她掌心。"],
])("limits a witnessed transfer to its verbatim action span: %s", async (text, expected) => {
  const { ctx, add } = sample();
  add(text, "知宥把铜铃交给翩翩。", { items_given: ["铜铃"] });
  const block = ctx.history[0]!;
  block.kind = "narration";
  delete block.speaker;
  const result = await search(ctx, "铜铃");
  expect(result.map(b => b.text)).toEqual([expected]);
  const [start, end] = automaticEvidence(ctx)!.sources[0]!.range!;
  expect(block.text.slice(start, end)).toBe(expected);
});

it("withholds a private or negated mention even with a matching transfer record", () => {
  const { ctx, add } = sample();
  add("", "知宥把画卷交给翩翩。", { items_given: ["画卷"] });
  const block = ctx.history[0]!;
  block.kind = "narration";
  delete block.speaker;
  for (block.text of ["你背着她取出画卷。", "你没把画卷交给她。", "你还记得画卷吗？", "你心想将画卷交给她。"]) {
    expect(automaticEvidence(ctx), block.text).toBeUndefined();
  }
});

it("allows an unambiguous placement in a later block but not an unrelated one", async () => {
  const { ctx, add } = sample();
  add("你取出桃木梳。", "知宥将桃木梳交给翩翩。", { items_given: ["桃木梳"] });
  const block = ctx.history[0]!;
  block.kind = "narration";
  delete block.speaker;
  const next = { ...block, block_id: "placement", seq: 1, text: "你把它放在她掌心里，背着她把信藏起。" };
  ctx.history.push(next);
  expect((await search(ctx, "木梳")).map(b => b.text)).toEqual([block.text, "你把它放在她掌心里"]);
  next.text = "你把银梳放在她掌心里。";
  expect((await search(ctx, "木梳")).map(b => b.text)).toEqual([block.text]);
});

it.runIf(hasRecallModel)("uses the offline BGE weights for the scissors metaphor with no shared Chinese character", () =>
  withRecallEncoder(async encoder => {
    const { ctx, add } = sample();
    const line = "裁缝铺的剪子……亏你想得出。落剪子那样脆的一声，怎么就成蚕吃叶子啦？";
    add(line, "两人谈起裁缝铺的剪子与蚕吃叶子。");
    add("你可要喝茶？", "她问他可要喝茶");
    add("我还记得那日下雪。", "她还记得那日下雪");
    const metaphor = "做衣裳咔嚓咔嚓响如虫儿嚼桑";
    expect([...metaphor].some(c => line.includes(c))).toBe(false);
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "还记得" + metaphor + "吗？" } };
    const options = automaticEvidence(ctx)!;
    expect((await recallEvidence(ctx, options)).groups).toEqual([]);
    const result = await recallEvidence(ctx, { ...options, encoder });
    expect(result.groups).toMatchObject([{ match: "semantic", blocks: [{ text: line }] }]);
  }), 20_000);

it.runIf(hasRecallModel)("uses actual local BGE only on witnessed dialogue for a paraphrase", () =>
  withRecallEncoder(async encoder => {
    const { ctx, add } = sample();
    const text = "两人在石桥边一起折了一只纸燕，左翅写着缺月。";
    add(text, text);
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "还记得咱们在桥下折纸玩的那只燕子吗？" } };
    const options = automaticEvidence(ctx)!;
    const result = await recallEvidence(ctx, { ...options, encoder });
    expect(result.groups[0]?.match).toBe("semantic");
    expect(result.groups[0]?.blocks.map(b => b.text)).toEqual([text]);
  }), 20_000);

it("keeps the first and last revision of the exact same named matter and abstains when the latest lacks a source", async () => {
  const { ctx, add } = sample();
  add("山茶花送往东门。", "山茶花送往东门", { notes: ["【待办·花篮】山茶花送往东门"] });
  add("改为明早送到书斋。", "改为明早送到书斋", { notes: ["【待办·花篮】改为明早送到书斋"] });
  expect((await search(ctx)).map(b => [b.revision, b.text])).toEqual([
    ["prior", "山茶花送往东门。"], ["latest", "改为明早送到书斋。"],
  ]);
  add("茶水已经凉了。", "茶水已经凉了", { notes: ["【已结·花篮】送花取消"] });
  expect(await search(ctx)).toEqual([]);
});

it("groups unnumbered changes only as dialogue and withholds the old plan when the follow-up is in view", async () => {
  const { ctx, add } = sample();
  const first = "午正，东桥门外，带山茶花。";
  const last = "改到午初，东桥门外，带一枝杏花。";
  add(first, "应下东桥门外午正相见，带山茶花");
  add("谁来煮茶？", "商量了煮茶的人选");
  add(last, "改约午初，东桥门外带杏花");
  const options = automaticEvidence(ctx)!;
  const result = await recallEvidence(ctx, options);
  expect(result.groups).toHaveLength(1);
  expect(result.groups[0]?.exchange).toBe(true);
  expect(result.groups[0]?.blocks.map(b => [b.text, b.revision])).toEqual([[first, undefined], [last, undefined]]);
  expect(result.characters).toBe(JSON.stringify(result.groups).length);
  for (const opts of [
    { recentBlockIds: new Set([ctx.history.at(-1)!.block_id]) },
    { availableCharacters: result.characters - 1 },
  ]) expect((await recallEvidence(ctx, { ...options, ...opts })).groups).toEqual([]);
});

// Read only the original test run. No pre-labelled passages or current answers.
class Trial extends StoryTransaction {
  override async getCampaign<T>(id: string): Promise<T | null> {
    const row = await super.getCampaign<{ story_version: string }>(id);
    if (row?.story_version !== "v25.1") throw new Error("Unexpected test release");
    return { ...row, story_version: STORY_VERSION } as T;
  }
}

const mode = process.env.SNOW_REVIEW_PAPER;
const trials = mode === "all" ? ["snow-memory-1212-a", "snow-beta-ui-1212-c", "snow-memory-1212-d"] : ["snow-memory-1212-a"];
it.runIf(mode === "1" || mode === "all").each(trials)("checks automatic original passages on %s", async trial => {
  const db = new DatabaseSync(".local-data/" + trial + "/story.sqlite", { readOnly: true });
  const deny = async (): Promise<never> => { throw new Error("Read-only trial"); };
  const tx = new Trial({ exec: deny, run: deny,
    query: async <T>(sql: string, args: unknown[] = []) => db.prepare(sql).all(...args as SQLInputValue[]) as T[] });
  try {
    const rows = db.prepare("SELECT t.campaign_id cid, t.id tid, json_extract(t.payload,'$.branch_id') bid," +
      "json_array_length(t.payload,'$.parent_history') n, json_extract(t.payload,'$.parent_history') ids " +
      "FROM xl_attempts a JOIN xl_turns t ON t.campaign_id=a.campaign_id AND t.id=json_extract(a.payload,'$.turn_id') " +
      "WHERE json_extract(a.payload,'$.status')='succeeded' AND json_extract(a.payload,'$.prompt_trace.status')='completed' " +
      "AND json_extract(a.payload,'$.prompt_trace.model_label')='glm-5.3' AND n IN (43,46,48,51,52,53,60) ORDER BY n").all();
    const query = async (number: number, line?: string) => {
      const row = rows.find(r => r.n === number)!;
      const ids: string[] = JSON.parse(String(row.ids));
      const ctx = await readReviewTurn(tx, String(row.cid), String(row.bid), String(row.tid));
      const results = await search(ctx, line);
      for (const result of results) {
        expect(ctx.history.find(b => b.block_id === result.block_id)?.text).toContain(result.text);
        expect(result.text).not.toContain("白鹤桥");
      }
      if (trial.endsWith("-a")) {
        const text = results.map(r => r.text).join(" ");
        if (line === "檐雨") {
          expect(text).toMatch(/檐雨.*苇灯.*午正前半个时辰.*苇灯/su);
          expect(results.every(r => !r.revision)).toBe(true);
        }
        if (line?.includes("银簪")) {
          expect(text).toMatch(/素银扁簪.*用完了可得还我.*搁进/su);
          if (number === 46) {
            expect(text).toMatch(/放回她摊开的掌心.*算清/su);
            expect(results.map(r => r.revision)).toEqual(["prior", "prior", "prior", "latest", "latest"]);
          }
        }
      }
      return results.map(r => ids.indexOf(r.candidate_id));
    };
    if (!trial.endsWith("-d")) expect(await query(43)).toEqual([2, 3, 4, 4]);
    const appointment = await query(43, "檐雨");
    expect(appointment).toEqual(expect.arrayContaining([5, trial.endsWith("-d") ? 7 : 9]));
    if (trial.endsWith("-a")) {
      expect(appointment).toEqual([5, 5, 9, 10]);
      expect(await query(43, "银簪是你送给我的么？")).toEqual([3, 3, 3]);
      expect(await query(43, "银簪是你借给我的么？")).toEqual([3, 3, 3]);
      expect(await query(46, "银簪")).toEqual([3, 3, 3, 45, 45]);
      expect(await query(51, "鹭鸶")).toEqual([50]);
    } else {
      expect(await query(43, "银簪是你送给我的么？")).toEqual([]);
      expect(await query(46, "银簪")).toEqual([]);
    }
    const line = trial.endsWith("-d") ? "隔窗听豆开" : "冰底也听得见春声";
    for (const n of [48, 51, 52]) expect(await query(n, line)).toEqual([]);
    expect(await query(53, line)).toContain(52);
    if (trial.endsWith("-c")) expect(await query(60, line)).toEqual([]); // offstage
    else expect(await query(60, line)).toContain(52);
    expect(await query(60, "白鹤桥")).toEqual([]);
  } finally { db.close(); }
}, 15_000);
