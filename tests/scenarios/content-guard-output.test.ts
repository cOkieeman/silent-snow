import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime } from "@xueluo/engine";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const blocked = "他反复摩擦对方的生殖器。";
const correction = "保留已成立的事实和人物意愿，亲密处写到情意已足便收。省去露骨细节，不替双方决定后续。";
const clean = "翩翩把头靠在你肩上。";
const choice = "先听听殿外的动静";
const action = { command_type: "player_action", payload: { text: "我陪她坐着。" } } as const;
const blocks = (text: string) => [{ kind: "narration", text }];
const ok = { blocks: blocks(clean), ruling: { minutes: 1, suggested_actions: [] } };
const metadata = { events: [], response_point: { type: "free_action" } };
let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => {
  db = await createSqliteSandbox();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => { vi.restoreAllMocks(); await db.dispose(); });

async function session(...replies: unknown[]) {
  const sqlite = db.open();
  const prompts: Array<{ system: string; user: string }> = [];
  const interim: string[] = [];
  const request = vi.fn(async (req: HttpRequest) => {
    const { messages } = JSON.parse(req.body!);
    prompts.push({ system: messages[0].content, user: messages[1].content });
    // Inspect the actual trace as it stands before every subsequent API call.
    interim.push(JSON.stringify(await sqlite.query("SELECT payload FROM xl_attempts")));
    if (!replies.length) throw new Error("Unexpected additional request");
    const reply = await replies.shift();
    const content = typeof reply === "string" ? reply : JSON.stringify(reply);
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }) };
  });
  const game = await createDevelopmentGameRuntime({ sqlite, http: { request }, secrets: memorySecrets(), storySource });
  await game.saveModelConfig({ provider: "openai_compatible", model: "test", base_url: "https://example.test", api_key: "test-only" });
  const first = await game.createCheckpointCampaign("S02");
  const cid = first.campaign_id;
  async function play(command: Parameters<typeof submit>[2] = action) {
    const sent = await submit(game, await game.getPlayerState(cid), command);
    const turn = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    const snapshot = await game.getPlayerState(cid);
    const trace = await game.getLastTurnTrace(cid);
    const stored = JSON.stringify([await new SqliteRepository(sqlite).exportData(cid),
      await sqlite.query("SELECT payload FROM xl_attempts"), await game.exportNovelMarkdown(cid, first.branch_id),
      await game.getHistory(cid, first.branch_id), trace, turn, snapshot, vi.mocked(console.warn).mock.calls]);
    expect([stored, ...interim, JSON.stringify(prompts)].some(s => s.includes("反复摩擦"))).toBe(false);
    return { turn, snapshot, trace, stored };
  }
  return { prompts, play, first, interim, game };
}

it("discards the whole rejected draft before a helper, preview, trace, memory, CG or event can escape", async () => {
  const invalid = {
    blocks: [{ kind: "dialogue", speaker: "pianpian", text: "他反复摩擦" },
      { kind: "dialogue", speaker: "pianpian", text: "对方的生殖器。" }],
    ruling: { facts: ["废稿事实"], notes: ["废稿私记"], items_received: ["废稿荷包"],
      memories: [{ npc: "pianpian", fact: "废稿记忆", shared: true }], minutes: 90,
      presentation: [{ kind: "cg01" }], response_point: { type: "npc_question_pending", question: "废稿待答？" } },
  };
  const { prompts, play, interim } = await session(invalid, ok);
  const { turn, snapshot, stored, trace } = await play();
  expect(turn).toMatchObject({ phase: "committed", candidates: [{ adopted: true }] });
  expect(snapshot.latest_blocks.at(-1)?.text).toBe(clean);
  expect(snapshot.pending_decision).toBeFalsy();
  expect(trace?.cg?.selected).toEqual([]);
  expect([stored, ...interim].some(s => s.includes("废稿"))).toBe(false);
  expect(trace?.repair_attempts?.map(a => a.reason)).toEqual(["OUT_EXPLICIT_ACT 重写一次", "OUT_EXPLICIT_ACT 重写通过"]);
  expect(trace?.repair_attempts?.some(a => a.raw_output !== undefined)).toBe(false);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]!.system).toBe(prompts[0]!.system);
  expect(JSON.parse(prompts[1]!.user)).toEqual({ ...JSON.parse(prompts[0]!.user), 上一份回复未通过校验: [correction] });
});

