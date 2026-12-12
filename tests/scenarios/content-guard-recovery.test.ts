import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GameRuntimePort, PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime } from "@xueluo/engine";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const rejected = "他反复摩擦对方的生殖器。";
const gate = internalFixtures.S01.proposals[0]!;
const pending = internalFixtures.S02.proposals[0]!;
const listen = { command_type: "player_action", payload: { text: "靠近前头那两个人，细听他们在怕什么。" } } as const;
let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
let sqlite: ReturnType<typeof sandbox.open>;
beforeEach(async () => {
  sandbox = await createSqliteSandbox();
  sqlite = sandbox.open();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await sandbox.dispose();
});

// Only compare story state. A failed attempt legitimately changes the job and session revision.
async function story({ campaign_id, branch_id }: PlayerSnapshot) {
  return new SqliteRepository(sqlite).transaction(async tx => {
    const branch = await tx.get<{ state: unknown; history: string[] }>("branches", campaign_id, branch_id);
    return {
      state: branch!.state, history: branch!.history,
      candidates: await tx.list("candidates", campaign_id), events: await tx.list("events", campaign_id),
    };
  });
}

async function expectClean(game: GameRuntimePort, snapshot: PlayerSnapshot) {
  const { campaign_id, branch_id } = snapshot;
  const stored = await new SqliteRepository(sqlite).exportData(campaign_id);
  // Archives omit internal diagnostics. Inspect the actual attempt, including any prompt trace.
  const attempts = await sqlite.query("SELECT payload FROM xl_attempts WHERE campaign_id=?", [campaign_id]);
  const novel = await game.exportNovelMarkdown(campaign_id, branch_id);
  const history = await game.getHistory(campaign_id, branch_id);
  const logs = vi.mocked(console.warn).mock.calls;
  expect(JSON.stringify({ snapshot, stored, attempts, novel, history, logs }).includes(rejected)).toBe(false);
}

async function simulatedHost(replies: unknown[]) {
  const prompts: string[] = [];
  const request = vi.fn(async (req: HttpRequest) => {
    const { messages } = JSON.parse(req.body!) as { messages: Array<{ role: string; content: string }> };
    prompts.push(messages.find(m => m.role === "user")!.content);
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected additional model call");
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(reply) } },
    ] }) };
  });
  const options = { http: { request }, storySource, secrets: memorySecrets() };
  const game = await createDevelopmentGameRuntime({ ...options, sqlite });
  await game.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "test", api_key: "test-only" });
  return { game, options, prompts, request };
}

