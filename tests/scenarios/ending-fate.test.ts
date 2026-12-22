import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { GameRuntimePort, PlayerSnapshot } from "@xueluo/contracts";
import type { EndingState, HostChange, NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { calendarFor } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { ensureFateChoice } from "../../packages/engine/src/runtime/fate.js";
import { loadBranch, loadCampaign } from "../../packages/engine/src/runtime/projection.js";
import { commitDirect } from "../../packages/engine/src/runtime/transitions.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const court = internalFixtures.S02.initial_state;
const gate = "你们一起走出了城门。";
const rest = "河堤背风处有间空草棚，你们就在里面坐定。";
const windowNote = "已安顿，留出一轮照护机会";
function proposal(text: string, ruling: HostChange = {}): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events: [], ruling, sources: [], response_point: { type: "free_action" } };
}
const leave: NarrativeProposal = {
  ...proposal(gate + rest, { location: "outside_beijing", location_label: "北京城外", visibility:"face_to_face", identified:true,
    notes: [windowNote] }),
  suggested_actions: ["问她要不要到路旁歇息", "替她遮住路上的风"],
};
const passCare = proposal("你望向远处的路口。", { request_fate: true });
const survival = proposal("次日晨光照进来时，她已能自己端起茶盏。", { ending: { outcome: "PE", phase: "afterword" } });
const loss = proposal("那碗茶终于凉透了。", { ending: { outcome: "BE", phase: "announced" } });
const lookAway = "我看看前面的路。";
async function boot(script: NarrativeProposal[], facts: Partial<EndingState> = {}, branch: Pick<WorldState,"banquet_wine"> = {}) {
  const sqlite = db.open();
  const initial = { ...court, ...branch, relationships: "permitted" as const,
    ending: { ...endingFor(court), left_estate: true, ...facts } };
  const contexts: StoryContext[] = [];
  const options = { sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose: async (ctx: StoryContext) => { contexts.push(ctx); const next = script.shift(); if (!next) throw new Error("No further scripted turn"); return next; } } };
  const runtime = await createFixtureRuntime(options, initial);
  return { runtime, sqlite, initial, options, contexts, first: await runtime.createCampaign({}) };
}
async function action(runtime: GameRuntimePort, state: PlayerSnapshot, text: string) {
  const submitted = await submit(runtime, state, {command_type:"player_action",payload:{text}});
  const turn = await waitTurn(runtime, state.campaign_id, submitted.turn_id!, t => ["committed","failed"].includes(t.phase));
  expect(turn.error).toBeNull();
  return runtime.getPlayerState(state.campaign_id);
}
async function advance(runtime: GameRuntimePort, state: PlayerSnapshot) {
  const submitted = await submit(runtime, state, {command_type:"continue_narration",payload:{}});
  const turn = await waitTurn(runtime, state.campaign_id, submitted.turn_id!, t => ["committed","failed"].includes(t.phase));
  expect(turn.error).toBeNull();
  return runtime.getPlayerState(state.campaign_id);
}

