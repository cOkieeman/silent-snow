import { afterEach, beforeEach, expect, it } from "vitest";
import type { GameRuntimePort, PlayerSnapshot } from "@xueluo/contracts";
import type { EndingState, NarrativeProposal, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { calendarFor } from "../../packages/engine/src/domain/calendar.js";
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
function proposal(text: string, ...events: WorldEvent[]): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events, sources: [], response_point: { type: "free_action" } };
}
const leave: NarrativeProposal = {
  ...proposal(gate, { type: "pianpian_departed", via: "gate", together: true, evidence: gate }),
  suggested_actions: ["问她要不要到路旁歇息", "替她遮住路上的风"],
};
const passCare = proposal("你望向远处的路口。");
const lookAway = "我看看前面的路。";
async function boot(script: NarrativeProposal[], facts: Partial<EndingState> = {}, branch: Pick<WorldState,"banquet_wine"> = {}) {
  const sqlite = db.open();
  const initial = { ...court, ...branch, relationships: "permitted" as const,
    ending: { ...endingFor(court), left_estate: true, ...facts } };
  const options = { sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose: async () => { const next = script.shift(); if (!next) throw new Error("No further scripted turn"); return next; } } };
  const runtime = await createFixtureRuntime(options, initial);
  return { runtime, sqlite, initial, options, first: await runtime.createCampaign({}) };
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
  const { runtime, sqlite, initial, options, first } = await boot([leave, passCare], { health:"ill_at_risk", duoduo:"by_zhiyou", duoduo_news_known:true });
  const cid = first.campaign_id;
  const window = await action(runtime, first, "我陪她出城。");
  expect(window.pending_fate).toBeUndefined();
  expect(window.allowed_commands).toContain("player_action");
  const departure = await action(runtime, window, lookAway);
  const fate = departure.pending_fate!;
  expect(departure.pending_decision).toBeNull();
  expect(departure.suggested_actions ?? []).toEqual([]);
  expect(departure.ending).toBeUndefined();
  expect(departure.latest_blocks.at(-1)?.text).toBe("这一下，看运气。");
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
  expect(finished.latest_blocks.filter(b => b.kind === "ending")).toHaveLength(1);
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

it("uses a real unmodified d20 for a GM roll and shares its lock with a sibling already waiting", async () => {
  const { runtime, sqlite, first } = await boot([leave, passCare], {health:"ill_at_risk"});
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
  const boat = proposal(sailing,{type:"pianpian_departed",via:"boat",together:true,evidence:sailing});
  const ill = await boot([proposal("你们站在码头等船。"),boat,passCare],{health:"ill_at_risk"});
  const dock = await action(ill.runtime,ill.first,"我陪她等船。");
  expect(dock.pending_fate).toBeUndefined();
  const sailingAway = await action(ill.runtime,dock,"我陪她一起登船。");
  expect(sailingAway.pending_fate).toBeUndefined();
  expect((await action(ill.runtime,sailingAway,lookAway)).pending_fate?.status).toBe("awaiting_choice");
  const illness = "大夫在床前诊明她的病势凶险。";
  const late = await boot([leave,proposal(illness,{type:"pianpian_health_observed",health:"ill_at_risk",evidence:illness})]);
  const well = await action(late.runtime,late.first,"我陪她出城。");
  const later = await action(late.runtime,well,"我听大夫说病情。");
  expect(later.pending_fate).toBeUndefined();
  expect(later.latest_blocks.map(b => b.text)).not.toContain("这一下，看运气。");
});

it.each(["no_symptoms","care_secured","risk_resolved"] as const)("finishes an asymptomatic or already protected escape (%s) without a die", async health => {
  const closure = "就此收束，你们停下脚步。";
  const { runtime, first } = await boot([leave,proposal(closure,{type:"ending_opportunity",safe_reunion:false,evidence:closure})],
    {health,duoduo:"alive_confirmed",duoduo_news_known:true});
  const departed = await action(runtime,first,"我陪她出城。");
  expect(departed.pending_fate).toBeUndefined();
  expect(departed.ending).toBeUndefined();
  const last = await action(runtime,departed,"就此收束。");
  expect(last.ending).toEqual({outcome:"UNNAMED",phase:"afterword"});
  expect(last.latest_blocks.some(b => /感染|病死|几率/.test(b.text))).toBe(false);
});

