import { expect, it, vi } from "vitest";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createGameRuntime } from "@xueluo/engine";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import type { CandidateRow } from "../../packages/engine/src/runtime/records.js";
import { command, expectPromptRepair, memorySecrets, offlineHttp, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

it.each(["anthropic", "openai_compatible"] as const)("keeps %s reasoning out of committed Writer and Extractor data", async provider => {
  const sandbox = await createSqliteSandbox();
  try {
    const sqlite = sandbox.open();
    const prose = "近处有人掸掉了肩上的雪。";
    const privateDraft = "思考草稿：这句话必须被丢弃";
    const answers = [
      { blocks: [{ kind: "narration", text: prose }] },
      { events: [], response_point: { type: "free_action" } },
    ];
    const request = vi.fn(async (_request: HttpRequest) => {
      const answer = JSON.stringify(answers.shift());
      const body = provider === "anthropic"
        ? { stop_reason: "end_turn", content: [{ type: "thinking", thinking: privateDraft }, { type: "text", text: answer }] }
        : { choices: [{ finish_reason: "stop", message: { content: "<think>" + privateDraft + "</think>\n" + answer } }] };
      return { status: 200, headers: {}, text: JSON.stringify(body) };
    });
    const runtime = await createGameRuntime({ sqlite, http: { request }, secrets: memorySecrets(), storySource });
    await runtime.saveModelConfig({ provider, base_url: "https://example.test", model: "test", api_key: "test-only" });
    const initial = await runtime.createCampaign({});
    const action = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我看看队伍前边。" } });
    const turn = await waitTurn(runtime, initial.campaign_id, action.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.phase).toBe("committed");
    expect(request).toHaveBeenCalledTimes(2);
    const snapshot = await runtime.getPlayerState(initial.campaign_id);
    expect(snapshot.latest_blocks).toEqual(expect.arrayContaining([expect.objectContaining({ text: prose })]));
    const stored = await sqlite.query("SELECT payload FROM xl_candidates WHERE campaign_id=?", [initial.campaign_id]);
    expect(JSON.stringify({ snapshot, turn, stored })).not.toMatch(/<think>|思考草稿/u);
  } finally {
    await sandbox.dispose();
  }
});

it("repairs the tutorial proposal and commits the locked GM roll without another model request", async () => {
  const sandbox = await createSqliteSandbox();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const sqlite = sandbox.open();
    const prompts: Array<{ system: string; user: string }> = [];
    const { blocks: _blocks, ...initialForm } = internalFixtures.S01.proposals[0]!;
    const blocks = [{ kind: "narration", text: "队伍里的人声一阵紧似一阵，眼前两人的声音仍隔在另一层风里。" }];
    const answers = [
      JSON.stringify({ blocks }),
      JSON.stringify({ events: [], response_point: { type: "free_action" } }),
      JSON.stringify({ ...initialForm, sources: [] }),
    ];
    const request = async (req: HttpRequest) => {
      const { messages } = JSON.parse(req.body!) as { messages: Array<{ role: string; content: string }> };
      prompts.push({ system: messages.find(m => m.role === "system")!.content, user: messages.find(m => m.role === "user")!.content });
      return { status: 200, headers: {}, text: JSON.stringify({ choices: [
        { finish_reason: "stop", message: { content: answers.shift() } },
      ] }) };
    };
    const runtime = await createGameRuntime({ sqlite, http: { request }, secrets: memorySecrets(), storySource });
    await runtime.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "test", api_key: "test-only" });
    const initial = await runtime.createCampaign({});
    const cid = initial.campaign_id;
    expect(initial.allowed_commands).toEqual(["confirm_intro", "skip_intro", "player_action", "ooc_question"]);
    const action = await submit(runtime, initial, { command_type: "player_action", payload: { text: "靠近前头那两个人，细听他们在怕什么。" } });
    const setup = await waitState(runtime, cid, s => s.turn_phase === "needs_character_setup");
    expect(setup.allowed_commands).toEqual(["select_specialty", "player_action", "backtrack_to_turn", "activate_branch"]);
    const selected = await submit(runtime, setup, { command_type: "select_specialty", payload: { specialty_key: "cunning" } });
    const decision_id = selected.snapshot.pending_decision!.decision_id;
    expect(selected.snapshot.pending_decision).toMatchObject({ difficulty_dc: 10, bonus: 2, specialty_key: "cunning" });
    expect(selected.snapshot.allowed_commands).toEqual([
      "confirm_decision_gm_roll", "choose_player_self_roll", "submit_player_roll", "cancel_decision", "player_action", "backtrack_to_turn", "activate_branch",
    ]);
    expect(selected.snapshot.latest_blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "narration", text: expect.stringContaining("侧耳") }),
    ]));
    expect((await runtime.getTurn(cid, action.turn_id!)).candidates).toEqual([]);
    const roll = command(selected.snapshot, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    const receipt = await runtime.submitCommand(cid, roll);
    expect(receipt.ok).toBe(true);
    expect(await runtime.submitCommand(cid, roll)).toEqual(receipt);
    const turn = await waitTurn(runtime, cid, action.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.phase).toBe("committed");
    expect(turn.decision).toMatchObject({ decision_id, status: "resolved", succeeded: true, roll_source: "tutorial_scripted" });
    expect(prompts.map(({ system }) => system.match(/^【[^】]+】/u)?.[0])).toEqual([
      "【正文生成】", "【协议提取】", "【协议提取】",
    ]);
    expect(expectPromptRepair(prompts[1]!.user, prompts[2]!.user)).toContain("本轮玩家已主动细听");
    expect(prompts[2]!.system).toBe(prompts[1]!.system);
    const snapshot = await runtime.getPlayerState(cid);
    expect(snapshot.latest_blocks.some(block => block.kind === "narration" && block.text.includes("旗人十个里头要死八九个"))).toBe(true);
    expect(snapshot.latest_blocks.filter(block => block.kind === "decision_result")).toEqual([
      expect.objectContaining({ decision_snapshot: turn.decision }),
    ]);
    expect(turn.candidates).toHaveLength(1);
    const counts = await sqlite.query(
      "SELECT (SELECT count(*) FROM xl_decisions WHERE campaign_id=?) rolls, " +
      "(SELECT count(*) FROM xl_attempts WHERE campaign_id=?) attempts", [cid, cid]);
    expect(counts).toEqual([{ rolls: 1, attempts: 2 }]); // decision proposal + its resolution
    expect(turn.candidates.filter(c => c.adopted)).toHaveLength(1);
    const diagnostics = await sqlite.query<{ status: string; internal_reason: string }>(
      "SELECT json_extract(payload,'$.status') AS status, json_extract(payload,'$.internal_reason') AS internal_reason " +
      "FROM xl_attempts WHERE campaign_id=? AND json_type(payload,'$.internal_reason') IS NOT NULL ORDER BY rowid", [cid]);
    expect(diagnostics).toEqual([
      { status: "succeeded", internal_reason: expect.stringContaining("missed gate eavesdropping decision") },
    ]);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(turn).not.toHaveProperty("internal_reason");
    for (let i = 0; i < 2; i++) {
      const current = await runtime.getPlayerState(cid);
      await submit(runtime, current, { command_type: "regenerate_latest", payload: { turn_id: action.turn_id! } });
      const rewritten = await waitTurn(runtime, cid, action.turn_id!, turn => turn.phase === "committed");
      expect(rewritten.candidates).toEqual(turn.candidates);
    }
    expect(await sqlite.query(
      "SELECT json_extract(payload,'$.event.type') type FROM xl_events WHERE turn_id=? ORDER BY rowid", [action.turn_id],
    )).toEqual([{ type: "specialty_selected" }, { type: "player_observed" }, { type: "tutorial_used" }, { type: "response_point_set" }]);
    expect(prompts).toHaveLength(3);
    const imported = await runtime.importSaveArchive(await runtime.exportSaveArchive(cid));
    if (!imported.ok) throw new Error(imported.error.code);
    expect((await runtime.getPlayerState(imported.campaign_id)).latest_blocks.find(block => block.kind === "decision_result")?.decision_snapshot)
      .toEqual(turn.decision);
    const repo = new SqliteRepository(sqlite);
    const modified = await repo.exportData(cid);
    const resultBlock = modified.tables.candidates.flatMap(row => (row.value as CandidateRow).blocks)
      .find(block => block.decision_snapshot)!;
    const result = resultBlock.decision_snapshot!;
    const raw_roll = result.raw_roll === 18 ? 17 : 18;
    resultBlock.decision_snapshot = { ...result, raw_roll, total: raw_roll + result.bonus };
    await expect(repo.importData(modified, "corrupt_tutorial_roll")).rejects.toThrow("differs from the locked die");
  } finally {
    warning.mockRestore();
    await sandbox.dispose();
  }
});