it.each([10, 11])("locks the actual departure die %i before narration and preserves the result after restart, export and a fork", async raw => {
  const hostResult = raw === 10 ? loss : survival;
  const { runtime, sqlite, initial, options, contexts, first } = await boot([leave, passCare, hostResult, hostResult, hostResult], { health:"ill_at_risk", duoduo:"by_zhiyou", duoduo_news_known:true });
  const cid = first.campaign_id;
  const window = await action(runtime, first, "我陪她出城。");
  expect(window.pending_fate).toBeUndefined();
  expect(window.allowed_commands).toContain("player_action");
  const departure = await action(runtime, window, lookAway);
  const fate = departure.pending_fate!;
  expect(departure.pending_decision).toBeNull();
  expect(departure.suggested_actions ?? []).toEqual([]);
  expect(departure.ending).toBeUndefined();
  expect(departure.latest_blocks.at(-1)?.text).toBe(passCare.blocks[0]!.text);
  expect(fate).toEqual({ decision_id:"fate_departure", turn_id:departure.turn_id, prompt:"这一下，看运气。", status:"awaiting_choice" });
  expect(departure.allowed_commands).toEqual([
    "confirm_decision_gm_roll", "choose_player_self_roll", "submit_player_roll", "backtrack_to_turn", "activate_branch",
  ]);
  expect(departure.allowed_commands).not.toContain("player_action");
  expect(JSON.stringify(departure)).not.toMatch(/difficulty_dc|raw_roll|1[—–-]10|50%|bonus/);
  expect(await runtime.submitCommand(cid, command(departure,{command_type:"cancel_decision",payload:{decision_id:fate.decision_id}})))
    .toMatchObject({ok:false,error:{code:"FORBIDDEN"}});
  const self = await submit(runtime, departure, {command_type:"choose_player_self_roll",payload:{decision_id:fate.decision_id}});
  expect(self.snapshot.pending_fate?.status).toBe("awaiting_player_roll");
  // Cause the independent result transaction to roll back after the die has been committed.
  sqlite.setFaultHook(point => {
    if (point.phase === "before" && point.operation === "run" && point.sql?.includes("INSERT INTO xl_candidates")) {
      sqlite.setFaultHook();
      throw new Error("Interrupt fate result");
    }
  });
  await submit(runtime, self.snapshot, {command_type:"submit_player_roll",payload:{decision_id:fate.decision_id, raw_roll:raw}});
  const failed = await waitTurn(runtime, cid, fate.turn_id, t => t.phase === "failed");
  expect(failed.pending_fate?.status).toBe("locked");
  const repo = new SqliteRepository(sqlite);
  expect(await repo.transaction(tx => tx.lockedFate(cid))).toMatchObject({raw_roll:raw,source:"player"});
  const restarted = await createFixtureRuntime({...options,sqlite:db.open()},initial);
  const restored = await restarted.importSaveArchive(await runtime.exportSaveArchive(cid));
  if (!restored.ok) throw new Error(restored.error.code);
  const current = await restarted.getPlayerState(restored.campaign_id);
  expect(current.pending_fate?.status).toBe("locked");
  expect(await restarted.submitCommand(current.campaign_id,command(current, {command_type:"player_action",payload:{text:"改个结果。"}})))
    .toMatchObject({ok:false,error:{code:"TURN_IN_PROGRESS"}});
  await submit(restarted,current,{command_type:"regenerate_latest",payload:{turn_id:fate.turn_id}});
  await waitTurn(restarted,current.campaign_id,fate.turn_id,t => t.phase === "committed");
  const finished = await restarted.getPlayerState(current.campaign_id);
  const outcome = raw === 10 ? "BE" : "PE";
  expect(finished.ending?.outcome).toBe(outcome);
  expect(finished.ending?.phase).toBe(raw === 10 ? "announced" : "afterword");
  expect(finished.allowed_commands).toContain("regenerate_latest");
  if (raw === 10) expect(finished.allowed_commands).toContain("player_action");
  expect(finished.latest_blocks.map(b => b.text)).toEqual([hostResult.blocks[0]!.text]);
  expect(finished.pending_fate).toBeUndefined();
  expect(finished.suggested_actions ?? []).toEqual([]);
  const departureId = departure.latest_blocks[0]!.turn_id;
  const fork = await submit(restarted,finished,{command_type:"backtrack_to_turn",payload:{turn_id:departureId}});
  expect(fork.snapshot.pending_fate?.status).toBe("locked");
  expect(await restarted.submitCommand(current.campaign_id, command(fork.snapshot,{command_type:"submit_player_roll",payload:{decision_id:fate.decision_id,raw_roll:21-raw}})))
    .toMatchObject({ok:false,error:{code:"DECISION_ALREADY_RESOLVED"}});
  const reused = await submit(restarted,fork.snapshot,{command_type:"confirm_decision_gm_roll",payload:{decision_id:fate.decision_id}});
  await waitTurn(restarted,current.campaign_id,reused.turn_id!,t => t.phase === "committed");
  expect((await restarted.getPlayerState(current.campaign_id)).ending?.outcome).toBe(outcome);
  const results = contexts.filter(ctx => ctx.fate);
  expect(results.map(ctx => ctx.fate)).toEqual(Array(3).fill({ survived: raw === 11 }));
  const { writer } = await buildStoryContext(createStoryIndex(storySource), results[0]!);
  const prompt = JSON.parse(writer.user);
  expect(prompt.已定命运骰).toBe(raw === 11 ? "生还" : "未能生还");
  expect(prompt.出稿前核对).toContain("正文不得报点");
  expect(prompt.已定判定).toBeUndefined();
  expect(writer.user).not.toContain("raw_roll");
  const archive = await repo.exportData(current.campaign_id);
  expect((await restarted.importSaveArchive(await restarted.exportSaveArchive(current.campaign_id))).ok).toBe(true);
  for (const altered of [true,false]) {
    const corrupt = structuredClone(archive);
    const row = corrupt.tables.turns.find(r => r.id === fate.turn_id)!.value as {fate?:{raw_roll:number}};
    if (altered) row.fate!.raw_roll = 21-raw;
    else delete row.fate;
    await expect(repo.importData(corrupt, "corrupt_fate")).rejects.toThrow();
  }
});

