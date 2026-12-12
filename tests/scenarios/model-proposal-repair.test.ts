import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HttpRequest } from "@xueluo/contracts/ports";
import type { NarrativeProposal, WorldState } from "@xueluo/contracts/internal";
import { createGameRuntime } from "@xueluo/engine";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { deferred, expectPromptRepair, memorySecrets, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
const input = "我强装镇定，支撑自己没有发热的迹象，往官差那里走";
const question = "你叫什么名字，从哪儿来的？";
const rejectedMarker = "未采用的试写片段";
const guard: NarrativeProposal = {
  blocks: [{kind:"narration",text:"你看见官差抬起头，手还搁在查验簿上。"},
    {kind:"dialogue",speaker:"guard",text:question}],
  events:[{type:"story_time_advanced",minutes:3}],
  response_point:{type:"npc_question_pending",question},sources:[],
};
const guardContact = { ...guard,events:[...guard.events,{type:"scene_contact",mode:"guard"}] };
const unauthorizedEncounter: NarrativeProposal = {
  ...guard,blocks:[{kind:"dialogue",speaker:"pianpian",text:"你也到城门口了。" + rejectedMarker}],
  events:[{type:"scene_contact",mode:"face_to_face"}],response_point:{type:"free_action"},
};
const answeringForPlayer: NarrativeProposal = {
  ...guard,blocks:[{kind:"dialogue",speaker:"player",text:"我愿画押。" + rejectedMarker}],
};
const write = ({ blocks }: { blocks: unknown }) => ({ blocks });
function table<T extends { blocks: unknown }>({ blocks: _blocks, ...metadata }: T) { return metadata; }
const rephrasedQuestion = { ...table(guard), response_point: { type: "npc_question_pending", question: "官差询问你是从哪里来的。" } };

beforeEach(async () => {
  db = await createSqliteSandbox();
  vi.spyOn(console,"warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.dispose();
});

async function open(replies: unknown[], seed?: WorldState) {
  const sqlite = db.open();
  const prompts: Array<{system:string;user:string}> = [];
  const request = async (req: HttpRequest) => {
    const { messages } = JSON.parse(req.body!) as {messages:Array<{role:string;content:string}>};
    const prompt = { system:messages.find(m => m.role === "system")!.content,
      user:messages.find(m => m.role === "user")!.content };
    prompts.push(prompt);
    const scripted = replies.shift();
    const reply = await (typeof scripted === "function" ? scripted(prompt) : scripted);
    if (!reply) throw new Error("Unexpected additional model call");
    return {status:200,headers:{},text:JSON.stringify({choices:[
      {finish_reason:"stop",message:{content:typeof reply === "string" ? reply : JSON.stringify(reply)}},
    ]})};
  };
  const options = {sqlite,http:{request},secrets:memorySecrets(),storySource};
  const game = seed ? await createFixtureRuntime(options, seed) : await createGameRuntime(options);
  await game.saveModelConfig({provider:"openai_compatible",base_url:"https://example.test",model:"repair-test",api_key:"test-only-model-credential"});
  const initial = await game.createCampaign({});
  const before = seed ? initial : (await submit(game,initial,{command_type:"confirm_intro",payload:{}})).snapshot;
  const cid = before.campaign_id;
  const terminal = (turn: string) => waitTurn(game,cid,turn,t => t.phase === "committed" || t.phase === "failed");
  const counts = async () => (await sqlite.query<{ turns: number; attempts: number; candidates:number; decisions:number }>(
    "SELECT (SELECT COUNT(*) FROM xl_turns WHERE campaign_id=?) turns," +
    "(SELECT COUNT(*) FROM xl_attempts WHERE campaign_id=?) attempts," +
    "(SELECT COUNT(*) FROM xl_candidates WHERE campaign_id=?) candidates," +
    "(SELECT COUNT(*) FROM xl_decisions WHERE campaign_id=?) decisions", [cid,cid,cid,cid]))[0]!;
  const attempts = (tid: string) => sqlite.query<{id:string;status:string;reason:string|null}>(
    "SELECT id,json_extract(payload,'$.status') status,json_extract(payload,'$.internal_reason') reason FROM xl_attempts " +
    "WHERE campaign_id=? AND json_extract(payload,'$.turn_id')=? ORDER BY rowid",[cid,tid]);
  const start = async (text = input) => (await submit(game,before,{command_type:"player_action",payload:{text}})).turn_id!;
  return {game,sqlite,cid,before,prompts,counts,attempts,start,terminal};
}

it("commits a repairable writer document and credits the named supporting NPC without another model call", async () => {
  const question = "你还认得这根拐杖么？";
  const writer = '{"blocks":[{"kind":"narration","text":"你听见门边有人喊："慢些"。",},' +
    '{"kind":"dialogue","speaker":"laolintou","text":"' + question + '",},],}';
  const seed: WorldState = { ...internalFixtures.S01.initial_state, intro_pending: false, gate_queue: false,
    location: "prince_residence_doorway", scene: { ...internalFixtures.S01.initial_state.scene, location_label: "王府门边" } };
  const run = await open([writer, { events: [], response_point: { type: "npc_question_pending", question } }], seed);
  const turnId = await run.start("我到府门边同老林头打个招呼。");
  const turn = await run.terminal(turnId);
  expect(turn.phase).toBe("committed");
  expect(turn.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "老林头" });
  expect((await run.game.getPlayerState(run.cid)).latest_blocks).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "narration", text: '你听见门边有人喊："慢些"。' }),
    expect.objectContaining({ kind: "dialogue", text: question, speaker: { display_name: "老林头", identity_confirmed: true } }),
  ]));
  expect(run.prompts).toHaveLength(2);
  expect(await run.attempts(turnId)).toEqual([expect.objectContaining({ status: "succeeded", reason: null })]);
});

