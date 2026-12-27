import { afterEach, describe, expect, it, vi } from "vitest";

import { SaveArchiveBundleSchema, StreamEventSchema, type GameRuntimePort, type StreamEvent } from "@xueluo/contracts";
import type { Narrator, NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { createGameRuntime } from "@xueluo/engine";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { ModelError } from "../../packages/engine/src/providers/index.js";
import { command, deferred, memorySecrets, offlineHttp, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const fixture = internalFixtures.S04;
const sandboxes: Awaited<ReturnType<typeof createSqliteSandbox>>[] = [];
const unsubs: (() => void)[] = [];
afterEach(async () => {
  unsubs.splice(0).forEach((unsubscribe) => unsubscribe());
  await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.dispose()));
});

const prose = "你听清两人议论出痘，旗人十个里头要死八九个，汉人也要死三四个，城门因此加了查验。";
const resultProposal = (text = prose): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events: [],
  response_point: { type: "free_action" }, sources: ["00§5.1"],
});

function ordinaryHearing(onRoll: (context: StoryContext, signal?: AbortSignal) => Promise<NarrativeProposal>): Narrator {
  return {
    async propose(context, signal) {
      if (context.decision?.raw_roll != null) {
        return onRoll(context, signal);
      }
      const proposal = structuredClone(fixture.proposals[0]!);
      return { ...proposal, decision: { ...proposal.decision!, kind: "ordinary" } };
    },
  };
}

async function boot(narrator: Narrator, initialState = fixture.initial_state) {
  const sandbox = await createSqliteSandbox();
  sandboxes.push(sandbox);
  const sqlite = sandbox.open();
  const secrets = memorySecrets();
  const shared = { http: offlineHttp, secrets, storySource };
  const runtime = await createFixtureRuntime({ ...shared, narrator, sqlite }, initialState);
  const initial = await runtime.createCampaign({ title: "本地恢复测试" });
  return { runtime, initial, sandbox, sqlite, shared };
}

async function prepare(runtime: GameRuntimePort, initial: Awaited<ReturnType<GameRuntimePort["getPlayerState"]>>) {
  await submit(runtime, initial, { command_type: "player_action", payload: { text: "我想偷听前面两个人。" } });
  const proposal = await waitState(runtime, initial.campaign_id, (state) => state.turn_phase === "awaiting_decision_confirmation");
  if (!proposal.pending_decision || !proposal.turn_id) {
    throw new Error("Expected the original hearing decision");
  }
  const { decision_id } = proposal.pending_decision;
  return { proposal, decision_id, turnId: proposal.turn_id };
}