it("NoCare-05 rejects both a fabricated 15 and the actual 11, then reuses the lock for a clean retry", async () => {
  const wrong = proposal("命运骰掷出了15点，她活了下来。", survival.ruling);
  const guessed = proposal("骰面朝上的是十一点。", survival.ruling);
  const { runtime, sqlite, first, contexts } = await boot([leave, passCare, wrong, guessed, survival], {
    health: "ill_at_risk", duoduo: "by_zhiyou", duoduo_news_known: true,
  });
  const cid = first.campaign_id;
  const repo = new SqliteRepository(sqlite);
  const locked = () => repo.transaction(tx => tx.lockedFate(cid));
  const window = await action(runtime, first, "我陪她出城。");
  const departure = await action(runtime, window, lookAway);
  const fate = departure.pending_fate!;
  await submit(runtime, departure, {
    command_type: "submit_player_roll", payload: { decision_id: fate.decision_id, raw_roll: 11 },
  });
  const result = () => waitTurn(runtime, cid, fate.turn_id, t => t.phase === "failed" || t.phase === "committed");
  for (const rejected of [wrong, guessed]) {
    const turn = await result();
    expect(turn.error?.code).toBe("INVALID_PROPOSAL");
    expect(turn.pending_fate?.status).toBe("locked");
    expect(await locked()).toMatchObject({ raw_roll: 11, source: "player" });
    const current = await runtime.getPlayerState(cid);
    expect(current.ending).toBeUndefined();
    expect(JSON.stringify(current)).not.toContain(rejected.blocks[0]!.text);
    await submit(runtime, current, { command_type: "regenerate_latest", payload: { turn_id: fate.turn_id } });
  }
  expect((await result()).phase).toBe("committed");
  const final = await runtime.getPlayerState(cid);
  expect(final.latest_blocks.map(b => b.text)).toEqual([survival.blocks[0]!.text]);
  expect(final.ending?.outcome).toBe("PE");
  expect(await locked()).toMatchObject({ raw_roll: 11, source: "player" });
  expect(contexts.filter(ctx => ctx.fate).map(ctx => ctx.fate)).toEqual(Array(3).fill({ survived: true }));
});

it("also checks public facts, shared memories and questions when only survival was provided", async () => {
  const { runtime, first, contexts } = await boot([leave, passCare, proposal("次日，她的热退了。")], {
    health: "ill_at_risk",
  });
  const window = await action(runtime, first, "我陪她出城。");
  const departure = await action(runtime, window, lookAway);
  const fate = departure.pending_fate!;
  await submit(runtime, departure, {
    command_type: "submit_player_roll", payload: { decision_id: fate.decision_id, raw_roll: 11 },
  });
  await waitTurn(runtime, first.campaign_id, fate.turn_id, turn => turn.phase === "committed");
  const ctx = contexts.at(-1)!;
  const clean = proposal("二月十五，她只喝了一点水。");
  const fact = "命运骰为十五点。";
  expect(() => approveNarrative(ctx, clean)).not.toThrow();
  for (const draft of [
    { ...clean, ruling: { facts: [fact] } },
    { ...clean, ruling: { memories: [{ npc: "pianpian", shared: true, fact }] } },
    { ...clean, response_point: { type: "npc_question_pending", question: "命运骰是十五点吗？" } },
  ]) expect(() => approveNarrative(ctx, draft)).toThrow("Fate narration must omit the roll");
});

it("uses a real unmodified d20 for a GM roll and shares its lock with a sibling already waiting", async () => {
  const { runtime, sqlite, first } = await boot([leave, passCare, proposal("屋里传来了脚步声。")], {health:"ill_at_risk"});
  const window = await action(runtime,first,"我陪她出城。");
  const original = await action(runtime,window,lookAway);
  const alternate = await submit(runtime,original,{command_type:"backtrack_to_turn",payload:{turn_id:original.latest_blocks[0]!.turn_id}});
  const rolled = await submit(runtime,alternate.snapshot,{command_type:"confirm_decision_gm_roll",payload:{decision_id:original.pending_fate!.decision_id}});
  await waitTurn(runtime,first.campaign_id,rolled.turn_id!,t => t.phase === "committed");
  const repo = new SqliteRepository(sqlite);
  const locked = (await repo.transaction(tx => tx.lockedFate(first.campaign_id)))!;
  expect(locked.source).toBe("gm");
  expect(locked.raw_roll).toBeGreaterThanOrEqual(1);
  expect(locked.raw_roll).toBeLessThanOrEqual(20);
  const sibling = await submit(runtime,await runtime.getPlayerState(first.campaign_id),{command_type:"activate_branch",payload:{branch_id:original.branch_id}});
  expect(sibling.snapshot.pending_fate?.status).toBe("locked");
  expect(sibling.snapshot.allowed_commands).not.toContain("submit_player_roll");
});