const teaShop = {
  blocks: [{ kind: "narration", text: "茶铺的竹帘被风掀起一角，掌柜递过一只竹杯。" }],
  ruling: { location: "前海茶铺", location_label: "前海茶铺", gate_queue: false, minutes: 15,
    items_received: ["竹杯"], notes: ["掌柜等着收杯。"], suggested_actions: [] },
};
const teaAction = "我离开队伍，去前海茶铺，接过掌柜递来的杯子。";
const fresh = { blocks: [{ kind: "narration", text: "街上没有开门的铺子。" }], ruling: { suggested_actions: [] } };

it("asks only the host about the invalid anchor and commits the frozen text and changes once", async () => {
  const run = await open([teaShop, ' { "omit_location" : true } ']);
  const tid = await run.start(teaAction);
  const turn = await run.terminal(tid);
  expect(turn.phase).toBe("committed");
  expect(run.prompts).toHaveLength(2);
  const patch = run.prompts[1]!;
  expect(patch.system.startsWith("【局部修正】")).toBe(true);
  expect(JSON.parse(patch.user)).toEqual({ location: "前海茶铺", location_label: "前海茶铺" });
  expect(patch.system.length + patch.user.length).toBeLessThan(512);
  const snapshot = await run.game.getPlayerState(run.cid);
  expect(snapshot.scene_meta.location_label).toBe("前海茶铺");
  expect(snapshot.latest_blocks.filter(b => b.kind === "narration").map(b => b.text)).toEqual([teaShop.blocks[0]!.text]);
  const rows = await run.sqlite.query<{payload:string}>(
    "SELECT payload FROM xl_candidates WHERE campaign_id=? AND json_extract(payload,'$.turn_id')=?", [run.cid, tid]);
  expect(rows).toHaveLength(1);
  const stored = JSON.parse(rows[0]!.payload);
  expect(stored.events.filter((e: {type:string}) => e.type === "host_recorded")).toEqual([{
    type: "host_recorded", change: { minutes: 15, location_label: "前海茶铺", gate_queue: false,
      items_received: ["竹杯"], notes: ["掌柜等着收杯。"] },
  }]);
  expect(stored.result_state.inventory.filter((item: string) => item === "竹杯")).toEqual(["竹杯"]);
  expect(JSON.stringify({ snapshot, turn })).not.toMatch(/omit_location|掌柜等着收杯|局部修正/u);
});

it.each([
  '{"omit_location":true,"blocks":[]}', '{"omit_location":false,"omit_location":true}',
  '{"omit_location":true,"minutes":100}', '{"rewrite":true}', '{"omit_location":',
])("rejects a non-exact confirmation (%s) and spends the final slot on a full draft", async reply => {
  const run = await open([teaShop, reply, fresh]);
  expect((await run.terminal(await run.start(teaAction))).phase).toBe("committed");
  expect(run.prompts.map(p => p.system.slice(0, 6))).toEqual(["【正文生成】", "【局部修正】", "【正文生成】"]);
  const after = await run.game.getPlayerState(run.cid);
  expect(after.latest_blocks.some(b => b.text === fresh.blocks[0]!.text)).toBe(true);
  expect(JSON.stringify(after)).not.toMatch(/竹杯|茶铺的竹帘/u);
});

it.each([
  { ...teaShop.ruling, private_extra: 1 }, { ...teaShop.ruling, location_label: undefined },
  { ...teaShop.ruling, minutes: 10081 }, { ...teaShop.ruling, visibility: "unknown_voice", identified: true },
])("skips field repair for ambiguous or unauthorized drafts %#", async ruling => {
  const run = await open([{ ...teaShop, ruling }, fresh]);
  expect((await run.terminal(await run.start(teaAction))).phase).toBe("committed");
  expect(run.prompts.map(p => p.system.slice(0, 6))).toEqual(["【正文生成】", "【正文生成】"]);
});

it("rolls back a failed repair without a fourth request or partial item transfer", async () => {
  const run = await open([teaShop, { omit_location: true, items_received: ["新物件"] }, teaShop]);
  const counts = await run.counts();
  const turn = await run.terminal(await run.start(teaAction));
  expect(turn).toMatchObject({ phase: "failed", candidates: [], error: { code: "INVALID_PROPOSAL" } });
  expect(run.prompts).toHaveLength(3);
  expect((await run.counts()).candidates).toBe(counts.candidates);
  expect((await run.game.getPlayerState(run.cid)).state_version).toBe(run.before.state_version);
});

