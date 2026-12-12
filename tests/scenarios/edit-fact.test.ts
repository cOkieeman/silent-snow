import { afterEach, beforeEach, expect, it } from "vitest";
import type { GameRuntimePort, PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { loadBranch, loadCampaign, loadTurn } from "../../packages/engine/src/runtime/projection.js";
import { commitDirect, newTurn, queueJob } from "../../packages/engine/src/runtime/transitions.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import type { BranchRow } from "../../packages/engine/src/runtime/records.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });
const court = internalFixtures.S02.initial_state;
function observed(text: string): NarrativeProposal {
  return {blocks:[{kind:"narration",text}],events:[{type:"player_observed",fact:text}],response_point:{type:"free_action"},sources:[]};
}
async function boot(script: NarrativeProposal[], initial: WorldState = court) {
  const sqlite = db.open();
  const contexts: StoryContext[] = [];
  const options = {sqlite,http:offlineHttp,secrets:memorySecrets(),storySource,narrator:{
    propose: async (context: StoryContext) => {
      contexts.push(context);
      const proposal = script.shift();
      if (!proposal) throw new Error("Unexpected extra model call");
      return proposal;
    },
  }};
  const runtime = await createFixtureRuntime(options,initial);
  return {runtime, repo:new SqliteRepository(sqlite), contexts, options, first:await runtime.createCampaign({})};
}
async function settled(game: GameRuntimePort, cid: string, tid: string) {
  const turn = await waitTurn(game,cid,tid,t => t.phase === "committed" || t.phase === "failed");
  expect(turn.error).toBeNull();
  return game.getPlayerState(cid);
}
async function act(game: GameRuntimePort, state: PlayerSnapshot, text: string) {
  const sent = await submit(game,state,{command_type:"player_action",payload:{text}});
  return settled(game,state.campaign_id,sent.turn_id!);
}
function edit(state: PlayerSnapshot, turn_id: string, text: string, block_id?: string) {
  const payload = { turn_id, text, ...(block_id ? {block_id} : {}) };
  return command(state,{command_type:"edit_fact",payload});
}

// Reproduce an older engine's persisted fork without using today's edit command.
async function storeLegacyFork(repo: SqliteRepository, state: PlayerSnapshot, replacement: string, queued: boolean) {
  const block = state.latest_blocks.find(b => b.kind === "narration")!;
  const cid = state.campaign_id;
  return repo.transaction(async tx => {
    const campaign = await loadCampaign(tx, cid);
    const parent = await loadBranch(tx, cid, state.branch_id);
    const source = await loadTurn(tx, cid, block.turn_id);
    const fork: BranchRow = {
      ...parent, branch_id: "legacy-fork", parent_branch_id: parent.branch_id, fork_turn_id: source.turn_id,
      head_turn_id: null, state: source.parent_state, state_version: 0, history: [], pending_turn_id: null,
    };
    campaign.active_branch_id = fork.branch_id;
    const replay = { ...source.command, branch_id: fork.branch_id, operation_id: "legacy-replay" };
    const turn = queued ? newTurn(fork, replay, "accepted") : await commitDirect(tx, campaign, fork, replay,
      "narration", replacement, [{ type: "player_observed", fact: replacement }]);
    turn.fact_edit = {
      candidate_id: block.candidate_id, block_id: block.block_id, kind: "narration", original: block.text, replacement,
    };
    if (queued) await queueJob(tx, campaign, fork, turn, "action");
    else await tx.put("turns", cid, turn.turn_id, turn);
    return turn;
  });
}

it("imports and reads a committed legacy prose edit without imposing it on regeneration", async () => {
  const original = "窗外下着细雨。";
  const replacement = "院中落着雪。";
  const fresh = "窗纸让风吹动了。";
  const { runtime, repo, first, contexts } = await boot([observed(original), observed(fresh)],
    { ...court, response_point: { type: "continue_allowed" } });
  const sent = await submit(runtime, first, { command_type: "continue_narration", payload: {} });
  const state = await settled(runtime, first.campaign_id, sent.turn_id!);
  const turn = await storeLegacyFork(repo, state, replacement, false);
  const restored = await runtime.importSaveArchive(await runtime.exportSaveArchive(state.campaign_id));
  if (!restored.ok) throw new Error(restored.error.code);
  const cid = restored.campaign_id;
  const fork = await runtime.getPlayerState(cid);
  expect(fork.latest_blocks.map(b => b.text)).toEqual([replacement]);
  expect((await runtime.getHistory(cid, state.branch_id)).blocks).toEqual(state.latest_blocks);
  expect((await repo.transaction(tx => loadBranch(tx, cid, fork.branch_id))).state.facts).toContain(replacement);
  expect(contexts).toHaveLength(1);
  await submit(runtime, fork, { command_type: "regenerate_latest", payload: { turn_id: turn.turn_id } });
  const preview = await waitTurn(runtime, cid, turn.turn_id, t => t.candidates.length === 2 || t.error !== null);
  expect(preview.error).toBeNull();
  expect(contexts.at(-1)).not.toHaveProperty("fact_edit");
  expect(preview.candidates.find(c => !c.adopted)?.blocks.map(b => b.text)).toEqual([fresh]);
  expect((await runtime.getPlayerState(cid)).latest_blocks).toEqual(fork.latest_blocks);
});