it("reuses the locked die for one content rewrite and a manual recovery after reopening", async () => {
  const answer = (text: string) => ({
    blocks: [{ kind: "narration", text }], ruling: { minutes: 2, facts: ["前头两人谈到了城里的病。"], suggested_actions: [] },
  });
  const { game, options, prompts, request } = await simulatedHost([
    { blocks: gate.blocks, ruling: { decision: gate.decision } },
    answer(rejected), answer(rejected), answer("你听清前头两人谈到了城里的病。"),
  ]);
  const initial = await game.createCampaign({});
  const cid = initial.campaign_id;
  const turn_id = (await submit(game, initial, listen)).turn_id!;
  const setup = await waitState(game, cid, s => s.turn_phase === "needs_character_setup");
  const selected = await submit(game, setup, { command_type: "select_specialty", payload: { specialty_key: "cunning" } });
  const before = await story(selected.snapshot);
  const decision_id = selected.snapshot.pending_decision!.decision_id;
  await submit(game, selected.snapshot, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
  const failed = await waitTurn(game, cid, turn_id, t => t.phase === "failed" || t.phase === "committed");
  expect(failed).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" }, candidates: [],
    decision: { decision_id, status: "rolled_locked", roll_source: "tutorial_scripted" } });
  expect(request).toHaveBeenCalledTimes(3); // decision + two attempts to narrate the same roll
  expect(JSON.stringify(request.mock.calls).includes(rejected)).toBe(false);
  const locked = JSON.parse(prompts[1]!).已定判定;
  expect(locked).toMatchObject({ 骰值: failed.decision!.raw_roll, 加值: 2, 难度: 10 });
  expect(JSON.parse(prompts[2]!).已定判定).toEqual(locked);
  expect(prompts[2]).toContain("保留已成立的事实和人物意愿");
  const snapshot = await game.getPlayerState(cid);
  expect(snapshot.latest_blocks).toEqual(selected.snapshot.latest_blocks);
  expect(snapshot.allowed_commands).toContain("regenerate_latest");
  expect(await story(snapshot)).toEqual(before);
  expect((await game.getLastTurnTrace(cid))?.status).toBe("failed");
  await expectClean(game, snapshot);

  await sqlite.close();
  sqlite = sandbox.open();
  const reopened = await createDevelopmentGameRuntime({ ...options, sqlite });
  const restored = await reopened.getPlayerState(cid);
  expect(restored.pending_decision).toEqual(failed.decision);
  await submit(reopened, restored, { command_type: "regenerate_latest", payload: { turn_id } });
  const recovered = await waitTurn(reopened, cid, turn_id, t => t.phase === "committed" || t.phase === "failed");
  expect(recovered.decision).toEqual({ ...failed.decision, status: "resolved" });
  expect(recovered.candidates.map(c => c.adopted)).toEqual([true]);
  expect(request).toHaveBeenCalledTimes(4);
  expect(JSON.parse(prompts[3]!).已定判定).toEqual(locked);
  expect(prompts[3]!.includes("保留已成立的事实和人物意愿")).toBe(false);
  expect(await sqlite.query("SELECT count(*) n FROM xl_decisions WHERE campaign_id=?", [cid])).toEqual([{ n: 1 }]);
  await expectClean(reopened, await reopened.getPlayerState(cid));
});

it("keeps the unanswered question when the model fails both regeneration attempts", async () => {
  const question = "你从哪里来？";
  const bad = { blocks: [{ kind: "narration", text: rejected }], ruling: { minutes: 8, suggested_actions: [] } };
  const { game, request } = await simulatedHost([
    { blocks: [{ kind: "dialogue", speaker: "guard", text: question }],
      ruling: { response_point: { type: "npc_question_pending", question }, suggested_actions: [] } },
    bad, bad,
  ]);
  const initial = await game.createCampaign({});
  const cid = initial.campaign_id;
  const action = await submit(game, initial, { command_type: "player_action", payload: { text: "走到官差跟前候着。" } });
  const turn_id = action.turn_id!;
  const prior = await waitTurn(game, cid, turn_id, t => t.phase === "committed");
  expect(request).toHaveBeenCalledTimes(1);
  const accepted = await game.getPlayerState(cid);
  expect(accepted.response_point).toMatchObject({ type: "npc_question_pending", question });
  const before = await story(accepted);
  await submit(game, accepted, { command_type: "regenerate_latest", payload: { turn_id } });
  const turn = await waitTurn(game, cid, turn_id, t => t.phase === "committed" || t.phase === "failed");
  expect(turn).toMatchObject({ phase: "committed", job_status: "failed", error: { code: "INVALID_PROPOSAL" } });
  expect(request).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(request.mock.calls).includes(rejected)).toBe(false);
  expect(turn.candidates).toEqual(prior.candidates);
  const after = await game.getPlayerState(cid);
  expect(after.latest_blocks).toEqual(accepted.latest_blocks);
  expect(after.response_point).toEqual(accepted.response_point);
  expect(await story(after)).toEqual(before);
  await expectClean(game, after);
});