it.each([
  ["memory", { memories: [{ npc: "pianpian", fact: blocked }] }],
  ["fact", { facts: blocked }],
  ["note", { notes: [blocked] }],
  ["question", { response_point: { type: "npc_question_pending", question: blocked } }],
  ["stakes", { decision: { kind: "ordinary", action_summary: "取回失物", difficulty_dc: 10, specialty_key: null,
    success_stakes: "找回失物", failure_stakes: blocked } }],
] as const)("stops after one rewrite of unsafe %s, leaving no candidate or decision", async (_, ruling) => {
  const bad = { blocks: blocks("废稿正文。"), ruling };
  const { prompts, play, first } = await session(bad, bad);
  const { turn, snapshot, trace, stored } = await play();
  expect(prompts).toHaveLength(2);
  expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" }, candidates: [] });
  expect(snapshot.scene_meta).toEqual(first.scene_meta);
  expect(snapshot.state_version).toBe(first.state_version);
  expect(snapshot.pending_decision).toBeFalsy();
  expect(snapshot.response_point).toEqual(first.response_point);
  expect(trace).toMatchObject({ writer_raw_output: null, extractor_raw_output: null, assistant_blocks: [] });
  expect(stored.includes("废稿正文")).toBe(false);
});

it.each(["direct", "helper", "legacy", "empty"] as const)("removes only the affected suggestions (%s)", async mode => {
  const suggested_actions = mode === "empty" ? [blocked] : [blocked, choice];
  const { prompts, play } = mode === "helper" ? await session({ blocks: ok.blocks, ruling: {} }, { suggested_actions })
    : mode === "legacy" ? await session({ blocks: ok.blocks }, { ...metadata, suggested_actions })
    : await session({ blocks: ok.blocks, ruling: { suggested_actions } });
  const { turn, snapshot } = await play();
  expect(turn.phase).toBe("committed");
  expect(snapshot.latest_blocks.at(-1)?.text).toBe(clean);
  expect(snapshot.suggested_actions ?? []).toEqual(mode === "empty" ? [] : [choice]);
  expect(prompts).toHaveLength(mode === "helper" || mode === "legacy" ? 2 : 1);
});

it.each([true, false])("retains original prose and safe advice when a translation creates a hit (legacy %s)", async legacy => {
  const original = "他缓缓放下 WORD。";
  const draft = { blocks: blocks(original), ...(legacy ? {} : { ruling: {} }) };
  const helper = { language_repairs: { WORD: "反复摩擦对方的生殖器" }, suggested_actions: [choice] };
  const { prompts, play } = await session(draft, legacy ? { ...metadata, ...helper } : helper);
  const { turn, snapshot, trace } = await play();
  expect(turn.phase).toBe("committed");
  expect(snapshot.latest_blocks.at(-1)?.text).toBe(original);
  expect(snapshot.suggested_actions).toEqual([choice]);
  expect(prompts).toHaveLength(2);
  expect(trace?.extractor_raw_output).toBeNull();
  expect(trace?.repair_attempts?.some(a => a.reason.includes("回退译词"))).toBe(true);
});

it("discards the legacy draft as well when the extractor invents an unsafe fact", async () => {
  const { prompts, play } = await session({ blocks: blocks("她仍坐在那里。") },
    { ...metadata, events: [{ type: "npc_learned", npc: "guard", source: "observed_in_scene", fact: blocked }] }, ok);
  const { turn, trace, snapshot } = await play();
  expect(turn.phase).toBe("committed");
  expect(snapshot.latest_blocks.at(-1)?.text).toBe(clean);
  expect(prompts).toHaveLength(3);
  expect(JSON.parse(prompts[2]!.user).上一份回复未通过校验).toEqual([correction]);
  expect(JSON.stringify(trace).includes("她仍坐在那里")).toBe(false);
});

it("protects a malformed draft without sending it to a location-only repair", async () => {
  const { prompts, play } = await session({ blocks: [blocks(blocked)[0], {}], ruling: { location: "茶摊", location_label: "茶摊" } }, ok);
  expect((await play()).turn.phase).toBe("committed");
  expect(prompts).toHaveLength(2);
  expect(JSON.parse(prompts[1]!.user).上一份回复未通过校验).toEqual([correction]);
});

it.each([
  { type: "mansion_message", outcome: "delivered", word: blocked },
  { type: "mansion_private_talk", summary: blocked },
  { type: "host_recorded", change: { memories: [{ npc: blocked.slice(0, -1), fact: "风小了。" }] } },
])("checks new legacy records in $type without scanning older turns", async event => {
  const { play, prompts } = await session({ blocks: ok.blocks }, { ...metadata, events: [event] }, ok);
  expect((await play()).turn.phase).toBe("committed");
  expect(prompts).toHaveLength(3);
  expect(JSON.parse(prompts[2]!.user).上一份回复未通过校验).toEqual([correction]);
});