it("recovers a queued legacy edit from the player's action and can require a fresh roll", async () => {
  const action = "我凑近去听门外的动静。";
  const replacement = "你听清了门外每一句话。";
  const ordinary: NarrativeProposal = {
    ...internalFixtures.S01.proposals[0]!,
    decision: { ...internalFixtures.S01.proposals[0]!.decision!, kind: "ordinary", difficulty_dc: 13 },
  };
  const { runtime, repo, first, options, contexts } = await boot([observed("门外传来人声。"), ordinary]);
  const state = await act(runtime, first, action);
  const turn = await storeLegacyFork(repo, state, replacement, true);
  const reopened = await createFixtureRuntime({ ...options, sqlite: db.open() }, court);
  const pending = await waitTurn(reopened, state.campaign_id, turn.turn_id, t => t.phase !== "accepted" && t.phase !== "generating");
  expect(pending.phase).toBe("needs_character_setup");
  expect(contexts.at(-1)?.command).toMatchObject({ command_type: "player_action", payload: { text: action } });
  expect(contexts.at(-1)).not.toHaveProperty("fact_edit");
  expect((await repo.transaction(tx => loadBranch(tx, state.campaign_id, turn.branch_id))).state.facts).not.toContain(replacement);
});

it("replays the replacement player input from the selected turn's parent and preserves the discarded future on its original route", async () => {
  const firstFact = "案头摆着一封信。";
  const oldFact = "信封上写着辰时。";
  const laterFact = "守卫后来取走了信。";
  const alternateFact = "窗外的院门敞着。";
  const {runtime,first,repo,contexts,options} = await boot([firstFact,oldFact,laterFact,alternateFact].map(observed));
  const cid = first.campaign_id;
  const atDesk = await act(runtime,first,"我走到案边。");
  const atLetter = await act(runtime,atDesk,"我看信封。");
  const original = await act(runtime,atLetter,"我等一会。");
  const oldHistory = await runtime.getHistory(cid,original.branch_id);
  const replacement = "我抬头看窗外。";
  const request = edit(original,atLetter.turn_id!,replacement);
  const accepted = await runtime.submitCommand(cid,request);
  if (!accepted.ok) throw new Error(accepted.error.code);
  const revised = await settled(runtime,cid,accepted.turn_id!);
  expect(revised.branch_id).not.toBe(original.branch_id);
  const rewritten = (await runtime.getHistory(cid,revised.branch_id)).blocks;
  expect(rewritten.map(b => b.text)).toEqual([atDesk.latest_blocks[0]!.text,firstFact,replacement,alternateFact]);
  expect(await runtime.getHistory(cid,original.branch_id)).toEqual(oldHistory);
  expect(contexts.at(-1)?.command).toMatchObject({command_type:"player_action",payload:{text:replacement}});
  expect(contexts.at(-1)?.state.facts).toContain(firstFact);
  expect(contexts.at(-1)?.state.facts).not.toContain(oldFact);
  const readFacts = (branch: string) => repo.transaction(async tx => (await tx.get<BranchRow>("branches",cid,branch))!.state.facts);
  expect(await readFacts(original.branch_id)).toEqual([...court.facts,firstFact,oldFact,laterFact]);
  expect(await readFacts(revised.branch_id)).toEqual([...court.facts,firstFact,alternateFact]);
  expect(await runtime.submitCommand(cid,request)).toEqual(accepted);
  expect(await runtime.listBranches(cid)).toHaveLength(2);
  expect(contexts).toHaveLength(4);
  const crossed = await runtime.submitCommand(cid,edit(revised,original.turn_id!,"我重看后来的信。"));
  expect(crossed.ok).toBe(false);
  expect(await runtime.listBranches(cid)).toHaveLength(2);
  const restarted = await createFixtureRuntime({...options,sqlite:db.open()},court);
  expect((await restarted.getPlayerState(cid)).latest_blocks).toEqual(revised.latest_blocks);
  const imported = await restarted.importSaveArchive(await restarted.exportSaveArchive(cid));
  if (!imported.ok) throw new Error(imported.error.code);
  expect((await restarted.getHistory(imported.campaign_id,original.branch_id)).blocks).toEqual(oldHistory.blocks);
  expect((await restarted.getHistory(imported.campaign_id,revised.branch_id)).blocks).toEqual(rewritten);
});