it.each(["你喂她喝了一口水。", "你替她找到一张可以躺下的铺。"])("settles actual care after departure (%s), preserving the window across OOC, save transfer and rollback", async care => {
  const note: NarrativeProposal = {
    ...proposal(""), blocks:[{kind:"ooc_answer",text:"你们已经出了北京。"}],
  };
  const { runtime, first } = await boot([leave,note,proposal(care,{type:"pianpian_cared_for",evidence:care}),passCare],
    {health:"ill_at_risk",duoduo:"illness",duoduo_news_known:true});
  const departure = await action(runtime,first,"我陪她出城。");
  expect(departure.response_point.type).toBe("free_action");
  expect(departure.suggested_actions).toEqual(leave.suggested_actions);
  const ooc = await submit(runtime,departure,{command_type:"ooc_question",payload:{text:"我们在哪里？"}});
  await waitTurn(runtime,first.campaign_id,ooc.turn_id!,t => t.phase === "committed");
  const restored = await runtime.importSaveArchive(await runtime.exportSaveArchive(first.campaign_id));
  if (!restored.ok) throw new Error(restored.error.code);
  const window = await runtime.getPlayerState(restored.campaign_id);
  expect(window.pending_fate).toBeUndefined();
  const cared = await action(runtime,window,care.replace("你","我"));
  expect(cared.ending?.outcome).toBe("HE");
  expect(cared.pending_fate).toBeUndefined();
  const fork = await submit(runtime,cared,{command_type:"backtrack_to_turn",payload:{turn_id:departure.turn_id!}});
  expect(fork.snapshot.pending_fate).toBeUndefined();
  const skipped = await action(runtime,fork.snapshot,lookAway);
  expect(skipped.pending_fate?.status).toBe("awaiting_choice");
  expect(skipped.ending).toBeUndefined();
});

