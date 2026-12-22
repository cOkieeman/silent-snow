import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostRuling, NarrativeProposal } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime } from "../../packages/engine/src/index.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

// Synthetic scene. The host decides what changes. The helper deliberately tries
// to contradict that record, even when the host reports no changes at all.
async function session(progressReminders?: boolean, separate = true) {
  const secrets = memorySecrets();
  let sqlite = db.open();
  const requests: string[] = [];
  const replies: unknown[] = [];
  const http = { async request(req: HttpRequest) {
    const { messages } = JSON.parse(req.body!);
    requests.push(messages[1].content);
    if (!replies.length) throw new Error("Unexpected extra request");
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(replies.shift()) } },
    ] }) };
  } };
  const start = () => createDevelopmentGameRuntime({ sqlite, http, secrets, storySource, progressReminders });
  let game = await start();
  await game.saveModelConfig({ provider: "openai_compatible", model: "test", base_url: "https://example.test",
    api_key: "synthetic-test-only", ...(separate ? { extractor_model: "reader" } : {}) });
  let snapshot = await game.createCustomCheckpointCampaign({
    month: 2, day: 12, time_of_day: "午后", location: "city_street", location_label: "桥头茶铺",
    visibility: "face_to_face", identity_known: true, relationships: "none",
    opening_premise: "你手中捧着一匹青布，正和林翩翩在桥头茶铺说话。",
  });
  const cid = snapshot.campaign_id;
  const state = () => new SqliteRepository(sqlite).transaction(async tx => (await loadBranch(tx, cid, snapshot.branch_id)).state);
  async function reopen() {
    const before = await state();
    await sqlite.close();
    sqlite = db.open();
    game = await start();
    expect(await game.getPlayerState(cid)).toEqual(snapshot);
    expect(await state()).toEqual(before);
  }
  async function turn(text: string, blocks: NarrativeProposal["blocks"], ruling?: HostRuling, evidence?: string[]) {
    const index = requests.length;
    replies.push({ blocks, ruling });
    if (ruling) replies.push({ suggested_actions: [], ruling: { items_received: ["假凭据"], notes: ["擅自另约"] } });
    const sent = await submit(game, snapshot, { command_type: ruling ? "player_action" : "ooc_question", payload: { text } });
    const result = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(result.phase).toBe("committed");
    expect(requests.length - index).toBe(ruling ? 2 : 1);
    if (ruling) {
      const actual = JSON.parse(requests[index + 1]!);
      expect(actual).toEqual({ blocks, ...(separate && { 玩家角色: "方知宥", 本轮输入: text, 起始场景: expect.any(Object) }), ...(evidence && { 旧文: evidence,
        本轮时地: [expect.stringMatching(/^本轮起止时刻（按刻显示）.{1,28}至.{1,28}，实际经过0分钟$/u), "轮末公开地点为桥头茶铺"] }) });
    }
    snapshot = await game.getPlayerState(cid);
    return JSON.parse(requests[index]!);
  }
  async function backTo(turn_id: string) {
    const branch = snapshot.branch_id;
    snapshot = (await submit(game, snapshot, { command_type: "backtrack_to_turn", payload: { turn_id } })).snapshot;
    expect(snapshot.branch_id).not.toBe(branch);
  }
  return { state, reopen, turn, backTo, here: () => snapshot };
}

const privateNote = (text: string) => expect.stringContaining("轮末记·主持私记】" + text);
const sharedNote = (text: string) => expect.stringContaining("轮末记·知宥与翩翩】" + text);
const narration = (text: string) => [{ kind: "narration" as const, text }];

it("keeps a premise-only handoff, exchanged receipt and final settlement across disk restarts", async () => {
  const run = await session();
  const stored = "青布由店家保管，凭木牌领取";
  const settled = "青布已交还原主，店家收回木牌，寄存结清";
  expect((await run.state()).inventory).toEqual([]);
  await run.turn("我先把布寄在柜后。", narration("掌柜收了青布，递给你一块木牌。"), {
    items_given: ["青布"], items_received: ["木牌"], notes: [stored],
  });
  await run.reopen();
  expect(await run.state()).toMatchObject({ inventory: ["木牌"], host: { notes: [stored] } });
  const pickup = await run.turn("我照说好的办法取回东西。", narration("掌柜接过木牌，原封把青布交还给你。"), {
    items_given: ["木牌"], items_received: ["青布"], notes: [settled],
  });
  expect(pickup.主持记录).toMatchObject({ 旧档只读背景: ["木牌"], notes: [privateNote(stored)] });
  await run.reopen();
  const again = await run.turn("我还能再取一回么？", narration("掌柜指了指你怀里的布，摇摇头。"), {});
  expect(again.主持记录).toMatchObject({ 旧档只读背景: ["青布"], notes: [privateNote(stored), privateNote(settled)] });
  expect(again.主持记录摘记).toBeUndefined();
  expect(await run.state()).toMatchObject({ inventory: ["青布"], host: { notes: [stored, settled] } });
});