it("tests risk when the boat actually casts off and never applies it retroactively to a later illness", async () => {
  const sailing = "你们一起登船，船已离岸。";
  const cabin = "船行稳了，你们在背风的小舱里坐定。";
  const boat = proposal(sailing,{ location:"outside_beijing",location_label:"渡船" });
  const ill = await boot([proposal("你们站在码头等船。"),boat,
    proposal(cabin,{notes:[windowNote]}),passCare],{health:"ill_at_risk"});
  const dock = await action(ill.runtime,ill.first,"我陪她等船。");
  expect(dock.pending_fate).toBeUndefined();
  const sailingAway = await action(ill.runtime,dock,"我陪她一起登船。");
  expect(sailingAway.pending_fate).toBeUndefined();
  const onBoard = await action(ill.runtime,sailingAway,"我同她到小舱里坐一坐。");
  expect(onBoard.pending_fate).toBeUndefined();
  expect((await action(ill.runtime,onBoard,lookAway)).pending_fate?.status).toBe("awaiting_choice");
  const illness = "大夫在床前诊明她的病势凶险。";
  const late = await boot([leave,proposal(illness,{notes:["后来病势转急，但不补掷"]})]);
  const well = await action(late.runtime,late.first,"我陪她出城。");
  const later = await action(late.runtime,well,"我听大夫说病情。");
  expect(later.pending_fate).toBeUndefined();
  expect(later.latest_blocks.map(b => b.text)).not.toContain("这一下，看运气。");
});

it("survives missed rest stops and a SQLite restart before the first real settlement", async () => {
  const road = "你们还没有找到落脚之处，只得继续赶路。";
  const tracking = "两人离城但尚在途中";
  const {runtime, sqlite, initial, options, first} = await boot([
    proposal(gate + road, {location:"outside_beijing",location_label:"官道",notes:[tracking]}),
    proposal(road), proposal(rest,{notes:[windowNote]}),passCare,
  ],{health:"ill_at_risk"});
  const outside = await action(runtime,first,"我陪她出城。");
  expect(outside.pending_fate).toBeUndefined();
  await sqlite.close();
  const reopened = db.open();
  const restarted = await createFixtureRuntime({...options,sqlite:reopened},initial);
  const repo = new SqliteRepository(reopened);
  const cid = first.campaign_id;
  const notes = async () => (await repo.transaction(tx => loadBranch(tx,cid,outside.branch_id))).state.host?.notes;
  expect(await notes()).toEqual([tracking]);

  const seeking = await action(restarted,await restarted.getPlayerState(cid),"我看看前面哪里可以停。");
  expect(seeking.latest_blocks.at(-1)?.text).toBe(road);
  expect(seeking.pending_fate).toBeUndefined();
  expect(await notes()).toEqual([tracking]);

  const resting = await action(restarted,seeking,"前头草棚若空着，我们便进去。");
  expect(resting.pending_fate).toBeUndefined();
  expect(await notes()).toEqual([tracking,windowNote]);
  const skipped = await action(restarted,resting,lookAway);
  expect(skipped.pending_fate?.status).toBe("awaiting_choice");
});

it.each([
  "你转头去望前面的路。",
  "你转头望了一眼前面的岔路。",
  "你递过碗去，她却没有喝下那口水。",
  "你打算让她躺下歇歇。",
])("starts the explicitly requested die without matching the host's wording (%s)", async text => {
  const {runtime,sqlite,first} = await boot([leave,proposal(text,{request_fate:true})],
    {health:"ill_at_risk",duoduo:"illness",duoduo_news_known:true});
  const resting = await action(runtime,first,"我陪她出城，到草棚里歇歇。");
  const missed = await action(runtime,resting,lookAway);
  expect(missed.latest_blocks.map(block => block.text)).toContain(text);
  expect(missed.pending_fate?.status).toBe("awaiting_choice");
  expect(missed.ending).toBeUndefined();
  const repo = new SqliteRepository(sqlite);
  const state = (await repo.transaction(tx => loadBranch(tx,first.campaign_id,first.branch_id))).state;
  expect(state.host?.fate_requested).toBe(true);
});

it("counts care described naturally before the party settles", async () => {
  const water = "她捧住碗，把里头剩下的几口都咽了。";
  const {runtime,first} = await boot([
    proposal(gate,{location:"outside_beijing",location_label:"城外道旁"}),
    proposal(water,{notes:["已照护"],ending:{outcome:"HE",phase:"announced"}}),
  ],{health:"ill_at_risk",duoduo:"illness",duoduo_news_known:true});
  const traveling = await action(runtime,first,"我陪她出城。");
  const cared = await action(runtime,traveling,"我把手里那只碗递给她。");
  expect(cared.pending_fate).toBeUndefined();
  expect(cared.ending?.outcome).toBe("HE");
});

