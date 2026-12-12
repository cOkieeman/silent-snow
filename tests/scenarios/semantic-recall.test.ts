import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostRuling } from "@xueluo/contracts/internal";
import type { HttpRequest, RecallEncoder } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime } from "../../packages/engine/src/index.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const question = "还记得咱们之前一起折的那个东西吗？";
const swallow = "两人在石桥边一起折了一只纸燕，左翅写着缺月。";
const boat = "两人在客店一起折了一只纸船，船底题了飞絮。";
const privateNote = "两人曾在窗前一起折了一只白鹤。";
const joint = (fact: string) => ({ npc: "pianpian", fact, shared: true });

// Deliberately tie the scores of an eligible fact and every decoy. Provenance
// must come from adopted events, not from the encoder or a union of listeners.
async function session(local?: RecallEncoder) {
  const secrets = memorySecrets();
  let sqlite = db.open();
  let prompt = "";
  let reply: unknown;
  let requests = 0;
  const http = { async request(req: HttpRequest) {
    requests++;
    prompt = JSON.parse(req.body!).messages[1].content;
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(reply) } },
    ] }) };
  } };
  const encoded: string[] = [];
  let fail = false;
  const recallEncoder: RecallEncoder = { async encode(texts, signal) {
    encoded.push(...texts);
    if (fail) throw new Error("Offline encoder unavailable");
    if (local) return local.encode(texts, signal);
    return texts.map(text => {
      const vector = new Float32Array(512);
      vector[/折|纸燕|纸船|白鹤/u.test(text) ? 0 : 1] = 1;
      return vector;
    });
  } };
  const start = (progressReminders = true) => createDevelopmentGameRuntime({
    sqlite, http, secrets, storySource, recallEncoder, progressReminders,
  });
  let game = await start();
  await game.saveModelConfig({ provider: "openai_compatible", model: "test", base_url: "https://example.test",
    api_key: "synthetic-test-only" });
  let snapshot = await game.createCustomCheckpointCampaign({
    month: 2, day: 12, time_of_day: "午后", location: "city_street", location_label: "桥头茶铺",
    visibility: "face_to_face", identity_known: true, relationships: "none",
    opening_premise: "你正和林翩翩在桥头茶铺说话。",
  });
  const cid = snapshot.campaign_id;
  const state = () => new SqliteRepository(sqlite).transaction(async tx => (await loadBranch(tx, cid, snapshot.branch_id)).state);
  async function reopen(progressReminders = true) {
    await sqlite.close();
    sqlite = db.open();
    game = await start(progressReminders);
    expect(await game.getPlayerState(cid)).toEqual(snapshot);
  }
  async function turn(text: string, ruling: HostRuling | null = {}, rain = false) {
    const before = requests;
    const blocks = rain ? Array.from({ length: 16 }, () => ({ kind: "narration", text: "细雨打着窗纸。".repeat(2000) }))
      : [{ kind: ruling ? "narration" : "ooc_answer", text: "窗外落着细雨。" }];
    reply = ruling ? { blocks, ruling: { ...ruling, suggested_actions: [] } } : { blocks };
    const sent = await submit(game, snapshot, {
      command_type: ruling ? "player_action" : "ooc_question", payload: { text },
    });
    const result = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(result.phase).toBe("committed");
    expect(requests - before).toBe(1);
    snapshot = await game.getPlayerState(cid);
    return JSON.parse(prompt);
  }
  async function bury() {
    // Evict old lines from both memory windows and from the entire raw
    // 180,000-character history. Their only possible source is the SQL prefix.
    const padding = Array.from({ length: 30 }, (_, i) => joint("第" + i + "扇窗，" + "窗外细雨。".repeat(26)));
    await turn("我在茶铺坐一会儿。", { memories: padding }, true);
  }
  await turn("我和她叠好手里的彩纸。", { memories: [joint(swallow)] });
  const ancestor = snapshot.latest_blocks[0]!.turn_id;
  async function fork() {
    await turn("我们再叠一个。", { memories: [joint(boat)] });
    const old = snapshot.branch_id;
    snapshot = (await submit(game, snapshot, { command_type: "backtrack_to_turn", payload: { turn_id: ancestor } })).snapshot;
    expect(snapshot.branch_id).not.toBe(old);
    // The abandoned line is still present in both knowledge pools on this
    // fork, but only the guard has a corresponding shared event here.
    await turn("我望向窗外。", { notes: [privateNote], memories: [
      { npc: "guard", fact: boat, shared: true }, { npc: "pianpian", fact: boat, shared: false },
      { npc: "guard", fact: "知宥与守卫一起折了一条纸鱼。", shared: true },
      // Evict the guard's copy too, so prompt-level duplicate suppression
      // cannot accidentally hide a broken provenance check.
      ...Array.from({ length: 15 }, (_, i) => ({ npc: "guard", fact: "第" + i + "面墙，" + "门前细雨。".repeat(22) })),
    ] });
  }
  return { turn, state, reopen, bury, fork, encoded, here: () => snapshot, breakEncoder: () => { fail = true; } };
}