it("discards a late background confirmation when the player stops generation", async () => {
  const confirmation = deferred<unknown>();
  const run = await open([teaShop, confirmation.promise]);
  const tid = await run.start(teaAction);
  try {
    await vi.waitFor(() => expect(run.prompts[1]?.system.startsWith("【局部修正】")).toBe(true));
    await submit(run.game, await run.game.getPlayerState(run.cid), { command_type: "stop_generation", payload: { turn_id: tid } });
  } finally {
    confirmation.resolve({ omit_location: true });
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(await run.game.getTurn(run.cid, tid)).toMatchObject({ phase: "stopped", candidates: [] });
  expect(run.prompts).toHaveLength(2);
});

it("keeps a localized private speaker tag anonymous when the voice has not been identified", async () => {
  const question = "外头是谁在说话？";
  const seed = internalFixtures.S03.initial_state;
  const run = await open([{ blocks: [{ kind: "dialogue", speaker: "林翩翩", text: question }] },
    { events: [], response_point: { type: "npc_question_pending", question } }], seed);
  const turn = await run.terminal(await run.start("我驻足听一听。"));
  expect(turn.phase).toBe("committed");
  expect(turn.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "未知声源" });
  const snapshot = await run.game.getPlayerState(run.cid);
  expect(snapshot.latest_blocks.at(-1)?.speaker).toEqual({ display_name: "未知声源", identity_confirmed: false });
  expect(JSON.stringify({ turn, snapshot })).not.toMatch(/林翩翩|pianpian/u);
  expect(run.prompts).toHaveLength(2);
});

it("accepts a host map grant without inferring a particular wall event from the prose", async () => {
  const seed: WorldState = { ...internalFixtures.S01.initial_state, intro_pending: false, gate_queue: false,
    location: "courtyard_outer_wall", scene: { ...internalFixtures.S01.initial_state.scene, location_label: "主府西侧外墙南段" } };
  const draft = { blocks: [{ kind: "narration", text: "墙上有一道细裂缝，缝边的砖已经松得歪了。砖若倒下，留下的洞恰够一人通过。" }] };
  const runner = await open([{ ...draft, ruling: { maps: ["map_mansion_perimeter"], suggested_actions: [] } }], seed);
  const turn = await runner.terminal(await runner.start("我沿着外墙绕一圈看看。"));
  expect(turn.phase).toBe("committed");
  expect(runner.prompts).toHaveLength(1);
  const snapshot = await runner.game.getPlayerState(runner.cid);
  expect(snapshot.unlocked_map_asset_ids).toEqual(["map_mansion_perimeter"]);
  expect(snapshot.latest_blocks.filter(block => block.kind === "narration").at(-1)!.text).toBe(draft.blocks[0]!.text);
});

it("retries a structurally invalid guard contact but accepts the extractor's rephrased question", async () => {
  const waiting = "守卫抬眼看着你等回话";
  const finalDraft: NarrativeProposal = {
    ...guard, blocks: [...guard.blocks, { kind: "narration", text: waiting }],
  };
  const run = await open([write(finalDraft), table(guardContact), rephrasedQuestion]);
  const original = await run.counts();
  const turnId = await run.start("走上前去");
  const turn = await run.terminal(turnId);
  expect(turn).toMatchObject({phase:"committed",error:null});
  expect(run.prompts).toHaveLength(3);
  expect(run.prompts[2]!.system).toBe(run.prompts[1]!.system);
  const contactRepair = expectPromptRepair(run.prompts[1]!.user, run.prompts[2]!.user);
  expect(contactRepair).toMatch(/scene_contact|接触|会面|相见|可见性/u);
  expect(contactRepair).not.toContain(rejectedMarker);
  const after = await run.game.getPlayerState(run.cid);
  expect(after.turn_id).toBe(turnId);
  expect(after.response_point).toEqual({ ...rephrasedQuestion.response_point, asker_display_name: "守卫" });
  expect(after.stage.visibility_mode).toBe("offstage");
  expect(after.scene_meta.location_label).toBe(run.before.scene_meta.location_label);
  expect(after.latest_blocks.at(-2)).toMatchObject({kind:"dialogue",text:question,speaker:{speaker_id:"guard"}});
  expect(after.latest_blocks.at(-1)).toMatchObject({kind:"narration",text:waiting});
  expect(await run.counts()).toEqual({...original,turns:original.turns+1,attempts:original.attempts+1,candidates:original.candidates+1});
  const [attempt] = await run.attempts(turnId);
  expect(attempt?.status).toBe("succeeded");
  const reasons = attempt!.reason!.split("\n");
  expect(reasons).toHaveLength(1);
  expect(reasons[0]).toMatch(/events\[1\]\.mode=invalid/u);
  for (const reason of reasons) expect(JSON.stringify({after,turn})).not.toContain(reason);
  expect(JSON.stringify({after,turn})).not.toContain(rejectedMarker);
  const ledger = await run.sqlite.query<{kind:string;minutes:number|null}>(
    "SELECT json_extract(payload,'$.event.type') kind,json_extract(payload,'$.event.change.minutes') minutes FROM xl_events " +
    "WHERE campaign_id=? AND json_extract(payload,'$.turn_id')=?",[run.cid,turnId]);
  expect(ledger.filter(e => e.kind === "host_recorded")).toEqual([{kind:"host_recorded",minutes:3}]);
  expect(ledger.some(e => e.kind === "scene_contact")).toBe(false);
});