it.each(["no_symptoms","care_secured","risk_resolved"] as const)("finishes an asymptomatic or already protected escape (%s) without a die", async health => {
  const closure = "就此收束，你们停下脚步。";
  const { runtime, first } = await boot([leave,proposal(closure,{ending:{outcome:"UNNAMED",phase:"afterword"}})],
    {health,duoduo:"alive_confirmed",duoduo_news_known:true});
  const departed = await action(runtime,first,"我陪她出城。");
  expect(departed.pending_fate).toBeUndefined();
  expect(departed.ending).toBeUndefined();
  const last = await action(runtime,departed,"就此收束。");
  expect(last.ending).toEqual({outcome:"UNNAMED",phase:"afterword"});
  expect(last.latest_blocks.some(b => /感染|病死|几率/.test(b.text))).toBe(false);
});

it.each(["你喂她喝了一口水。", "你替她找到一张可以躺下的铺。", "你扶她躺下了，她还没喝下水。"])("settles actual care after departure (%s), preserving the window across SQLite restart, OOC, save transfer and rollback", async care => {
  const note: NarrativeProposal = {
    events:[], sources:[], response_point:{type:"free_action"}, blocks:[{kind:"ooc_answer",text:"你们已经出了北京。"}],
  };
  const { runtime, sqlite, initial, options, first } = await boot([leave,note,proposal(care,{notes:["本轮已实际照护"],ending:{outcome:"HE",phase:"announced"}}),passCare],
    {health:"ill_at_risk",duoduo:"illness",duoduo_news_known:true});
  const departure = await action(runtime,first,"我陪她出城。");
  expect(departure.response_point.type).toBe("free_action");
  expect(departure.suggested_actions).toEqual(leave.suggested_actions);
  await sqlite.close();
  const reopened = db.open();
  const restarted = await createFixtureRuntime({ ...options, sqlite: reopened }, initial);
  const resumed = await restarted.getPlayerState(first.campaign_id);
  expect(resumed).toEqual(departure);
  const repo = new SqliteRepository(reopened);
  const saved = await repo.transaction(tx => loadBranch(tx, first.campaign_id, resumed.branch_id));
  expect(saved.state.host?.notes).toContain(windowNote);
  expect(JSON.stringify(resumed)).not.toContain(windowNote);

  const ooc = await submit(restarted,resumed,{command_type:"ooc_question",payload:{text:"我们在哪里？"}});
  await waitTurn(restarted,first.campaign_id,ooc.turn_id!,t => t.phase === "committed");
  const restored = await restarted.importSaveArchive(await restarted.exportSaveArchive(first.campaign_id));
  if (!restored.ok) throw new Error(restored.error.code);
  const window = await restarted.getPlayerState(restored.campaign_id);
  expect(window.pending_fate).toBeUndefined();
  const cared = await action(restarted,window,care.replace("你","我"));
  expect(cared.ending?.outcome).toBe("HE");
  expect(cared.pending_fate).toBeUndefined();
  const fork = await submit(restarted,cared,{command_type:"backtrack_to_turn",payload:{turn_id:departure.turn_id!}});
  expect(fork.snapshot.pending_fate).toBeUndefined();
  const skipped = await action(restarted,fork.snapshot,lookAway);
  expect(skipped.pending_fate?.status).toBe("awaiting_choice");
  expect(skipped.ending).toBeUndefined();
});

it("remembers delegated care completed before symptoms appeared and does not count a promise", async () => {
  const done = "你托付的店家已经替她备好床褥，扶她歇下了。";
  const care = proposal(done,{notes:["托付已落实"]});
  const fever = "她终于说起病势，身子还有些烫。";
  const illness = proposal(fever,{notes:["此时才发热"]});
  for (const delivered of [true,false]) {
    const { runtime, first, contexts } = await boot([delivered ? care : proposal("店家答应晚些再去。"),illness,
      delivered ? proposal(gate, {ending:{outcome:"HE",phase:"announced"}}) : leave],
      {duoduo:"illness",duoduo_news_known:true});
    let state = await action(runtime,first,"我请店家帮忙照顾她。");
    state = await action(runtime,state,"我问她哪里不舒服。");
    state = await action(runtime,state,"我陪她出城。");
    expect(state.pending_fate).toBeUndefined();
    expect(contexts.at(-1)?.state.host?.notes.includes("托付已落实")).toBe(delivered);
    expect(state.ending?.outcome).toBe(delivered ? "HE" : undefined);
  }
});