it("remembers delegated care completed before symptoms appeared and does not count a promise", async () => {
  const done = "你托付的店家已经替她备好床褥，扶她歇下了。";
  const care = proposal(done,{type:"pianpian_cared_for",evidence:done});
  const fever = "她终于说起病势，身子还有些烫。";
  const illness = proposal(fever,{type:"pianpian_health_observed",health:"ill_at_risk",evidence:fever});
  for (const delivered of [true,false]) {
    const { runtime, first } = await boot([delivered ? care : proposal("店家答应晚些再去。"),illness,leave],
      {duoduo:"illness",duoduo_news_known:true});
    let state = await action(runtime,first,"我请店家帮忙照顾她。");
    state = await action(runtime,state,"我问她哪里不舒服。");
    state = await action(runtime,state,"我陪她出城。");
    expect(state.pending_fate).toBeUndefined();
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
  const {runtime,sqlite,first} = await boot([leave,check,
    proposal(failure,{type:"pianpian_cared_for",evidence:"已经取到水给她喝"}),proposal(failure)],{health:"ill_at_risk"});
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
  expect((await repo.transaction(tx => loadBranch(tx,cid,outside.branch_id))).state.ending)
    .toMatchObject({health:"ill_at_risk",departure_care_window:"open"});
  await submit(runtime,await runtime.getPlayerState(cid),{command_type:"regenerate_latest",payload:{turn_id:trying.turn_id!}});
  await waitTurn(runtime,cid,trying.turn_id!,t => t.phase === "committed");
  expect((await runtime.getPlayerState(cid)).pending_fate?.status).toBe("awaiting_choice");
});

it("imports a pre-window departure with its original pending fate and resolves the saved choice", async () => {
  const {runtime,sqlite,first} = await boot([],{health:"ill_at_risk"});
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

it("protects a cared-for character from this illness while retaining an independently established death", async () => {
  const {runtime,first} = await boot([
    proposal("大夫带来了她病故的消息。",{type:"pianpian_health_observed",health:"dead",death_cause:"illness",evidence:"病故"}),
    proposal("府中传出了她已被处死的确讯。",{type:"pianpian_health_observed",health:"dead",death_cause:"other",evidence:"已经处死"}),
  ],{left_estate:false,health:"care_secured",care_received:true});
  const proposed = await submit(runtime,first,{command_type:"player_action",payload:{text:"我求见大夫。"}});
  expect((await waitTurn(runtime,first.campaign_id,proposed.turn_id!,t => t.phase === "failed")).error?.code).toBe("INVALID_PROPOSAL");
  const settled = await action(runtime,await runtime.getPlayerState(first.campaign_id),"我去府门问确实的消息。");
  expect(settled.ending?.outcome).toBe("BE");
});

it.each(["legacy care","care outside",10,11] as const)("settles the banquet route outside the city without giving the characters offstage news (%s)", async route => {
  const water = "你端水给她，她就着碗沿喝下两口。";
  const care = proposal(water,{type:"pianpian_cared_for",evidence:water});
  const renewedSymptoms = proposal("她仍有些低热。",{type:"pianpian_health_observed",health:"ill_at_risk",evidence:"低热未退"});
  const script = route === "legacy care" ? [renewedSymptoms,leave] : [leave,route === "care outside" ? care : passCare];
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
  expect(state.latest_blocks.filter(b => b.kind === "ending")).toHaveLength(1);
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
  const script: NarrativeProposal[] = [leave,proposal(safe,{type:"ending_opportunity",safe_reunion:true,evidence:safe}),
    {...proposal(news,{type:"duoduo_outcome_known",outcome:"illness",evidence:news}),presentation:[cue]},
    { ...proposal("",{type:"reconciliation_spoken",note,settled:true}),blocks:[{kind:"dialogue" as const,speaker:"pianpian" as const,text:firstLine}],
      response_point:{type:"npc_question_pending" as const,question:firstLine} },
    { ...proposal("",{type:"reconciliation_spoken",note:lastLine,settled:true}),blocks:[{kind:"dialogue" as const,speaker:"pianpian" as const,text:lastLine}] },
    {...proposal(afterword),presentation:[cue]}];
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
  expect(state.latest_blocks.filter(b => b.kind === "ending")).toHaveLength(1);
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
  expect(state.allowed_commands).not.toContain("player_action");
  state = await advance(runtime,state);
  expect(state.ending).toEqual({outcome:"HE",phase:"finished"});
  expect(state.response_point.type).toBe("ended_or_epilogue");
  expect(state.allowed_commands).toContain("ooc_question");
  for (const unavailable of ["player_action", "continue_narration", "fast_forward"]) {
    expect(state.allowed_commands).not.toContain(unavailable);
  }
  expect(state.cues.map(c => c.asset_id)).toContain("cg_07");
});

it("separates an unescaped NE from an escaped survivor whose pursuer died by an unlisted cause", async () => {
  const closure = "府中已定最终处置，她这一生再无出府之日。";
  const {runtime,first} = await boot([proposal(closure,{type:"ending_opportunity",safe_reunion:false,evidence:closure})],{left_estate:false});
  expect((await action(runtime,first,"就此收束。")).ending?.outcome).toBe("NE");
  const evidence = "她独自走出了城门。";
  const solo = await boot([proposal(evidence,{type:"pianpian_departed",via:"gate",together:false,evidence})],
    {zhiyou_alive:false,duoduo:"other_death",duoduo_news_known:true});
  expect(solo.first.allowed_commands).not.toContain("player_action");
  const settled = await advance(solo.runtime,solo.first);
  expect(settled.ending).toEqual({outcome:"OTHER",phase:"afterword"});
  expect(settled.scene_meta.location_label).toBe(solo.first.scene_meta.location_label);
  expect(settled.cues.map(c => c.asset_id)).not.toContain("cg_07");
});