describe("S04 runtime faults against real SQLite", () => {
  it("reads a long branch in bounded batches and checks cursors against adopted blocks", async () => {
    const { runtime, initial, sqlite } = await boot({ async propose(ctx) {
      return { ...resultProposal(), blocks: Array.from({ length: 5 }, (_, i) =>
        ({ kind: "narration" as const, text: "门外有脚步声。" + ctx.state_version + "-" + i })) };
    } });
    const cid = initial.campaign_id, bid = initial.branch_id;
    let current = initial;
    const ids: string[] = [];
    for (let i = 0; i < 42; i++) {
      const sent = await submit(runtime, current, { command_type: "player_action", payload: { text: "我听一听。" } });
      for (let tries = 0; tries < 200; tries++) {
        await new Promise<void>(resolve => setImmediate(resolve));
        current = await runtime.getPlayerState(cid);
        if (current.turn_id === sent.turn_id && current.turn_phase === "committed") break;
      }
      expect(current.turn_phase).toBe("committed");
      ids.push(...current.latest_blocks.map(block => block.block_id));
    }
    expect(ids).toHaveLength(252);
    const cursor = { block_id: ids[220]!, branch_id: bid, block_offset: 1 };
    await runtime.saveReadingCursor(cid, "pe", cursor);
    let reads = 0;
    sqlite.setFaultHook(({operation,phase,sql}) => {
      if (operation === "query" && phase === "before" && sql?.includes("xl_candidates")) reads++;
    });
    expect((await runtime.getPlayerState(cid, "pe")).reading_cursor).toEqual(cursor);
    expect(reads).toBeLessThanOrEqual(2);
    reads = 0;
    const actual: string[] = [];
    let after: string | undefined;
    do {
      const page = await runtime.getHistory(cid, bid, after, 63);
      actual.push(...page.blocks.map(block => block.block_id));
      after = page.next_cursor ?? undefined;
    } while (after && actual.length <= ids.length);
    expect(actual).toEqual(ids);
    expect(reads).toBeLessThanOrEqual(8);
    const missing = cursor.block_id.replace(/_\d+$/, "_999");
    await expect(runtime.getHistory(cid, bid, missing, 5)).rejects.toMatchObject({detail:{code:"STATE_CONFLICT"}});
    await expect(runtime.saveReadingCursor(cid, "pe", {...cursor, block_id: missing})).rejects.toMatchObject({detail:{code:"FORBIDDEN"}});
  });

  it("times out an unresponsive generation once, then keeps only the player's successful retry", async () => {
    const started = deferred<AbortSignal>();
    const late = deferred<NarrativeProposal>();
    let calls = 0;
    const { runtime, initial, sqlite } = await boot({ async propose(_ctx, signal) {
      if (++calls === 1) {
        started.resolve(signal!);
        return late.promise;
      }
      return resultProposal("守卫向你点了点头。");
    } });
    const cid = initial.campaign_id;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await submit(runtime, initial, { command_type: "player_action", payload: { text: "我看向守卫。" } });
      const signal = await started.promise;
      await vi.advanceTimersByTimeAsync(240_000);
      expect(signal.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
    const failed = await waitState(runtime, cid, s => s.turn_phase === "failed");
    const tid = failed.turn_id!;
    expect(failed.allowed_commands).toContain("regenerate_latest");
    expect((await runtime.getTurn(cid, tid)).error?.message).toContain("等待时间过长");
    expect(failed.state_version).toBe(initial.state_version);
    expect(calls).toBe(1);
    await submit(runtime, failed, { command_type: "regenerate_latest", payload: { turn_id: tid } });
    await waitState(runtime, cid, s => s.turn_phase === "committed");
    late.resolve(resultProposal("迟到的上一份结果。"));
    await new Promise<void>(resolve => setImmediate(resolve));
    const turn = await runtime.getTurn(cid, tid);
    expect(turn.candidates).toHaveLength(1);
    expect(turn.candidates[0]!.blocks.at(-1)?.text).toBe("守卫向你点了点头。");
    expect(calls).toBe(2);
    expect(await sqlite.query(
      "SELECT json_extract(payload,'$.diagnostics.failure') failure, json_extract(payload,'$.diagnostics.stage') stage " +
      "FROM xl_attempts WHERE campaign_id=? ORDER BY rowid", [cid]
    )).toEqual([{failure: "timeout", stage: "context"}, {failure: null, stage: "done"}]);
  });

  it.each(["command", "commit", "ack"] as const)("recovers a temporary SQLite lock at %s without repeating the story", async stage => {
    const narrator = { propose: vi.fn(async () => resultProposal("你在门边等了一会。")) };
    const { runtime, initial, sqlite } = await boot(narrator);
    const cid = initial.campaign_id;
    const request = command(initial, { command_type: "player_action", payload: { text: "我等着。" } });
    let injected = false;
    sqlite.setFaultHook(({ operation, phase, sql }) => {
      const hit = stage === "ack" ? operation === "commit" && phase === "after" :
        operation === "run" && phase === "before" && sql?.includes(stage === "command" ? "INSERT INTO xl_operations" : "INSERT INTO xl_candidates");
      if (!hit || injected) return;
      injected = true;
      throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
    });
    const accepted = await runtime.submitCommand(cid, request);
    if (!accepted.ok) throw new Error(accepted.error.code);
    const turn = await waitTurn(runtime, cid, accepted.turn_id!, t => t.phase === "committed");
    expect(injected).toBe(true);
    expect(await runtime.submitCommand(cid, request)).toEqual(accepted);
    expect(turn.candidates).toHaveLength(1);
    expect(narrator.propose).toHaveBeenCalledTimes(1);
    expect(await sqlite.query("SELECT id FROM xl_operations WHERE campaign_id=?", [cid])).toHaveLength(1);
  });

  it("retries busy snapshot reads but does not retry a damaged database or expose raw errors", async () => {
    const { runtime, initial, sqlite } = await boot({ propose: async () => resultProposal() });
    let attempts = 0;
    sqlite.setFaultHook(({ operation, phase }) => {
      if (operation === "query" && phase === "before" && attempts++ === 0) {
        throw Object.assign(new Error("hidden driver detail"), { code: "SQLITE_LOCKED_SHAREDCACHE" });
      }
    });
    expect(await runtime.getPlayerState(initial.campaign_id)).toEqual(initial);
    expect(attempts).toBeGreaterThan(1);
    attempts = 0;
    sqlite.setFaultHook(({ operation, phase }) => {
      if (operation === "query" && phase === "before") {
        attempts++;
        throw Object.assign(new Error("hidden driver detail"), { code: "SQLITE_CORRUPT" });
      }
    });
    await expect(runtime.getPlayerState(initial.campaign_id)).rejects.toMatchObject({
      detail: { code: "STORAGE_ERROR", recovery: "none", retryable: false, message: expect.stringContaining("完整性") },
    });
    expect(attempts).toBe(1);
    sqlite.setFaultHook();
    expect(await runtime.getPlayerState(initial.campaign_id)).toEqual(initial);
  });

  it("identifies missing story resources and recovers the same pending turn after reopening", async () => {
    const narrator = { propose: vi.fn(async () => resultProposal("门边有人。")) };
    narrator.propose.mockRejectedValueOnce(new ModelError("GENERATION_FAILED", "story context source: STORY_SOURCE_UNAVAILABLE"));
    const { runtime, initial, sqlite, sandbox, shared } = await boot(narrator);
    const cid = initial.campaign_id;
    await submit(runtime, initial, { command_type: "player_action", payload: { text: "我等着。" } });
    const failed = await waitState(runtime, cid, s => s.turn_phase === "failed");
    expect(failed.state_version).toBe(initial.state_version);
    const tid = failed.turn_id!;
    expect((await runtime.getTurn(cid, tid)).error).toMatchObject({
      code: "GENERATION_FAILED", recovery: "get_turn", message: expect.stringContaining("剧本"),
    });
    await sqlite.close();
    const reopened = await createFixtureRuntime({ ...shared, sqlite: sandbox.open(), narrator }, fixture.initial_state);
    const ready = await reopened.getPlayerState(cid);
    expect(ready.turn_id).toBe(tid);
    await submit(reopened, ready, { command_type: "regenerate_latest", payload: { turn_id: tid } });
    const completed = await waitTurn(reopened, cid, tid, t => t.phase === "committed");
    expect(completed.error).toBeNull();
    expect(completed.candidates).toHaveLength(1);
  });

  it.each(["before", "after"] as const)("recovers a lost worker claim %s COMMIT without another action or model call", async faultPhase => {
    const narrator = { propose: vi.fn(async () => resultProposal("你在门边等了一会。")) };
    const { runtime, initial, sqlite } = await boot(narrator);
    let claiming = false;
    let injected = false;
    sqlite.setFaultHook(({ operation, phase, sql }) => {
      if (operation === "run" && sql?.includes("INSERT INTO xl_attempts")) claiming = true;
      if (claiming && !injected && operation === "commit" && phase === faultPhase) {
        injected = true;
        throw new Error("Interrupted job claim");
      }
    });
    const request = command(initial, { command_type: "player_action", payload: { text: "我在门边等着。" } });
    const [action, duplicate] = await Promise.all([
      runtime.submitCommand(initial.campaign_id, request), runtime.submitCommand(initial.campaign_id, request),
    ]);
    expect(duplicate).toEqual(action);
    if (!action.ok) throw new Error(action.error.code);
    const turn = await waitTurn(runtime, initial.campaign_id, action.turn_id!, turn => turn.phase === "committed");
    expect(injected).toBe(true);
    expect(turn.job_status).toBe("succeeded");
    expect(narrator.propose).toHaveBeenCalledTimes(1);
    expect(turn.candidates).toHaveLength(1);
    const attempts = await sqlite.query("SELECT json_extract(payload,'$.status') AS status FROM xl_attempts WHERE campaign_id=?", [initial.campaign_id]);
    expect(attempts).toEqual([{ status: "succeeded" }]);
  });

  it("offers regeneration when repeated claim writes fail, retaining the already locked die", async () => {
    const { runtime, initial, sqlite } = await boot(ordinaryHearing(async () => resultProposal()));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    sqlite.setFaultHook(({ operation, phase, sql }) => {
      if (operation === "run" && phase === "before" && sql?.includes("INSERT INTO xl_attempts")) {
        throw new Error("Attempt storage unavailable");
      }
    });
    await submit(runtime, proposal, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: 15 } });
    const failed = await waitTurn(runtime, cid, turnId, turn => turn.phase === "failed");
    expect(failed).toMatchObject({ job_status: "failed", error: { code: "STORAGE_ERROR", recovery: "get_turn" }, decision: { raw_roll: 15 } });
    sqlite.setFaultHook();
    const ready = await runtime.getPlayerState(cid);
    expect(ready.allowed_commands).toContain("regenerate_latest");
    await submit(runtime, ready, { command_type: "regenerate_latest", payload: { turn_id: turnId } });
    const result = await waitTurn(runtime, cid, turnId, turn => turn.phase === "committed");
    expect(result.decision).toMatchObject({ decision_id, raw_roll: 15, status: "resolved" });
  });

  it("returns the existing operation on re-delivery and rejects its payload change", async () => {
    const { runtime, initial, sqlite } = await boot(ordinaryHearing(async () => resultProposal()));
    const cid = initial.campaign_id;
    const action = command(initial, { command_type: "player_action", payload: { text: "我想偷听前面两个人。" } });
    const lostResponse = await runtime.submitCommand(cid, action);
    const originalTurn = await waitState(runtime, cid, ({ turn_phase }) => turn_phase === "awaiting_decision_confirmation");
    const replay = await runtime.submitCommand(cid, action);
    expect(replay).toMatchObject({ ok: true, operation_id: action.operation_id, turn_id: originalTurn.turn_id });
    expect(lostResponse.ok).toBe(true);
    const changed = { ...action, payload: { text: "我不听，转身离开。" } } as typeof action;
    expect(await runtime.submitCommand(cid, changed)).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_PAYLOAD_MISMATCH" } });
    expect(await sqlite.query("SELECT COUNT(*) AS quantity FROM xl_turns WHERE campaign_id=?", [cid])).toEqual([{ quantity: 1 }]);
  });

  it.each(["before", "after"] as const)("reconciles a lost command acknowledgement %s COMMIT against its durable receipt", async faultPhase => {
    const narrator = { propose: vi.fn(async () => resultProposal("你在门边等了一会。")) };
    const { runtime, initial, sqlite } = await boot(narrator);
    const cid = initial.campaign_id;
    const action = command(initial, { command_type: "player_action", payload: { text: "我在门边等着。" } });
    sqlite.setFaultHook(({ operation, phase }) => {
      if (operation === "commit" && phase === faultPhase) {
        sqlite.setFaultHook();
        throw new Error("Lost command acknowledgement");
      }
    });
    const first = await runtime.submitCommand(cid, action);
    if (faultPhase === "before") {
      expect(first).toMatchObject({ ok: false, error: { code: "STORAGE_ERROR" } });
      expect(await runtime.getPlayerState(cid)).toEqual(initial);
      expect(narrator.propose).not.toHaveBeenCalled();
    } else {
      expect(first).toMatchObject({ ok: true, status: "accepted" });
      if (!first.ok) throw new Error("Committed action missing");
      await waitTurn(runtime, cid, first.turn_id!, turn => turn.phase === "committed");
    }
    const replay = await runtime.submitCommand(cid, action);
    if (!replay.ok) throw new Error(replay.error.code);
    if (first.ok) expect(replay).toEqual(first);
    await waitTurn(runtime, cid, replay.turn_id!, turn => turn.phase === "committed");
    expect(narrator.propose).toHaveBeenCalledTimes(1);
  });

  it("does not start a later regeneration when reconciling an older stop on the same turn", async () => {
    const priorOutput = deferred<NarrativeProposal>();
    const priorStarted = deferred<AbortSignal>();
    const oldNarrator = { propose: vi.fn(async (_context: StoryContext, signal?: AbortSignal) => {
      priorStarted.resolve(signal!);
      return priorOutput.promise;
    }) };
    const { runtime, initial, sqlite, shared } = await boot(oldNarrator);
    const action = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我在门边等着。" } });
    const oldSignal = await priorStarted.promise;
    const narrator = { propose: vi.fn(async () => resultProposal("这次你等到了回音。")) };
    const reloaded = await createFixtureRuntime({ ...shared, sqlite, narrator }, fixture.initial_state);
    const cid = initial.campaign_id;
    const turnId = action.turn_id!;
    const current = await runtime.getPlayerState(cid);
    const stop = command(current, { command_type: "stop_generation", payload: { turn_id: turnId } });
    const transact = sqlite.transaction.bind(sqlite);
    const delayed = vi.spyOn(sqlite, "transaction");
    const stopWritten = deferred<void>();
    const loseStopAck = deferred<void>();
    delayed.mockImplementationOnce(async work => {
      await transact(work);
      stopWritten.resolve();
      await loseStopAck.promise;
      throw new Error("Lost stop acknowledgement");
    });
    const stopping = runtime.submitCommand(cid, stop);
    await stopWritten.promise;
    const stopped = await reloaded.getPlayerState(cid);
    const regenerated = deferred<void>();
    const releaseAck = deferred<void>();
    delayed.mockImplementationOnce(async work => {
      const result = await transact(work);
      regenerated.resolve();
      await releaseAck.promise;
      return result;
    });
    const replacement = submit(reloaded, stopped, { command_type: "regenerate_latest", payload: { turn_id: turnId } });
    await regenerated.promise;
    loseStopAck.resolve();
    const receipt = await stopping;
    releaseAck.resolve();
    await replacement;
    priorOutput.resolve(resultProposal("上一次生成的晚到结果。"));
    const settled = await waitTurn(reloaded, cid, turnId, turn => turn.phase === "committed");
    expect(receipt).toMatchObject({ ok: true, snapshot: { turn_phase: "stopped" } });
    expect(oldSignal.aborted).toBe(true);
    expect(oldNarrator.propose).toHaveBeenCalledTimes(1);
    expect(narrator.propose).toHaveBeenCalledTimes(1);
    expect(settled.candidates).toHaveLength(1);
    expect(settled.candidates[0]?.blocks.at(-1)?.text).toBe("这次你等到了回音。");
    delayed.mockRestore();
  });

  it("persists the recorded die before timeout and reuses it after restart", async () => {
    const failure = deferred<NarrativeProposal>();
    const modelStarted = deferred<StoryContext>();
    const setup = await boot(ordinaryHearing((context) => {
      modelStarted.resolve(context);
      return failure.promise;
    }));
    const { runtime, initial, sqlite, sandbox, shared } = setup;
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    const confirmation = await submit(runtime, proposal, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    const first = await modelStarted.promise;
    expect(first.decision).toMatchObject({ decision_id, roll_source: "standard_random" });
    const roll = first.decision?.raw_roll;
    expect(await sqlite.query("SELECT raw_roll FROM xl_decisions WHERE campaign_id=? AND id=?", [cid, decision_id])).toEqual([{ raw_roll: roll }]);
    expect((await runtime.getTurn(cid, turnId)).decision?.raw_roll).toBe(roll);

    failure.reject(new Error("INJECTED_MODEL_TIMEOUT_PRIVATE_TRACE"));
    const failed = await waitTurn(runtime, cid, turnId, ({ phase }) => phase === "failed");
    expect(failed.decision?.raw_roll).toBe(roll);
    expect(JSON.stringify(failed)).not.toContain("INJECTED_MODEL_TIMEOUT_PRIVATE_TRACE");
    await sqlite.close();

    const retried = deferred<StoryContext>();
    const reopened = await createFixtureRuntime({
      ...shared, sqlite: sandbox.open(), narrator: ordinaryHearing(async (context) => {
        retried.resolve(context);
        return resultProposal();
      }),
    }, fixture.initial_state);
    const resumed = await reopened.getPlayerState(cid);
    await submit(reopened, resumed, { command_type: "regenerate_latest", payload: { turn_id: confirmation.turn_id! } });
    expect((await retried.promise).decision?.raw_roll).toBe(roll);
    const committed = await waitTurn(reopened, cid, turnId, ({ phase }) => phase === "committed");
    expect(committed.decision).toMatchObject({ decision_id, raw_roll: roll });
  });

  it("restores self-roll mode after reopening and does not lock a die until a player reports it", async () => {
    const { runtime, initial, sqlite, sandbox, shared } = await boot(ordinaryHearing(async () => resultProposal()));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    await submit(runtime, proposal, { command_type: "choose_player_self_roll", payload: { decision_id } });
    const waiting = await runtime.getPlayerState(cid);
    expect(waiting.pending_decision).toMatchObject({ status: "awaiting_player_roll", raw_roll: null });
    await sqlite.close();

    const reopened = await createFixtureRuntime({
      ...shared, sqlite: sandbox.open(), narrator: ordinaryHearing(async () => resultProposal()),
    }, fixture.initial_state);
    const restored = await reopened.getPlayerState(cid);
    expect(restored.pending_decision).toEqual(waiting.pending_decision);
    expect(restored.event_cursor).toBe(waiting.event_cursor);

    const report = command(restored, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: 8 } });
    const [first, duplicate] = await Promise.all([
      reopened.submitCommand(cid, report), reopened.submitCommand(cid, report),
    ]);
    expect(first).toEqual(duplicate);
    const completed = await waitTurn(reopened, cid, turnId, ({ phase }) => phase === "committed");
    expect(completed.decision).toMatchObject({ decision_id, raw_roll: 8, total: 10, succeeded: true, roll_source: "player_self_report" });
  });

  it("rolls back the result, event version, and outbox together on a pre-COMMIT write fault", async () => {
    const modelStarted = deferred<void>();
    const output = deferred<NarrativeProposal>();
    const { runtime, initial, sqlite } = await boot(ordinaryHearing(() => {
      modelStarted.resolve();
      return output.promise;
    }));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    await submit(runtime, proposal, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    await modelStarted.promise;
    const locked = await runtime.getPlayerState(cid);
    const currentRoll = (await runtime.getTurn(cid, turnId)).decision?.raw_roll;
    let faults = 0;
    const rolledBack = deferred<void>();
    sqlite.setFaultHook(({ operation, phase, sql }) => {
      if (operation === "run" && phase === "after" && sql?.includes("INSERT INTO xl_outbox") && faults++ === 0) {
        rolledBack.resolve();
        throw new Error("injected after outbox insert but before COMMIT");
      }
    });
    output.resolve(resultProposal());
    await rolledBack.promise;
    sqlite.setFaultHook();
    expect(faults).toBeGreaterThan(0);
    expect((await runtime.getPlayerState(cid)).state_version).toBe(locked.state_version);
    expect((await runtime.getTurn(cid, turnId)).decision?.raw_roll).toBe(currentRoll);
    const history = await runtime.getHistory(cid, locked.branch_id);
    expect(history.blocks.some((block) => block.turn_id === turnId)).toBe(false);
    const committed = await sqlite.query<{payload: string}>(
      "SELECT payload FROM xl_outbox WHERE campaign_id=? AND json_extract(payload, '$.type')='turn_committed'",
      [cid],
    );
    expect(committed.every((row) => StreamEventSchema.parse(JSON.parse(row.payload)).cursor <= locked.event_cursor)).toBe(true);
    const failed = await waitTurn(runtime, cid, turnId, ({ phase }) => phase === "failed");
    expect(failed.decision?.raw_roll).toBe(currentRoll);
    const current = await runtime.getPlayerState(cid);
    await submit(runtime, current, { command_type: "regenerate_latest", payload: { turn_id: turnId } });
    const recovery = await waitTurn(runtime, cid, turnId, ({ phase }) => phase === "committed");
    expect(recovery.decision?.raw_roll).toBe(currentRoll);
    const recovered = await runtime.getHistory(cid, current.branch_id);
    expect(recovered.blocks.filter((block) => block.turn_id === turnId && block.kind === "decision_result")).toHaveLength(1);
  });

  it("replays committed notifications after absence and reports completion to a late stop", async () => {
    const { runtime, initial, sqlite, sandbox, shared } = await boot(ordinaryHearing(async () => resultProposal()));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    const cursor = proposal.event_cursor;
    await submit(runtime, proposal, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    await waitTurn(runtime, cid, turnId, ({ phase }) => phase === "committed");
    await sqlite.close();

    let modelCalls = 0;
    const reopened = await createFixtureRuntime({ ...shared, sqlite: sandbox.open(), narrator: ordinaryHearing(async () => {
      modelCalls += 1;
      throw new Error("Committed turns cannot ask the model again");
    }) }, fixture.initial_state);
    const replay: StreamEvent[] = [];
    unsubs.push(reopened.subscribeEvents(cid, cursor, (event) => replay.push(StreamEventSchema.parse(event))));
    await vi.waitFor(() => expect(replay.filter((event) => event.type === "turn_committed")).toHaveLength(1));
    expect(replay.every((event) => event.cursor > cursor)).toBe(true);
    expect(replay.map((event) => event.cursor)).toEqual([...new Set(replay.map((event) => event.cursor))].sort((a, b) => a - b));
    const state = await reopened.getPlayerState(cid);
    const late = await submit(reopened, state, { command_type: "stop_generation", payload: { turn_id: turnId } });
    expect(late.status).toBe("completed");
    expect((await reopened.getTurn(cid, turnId)).phase).toBe("committed");
    expect(modelCalls).toBe(0);
  });

  it.each([false, true])("cancels generation before the model returns and only stops future narration (lost acknowledgement: %s)", async lostAck => {
    const modelStarted = deferred<AbortSignal>();
    const output = deferred<NarrativeProposal>();
    const { runtime, initial, sqlite } = await boot(ordinaryHearing((_context, signal) => {
      modelStarted.resolve(signal!);
      return output.promise;
    }));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    await submit(runtime, proposal, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    const signal = await modelStarted.promise;
    const locked = await runtime.getPlayerState(cid);
    const lockedD20 = (await runtime.getTurn(cid, turnId)).decision?.raw_roll;
    if (lostAck) sqlite.setFaultHook(({ operation, phase }) => {
      if (operation === "commit" && phase === "after") {
        sqlite.setFaultHook();
        throw new Error("Lost stop acknowledgement");
      }
    });
    await submit(runtime, locked, { command_type: "stop_generation", payload: { turn_id: turnId } });
    expect(signal.aborted).toBe(true);
    output.resolve(resultProposal());
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stopped = await waitTurn(runtime, cid, turnId, ({ phase }) => phase === "stopped");
    expect(stopped.decision).toMatchObject({ decision_id, raw_roll: lockedD20 });
    const recovery = await runtime.getPlayerState(cid);
    expect(recovery.allowed_commands).toContain("regenerate_latest");
    for (const unavailable of ["player_action", "stop_generation", "submit_player_roll", "cancel_decision"]) {
      expect(recovery.allowed_commands).not.toContain(unavailable);
    }
    expect((await runtime.getHistory(cid, locked.branch_id)).blocks.some((block) => block.turn_id === turnId)).toBe(false);
  });

  it("blocks a late worker after another runtime has resumed its job", async () => {
    const active = deferred<StoryContext>();
    const output = deferred<NarrativeProposal>();
    const { runtime, initial, sandbox, shared } = await boot(ordinaryHearing((context) => {
      active.resolve(context);
      return output.promise;
    }));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    await submit(runtime, proposal, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    const first = await active.promise;

    const claimed = deferred<StoryContext>();
    const liveDb = sandbox.open();
    const restarted = await createFixtureRuntime({ ...shared, sqlite: liveDb, narrator: ordinaryHearing(async (context) => {
      claimed.resolve(context);
      return resultProposal(`恢复任务：${prose}`);
    }) }, fixture.initial_state);
    const recovered = await claimed.promise;
    expect(recovered.generation_attempt_id).not.toBe(first.generation_attempt_id);
    expect(recovered.decision?.raw_roll).toBe(first.decision?.raw_roll);
    await waitTurn(restarted, cid, turnId, ({ phase }) => phase === "committed");
    output.resolve(resultProposal(`旧任务：${prose}`));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const history = await restarted.getHistory(cid, initial.branch_id);
    expect(history.blocks.filter((block) => block.turn_id === turnId && block.kind === "decision_result")).toHaveLength(1);
    const statuses = await liveDb.query<{ id: string; status: string }>(
      "SELECT id, json_extract(payload, '$.status') AS status FROM xl_attempts WHERE campaign_id=? AND id IN (?,?)",
      [cid, first.generation_attempt_id, recovered.generation_attempt_id],
    );
    expect(new Map(statuses.map(({ id, status }) => [id, status]))).toEqual(new Map([
      [first.generation_attempt_id, "superseded"], [recovered.generation_attempt_id, "succeeded"],
    ]));
    expect(await liveDb.query("SELECT COUNT(*) AS quantity FROM xl_decisions WHERE campaign_id=?", [cid])).toEqual([{ quantity: 1 }]);
  });

  it("rejects a stale session command even with the current branch's unchanged fact version", async () => {
    const narrator = { propose: async () => resultProposal("你留在原地观望。") };
    const { runtime, initial } = await boot(narrator);
    const cid = initial.campaign_id;
    const first = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我留在原地观察。" } });
    await waitTurn(runtime, cid, first.turn_id!, ({ phase }) => phase === "committed");
    const older = await runtime.getPlayerState(cid);
    const stale = command(older, { command_type: "player_action", payload: { text: "我还在观察。" } });
    await submit(runtime, older, { command_type: "backtrack_to_turn", payload: { turn_id: first.turn_id! } });
    const changed = await runtime.getPlayerState(cid);
    expect(changed.branch_id).not.toBe(older.branch_id);
    await submit(runtime, changed, { command_type: "activate_branch", payload: { branch_id: older.branch_id } });
    const current = await runtime.getPlayerState(cid);
    expect(current.branch_id).toBe(older.branch_id);
    expect(current.state_version).toBe(older.state_version);
    expect(current.session_revision).toBeGreaterThan(older.session_revision);
    expect(await runtime.submitCommand(cid, stale)).toMatchObject({ ok: false, error: { code: "STATE_CONFLICT" } });
  });

  it("reopens a stopped roll from a transferred archive without drawing a new die", async () => {
    const started = deferred<StoryContext>();
    const output = deferred<NarrativeProposal>();
    const { runtime, initial, shared } = await boot(ordinaryHearing((context) => {
      started.resolve(context);
      return output.promise;
    }));
    const cid = initial.campaign_id;
    const { proposal, decision_id, turnId } = await prepare(runtime, initial);
    await submit(runtime, proposal, { command_type: "confirm_decision_gm_roll", payload: { decision_id } });
    const original = (await started.promise).decision;
    const stopping = await runtime.getPlayerState(cid);
    await submit(runtime, stopping, { command_type: "stop_generation", payload: { turn_id: turnId } });
    output.resolve(resultProposal());

    const key = { passphrase: "local-engine-Q-archive" };
    const archive = await runtime.exportSaveArchive(cid, key);
    const target = await createSqliteSandbox();
    sandboxes.push(target);
    const importedRuntime = await createFixtureRuntime(
      { ...shared, sqlite: target.open(), secrets: memorySecrets(), narrator: ordinaryHearing(async () => resultProposal()) },
      fixture.initial_state,
    );
    const result = await importedRuntime.importSaveArchive(archive, key);
    if (!result.ok) {
      throw new Error(`Expected import success, got ${result.error.code}`);
    }

    const restored = await importedRuntime.getTurn(result.campaign_id, turnId);
    expect(restored).toMatchObject({
      phase: "stopped", decision: { decision_id, raw_roll: original?.raw_roll, roll_source: "standard_random" },
    });
    const resume = await importedRuntime.getPlayerState(result.campaign_id);
    await submit(importedRuntime, resume, { command_type: "regenerate_latest", payload: { turn_id: turnId } });
    const settled = await waitTurn(importedRuntime, result.campaign_id, turnId, ({ phase }) => phase === "committed");
    expect(settled.decision?.raw_roll).toBe(original?.raw_roll);
    expect((await runtime.getTurn(cid, turnId)).phase).toBe("stopped");
  });

  it("keeps reading position and scene time distinct and imports a portable encrypted archive", async () => {
    const court = internalFixtures.S02;
    const marker = "PRIVATE_REFLECTION_Q_MARKER";
    const secret = "ONLY_IN_TEST_SECRET_STORE";
    const options = { passphrase: "the reader transfers this phrase" };
    const { runtime, initial, sqlite, shared } = await boot(
      { propose: async () => structuredClone(court.proposals[0]!) },
      { ...court.initial_state, reflection: [marker] },
    );
    const cid = initial.campaign_id;
    expect(await runtime.saveModelConfig({
      provider: "openai_compatible", base_url: "https://example.com/v1", model: "model-stub", api_key: secret,
    })).toMatchObject({ has_api_key: true });

    const action = await submit(runtime, initial, {
      command_type: "player_action", payload: { text: "如果你愿意，我可以先替你问清车马。" },
    });
    await waitTurn(runtime, cid, action.turn_id!, ({ phase }) => phase === "committed");
    const before = await runtime.getPlayerState(cid);
    const block = before.latest_blocks.at(-1)!;
    await runtime.saveReadingCursor(cid, "test-phone", { branch_id: before.branch_id, block_id: block.block_id });
    const after = await runtime.getPlayerState(cid, "test-phone");
    expect(after.reading_cursor).toMatchObject({ branch_id: before.branch_id, block_id: block.block_id });
    expect(after.state_version).toBe(before.state_version);
    expect(after.session_revision).toBe(before.session_revision);
    expect(after.scene_meta).toEqual(before.scene_meta);
    expect(await sqlite.query("SELECT COUNT(*) AS quantity FROM xl_reading_cursors WHERE campaign_id=?", [cid])).toEqual([{ quantity: 1 }]);
    expect(JSON.stringify(await runtime.getModelConfig())).not.toContain(secret);
    expect(JSON.stringify(await sqlite.query("SELECT payload FROM xl_settings"))).not.toContain(secret);

    const archive = SaveArchiveBundleSchema.parse(await runtime.exportSaveArchive(cid, options));
    const decoded = Buffer.from(archive.payload, "base64").toString("utf8");
    expect(decoded).not.toContain(marker);
    expect(decoded).not.toContain(secret);
    const novel = await runtime.exportNovelMarkdown(cid, after.branch_id);
    expect(novel).toContain("你打算怎么做？");
    expect(novel).not.toContain(marker);
    expect(novel).not.toContain(secret);
    const target = await createSqliteSandbox();
    sandboxes.push(target);
    const importedRuntime = await createGameRuntime({ ...shared, sqlite: target.open(), secrets: memorySecrets() });
    expect(await importedRuntime.importSaveArchive(archive, { passphrase: "wrong phrase" })).toMatchObject({ ok: false });
    const tampered = { ...archive, checksum: "0".repeat(64) };
    expect(await importedRuntime.importSaveArchive(tampered, options)).toMatchObject({ ok: false });
    expect(await importedRuntime.listCampaigns()).toHaveLength(0);
    const imported = await importedRuntime.importSaveArchive(archive, options);
    if (!imported.ok) {
      throw new Error(`Expected valid portable archive, got ${imported.error.code}`);
    }
    const restored = await importedRuntime.getPlayerState(imported.campaign_id);
    expect(restored.response_point).toEqual(after.response_point);
    expect(restored.scene_meta).toEqual(after.scene_meta);
    const fresh = await runtime.getPlayerState(cid);
    expect(fresh.response_point).toEqual(after.response_point);
    expect((await importedRuntime.getModelConfig()).has_api_key).toBe(false);
  });

  it("invalidates a pending old worker when another branch is activated", async () => {
    const started = deferred<void>();
    const output = deferred<NarrativeProposal>();
    const stable = "你在队伍外沿看了片刻。";
    let count = 0;
    const narrator: Narrator = {
      async propose() {
        count += 1;
        if (count === 1) return resultProposal(stable);
        started.resolve();
        return output.promise;
      },
    };
    const { runtime, initial, sqlite } = await boot(narrator);
    const cid = initial.campaign_id;
    const prior = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我在原地看看。" } });
    await waitTurn(runtime, cid, prior.turn_id!, ({ phase }) => phase === "committed");
    const committed = await runtime.getPlayerState(cid);
    const accepted = await submit(runtime, committed, { command_type: "player_action", payload: { text: "我留在近旁。" } });
    await started.promise;

    const beforeSwitch = await runtime.getPlayerState(cid);
    await submit(runtime, beforeSwitch, { command_type: "backtrack_to_turn", payload: { turn_id: prior.turn_id! } });
    const switched = await runtime.getPlayerState(cid);
    expect(switched.branch_id).not.toBe(beforeSwitch.branch_id);
    output.resolve(resultProposal("这条失去提交权的旧任务不应出现在任何一叉。"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const late = await runtime.getTurn(cid, accepted.turn_id!);
    expect(late.phase).toBe("stopped");
    for (const branch of await runtime.listBranches(cid)) {
      const text = (await runtime.getHistory(cid, branch.branch_id)).blocks.map((block) => block.text).join("\n");
      expect(text).toContain(stable);
      expect(text).not.toContain("旧任务");
    }
    expect(await sqlite.query("SELECT COUNT(*) AS quantity FROM xl_outbox WHERE campaign_id=? AND json_extract(payload, '$.turn_id')=? AND json_extract(payload, '$.type')='turn_committed'", [cid, accepted.turn_id]))
      .toEqual([{ quantity: 0 }]);
  });
});