it("keeps a failed attempt to fetch water from securing care or consuming the window before its valid result", async () => {
  const check: NarrativeProposal = {
    ...proposal("石坡太滑，溪边的水够不着。"),
    decision:{kind:"ordinary",action_summary:"下到结冰的溪边取水",difficulty_dc:13,specialty_key:"physique",
      success_stakes:"给她取到一碗水。",failure_stakes:"碗落进了溪里，取不到水。"},
  };
  const failure = "碗掉进了溪里，你空着手回来。";
  const {runtime,sqlite,first,contexts} = await boot([leave,check,
    { ...proposal("骰值不可由模型更改。"), decision: check.decision },
    proposal(failure,{request_fate:true})],{health:"ill_at_risk"});
  const cid = first.campaign_id;
  const outside = await action(runtime,first,"我陪她出城。");
  const trying = await submit(runtime,outside,{command_type:"player_action",payload:{text:"我下溪边替她取碗水。"}});
  await waitTurn(runtime,cid,trying.turn_id!,t => t.phase === "needs_character_setup");
  await submit(runtime,await runtime.getPlayerState(cid),{command_type:"select_specialty",payload:{specialty_key:"physique"}});
  await waitTurn(runtime,cid,trying.turn_id!,t => t.phase === "awaiting_decision_confirmation");
  const pending = await runtime.getPlayerState(cid);
  await submit(runtime,pending,{command_type:"submit_player_roll",payload:{decision_id:pending.pending_decision!.decision_id,raw_roll:1}});
  const result = await waitTurn(runtime,cid,trying.turn_id!,t => t.phase === "failed" || t.phase === "committed");
  expect(result.error?.code).toBe("INVALID_PROPOSAL");
  const repo = new SqliteRepository(sqlite);
  expect((await repo.transaction(tx => loadBranch(tx,cid,outside.branch_id))).state.host?.notes).toContain(windowNote);
  await submit(runtime,await runtime.getPlayerState(cid),{command_type:"regenerate_latest",payload:{turn_id:trying.turn_id!}});
  await waitTurn(runtime,cid,trying.turn_id!,t => t.phase === "committed");
  expect(contexts.slice(-2).map(ctx => ctx.decision?.raw_roll)).toEqual([1, 1]);
  expect((await runtime.getPlayerState(cid)).pending_fate?.status).toBe("awaiting_choice");
});

it("imports a pre-window departure with its original pending fate and resolves the saved choice", async () => {
  const {runtime,sqlite,first} = await boot([loss],{health:"ill_at_risk"});
  const cid = first.campaign_id;
  const repo = new SqliteRepository(sqlite);
  await repo.transaction(async tx => {
    const campaign = await loadCampaign(tx,cid);
    const branch = await loadBranch(tx,cid,first.branch_id);
    // Up to v24.5 a departure committed only the departure event, followed immediately by the pending die.
    await commitDirect(tx,campaign,branch,command(first,{command_type:"player_action",payload:{text:"我陪她出城。"}}),
      "narration",gate,[{type:"pianpian_departed",via:"gate",together:true,evidence:gate}]);
    await ensureFateChoice(tx,campaign,branch);
  });
  const legacy = await runtime.getPlayerState(cid);
  expect(legacy.pending_fate?.status).toBe("awaiting_choice");
  const imported = await runtime.importSaveArchive(await runtime.exportSaveArchive(cid));
  if (!imported.ok) throw new Error(imported.error.code);
  const restored = await runtime.getPlayerState(imported.campaign_id);
  expect(restored.pending_fate).toEqual(legacy.pending_fate);
  const resolved = await submit(runtime,restored,{command_type:"submit_player_roll",payload:{decision_id:legacy.pending_fate!.decision_id,raw_roll:10}});
  await waitTurn(runtime,restored.campaign_id,resolved.turn_id!,t => t.phase === "committed");
  expect((await runtime.getPlayerState(restored.campaign_id)).ending?.outcome).toBe("BE");
});

it("does not infer a death or an ending from the text of an unconfirmed message", async () => {
  const {runtime,first} = await boot([
    proposal("大夫提起街上流传的消息，说她已经病故。",{notes:["未经证实，仍待查证"]}),
    proposal("那消息是真的。",{ending:{outcome:"BE",phase:"announced"}}),
  ],{left_estate:false,health:"care_secured",care_received:true});
  const rumor = await action(runtime,first,"我求见大夫。");
  expect(rumor.ending).toBeUndefined();
  const settled = await action(runtime,rumor,"我去府门问确实的消息。");
  expect(settled.ending?.outcome).toBe("BE");
});