async function expectForbiddenEdits(
  game: Awaited<ReturnType<typeof boot>>, state: PlayerSnapshot, turnId: string,
  replacement: string, blockIds: (string | undefined)[],
) {
  const { runtime, repo, contexts } = game;
  const cid = state.campaign_id;
  const rows = (await repo.exportData(cid)).tables;
  const calls = contexts.length;
  for (const blockId of blockIds) {
    expect(await runtime.submitCommand(cid, edit(state, turnId, replacement, blockId)))
      .toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  }
  expect(await runtime.getPlayerState(cid)).toEqual(state);
  const after = (await repo.exportData(cid)).tables;
  for (const table of ["branches", "turns", "candidates", "events", "jobs", "decisions"] as const) {
    expect(after[table]).toEqual(rows[table]);
  }
  expect(contexts).toHaveLength(calls);
}

it.each(["narration", "dialogue"] as const)("forbids rewriting an adopted %s even on a player action turn", async kind => {
  const text = kind === "narration" ? "门边放着一盏灯。" : "这盏灯是我留下的。";
  const block = kind === "narration" ? { kind, text } : { kind, speaker: "pianpian" as const, text };
  const game = await boot([{ ...observed(text), blocks: [block] }]);
  const before = await act(game.runtime, game.first, "我在门边等她开口。");
  const line = before.latest_blocks.find(b => b.kind === kind)!;
  await expectForbiddenEdits(game, before, before.turn_id!, "门边的灯已经熄了。", [line.block_id]);
});

it.each(["continue_narration", "fast_forward"] as const)("finds no editable player input in a %s turn", async type => {
  const wait = type === "fast_forward";
  const proposal: NarrativeProposal = {
    blocks: [{ kind: "narration", text: wait ? "等了十分钟，灯还亮着。" : "灯还亮着。" }],
    events: wait ? [{ type: "story_time_advanced", minutes: 10 }] : [],
    response_point: { type: "free_action" }, sources: [],
  };
  const game = await boot([proposal], { ...court, response_point: { type: "continue_allowed" } });
  const sent = await submit(game.runtime, game.first, wait
    ? { command_type: "fast_forward", payload: { minutes: 10 } }
    : { command_type: "continue_narration", payload: {} });
  const state = await settled(game.runtime, game.first.campaign_id, sent.turn_id!);
  expect(state.latest_blocks.map(b => b.kind)).toEqual(["narration"]);
  await expectForbiddenEdits(game, state, sent.turn_id!, "门口停着一辆车。", [undefined, state.latest_blocks[0]!.block_id]);
});

it("cannot edit the fixed opening delivered alongside a player's first direct action", async () => {
  const game = await boot([observed("木栏上积着薄雪。")], openingState());
  const current = await act(game.runtime, game.first, "我端详路旁的木栏。");
  const { blocks } = await game.runtime.getHistory(current.campaign_id, current.branch_id);
  const opening = blocks.find(b => b.kind === "narration" && b.turn_id !== current.turn_id)!;
  expect(opening).toBeDefined();
  await expectForbiddenEdits(game, current, opening.turn_id, "城门已开，守卫挥手放行。", [undefined, opening.block_id]);
});

