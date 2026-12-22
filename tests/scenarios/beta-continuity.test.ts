import { inventoryReferences } from "../../packages/engine/src/narrative/inventory-references.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HttpRequest } from "@xueluo/contracts/ports";
import type { HostRuling, NarrativeProposal } from "@xueluo/contracts/internal";
import { customCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const says = (text: string) => ({ kind: "dialogue", speaker: "pianpian", text } as const);
const narrates = (text: string) => ({ kind: "narration", text } as const);

// Synthetic host replies isolate what the runtime accepts and persists. An
// explicit empty suggestions list makes even one extra HTTP request observable.
async function session(inventory: string[] = []) {
  const { state: seed } = customCheckpoint({
    month: 2, day: 14, time_of_day: "12:24", location: "theater", location_label: "戏园门外",
    visibility: "face_to_face", identity_known: true, relationships: "none",
    opening_premise: "你和林翩翩在戏园门外说话，袖里掖着一方旧手帕。",
  });
  seed.active_stage = "char_pianpian_exp_01";
  seed.inventory = inventory;
  const secrets = memorySecrets();
  let sqlite = db.open();
  let calls = 0;
  let response: string | undefined;
  let user = "";
  const http = { async request(req: HttpRequest) {
    user = JSON.parse(req.body!).messages[1].content;
    calls++;
    const content = response;
    response = undefined;
    if (!content) throw new Error("Unexpected additional model request");
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content } },
    ] }) };
  } };
  const open = () => createFixtureRuntime({ sqlite, http, secrets, storySource }, seed);
  let game = await open();
  await game.saveModelConfig({ provider: "openai_compatible", model: "test", base_url: "https://example.test",
    api_key: "synthetic-test-only" });
  const { campaign_id: cid, branch_id: bid } = await game.createCampaign({});
  const read = () => new SqliteRepository(sqlite).transaction(async tx => (await loadBranch(tx, cid, bid)).state);
  return async (text: string, blocks: NarrativeProposal["blocks"], ruling: HostRuling) => {
    const prior = calls;
    response = JSON.stringify({ blocks, ruling: { ...ruling, suggested_actions: [] } });
    const sent = await submit(game, await game.getPlayerState(cid), { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(turn.phase).toBe("committed");
    expect(calls - prior).toBe(1);
    const snapshot = await game.getPlayerState(cid);
    expect(snapshot.latest_blocks.map(b => b.text)).toEqual([text, ...blocks.map(b => b.text)]);
    const beforeClose = await read();
    await sqlite.close();
    sqlite = db.open();
    game = await open();
    const state = await read();
    expect(state).toEqual(beforeClose);
    expect(await game.getPlayerState(cid)).toEqual(snapshot);
    expect(await game.getTurn(cid, turn.turn_id)).toEqual(turn);
    return { state, snapshot, prompt: JSON.parse(user) };
  };
}

it("keeps the host's colloquial 昨儿 and 今儿 intact when the actual clock advances only four minutes", async () => {
  const play = await session();
  await play("就叫檐雨吧。", [says("好，就叫檐雨。")], { minutes: 4,
    memories: [{ npc: "pianpian", fact: "商量好用檐雨作记号", shared: true }] });
  const line = "昨儿才定的『檐雨』，今儿就改『苇灯』——方知宥，你这船怕是不好起名。";
  const reply = await play("船底那两个字，也换成『苇灯』吧。", [says(line)], {});
  expect(reply.prompt.当前场景).toMatchObject({ 时日: "顺治六年二月十四", 时辰: "午正一刻", 时刻: "12:28" });
  expect(reply.prompt.主持记录摘记).toBeUndefined();
  expect(reply.prompt.幕后人物记忆.她已听到或见到).toContain("【二月十四 午正一刻(12:28)轮末记·知宥与翩翩】商量好用檐雨作记号");
  expect(reply.snapshot.latest_blocks.at(-1)?.text).toBe(line);
  expect(reply.snapshot.scene_meta).toMatchObject({ minute_of_day: 748, traditional_time: "午正一刻" });
  expect(reply.state.elapsed_minutes).toBe(4);
});

it("keeps companions together across a new place label under the same backdrop", async () => {
  const play = await session();
  const { state, snapshot } = await play("我和翩翩一道去戏园东廊。", [
    narrates("东廊的风小些，翩翩挨着栏杆站定。"), says("这里倒听得真切。"),
  ], { location: "theater", location_label: "戏园东廊", minutes: 3, visibility: "face_to_face",
    presentation: [{ kind: "pianpian_expression", expression: 7 }] });
  expect(state).toMatchObject({ location: "theater", scene: { location_label: "戏园东廊" },
    visibility: "face_to_face", identity_known: true, elapsed_minutes: 3 });
  expect(snapshot.stage).toMatchObject({ visibility_mode: "face_to_face", character_asset_id: "char_pianpian_exp_07" });
  const continued = await play("我在廊下听戏。", [narrates("你靠着栏杆听了一会儿。")], { minutes: 1 });
  expect(continued.prompt.近期经过.at(-1)).toMatchObject({ 内容: "这里倒听得真切。", 轮末: "二月十四 午正一刻(12:27)·当面" });
  expect(continued.prompt.这一幕的注意处.join("")).not.toContain("同去仍当面");
  expect(JSON.stringify(continued.snapshot)).not.toMatch(/轮末|见闻核对|history_moments/);
});

it("keeps a farewell attributed to the speaker after the player leaves alone", async () => {
  const play = await session();
  const { state, snapshot } = await play("我同翩翩道别，独自往巷口走。", [
    says("路上慢些。"), narrates("到了巷口，戏园的门已看不见了。"),
  ], { location: "city_street", location_label: "巷口", visibility: "offstage", minutes: 5 });
  expect(snapshot.latest_blocks.find(b => b.kind === "dialogue")?.speaker)
    .toMatchObject({ display_name: "林翩翩", identity_confirmed: true });
  expect(state).toMatchObject({ visibility: "offstage", identity_known: false, calendar: { recognized_pianpian: true } });
  expect(snapshot.stage).toMatchObject({ visibility_mode: "offstage", character_asset_id: null });
  const continued = await play("我站在巷口。", [narrates("巷口有一口井。")], {});
  expect(continued.prompt.这一幕的注意处.join("")).not.toContain("同去仍当面");
  expect(continued.prompt.近期经过.at(-1).轮末).toBe("二月十四 午正一刻(12:29)·不同场");
});

it("accepts a move without a final contact field without retrying or inferring company from dialogue", async () => {
  const play = await session();
  const { state, snapshot } = await play("我往戏园东廊去。", [
    says("那边背风。"), narrates("东廊檐下挂着两盏灯。"),
  ], { location_label: "戏园东廊", minutes: 2 });
  expect(state).toMatchObject({ scene: { location_label: "戏园东廊" }, visibility: "offstage",
    calendar: { recognized_pianpian: true } });
  expect(snapshot.stage.character_asset_id).toBeNull();
});

it("replaces a bundled paper entry with the boat and the remaining sheet exactly once", async () => {
  const bundle = "纸两张（一张薄，一张厚）";
  const play = await session(["木梳", bundle]);
  const { state } = await play("我把薄的那张折成小船，厚的留着写字。", [
    narrates("薄纸折成一只小船，厚纸仍平平整整。"),
  ], { items_given: [bundle], items_received: ["纸船", "厚纸一张"] });
  expect(state.inventory).toEqual(["木梳", "纸船", "厚纸一张"]);
  const later = await play("我把船递给翩翩。", [narrates("翩翩托住了纸船。")], { items_given: ["纸船"] });
  expect(later.prompt.本轮存档核对).toContain("key_items");
  expect(later.state.inventory).toEqual(["木梳", "厚纸一张"]);
});

it("hands over one boat, accepts it for safekeeping and returns it and the purse exactly once", async () => {
  const drawing = "画着歪脚鹭鸶的纸角一方（荷包内层）";
  const gift = "折纸小船一只（船底写「苇灯」二字，窗边定型后随身收妥）";
  const kept = "折纸小船一只（船底写「苇灯」二字，翩翩托知宥代管，出园交还）";
  const purse = "绣面小荷包一只（翩翩的戏钱，托知宥代管，出园交还）";
  const butterflies = "铜镇纸蝶两枚（夹书页）";
  const play = await session([drawing, gift]);
  const given = await play("船是给你的。", [narrates("她收了船，将两枚镇纸蝶交给你。")],
    { items_given: [gift], items_received: [butterflies] });
  expect(given.prompt.本轮交出对照).toBeUndefined();
  expect(Object.values(given.prompt.主持记录.旧档只读背景)).toEqual([drawing, gift]);
  expect(given.prompt.本轮存档核对).toContain("exchanges");
  expect(given.prompt.这一幕的注意处.join("")).not.toContain("消耗前整条原名");
  expect(given.state.inventory).toEqual([drawing, butterflies]);
  const held = await play("我替她拿稳，一会儿就还。", [narrates("你收好她托你照看的船和荷包。")],
    { items_received: [kept, purse] });
  expect(held.state.inventory).toEqual([drawing, butterflies, kept, purse]);
  expect(held.prompt.主持记录摘记).toBeUndefined();
  const returned = await play("我把两件都还给她。", [narrates("船和荷包都回到她手里。")],
    { items_given: [kept, purse] });
  expect(returned.state.inventory).toEqual([drawing, butterflies]);
  expect(JSON.stringify(returned.snapshot)).not.toContain("物#");
});

it("selects the right same-name boat by exact key and never guesses from a similar description", async () => {
  const first = "纸船一只（船底画花）", second = "纸船一只（船底画月）";
  const play = await session([first, second, "荷包"]);
  const untouched = await play("我借了另一只给她。", [narrates("她拿起一只小船。")],
    { items_given: ["纸船一只（借给她）", "物3·纸船一只", "物1·荷包", "物4·纸船一只"] });
  expect(untouched.state.inventory).toEqual([first, second, "荷包"]);
  const table = Object.fromEntries(inventoryReferences(untouched.prompt.主持记录.旧档只读背景)!);
  const ref = Object.keys(table).find(k => table[k] === second)!;
  expect(ref).toMatch(/^物#\d{6}$/u);
  const handoff = await play("我把画月的也递给她。", [narrates("画着月亮的也给了她。")],
    { items_given: [ref] });
  expect(handoff.prompt.本轮交出对照).toBeUndefined();
  expect(handoff.prompt.主持记录.旧档只读背景).toEqual(Object.values(table));
  expect(handoff.prompt.本轮存档核对).toContain("exchanges");
  expect(handoff.state.inventory).toEqual([first, "荷包"]);
  const legacy = await play("我把画花的收在柜上。", [narrates("掌柜接过了船。")], { items_given: [first] });
  expect(legacy.state.inventory).toEqual(["荷包"]);
});

it("keeps a boat's key across returning a lamp and reopening the save without minting a copied key", async () => {
  const lamp = "豆青釉小油灯一盏（泰来店借得，退房前当面归还，油已添过一回，烧干需赔）";
  const boat = "纸船一艘（船底墨书「苇灯」，折成，压在行囊内旧稿上）";
  const own = "纸船一艘（画了月亮，自己收着）";
  const play = await session([lamp, boat, own]);
  const first = await play("我看了看行囊。", [narrates("灯和两只纸船都在。")], {});
  const table = Object.fromEntries(inventoryReferences(first.prompt.主持记录.旧档只读背景)!);
  const ref = (item: string) => Object.keys(table).find(k => table[k] === item)!;
  expect(Object.values(table)).toEqual([lamp, boat, own]);
  const unchanged = await play("我再点一点东西。", [narrates("东西还在原处。")], {
    items_given: [boat.replace("压在", "原压在"), ref(lamp) + "（归还"],
    items_received: [ref(boat), "退回" + ref(lamp)],
  });
  expect(unchanged.state.inventory).toEqual([lamp, boat, own]);
  const returned = await play("我把灯还给店里。", [narrates("掌柜接过油灯。")], { items_given: [ref(lamp) + "（归还）"] });
  expect(returned.state.inventory).toEqual([boat, own]);
  const handoff = await play("我把苇灯送给翩翩。", [says("苇灯……好名字。")], { items_given: [ref(boat)] });
  expect(handoff.prompt.主持记录.旧档只读背景).toEqual([boat, own]);
  expect(handoff.state.inventory).toEqual([own]);
  expect(JSON.stringify(handoff.snapshot)).not.toContain("物#");
});

it("allows an ordinary handoff from the opening premise even when the item was never listed", async () => {
  const play = await session(["木梳"]);
  const { state } = await play("我把袖里的手帕借给翩翩。", [narrates("翩翩接了手帕。")],
    { items_given: ["旧手帕"], facts: ["旧手帕借给了翩翩。"] });
  expect(state.inventory).toEqual(["木梳"]);
  expect(state.facts).toContain("旧手帕借给了翩翩。");
});

it("lets a joke pass without turning an imaginary gift or a future meeting into state", async () => {
  const play = await session(["木梳"]);
  const { state } = await play("我笑说：「明日午正，送你天上的月亮如何？」", [
    says("大白天的，倒要看你上哪儿找月亮去。"),
  ], {});
  expect(state.inventory).toEqual(["木梳"]);
  expect(state.elapsed_minutes).toBe(0);
  expect(state.facts.join("")).not.toContain("月亮");
  expect(state.host?.notes).toEqual([]);
});