it.each(["legacy care","care outside",10,11] as const)("settles the banquet route outside the city without giving the characters offstage news (%s)", async route => {
  const water = "你端水给她，她就着碗沿喝下两口。";
  const care = proposal(water,{notes:["已经照护"],ending:{outcome:"PE",phase:"afterword"}});
  const renewedSymptoms = proposal("她仍有些低热。");
  const script = route === "legacy care" ? [renewedSymptoms,proposal(gate,{ending:{outcome:"PE",phase:"afterword"}})]
    : route === "care outside" ? [leave,care] : [leave,passCare,route === 10 ? loss : survival];
  const {runtime,first,sqlite} = await boot(script,{
    health: route === "legacy care" ? "care_secured" : "ill_at_risk", duoduo:"other_death", duoduo_news_known:false,
  }, {banquet_wine:{plan_completed:true,joint_deaths:true}});
  const before = route === "legacy care" ? await action(runtime,first,"我问她今日的病情。") : first;
  let state = await action(runtime,before,"我陪她出城。");
  expect(state.pending_fate).toBeUndefined();
  if (route !== "legacy care") {
    expect(state.ending).toBeUndefined();
    expect(state.latest_blocks.map(b => b.text).join("")).not.toContain("两王");
    state = await action(runtime,state,route === "care outside" ? "我给她喂水。" : lookAway);
    if (typeof route === "number") {
      const fate = state.pending_fate!;
      await submit(runtime,state,{command_type:"submit_player_roll",payload:{decision_id:fate.decision_id,raw_roll:route}});
      await waitTurn(runtime,state.campaign_id,fate.turn_id,t => t.phase === "committed");
      state = await runtime.getPlayerState(state.campaign_id);
    }
  }
  expect(state.ending?.outcome).toBe(route === 10 ? "BE" : "PE");
  expect(state.pending_fate).toBeUndefined();
  const repo = new SqliteRepository(sqlite);
  const saved = await repo.transaction(tx => loadBranch(tx,state.campaign_id,state.branch_id));
  expect(saved.state.ending?.duoduo_news_known).toBe(false);
  expect(JSON.stringify(state)).not.toMatch(/两王|joint_deaths|duoduo_news_known/);
  const rolls = await sqlite.query<{ n:number }>("SELECT COUNT(*) AS n FROM xl_turns WHERE campaign_id=? AND json_extract(payload,'$.fate.raw_roll') IS NOT NULL",[state.campaign_id]);
  expect(rolls[0]?.n).toBe(typeof route === "number" ? 1 : 0);
});

it("announces HE with the actual death news, waits for the reconciliation answer and shows CG07 only in the afterword", async () => {
  const news = "你亲眼看见多铎病亡的讣告。";
  const safe = "关上门后，只有两人在这处住处独坐。";
  const note = "那时有些话，我一直留在心里。";
  const firstLine = note + "你还愿意听么？";
  const lastLine = "我愿把这些事告诉你。";
  const afterword = "两人在城外的住处生火。她添了柴。灶上的水慢慢开了。";
  const cue = {kind:"cg07",observed:"shared_life_outside",evidence:afterword} as const;
  const script: NarrativeProposal[] = [leave,proposal(safe,{notes:["已安顿在安全住处"]}),
    {...proposal(news,{ending:{outcome:"HE",phase:"reconciliation"}}),presentation:[cue],
      blocks:[{kind:"narration",text:news},{kind:"dialogue",speaker:"pianpian",text:firstLine}],
      response_point:{type:"npc_question_pending",question:firstLine}},
    { ...proposal("",{notes:["旧事谈到一半"]}),blocks:[{kind:"dialogue",speaker:"pianpian",text:"后来的事，你也想听么？"}],
      response_point:{type:"npc_question_pending",question:"后来的事，你也想听么？"} },
    { ...proposal("",{ending:{phase:"afterword",together:true}}),blocks:[{kind:"dialogue",speaker:"pianpian",text:lastLine}],
      response_point:{type:"continue_allowed"} },
    {...proposal(afterword,{ending:{phase:"finished"}}),presentation:[cue]}];
  // The death has occurred offstage. Neither character has received the news when this route opens.
  const clock = {date:{year:1649 as const,month:3,day:18},minute_of_day:900};
  const calendar = {...calendarFor(court),clock,milestones:{doduo_illness_death:clock}};
  const sqlite = db.open();
  const runtime = await createFixtureRuntime({sqlite,http:offlineHttp,secrets:memorySecrets(),storySource,narrator:{propose:async () => script.shift()!}},
    {...court,calendar,ending:{...endingFor(court),left_estate:true}});
  let state = await action(runtime,await runtime.createCampaign({}),"我陪她出城。");
  state = await action(runtime,state,"我同她在住处歇一歇。");
  state = await action(runtime,state,"我查阅这份讣告。");
  expect(state.ending).toEqual({outcome:"HE",phase:"reconciliation"});
  expect(state.latest_blocks.filter(b => b.kind !== "player_action").map(b => b.text)).toEqual([news,firstLine]);
  expect(state.latest_blocks.at(-1)?.speaker).toMatchObject({speaker_id:"pianpian"});
  expect(state.response_point.type).toBe("npc_question_pending");
  expect(state.allowed_commands).toContain("player_action");
  expect(state.allowed_commands).not.toContain("continue_narration");
  expect(state.cues.map(c => c.asset_id)).not.toContain("cg_07");
  state = await action(runtime,state,"我想听，你慢慢说。");
  expect(state.response_point.type).toBe("npc_question_pending");
  expect(state.ending?.phase).toBe("reconciliation");
  state = await action(runtime,state,"我还听着。");
  expect(state.ending?.phase).toBe("afterword");
  expect(state.allowed_commands).toContain("continue_narration");
  expect(state.allowed_commands).toContain("player_action");
  state = await advance(runtime,state);
  expect(state.ending).toEqual({outcome:"HE",phase:"finished"});
  expect(state.response_point.type).toBe("ended_or_epilogue");
  expect(state.allowed_commands).toContain("ooc_question");
  for (const unavailable of ["player_action", "continue_narration", "fast_forward"]) {
    expect(state.allowed_commands).not.toContain(unavailable);
  }
  expect(state.cues.map(c => c.asset_id)).toContain("cg_07");
  expect(state.latest_blocks.at(-1)?.text).toBe("欢迎回到永定门外。");
  expect(state.cues.find(c => c.asset_id === "cg_07")?.anchor_block_id).toBe(state.latest_blocks.at(-1)?.block_id);
});