it("keeps the adopted question and an existing alternative when a fixed narrator returns a rejected regeneration", async () => {
  const question = "你可想好了？";
  const alternative: NarrativeProposal = {
    ...pending, blocks: [{ kind: "dialogue", speaker: "pianpian", text: question }],
    response_point: { type: "npc_question_pending", question },
  };
  // This narrator deliberately ignores the model's validation callback.
  const propose = vi.fn<() => Promise<NarrativeProposal>>()
    .mockResolvedValueOnce(pending).mockResolvedValueOnce(alternative)
    .mockResolvedValue({ ...pending, blocks: [{ kind: "narration", text: rejected }] });
  const game = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose } }, internalFixtures.S02.initial_state);
  const initial = await game.createCampaign({});
  const cid = initial.campaign_id;
  const action = await submit(game, initial, { command_type: "player_action", payload: { text: "问她愿不愿意听一听我的打算。" } });
  const turn_id = action.turn_id!;
  const regenerate = { command_type: "regenerate_latest", payload: { turn_id } } as const;
  await waitTurn(game, cid, turn_id, t => t.phase === "committed");
  await submit(game, await game.getPlayerState(cid), regenerate);
  const prior = await waitTurn(game, cid, turn_id, t => t.phase === "committed");
  expect(prior.candidates.map(c => c.adopted).sort()).toEqual([false, true]);
  const accepted = await game.getPlayerState(cid);
  expect(accepted.response_point).toMatchObject(pending.response_point);
  const before = await story(accepted);
  await submit(game, accepted, regenerate);
  const turn = await waitTurn(game, cid, turn_id, t => t.phase === "committed" || t.phase === "failed");
  expect(turn).toMatchObject({ phase: "committed", job_status: "failed", error: { code: "INVALID_PROPOSAL" } });
  expect(propose).toHaveBeenCalledTimes(3);
  expect(turn.candidates).toEqual(prior.candidates);
  const after = await game.getPlayerState(cid);
  expect(after.latest_blocks).toEqual(accepted.latest_blocks);
  expect(after.response_point).toEqual(accepted.response_point);
  expect(await story(after)).toEqual(before);
  await expectClean(game, after);
  const adopted = await submit(game, after, { command_type: "adopt_candidate",
    payload: { candidate_id: prior.candidates.find(c => !c.adopted)!.candidate_id } });
  expect(adopted.snapshot.response_point).toMatchObject(alternative.response_point);
});

it.each([
  ["pending question", { ...pending, response_point: { type: "npc_question_pending", question: rejected } }],
  ["legacy memory", { ...pending, events: [{ type: "npc_learned", npc: "pianpian", source: "observed_in_scene", fact: rejected }] }],
  ["decision stakes", { ...gate, decision: { ...gate.decision!, failure_stakes: rejected } }],
] satisfies [string, NarrativeProposal][])("rejects a fixed narrator's unsafe %s before preview or storage", async (_, proposal) => {
  const propose = vi.fn(async () => proposal);
  const initialState = proposal.decision ? internalFixtures.S01.initial_state : internalFixtures.S02.initial_state;
  const game = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose } }, { ...initialState, player_specialty: "cunning" });
  const initial = await game.createCampaign({});
  const before = await story(initial);
  const cid = initial.campaign_id;
  const action = await submit(game, initial, proposal.decision ? listen :
    { command_type: "player_action", payload: { text: "等她开口。" } });
  const turn = await waitTurn(game, cid, action.turn_id!, t => t.phase !== "accepted" && t.phase !== "generating");
  expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" }, decision: null, candidates: [] });
  expect(propose).toHaveBeenCalledTimes(1);
  const after = await game.getPlayerState(cid);
  expect(after.pending_decision).toBeNull();
  expect(after.response_point).toEqual(initial.response_point);
  expect(after.latest_blocks).toEqual(initial.latest_blocks);
  expect(await story(after)).toEqual(before);
  expect(await sqlite.query("SELECT id FROM xl_decisions WHERE campaign_id=?", [cid])).toEqual([]);
  await expectClean(game, after);
});