it("omits discarded reasoning and unused translations from raw diagnostics without rewriting a good draft", async () => {
  const reply = "<think>" + blocked + "</think>" + JSON.stringify({ blocks: ok.blocks, ruling: {} });
  const { prompts, play } = await session(reply, { language_repairs: { ignored: blocked }, suggested_actions: [choice] });
  const { snapshot, trace } = await play();
  expect(prompts).toHaveLength(2);
  expect(snapshot.latest_blocks.at(-1)?.text).toBe(clean);
  expect(snapshot.suggested_actions).toEqual([choice]);
  expect(trace).toMatchObject({ writer_raw_output: null, extractor_raw_output: null });
});

it("treats independent metadata fields as separate sentences and does not guess a missing object", async () => {
  const { prompts, play } = await session({ blocks: ok.blocks,
    ruling: { facts: ["她来回摩擦"], notes: ["对方的生殖器曾受伤。"], suggested_actions: [] } });
  expect((await play()).turn.phase).toBe("committed");
  expect(prompts).toHaveLength(1);
});

it("does not extend the writer budget when a hit occurs after two ordinary failures", async () => {
  const { prompts, play } = await session("不是有效格式", "仍然不是有效格式", { blocks: blocks(blocked) });
  expect((await play()).turn.error?.code).toBe("INVALID_PROPOSAL");
  expect(prompts).toHaveLength(3);
});

it("does not turn a malformed replacement into a third request or retain an unwrapped first draft", async () => {
  const { prompts, play } = await session(blocked, "不是有效格式");
  expect((await play()).turn.error?.code).toBe("INVALID_PROPOSAL");
  expect(prompts).toHaveLength(2);
  expect(JSON.parse(prompts[1]!.user).上一份回复未通过校验).toEqual([correction]);
});

it("ignores a late content rewrite after cancellation and does not restart it on idempotent replay", async () => {
  let resolve!: (draft: unknown) => void;
  const late = new Promise(r => { resolve = r; });
  const { prompts, game, first } = await session({ blocks: blocks(blocked) }, late);
  const cid = first.campaign_id;
  const sent = await submit(game, first, action);
  await vi.waitFor(() => expect(prompts).toHaveLength(2));
  const running = await game.getPlayerState(cid);
  const stop = command(running, { command_type: "stop_generation", payload: { turn_id: sent.turn_id! } });
  const result = await game.submitCommand(cid, stop);
  expect(result).toMatchObject({ ok: true, snapshot: { turn_phase: "stopped" } });
  resolve(ok);
  await new Promise<void>(done => setImmediate(done));
  expect(await game.submitCommand(cid, stop)).toEqual(result);
  expect(await game.getTurn(cid, sent.turn_id!)).toMatchObject({ phase: "stopped", candidates: [] });
  const after = await game.getPlayerState(cid);
  expect(after.state_version).toBe(first.state_version);
  expect(after.latest_blocks).toEqual(first.latest_blocks);
  expect(prompts).toHaveLength(2);
  expect(JSON.stringify(await game.getLastTurnTrace(cid)).includes(blocked)).toBe(false);
});

it("retries an OOC answer without triggering any extractor", async () => {
  const answer = (text: string) => ({ blocks: [{ kind: "ooc_answer", text }] });
  const { prompts, play } = await session(answer(blocked), answer("可以先听下去。"));
  const { snapshot, turn } = await play({ command_type: "ooc_question", payload: { text: "这里允许文爱吗？" } });
  expect(turn.phase).toBe("committed");
  expect(snapshot.latest_blocks.at(-1)?.text).toBe("可以先听下去。");
  expect(prompts).toHaveLength(2);
});

it("does not apply the rejected wait or consume a second interval", async () => {
  const wait = (text: string, minutes: number) => ({ blocks: blocks(text), ruling: { minutes, suggested_actions: [] } });
  const { prompts, play, first } = await session(wait(blocked, 9), wait("殿外的脚步声远了。", 3));
  const { snapshot, turn } = await play({ command_type: "fast_forward", payload: { minutes: 10 } });
  expect(turn.phase).toBe("committed");
  expect(snapshot.scene_meta.minute_of_day).toBe(first.scene_meta.minute_of_day! + 3);
  expect(prompts).toHaveLength(2);
});

it("uses the same checks when continuing the current beat", async () => {
  const { prompts, play } = await session({ blocks: blocks("她的话还没说完。"),
    ruling: { suggested_actions: [], response_point: { type: "continue_allowed" } } }, { blocks: blocks(blocked) }, ok);
  await play();
  const { turn, snapshot } = await play({ command_type: "continue_narration", payload: {} });
  expect(turn.phase).toBe("committed");
  expect(snapshot.latest_blocks.at(-1)?.text).toBe(clean);
  expect(prompts).toHaveLength(3);
});