it("separates an unescaped NE from an escaped survivor whose pursuer died by an unlisted cause", async () => {
  const closure = "府中已定最终处置，她这一生再无出府之日。";
  const {runtime,first} = await boot([proposal(closure,{ending:{outcome:"NE",phase:"announced"}})],{left_estate:false});
  expect((await action(runtime,first,"就此收束。")).ending?.outcome).toBe("NE");
  const evidence = "她独自走出了城门。";
  const solo = await boot([proposal(evidence,{visibility:"offstage",ending:{outcome:"OTHER",phase:"afterword"}})],
    {zhiyou_alive:false,duoduo:"other_death",duoduo_news_known:true});
  expect(solo.first.allowed_commands).toContain("player_action");
  const settled = await action(solo.runtime,solo.first,"我想知道她的去向。");
  expect(settled.ending).toEqual({outcome:"OTHER",phase:"afterword"});
  expect(settled.scene_meta.location_label).toBe(solo.first.scene_meta.location_label);
  expect(settled.cues.map(c => c.asset_id)).not.toContain("cg_07");
});

it.each([true, undefined])("invites once after the unnamed afterword (together=%s)", async together => {
  const raw = JSON.parse(readFileSync(new URL("../fixtures/addendum097/20_无名结局_宣布时刻.json", import.meta.url), "utf8"));
  const { response_point, ...ruling } = raw.ruling;
  if (!together) delete ruling.ending.together;
  const announced = { ...proposal("", ruling), blocks: raw.末三段, response_point };
  const after = { ...proposal("车轮缓缓转动。", { ending: { phase: "afterword" } }), response_point };
  const final = proposal("雪停了。", { ending: { phase: "finished" } });
  const { runtime, first } = await boot([leave, announced, after, final,
    { events: [], sources: [], response_point: { type: "free_action" }, blocks: [{ kind: "ooc_answer", text: "故事已经结束。" }] }],
    { health: "no_symptoms", duoduo: "alive_confirmed", duoduo_news_known: true });
  const start = await action(runtime, first, "我陪她出城。");
  const shown = await action(runtime, start, raw.本轮输入);
  expect(shown.ending?.phase).toBe("announced");
  expect(shown.latest_blocks.map(b => b.text)).not.toContain("欢迎回到永定门外。");
  const middle = await advance(runtime, shown);
  expect(middle.ending?.phase).toBe("afterword");
  expect(middle.latest_blocks.map(b => b.text)).not.toContain("欢迎回到永定门外。");
  const end = await advance(runtime, middle);
  expect(end.ending?.phase).toBe("finished");
  expect(end.latest_blocks.filter(b => b.text === "欢迎回到永定门外。")).toHaveLength(1);
  expect(end.allowed_commands).not.toContain("continue_narration");
  const ooc = await submit(runtime, end, { command_type: "ooc_question", payload: { text: "结束了吗？" } });
  const turn = await waitTurn(runtime, end.campaign_id, ooc.turn_id!, t => ["committed", "failed"].includes(t.phase));
  expect(turn.phase).toBe("committed");
  const again = await runtime.getPlayerState(end.campaign_id);
  expect(again.latest_blocks.map(b => b.text)).not.toContain("欢迎回到永定门外。");
});