function expectOnlySharedInputs(encoded: readonly string[]) {
  // The encoder may only receive the search copy of the question and the
  // jointly witnessed source. Even failed calls must exclude other records.
  expect(encoded).toEqual([expect.stringContaining("一起折"), swallow]);
  expect(encoded.join("")).not.toMatch(/白鹤|飞絮|纸鱼/u);
}

it("recalls an obliquely referenced shared event across SQLite restart and a fork, without changing knowledge", async () => {
  const run = await session();
  await run.fork();
  await run.bury();
  await run.reopen();
  const before = await run.state();
  const ooc = await run.turn(question, null);
  expect(ooc.主持记录摘记).toBeUndefined();
  expect(run.encoded).toEqual([]);
  const { 主持记录摘记, ...rest } = await run.turn(question);
  expectOnlySharedInputs(run.encoded);
  expect(主持记录摘记?.经过).toEqual([expect.stringContaining(swallow)]);
  expect(/缺月|飞絮/u.test(JSON.stringify(rest))).toBe(false);
  expect(JSON.stringify(run.here())).not.toMatch(/主持记录摘记|缺月|飞絮|白鹤/u);
  expect(await run.state()).toEqual(before);
  const count = run.encoded.length;
  await run.reopen(false);
  expect((await run.turn(question)).主持记录摘记).toBeUndefined();
  expect(run.encoded).toHaveLength(count);
}, 20_000);

it("falls back to literal recall if the local encoder fails, without another host request", async () => {
  const run = await session();
  await run.fork();
  await run.bury();
  await run.reopen();
  run.breakEncoder();
  expect((await run.turn(question)).主持记录摘记).toBeUndefined();
  expectOnlySharedInputs(run.encoded);
  const count = run.encoded.length;
  const literal = await run.turn("还记得石桥边一起折了什么吗？");
  expect(literal.主持记录摘记?.经过).toEqual([expect.stringContaining(swallow)]);
  expect(run.encoded).toHaveLength(count);
}, 20_000);

// Use the actual desktop worker, assembled from local sources and verified
// weights. The story host remains simulated and no build or download runs.
it.runIf(hasRecallModel)("recalls the paper swallow from distant SQLite history with local BGE", () =>
  withRecallEncoder(async client => {
    const run = await session(client);
    await run.bury();
    await run.reopen();
    const { 主持记录摘记, ...rest } = await run.turn(question);
    expectOnlySharedInputs(run.encoded);
    expect(rest.本轮输入).toBe(question);
    expect(主持记录摘记?.经过).toEqual([expect.stringContaining(swallow)]);
    expect(JSON.stringify(rest).includes(swallow)).toBe(false);
    expect(JSON.stringify(run.here())).not.toMatch(/主持记录摘记|缺月/u);
  }), 20_000);