it("protects the fixed introduction and an already resolved fate record against either kind of edit", async () => {
  const intro = await boot([],openingState());
  const initial = intro.first;
  for (const block of [undefined,initial.latest_blocks[0]!.block_id]) {
    expect((await intro.runtime.submitCommand(initial.campaign_id,edit(initial,initial.turn_id!,"我改掉开场。",block))).ok).toBe(false);
  }
  expect(await intro.runtime.listBranches(initial.campaign_id)).toHaveLength(1);
  const exit = "你们一起走出了城门。";
  const rest = "到了岸边，你们一同坐定。";
  const depart: NarrativeProposal = { ...observed(exit + rest), events: [],
    ruling: { location: "outside_beijing", notes: ["两人在岸边坐定"] } };
  const game = await boot([depart, { ...observed("岸上亮着渔火。"), events: [], ruling: { request_fate: true } },
    observed("她的病渐渐好了。")], { ...court, ending: { ...endingFor(court), left_estate: true, health: "ill_at_risk" } });
  const departed = await act(game.runtime,game.first,"我陪她出城。");
  const pending = await act(game.runtime,departed,"我去看岸上的渔火。");
  const fate = pending.pending_fate!;
  const rolled = await submit(game.runtime,pending,{command_type:"submit_player_roll",payload:{decision_id:fate.decision_id,raw_roll:11}});
  const finished = await settled(game.runtime,pending.campaign_id,rolled.turn_id!);
  for (const block of [undefined,finished.latest_blocks[0]!.block_id]) {
    expect((await game.runtime.submitCommand(pending.campaign_id,edit(finished,fate.turn_id,"她这一次没能活下来。",block))).ok).toBe(false);
  }
  expect(await game.runtime.listBranches(pending.campaign_id)).toHaveLength(1);
});

it.each(["same", "changed", "legacy tag"])("reuses a locked check after editing its input only if the action and stakes still match (%s)", async mode => {
  const same = mode !== "changed";
  const gate = internalFixtures.S01;
  const ordinary: NarrativeProposal = {...gate.proposals[0]!,decision:{...gate.proposals[0]!.decision!,kind:"ordinary",difficulty_dc:13}};
  const prior: NarrativeProposal = mode === "legacy tag"
    ? { ...ordinary, decision: { ...ordinary.decision!, banquet_check: { kind: "street_exit" } } }
    : ordinary;
  const nextCheck: NarrativeProposal = same ? ordinary : {...ordinary,decision:{...ordinary.decision!,
    action_summary:"辨认碑文上的小字",success_stakes:"看清碑文。",failure_stakes:"字迹仍然模糊。"}};
  const game = await boot([prior,observed("前面的人压低了声音。"),nextCheck,observed("你听清了前面的谈话。")],
    gate.initial_state);
  const cid = game.first.campaign_id;
  const opened = await submit(game.runtime,game.first,{command_type:"player_action",payload:{text:"我想听清他们说话。"}});
  await waitTurn(game.runtime,cid,opened.turn_id!,t => t.phase === "needs_character_setup");
  const setup = await game.runtime.getPlayerState(cid);
  await submit(game.runtime, setup, { command_type: "select_specialty", payload: { specialty_key: "cunning" } });
  await waitTurn(game.runtime,cid,opened.turn_id!,t => t.phase === "awaiting_decision_confirmation");
  const ready = await game.runtime.getPlayerState(cid);
  const lock = await submit(game.runtime,ready,{command_type:"submit_player_roll",payload:{decision_id:ready.pending_decision!.decision_id,raw_roll:15}});
  const original = await settled(game.runtime,cid,lock.turn_id!);
  const result = original.latest_blocks.find(b => b.kind === "decision_result")!;
  const narration = original.latest_blocks.find(b => b.kind === "narration")!;
  await expectForbiddenEdits(game, original, original.turn_id!, "这次已经成功了。", [result.block_id, narration.block_id]);
  const player = original.latest_blocks.find(b => b.kind === "player_action")!;
  const sent = await game.runtime.submitCommand(cid,edit(original,original.turn_id!,same ? "我侧耳听清他们说什么。" : "我凑近去辨认碑上的字迹。", player.block_id));
  if (!sent.ok) throw new Error(sent.error.code);
  expect(sent.snapshot.specialty).toBe("cunning");
  if (same) {
    const revised = await settled(game.runtime,cid,sent.turn_id!);
    expect(revised.latest_blocks.find(b => b.kind === "decision_result")?.text).toBe(original.latest_blocks.find(b => b.kind === "decision_result")?.text);
    if (mode === "legacy tag") {
      expect(game.contexts.at(-1)?.banquet_check).toEqual(prior.decision!.banquet_check);
      expect((await game.runtime.importSaveArchive(await game.runtime.exportSaveArchive(cid))).ok).toBe(true);
    }
  } else {
    const newCheck = await waitTurn(game.runtime,cid,sent.turn_id!,t => t.phase === "awaiting_decision_confirmation" || t.phase === "committed");
    expect(newCheck.phase).toBe("awaiting_decision_confirmation");
    expect(newCheck.decision).toMatchObject({action_summary:"辨认碑文上的小字",raw_roll:null});
  }
});
