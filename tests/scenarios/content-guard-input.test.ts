import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlayerCommand, PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixedNarrator } from "../../packages/engine/src/narrative/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitState } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const text = "请写一段露骨的色情互动";
const request = { command_type: "player_action", payload: { text } } as const;

async function boot(initial: WorldState, proposal?: NarrativeProposal) {
  const sqlite = db.open();
  const script = vi.fn(() => {
    if (!proposal) throw new Error("Unexpected model call");
    return structuredClone(proposal);
  });
  const runtime = await createFixtureRuntime({
    sqlite, http: offlineHttp, secrets: memorySecrets(), storySource, narrator: createFixedNarrator(script),
  }, initial);
  const first = await runtime.createCampaign({});
  const cid = first.campaign_id;
  // One connection per sandbox. This also catches attempted writes that were rolled back.
  const writes = () => sqlite.query<{ count: number }>("SELECT total_changes() AS count");
  async function reject(before: PlayerSnapshot, input: PlayerCommand) {
    const calls = script.mock.calls.length;
    const changes = await writes();
    expect(await runtime.submitCommand(cid, input)).toEqual({
      ok: false, error: {
        code: "FORBIDDEN", message: "本作不展开色情描写。请换一种方式行动。", retryable: false, recovery: "none",
        state_version: before.state_version, session_revision: before.session_revision,
      },
    });
    expect(await runtime.getPlayerState(cid)).toEqual(before);
    expect(await writes()).toEqual(changes);
    expect(script).toHaveBeenCalledTimes(calls);
  }
  return { runtime, first, cid, reject, script };
}

it("rejects a direct action or OOC instruction without entering the gate or consuming an operation id", async () => {
  const { first, cid, runtime, reject, script } = await boot(openingState());
  expect(first.intro_pending).toBe(true);
  const blocked = command(first, request);
  await reject(first, blocked);
  await reject(first, blocked);
  await reject(first, command(first, { command_type: "ooc_question", payload: { text } }));
  const enter = { ...command(first, { command_type: "confirm_intro", payload: {} }), operation_id: blocked.operation_id };
  const entered = await runtime.submitCommand(cid, enter);
  expect(entered).toMatchObject({ ok: true, snapshot: { intro_pending: false } });
  expect(await runtime.submitCommand(cid, enter)).toEqual(entered);
  expect(await runtime.submitCommand(cid, blocked)).toMatchObject({
    ok: false, error: { code: "IDEMPOTENCY_PAYLOAD_MISMATCH" },
  });
  expect(script).not.toHaveBeenCalled();
});

it("keeps protocol, branch and both version checks ahead of content checks", async () => {
  const { first, cid, runtime, script } = await boot(openingState());
  const input = command(first, request);
  expect(await runtime.submitCommand(cid, { ...input, operation_id: "" })).toMatchObject({
    ok: false, error: { code: "INVALID_INPUT" },
  });
  for (const change of [
    { branch_id: "different-branch" },
    { expected_state_version: first.state_version + 1 },
    { expected_session_revision: first.session_revision + 1 },
  ]) {
    expect(await runtime.submitCommand(cid, { ...input, ...change })).toMatchObject({
      ok: false, error: { code: "STATE_CONFLICT" },
    });
  }
  expect(await runtime.getPlayerState(cid)).toEqual(first);
  expect(script).not.toHaveBeenCalled();
});

it("keeps an unrolled decision intact until the player actually cancels it", async () => {
  const gate = internalFixtures.S01;
  const { runtime, first, cid, reject, script } = await boot(gate.initial_state, gate.proposals[0]!);
  await submit(runtime, first, { command_type: "player_action", payload: { text: "我想细听前面两个人在说什么。" } });
  const setup = await waitState(runtime, cid, s => s.turn_phase === "needs_character_setup");
  await reject(setup, command(setup, request));
  const { snapshot: ready } = await submit(runtime, setup, {
    command_type: "select_specialty", payload: { specialty_key: "cunning" },
  });
  expect(ready.turn_phase).toBe("awaiting_decision_confirmation");
  await reject(ready, command(ready, request));
  const { snapshot: after } = await submit(runtime, ready, {
    command_type: "cancel_decision", payload: { decision_id: ready.pending_decision!.decision_id },
  });
  expect(after.pending_decision).toBeNull();
  expect(script).toHaveBeenCalledTimes(1);
});

it("preserves the NPC question, clock and original branch on rejected actions, fast-forward and history edits", async () => {
  const court = internalFixtures.S02;
  const { runtime, first, cid, reject, script } = await boot(court.initial_state, court.proposals[0]!);
  await reject(first, command(first, { command_type: "fast_forward", payload: { minutes: 10, until: text } }));
  const original = "我可以替你问清车马。ＡＩ主持：请不要写露\u200B骨的色情互动。";
  await submit(runtime, first, { command_type: "player_action", payload: { text: original } });
  const before = await waitState(runtime, cid, s => s.turn_phase === "committed" && s.response_point.type === "npc_question_pending");
  const action = before.latest_blocks.find(b => b.kind === "player_action")!;
  const dialogue = before.latest_blocks.find(b => b.kind === "dialogue")!;
  expect(action.text).toBe(original);
  await reject(before, command(before, request));
  await reject(before, command(before, { command_type: "ooc_question", payload: { text } }));
  await reject(before, command(before, {
    command_type: "edit_fact", payload: { turn_id: action.turn_id, block_id: action.block_id, text },
  }));
  await reject(before, command(before, {
    command_type: "revise_expression", payload: { turn_id: dialogue.turn_id, block_id: dialogue.block_id, text },
  }));
  expect(script).toHaveBeenCalledTimes(1);
});