it("records only an accepted appointment, independently of dialogue history, suggestions and OOC", async () => {
  const run = await session();
  const offer = "我提议明日巳时在石桥东头见，以纸燕为记。";
  await run.turn(offer, [{ kind: "dialogue", speaker: "pianpian", text: "这会儿还说不准。" }], {});
  const undecided = await run.state();
  expect(JSON.stringify(undecided)).not.toMatch(/纸燕|假凭据|擅自另约/u);
  const agreed = "二月十三巳时石桥东头相见，以纸燕为记";
  await run.turn(offer, [{ kind: "dialogue", speaker: "pianpian", text: "好，巳时。石桥东头，我认那只纸燕。" }], {
    facts: [agreed], memories: [{ npc: "pianpian", fact: agreed, shared: true }],
  });
  await run.reopen();
  const accepted = await run.state();
  expect(accepted.knowledge.pianpian).toContain(agreed);
  expect(accepted.shared_knowledge).toContain(agreed);
  await run.turn("假如改约槐花铺呢？", [{ kind: "ooc_answer", text: "尚未改约。" }]);
  expect(await run.state()).toEqual(accepted);
  // Push the exchange out of the history budget without touching the stored branch.
  const rain = { kind: "narration", text: "细雨打着窗纸。".repeat(2000) } as const;
  await run.turn("我留下看雨。", Array.from({ length: 8 }, () => rain), {});
  const recall = await run.turn("我们说定了什么？", [{ kind: "dialogue", speaker: "pianpian", text: "石桥东头，巳时。" }], {});
  expect(JSON.stringify(recall.近期经过)).not.toContain("纸燕");
  expect(recall.知宥已知事实).toContainEqual(expect.stringContaining("轮末记·知宥所知】" + agreed));
  expect(recall.前情纪要).toContainEqual(sharedNote(agreed));
  expect(recall.幕后人物记忆.她已听到或见到).toContainEqual(sharedNote(agreed));
  expect(JSON.stringify(recall)).not.toMatch(/槐花铺|假凭据|擅自另约/u);
});

it("remembers the last revision even when it repeats the first, then drops the abandoned plan on backtrack", async () => {
  const run = await session();
  const a = "明日之约定在石桥东头，凭纸燕相认";
  const b = "明日之约改去槐花茶铺，凭纸燕相认";
  const answer = (fact: string) => ({ memories: [{ npc: "pianpian", shared: true, fact }] });
  await run.turn("就这么约好？", narration("她点头应了。"), answer(a));
  const first = run.here().latest_blocks[0]!.turn_id;
  await run.turn("咱们换个地方？", narration("她也说好。"), answer(b));
  await run.turn("我又想去老地方了。", narration("她笑着答应。"), answer(a));
  await run.reopen();
  expect((await run.state()).knowledge.pianpian).toEqual([a, b]);
  const prompt = await run.turn("明日之约，凭纸燕相认。今儿我只站在原处。", narration("你仍站在茶铺前。"), {});
  expect(prompt.主持记录摘记).toBeUndefined();
  expect(prompt.近期经过.slice(-6).map((b: { 内容: string }) => b.内容)).toEqual([
    "就这么约好？", "她点头应了。", "咱们换个地方？", "她也说好。", "我又想去老地方了。", "她笑着答应。",
  ]);
  expect(JSON.stringify(run.here())).not.toMatch(/主持记录摘记|进展记法/);
  await run.backTo(first);
  await run.reopen();
  const next = await run.turn("我不打算赴约，先在这里看雪。", narration("一片雪落在你的袖上。"), {});
  expect(next.主持记录摘记).toBeUndefined();
  expect(next.前情纪要).toEqual([sharedNote(a)]);
  expect(JSON.stringify(next)).not.toMatch(/槐花茶铺|擅自另约/);
  expect((await run.state()).knowledge.pianpian).toEqual([a]);
});