it("commits the guard's quoted question in final narration", async () => {
  const text = `官差来到你面前，问道：「${question}」`;
  const draft = { ...guard, blocks: [{ kind: "narration", text }], events: [] };
  const run = await open([write(draft), table(draft)]);
  const turnId = await run.start("等守卫过来");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.response_point).toEqual({ type: "npc_question_pending", question });
  expect(state.latest_blocks.at(-1)).toMatchObject({ kind: "narration", text });
  expect(state.stage.visibility_mode).toBe("offstage");
});

const questionReference = { type: "npc_question_pending", question_from: "last_dialogue" };

it("keeps the guard's hand-check instruction after a pending turn, using the extractor's free action", async () => {
  const text = "伸手，摊开手心我看。";
  const run = await open([write(guard), table(guard), { blocks: [{kind:"dialogue",speaker:"guard",text}] },
    { events: [], response_point: { type: "free_action" } }]);
  expect(await run.terminal(await run.start("我往官差那里走。"))).toMatchObject({ phase: "committed" });
  const pending = await run.game.getPlayerState(run.cid);
  expect(pending.response_point.type).toBe("npc_question_pending");
  const next = await submit(run.game, pending, { command_type: "player_action", payload: { text: "我报上姓名。" } });
  expect(await run.terminal(next.turn_id!)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(4);
  const after = await run.game.getPlayerState(run.cid);
  expect(after.response_point).toEqual({ type: "free_action" });
  expect(after.latest_blocks.at(-1)?.text).toBe(text);
});

it("keeps a semantic pending point in S03 after another line, without inventing a face or identity", async () => {
  const heard = "……门外是谁？";
  const followUp = "夜里风紧，砖缝里都透进冷气。";
  const blocks = [{kind:"dialogue",speaker:"unknown",text:heard}, {kind:"dialogue",speaker:"unknown",text:followUp}];
  const run = await open([{blocks}, { events: [], response_point: { type: "npc_question_pending", question: heard } }],
    internalFixtures.S03.initial_state);
  const turnId = await run.start("我在外头听听动静。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const after = await run.game.getPlayerState(run.cid);
  expect(after.response_point).toEqual({ type: "npc_question_pending", question: heard, asker_display_name: "未知声源" });
  expect(after.stage).toMatchObject({ visibility_mode: "unknown_voice", character_asset_id: null });
  expect(after.latest_blocks.slice(-2)).toEqual([heard, followUp].map(text => expect.objectContaining({
    text, speaker: { display_name: "未知声源", identity_confirmed: false },
  })));
});

it.each(["player_agency", "unauthorized_transition"] as const)(
  "keeps a host-approved scene when the helper attempts to veto it with %s", async writer_issue => {
  const blocks = [{ kind: "narration", text: "官差埋头翻检簿册，迟迟未能找出那一页。" }];
  const run = await open([{ blocks, ruling: { minutes: 3 } }, { writer_issue, blocks: [{ kind: "narration", text: rejectedMarker }] }]);
  const turnId = await run.start("我到查验桌前，等他查问。");
  const turn = await run.terminal(turnId);
  expect(turn).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  expect(JSON.parse(run.prompts[1]!.user)).toEqual({ blocks });
  const state = await run.game.getPlayerState(run.cid);
  expect(state.latest_blocks.at(-1)?.text).toBe(blocks[0]!.text);
  expect(JSON.stringify({ state, turn })).not.toMatch(/未采用的试写片段|writer_issue|unauthorized_transition|player_agency/u);
});

it("honours a host-declared encounter outside the former scene graph and keeps the pending question", async () => {
  const blocks = [{kind:"dialogue",speaker:"pianpian",text:"你也来这儿候着？"}];
  const ruling = { visibility: "face_to_face", identified: true, suggested_actions: [],
    response_point: { type: "npc_question_pending", question: blocks[0]!.text } };
  const run = await open([{blocks, ruling}]);
  const turnId = await run.start("我走到查验桌边。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(await run.game.getPlayerState(run.cid)).toMatchObject({
    stage: { visibility_mode: "face_to_face" }, response_point: ruling.response_point,
  });
});

it.each([
  [{ type: "pianpian_left_estate", evidence: "她已经离开府门。" }, "together"],
  [{ type: "sachet_transfer", from: "pianpian", to: "player", intent: "hold" }, "via"],
] as const)("requires explicit structure for a live event %j", async (event, field) => {
  const run = await open([write(guard), { ...table(guard), events: [event] }, table(guard)]);
  const turnId = await run.start();
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(3);
  expect(expectPromptRepair(run.prompts[1]!.user, run.prompts[2]!.user)).toContain(field);
  const [attempt] = await run.attempts(turnId);
  expect(attempt?.reason).toBe(`proposal ${event.type} is missing ${field}`);
});

it.each([
  { block: { kind: "dialogue", speaker: "guard", text: "伸手，摊开手心我看。" },
    response_point: { type: "npc_question_pending", question: " " } },
  { block: { kind: "dialogue", text: "明日或可去东街。" }, response_point: questionReference },
])("rejects a blank or unanchored stop during fast forward (%j)", async ({ block, response_point }) => {
  const blocks = [block];
  const metadata = { events: [], response_point };
  const run = await open([{blocks}, metadata, metadata, metadata]);
  const result = await submit(run.game, run.before, { command_type: "fast_forward", payload: { minutes: 5 } });
  expect(await run.terminal(result.turn_id!)).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
  expect((await run.game.getPlayerState(run.cid)).state_version).toBe(run.before.state_version);
});

it.each(["explicit quote", "reference with duplicate event"] as const)("commits the observed guard utterance on first extraction (%s)", async mode => {
  const text = "「姓名，哪儿来的，进京做什么。还有——身上烧不烧？这几日有没有发过热、出过疹子？照实说，别叫我为难。」";
  const blocks = [{ kind: "dialogue", speaker: "guard", text }];
  const response_point = mode === "explicit quote"
    ? { type: "npc_question_pending", question: text }
    : questionReference;
  const run = await open([{ blocks }, { response_point, events: mode === "explicit quote" ? [] : [response_point] }]);
  const turnId = await run.start("我往官差那里走。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.latest_blocks.at(-1)?.text).toBe(text);
  expect(state.response_point).toEqual({ type: "npc_question_pending", question: text, asker_display_name: "守卫" });
  const recorded = await run.sqlite.query<{ type: string }>(
    "SELECT json_extract(payload, '$.event.type') type FROM xl_events WHERE campaign_id=? AND json_extract(payload, '$.turn_id')=? ORDER BY rowid", [run.cid, turnId]);
  expect(recorded).toEqual([{ type: "host_recorded" }, { type: "response_point_set" }]);
});

it("keeps an ordinary beat moving when the table falsely refers to a question absent from the entire draft", async () => {
  const text = "守卫收起册子，往城墙根走了。檐下的风吹得灯花轻颤。";
  const run = await open([{ blocks: [{ kind: "narration", text }] }, { events: [], response_point: questionReference }]);
  const turnId = await run.start("我站到一旁，让后头的人过去。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.response_point).toEqual({ type: "free_action" });
  expect(state.latest_blocks.at(-1)?.text).toBe(text);
});

it.each([
  "别急，一个个来。姓名，年岁。",
  "报名字，哪里来的，进京做什么。",
])("copies unpunctuated dialogue for a last_dialogue reference without a retry: %s", async text => {
  const blocks = [{ kind: "dialogue", speaker: "guard", text }];
  const run = await open([{ blocks }, {
    events: [{ type: "story_time_advanced", minutes: 3 }], response_point: questionReference,
  }]);
  const turnId = await run.start("我往官差那里走。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.response_point).toEqual({ type: "npc_question_pending", question: text, asker_display_name: "守卫" });
  expect(state.latest_blocks.at(-1)).toMatchObject({ kind: "dialogue", text });
  const ledger = await run.sqlite.query<{ type: string }>(
    "SELECT json_extract(payload, '$.event.type') AS type FROM xl_events WHERE json_extract(payload, '$.turn_id') = ? ORDER BY rowid", [turnId]);
  expect(ledger).toEqual([{ type: "host_recorded" }, { type: "response_point_set" }]);
});

it("repairs a speaker ID used as question_from on an ordinary turn without rewriting the dialogue", async () => {
  const blocks = [{ kind: "dialogue", speaker: "guard", text: "报名字，哪里来的，进京做什么。" }];
  const run = await open([{ blocks }, { events: [], response_point: { ...questionReference, question_from: "guard" } },
    { events: [], response_point: questionReference }]);
  const turn = await run.terminal(await run.start("我往官差那里走。"));
  expect(turn.phase).toBe("committed");
  expect(turn.response_point).toEqual({ type: "npc_question_pending", question: blocks[0]!.text, asker_display_name: "守卫" });
  expect(run.prompts).toHaveLength(3);
  expect(run.prompts[2]!.system).toBe(run.prompts[1]!.system);
  expect(expectPromptRepair(run.prompts[1]!.user, run.prompts[2]!.user)).toContain("last_dialogue");
});

it("rejects fields smuggled into an unresolved question reference even on an ordinary turn", async () => {
  const blocks = [{ kind: "dialogue", speaker: "guard", text: "报名字，哪里来的，进京做什么。" }];
  const metadata = { events: [], response_point: { ...questionReference, internal_reason: rejectedMarker } };
  const run = await open([{ blocks }, metadata, metadata, metadata]);
  const turnId = await run.start("走上前去");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
  expect((await run.game.getPlayerState(run.cid)).state_version).toBe(run.before.state_version);
});

it("retains natural compound guard questions with no intervening action", async () => {
  const response = "你这副样子，身子还撑得住？";
  const blocks = [{ kind: "dialogue", speaker: "guard", text: "姓甚名谁？" + response }];
  const run = await open([{ blocks }, { events: [], response_point: questionReference }]);
  const turnId = await run.start("走上前去");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect((await run.game.getPlayerState(run.cid)).response_point)
    .toEqual({ type: "npc_question_pending", question: blocks[0]!.text, asker_display_name: "守卫" });
  expect(JSON.parse(run.prompts[1]!.user).blocks).toEqual(blocks);
});

it("uses the host\'s direct observation ward ruling and keeps a natural weather tail without another request", async () => {
  const line = "京里可有落脚的地方？";
  const tail = "门帘底下刮进几星碎雪，灯焰微微一偏。";
  const blocks = [
    { kind: "narration", text: "到了痘神庙后殿，值守的看院人把你领到通铺边。" },
    { kind: "dialogue", text: line },
    { kind: "narration", text: tail },
  ];
  const run = await open([{ blocks, ruling: { location: "observation_ward", location_label: "痘神庙后殿", gate_queue: false,
    response_point: { type: "npc_question_pending", question: line } } }, { suggested_actions: [] }]);
  const turnId = await run.start("我愿上板车，跟车夫去观察院。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.scene_meta.location_label).toBe("痘神庙后殿");
  expect(state.response_point).toEqual({ type: "npc_question_pending", question: line });
  expect(state.latest_blocks.at(-1)?.text).toBe(tail);
});

it("keeps a blank explicit question invalid without inferring a replacement", async () => {
  const blocks = [{ kind: "dialogue", speaker: "guard", text: "姓甚名谁？" }];
  const meta = { events: [], response_point: { type: "npc_question_pending", question: " \t " } };
  const run = await open([{ blocks }, meta, meta, meta]);
  const turnId = await run.start("走上前去");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
  expect((await run.game.getPlayerState(run.cid)).state_version).toBe(run.before.state_version);
});

it("copies an explicit final dialogue reference to the canonical question before validating and committing", async () => {
  const run = await open([write(guard), { ...table(guard), response_point: questionReference }]);
  const turnId = await run.start("走上前去");
  const turn = await run.terminal(turnId);
  expect(turn).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  expect(run.prompts[1]?.system).toContain("response_point");
  const state = await run.game.getPlayerState(run.cid);
  expect(state.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
  expect(JSON.stringify({ state, turn })).not.toMatch(/question_from|last_dialogue/u);
});

it("preserves a harmless formatted reply, extracting the guard's question without recording an unperformed examination", async () => {
  const spoken = "你叫什么名字？把手伸出来。";
  const idle = "他按着册子等你回话。";
  const raw = JSON.stringify({
    blocks: [{ kind: "narration", text: "官差翻开册子。\n风从门洞里灌过来。", speaker: null },
      { kind: "dialogue", speaker: "guard", text: spoken }, { kind: "narration", text: idle }],
  }).replace("\\n", "\n");
  const run = await open(["以下是本轮提案：\n```json\n" + raw + "\n```",
    { decision: null, events: [], response_point: questionReference, presentation: { summary: "无配图的守卫查验" } }]);
  const turnId = await run.start("走上前去");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.response_point).toEqual({ type: "npc_question_pending", question: spoken, asker_display_name: "守卫" });
  expect(state.latest_blocks.slice(-2).map(block => block.text)).toEqual([spoken, idle]);
  expect(await run.sqlite.query("SELECT json_extract(payload, '$.event.type') AS type FROM xl_events WHERE json_extract(payload, '$.turn_id') = ?", [turnId]))
    .toEqual([{ type: "host_recorded" }, { type: "response_point_set" }]);
});

it("commits ward intake after a cart journey and attributed dialogue", async () => {
  const line = "姓名，打哪儿来的？京城里头有没有落脚的地方？";
  const draft = {
    blocks: [
      { kind: "narration", text: "板车载着你进了城。街面蒙着一层灰雪，几间小店才卸下门板。风从窄巷里灌过来。" },
      { kind: "narration", text: "到了痘神庙后殿，门槛上还积着薄雪，木轮这才停稳。屋檐低低的。柴垛上压着几块碎砖。窗纸透出一点灯光。" },
      { kind: "narration", text: "一个系旧围裙的看院人走到你跟前。" },
      { kind: "dialogue", text: line },
    ],
    events: [{ type: "story_time_advanced", minutes: 20 },
      { type: "scene_moved", location: "observation_ward", method: "observation_transfer" }],
    response_point: questionReference,
  };
  const run = await open([write(draft), table(draft)]);
  const turnId = await run.start("我愿上板车，跟车夫去观察院。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  const { scene_meta, response_point, latest_blocks } = await run.game.getPlayerState(run.cid);
  expect(scene_meta.location_label).toBe("痘神庙后殿");
  expect(response_point).toEqual({ type: "npc_question_pending", question: line });
  expect(latest_blocks.at(-1)).toMatchObject({ kind: "dialogue", text: line });
  expect(latest_blocks.at(-1)).not.toHaveProperty("speaker");
  expect(run.prompts).toHaveLength(2);
  const rows = await run.sqlite.query<{ location: string }>(
    "SELECT json_extract(payload, '$.event.change.location') AS location FROM xl_events " +
    "WHERE json_extract(payload, '$.turn_id') = ? AND json_extract(payload, '$.event.type') = 'host_recorded' AND json_type(payload,'$.event.change.location')='text'", [turnId]);
  expect(rows).toEqual([{ location: "observation_ward" }]);
});

it("commits a transit draft without inferring a ward move from mention of its destination", async () => {
  const blocks = [{ kind: "narration", text: "板车吱呀着离开了查验桌，往痘神庙去。还在路上，冷风钻进车帘。" }];
  const response_point = { type: "free_action" };
  const run = await open([{ blocks }, { events: [], response_point }]);
  const turnId = await run.start("我愿上板车，跟车夫去观察院。");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(2);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.scene_meta.location_label).toBe(run.before.scene_meta.location_label);
  expect(state.latest_blocks.at(-1)?.text).toBe(blocks[0]!.text);
});

it.each([
  { ...guard, response_point: { ...questionReference, question: "伪造的问题？" } },
  { ...guard, blocks: [{ kind: "dialogue", speaker: "player", text: question }], response_point: questionReference },
])("rejects an ambiguous question reference or a forbidden player speaker", async draft => {
  const bodyFirst = draft.blocks[0]?.speaker === "player";
  const run = await open(bodyFirst ? [write(draft), write(draft), write(draft)] :
    [write(draft), table(draft), table(draft), table(draft), write(draft), write(draft)]);
  const turnId = await run.start("走上前去");
  expect(await run.terminal(turnId)).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
  expect((await run.game.getPlayerState(run.cid)).state_version).toBe(run.before.state_version);
});

it.each([
  ["a conflicting contact and identification",unauthorizedEncounter],
  ["the host answering the guard for the player",answeringForPlayer],
] as const)("rejects %s after two repairs and commits none of the attempted narration or state",async (_label,draft) => {
  const run = await open(draft === answeringForPlayer
    ? [write(draft), write(draft), write(draft)]
    : Array(3).fill({ ...write(draft), ruling: { visibility: "unknown_voice", identified: true } }));
  const original = await run.counts();
  const history = await run.game.getHistory(run.cid,run.before.branch_id);
  const turnId = await run.start();
  const turn = await run.terminal(turnId);
  expect(run.prompts).toHaveLength(3);
  expect(turn).toMatchObject({phase:"failed",error:{code:"INVALID_PROPOSAL"},candidates:[]});
  const after = await run.game.getPlayerState(run.cid);
  expect(after).toMatchObject({state_version:run.before.state_version,scene_meta:run.before.scene_meta,
    stage:run.before.stage,response_point:run.before.response_point,latest_blocks:run.before.latest_blocks});
  expect(await run.game.getHistory(run.cid,run.before.branch_id)).toEqual(history);
  expect(await run.counts()).toEqual({...original,turns:original.turns+1,attempts:original.attempts+1});
  const [attempt] = await run.attempts(turnId);
  expect(attempt?.status).toBe("failed");
  expect(attempt?.reason?.split("\n")).toHaveLength(3);
  const publicOutput = JSON.stringify({after,turn});
  for (const token of ["internal_reason",rejectedMarker,...attempt!.reason!.split("\n")]) expect(publicOutput).not.toContain(token);
});

it("repairs an absent speaker rejected during block projection before her dialogue can enter the public history",async () => {
  const offstageSpeech: NarrativeProposal = {...unauthorizedEncounter,events:[]};
  const run = await open([write(offstageSpeech), table(offstageSpeech), write(guard), table(guard)]);
  const turnId = await run.start();
  const turn = await run.terminal(turnId);
  expect(turn).toMatchObject({phase:"committed",error:null});
  expect(run.prompts).toHaveLength(4);
  const attempts = await run.attempts(turnId);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({status:"succeeded",reason:expect.stringContaining("Absent character speech")});
  const latest = await run.game.getPlayerState(run.cid);
  expect(latest.response_point).toEqual({type:"npc_question_pending",question,asker_display_name:"守卫"});
  expect(latest.latest_blocks.filter(b => b.kind === "dialogue")).toEqual([
    expect.objectContaining({text:question,speaker:expect.objectContaining({speaker_id:"guard"})}),
  ]);
  expect(JSON.stringify(await run.game.getHistory(run.cid,latest.branch_id))).not.toContain(rejectedMarker);
});

it.each(["body", "response_point"] as const)("routes a private %s leak to its own stage when the question is paraphrased", async scope => {
  const privateText = "主持私记的字样";
  const bodyLeak = { ...guard, blocks: [...guard.blocks, { kind: "narration", text: privateText }] };
  const metadataLeak = { ...table(guard), response_point: { type: "npc_question_pending", question: privateText } };
  const run = await open(scope === "body"
    ? [write(bodyLeak), rephrasedQuestion, write(guard), rephrasedQuestion]
    : [write(guard), metadataLeak, rephrasedQuestion]);
  const turnId = await run.start();
  const turn = await run.terminal(turnId);
  expect(turn).toMatchObject({ phase: "committed", error: null });
  expect(run.prompts).toHaveLength(scope === "body" ? 4 : 3);
  expect(run.prompts[2]!.system).toMatch(scope === "body" ? /^【正文生成】/u : /^【协议提取】/u);
  const state = await run.game.getPlayerState(run.cid);
  expect(state.response_point).toEqual({ ...rephrasedQuestion.response_point, asker_display_name: "守卫" });
  expect(JSON.stringify({ state, turn })).not.toContain(privateText);
});

it("keeps the locked ordinary die, its source and its turn during a semantic repair",async () => {
  const check: NarrativeProposal = {
    blocks:[{kind:"narration",text:"守卫压低嗓门，后半句隔着人群有些难辨。"}],events:[],sources:[],suggested_actions: ["先听守卫把话说完", "看看近旁人群的反应"],
    response_point:{type:"free_action"},decision:{kind:"ordinary",specialty_key:"cunning",difficulty_dc:13,
      action_summary:"辨认守卫说的后半句话",success_stakes:"听清他在叫谁。",failure_stakes:"后半句话被人声盖住。"},
  };
  const run = await open([write(check), table(check), write(guard), { ...rephrasedQuestion, decision: check.decision }, rephrasedQuestion]);
  const accepted = await submit(run.game,run.before,{command_type:"player_action",payload:{text:"我靠近听听守卫在叫谁。"}});
  const turnId = accepted.turn_id!;
  const setup = await waitState(run.game,run.cid,s => s.turn_phase === "needs_character_setup");
  const chosen = await submit(run.game,setup,{command_type:"select_specialty",payload:{specialty_key:"cunning"}});
  expect(setup.suggested_actions ?? []).toEqual([]);
  expect(chosen.snapshot.suggested_actions ?? []).toEqual([]);
  const id = chosen.snapshot.pending_decision!.decision_id;
  const locked = await submit(run.game,chosen.snapshot,{command_type:"submit_player_roll",payload:{decision_id:id,raw_roll:12}});
  expect(locked.turn_id).toBe(turnId);
  const originalRoll = {decision_id:id,raw_roll:12,total:14,roll_source:"player_self_report",succeeded:true};
  const turn = await run.terminal(turnId);
  expect(turn).toMatchObject({phase:"committed",decision:{...originalRoll,status:"resolved"}});
  expect(run.prompts.length).toBe(5);
  for (const p of run.prompts.slice(3)) expect(JSON.parse(p.user).decision).toMatchObject(originalRoll);
  expect(await run.counts()).toMatchObject({decisions:1});
  const attempts = await run.attempts(turnId);
  expect(attempts).toHaveLength(2); // The initial check proposal and the independent, locked result.
  expect(attempts.map(a => a.status)).toEqual(["succeeded","succeeded"]);
  expect(attempts[0]!.reason).toBeNull();
  expect(attempts[1]!.reason).toContain("attempts to reopen locked roll");
  expect(turn.candidates.filter(c => c.adopted)).toHaveLength(1);
});

it("stops during a repair request and ignores its late response without launching another retry",async () => {
  const second = deferred<unknown>();
  const run = await open([write(guard), table(guardContact), second.promise, table(guard)]);
  const original = await run.counts();
  const turnId = await run.start();
  try {
    await vi.waitFor(() => expect(run.prompts.length).toBe(3));
    const generating = await run.game.getPlayerState(run.cid);
    const stopped = await submit(run.game,generating,{command_type:"stop_generation",payload:{turn_id:turnId}});
    expect(stopped.snapshot.turn_phase).toBe("stopped");
  } finally {
    // The injected transport intentionally ignores AbortSignal and can still deliver this answer.
    second.resolve(rephrasedQuestion);
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(run.prompts.length).toBe(3);
  const turn = await run.game.getTurn(run.cid,turnId);
  expect(turn).toMatchObject({phase:"stopped",candidates:[]});
  expect(await run.counts()).toEqual({...original,turns:original.turns+1,attempts:original.attempts+1});
  const [attempt] = await run.attempts(turnId);
  expect(attempt?.status).toBe("cancelled");
  expect(attempt?.reason?.split("\n")).toHaveLength(1);
});