it("recovers a failed local tutorial commit after reopening with the original player roll and no model", async () => {
  const sandbox = await createSqliteSandbox();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const sqlite = sandbox.open();
    const gate = internalFixtures.S01;
    const propose = vi.fn(async () => structuredClone(gate.proposals[0]!));
    const options = { http: offlineHttp, storySource, secrets: memorySecrets() };
    const runtime = await createFixtureRuntime({ ...options, sqlite, narrator: { propose } }, {
      ...gate.initial_state, player_specialty: "cunning",
    });
    const initial = await runtime.createCampaign({});
    const cid = initial.campaign_id;
    const action = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我偷听前面两个人。" } });
    const turn_id = action.turn_id!;
    const proposed = await waitState(runtime, cid, state => state.turn_phase === "awaiting_decision_confirmation");
    const decision_id = proposed.pending_decision!.decision_id;
    await submit(runtime, proposed, { command_type: "choose_player_self_roll", payload: { decision_id } });
    const rolling = await waitState(runtime, cid, state => state.pending_decision?.status === "awaiting_player_roll");
    expect(rolling.allowed_commands).toEqual(["submit_player_roll", "cancel_decision", "activate_branch"]);
    sqlite.setFaultHook(({ operation, phase, sql }) => {
      if (operation === "run" && phase === "after" && sql?.includes("INSERT INTO xl_candidates")) {
        throw new Error("Injected tutorial candidate write failure");
      }
    });
    await submit(runtime, rolling, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: 1 } });
    const failed = await waitTurn(runtime, cid, turn_id, turn => turn.phase === "failed");
    expect(failed.decision).toMatchObject({ decision_id, raw_roll: 1, total: 3, succeeded: false, status: "rolled_locked" });
    expect(failed.candidates.some(candidate => candidate.adopted)).toBe(false);
    expect((await runtime.getPlayerState(cid)).allowed_commands).toEqual(["regenerate_latest", "activate_branch"]);
    expect(propose).toHaveBeenCalledTimes(1);
    await sqlite.close();

    const recoveredSqlite = sandbox.open();
    const reopened = await createGameRuntime({ ...options, sqlite: recoveredSqlite });
    const restored = await reopened.getPlayerState(cid);
    await submit(reopened, restored, { command_type: "regenerate_latest", payload: { turn_id } });
    const committed = await waitTurn(reopened, cid, turn_id, turn => turn.phase === "committed" || turn.phase === "failed");
    expect(committed.phase).toBe("committed");
    expect(committed.decision).toMatchObject({
      decision_id, raw_roll: 1, total: 3, succeeded: false, status: "resolved", roll_source: "player_self_report",
    });
    expect(await recoveredSqlite.query("SELECT raw_roll FROM xl_decisions WHERE campaign_id=?", [cid])).toEqual([{ raw_roll: 1 }]);
    expect(await recoveredSqlite.query<{ type: string }>(
      "SELECT json_extract(payload,'$.event.type') AS type FROM xl_events WHERE campaign_id=? " +
      "AND json_extract(payload,'$.turn_id')=? ORDER BY rowid", [cid, turn_id],
    )).toEqual([{ type: "tutorial_used" }, { type: "response_point_set" }]);
    const result = (await reopened.getPlayerState(cid)).latest_blocks.map(block => block.text).join("\n");
    expect(result).toContain("两个人已经收了声");
    expect(result).not.toContain("八九");
  } finally {
    warning.mockRestore();
    await sandbox.dispose();
  }
});