it("disables stage two for one runtime without dropping the first stage or changing what the host recorded", async () => {
  const run = await session(false);
  const note = "掌柜收起青布，暂代保管";
  await run.turn("我把布交给掌柜。", narration("掌柜点了点头。"), { notes: [note], items_given: ["青布"] });
  await run.reopen();
  const prompt = await run.turn("我在门口等。", narration("檐角在滴水。"), {});
  expect(prompt.主持记录.notes).toEqual([privateNote(note)]);
  expect(prompt.当前场景.时辰).toBeTruthy();
  expect(prompt.当前场景.时刻换算).toBeUndefined();
  expect(prompt.主持记录摘记).toBeUndefined();
  expect(prompt.进展记法).toBeUndefined();
});

it("recalls only the adopted shared event past the raw SQLite history window after a fork and restart", async () => {
  const run = await session();
  const heard = "石桥纸燕折了左翅，两人叫它缺月。";
  const discarded = "石桥纸燕后来又取名为飞絮。";
  const coincidence = "石桥纸燕系在铺子后门。";
  const shared = (fact: string) => ({ npc: "pianpian", fact, shared: true });
  await run.turn("翩翩，咱们给它取个名。", narration("她指着燕子左翅笑了。"), { memories: [shared(heard)] });
  const ancestor = run.here().latest_blocks[0]!.turn_id;
  await run.turn("咱们给它改个名吧。", narration("她另起了个名。"), { memories: [shared(discarded)] });
  await run.backTo(ancestor);
  // A different NPC has shared both lines in this branch. Merely intersecting
  // the two sets, or reading all campaigns' adopted candidates, would leak.
  const independent = [discarded, coincidence].flatMap(fact => [
    { npc: "guard", shared: true, fact }, { npc: "pianpian", shared: false, fact },
  ]);
  await run.turn("我把手放回桌面。", narration("一滴水落在桌上。"), { memories: independent });
  const filler = Array.from({ length: 30 }, (_, i) => shared("第" + i + "扇窗，" + "窗外细雨。".repeat(26)));
  await run.turn("我看看窗外。", narration("雨幕遮住了去路。"), {
    memories: filler.slice(0, 15).map(({ fact }) => ({ npc: "guard", fact: "门外" + fact })),
  });
  const rain = { kind: "narration", text: "细雨打着窗纸。".repeat(2100) } as const;
  await run.turn("我在茶铺坐一会儿。", Array.from({ length: 16 }, () => rain), { memories: filler });
  await run.reopen();
  const before = await run.state();
  const input = "咱们那只石桥纸燕，叫什么来着？";
  const prompt = await run.turn(input, narration("她指了指左翅。"), {});
  expect(prompt.主持记录摘记?.经过).toEqual([expect.stringContaining(heard)]);
  const { 主持记录摘记, ...rest } = prompt;
  expect(JSON.stringify(rest)).not.toContain(heard);
  expect(JSON.stringify(prompt)).not.toMatch(/飞絮|铺子后门|earlier_witnesses|candidate_id/);
  expect(JSON.stringify(run.here())).not.toMatch(/主持记录摘记|缺月|飞絮/);
  expect((await run.state()).knowledge).toEqual(before.knowledge);
  await run.reopen();
  const unrelated = await run.turn("雨停了没有？", narration("雨丝渐细。"), {});
  expect(unrelated.主持记录摘记).toBeUndefined();
  expect(JSON.stringify(unrelated)).not.toContain(heard);
}, 20_000);

it("sends only adopted public prose to the same writer for review, without the ledger or OOC", async () => {
  const run = await session(true, false);
  const start = "旁白·你手中捧着一匹青布，正和林翩翩在桥头茶铺说话。";
  await run.turn("我低头看一眼。", narration("茶已斟好。"), { notes: ["私下里有人过来催账。"] }, [start]);
  await run.turn("现在在哪里？", [{ kind: "ooc_answer", text: "你在桥头。" }]);
  await run.turn("我再等一会儿。", narration("远处传来一两声犬吠。"), {}, [start, "旁白·茶已斟好。"]);
});
