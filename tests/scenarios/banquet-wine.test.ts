import { afterEach, expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import { STORY_VERSION } from "@xueluo/contracts";
import type { BanquetWineEvent, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarDue, calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { classifyEnding, endingFor } from "../../packages/engine/src/domain/ending.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { lockRoll, makeDecision } from "../../packages/engine/src/domain/rules.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import type { BranchRow } from "../../packages/engine/src/runtime/records.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const beat = (value: BanquetWineEvent["beat"]): BanquetWineEvent => ({ type: "banquet_wine", beat: value });
function start(): WorldState {
  const base = openingState();
  const clock = storyMoment(2, 15, 15);
  return { ...base, intro_pending: false, gate_queue: false, location: "city_street", player_specialty: "physique",
    identity_known: true, calendar: { ...calendarFor(base), recognized_pianpian: true, clock },
    scene: { ...describeStoryMoment(clock), location_label: "客店" } };
}
const move = (location: WorldState["location"], location_label: string): WorldEvent =>
  ({ type: "scene_moved", method: "travel", location, location_label });
function draft(text: string, ...events: WorldEvent[]): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events, sources: [], response_point: { type: "free_action" } };
}

it("does not complete the plan or start its pursuit on a failed locked check", () => {
  const base = start();
  const state = reduceEvents(base, [move("prince_residence", "厨库院"), beat("prop_received"), beat("stores_seen")]);
  const decision = lockRoll(makeDecision("die", "turn", { kind: "ordinary", difficulty_dc: 12,
    specialty_key: null, action_summary: "应对眼前的变故", success_stakes: "这件事做成了。", failure_stakes: "没能做成。" }, null), 2);
  const ctx: StoryContext = { state, decision, story_version: STORY_VERSION, campaign_id: "game", branch_id: "branch",
    turn_id: "turn", generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [],
    command: { campaign_id: "game", branch_id: "branch", operation_id: "action", expected_state_version: 0,
      expected_session_revision: 0, command_type: "player_action", payload: { text: "我试着办成先前那件事。" } } };
  expect(() => approveNarrative(ctx, draft("这件事已经做成。", beat("plan_completed")))).toThrow();
  const actual = reduceEvents(state, approveNarrative(ctx, draft("你只能暂时放下此事。")).events);
  expect(actual.banquet_wine?.plan_completed).toBeUndefined();
  expect(actual.mansion?.chase).toBeUndefined();
});

it("keeps recognition, discovery, and interruption independent of each other and of a direct PE", () => {
  const before = start();
  const mansion = reduceEvent(before, move("prince_residence", "厨库院"));
  expect(() => reduceEvent(mansion, beat("plan_completed"))).toThrow();
  const plan = reduceEvents(mansion, [beat("stores_seen"), beat("prop_received"), beat("plan_completed")]);
  expect(plan.mansion?.chase).toEqual({ kind: "banquet_wine", rounds: 0, status: "active" });
  expect(() => reduceEvent(plan, beat("joint_deaths"))).toThrow();
  const evening = reduceEvent(plan, { type: "story_time_advanced", minutes: 240 });
  for (const stop of ["plan_exposed", "plan_blocked"] as const) {
    const halted = reduceEvent(evening, beat(stop));
    expect(halted.banquet_wine?.guard_recognized).toBeUndefined();
    expect(() => reduceEvent(halted, beat("joint_deaths"))).toThrow();
  }
  const seen = reduceEvents(evening, [beat("guard_recognized"), beat("joint_deaths")]);
  expect(seen.banquet_wine?.plan_exposed).toBeUndefined();
  expect(seen.ending?.duoduo_news_known).toBe(false);
  const late = reduceEvent(seen, { type: "story_time_advanced", minutes: 1440 });
  expect(calendarDue(late).map(d => d.milestone)).not.toContain("pianpian_summons_sent");
  const end = { ...endingFor(seen), duoduo_news_known: true, left_estate: true, departed_via: "gate" as const };
  expect(classifyEnding({ ...seen, ending: end })).toBe("OTHER");
  expect(classifyEnding({ ...seen, ending: { ...end, together: true } })).toBe("PE");
  expect(classifyEnding({ ...seen, ending: { ...end, together: true, health: "ill_at_risk" } })).toBeNull();
  expect(classifyEnding({ ...seen, ending: { ...end, together: true, health: "dead" } })).toBe("BE");
  expect(classifyEnding({ ...before, ending: { ...end, duoduo: "by_zhiyou" } })).toBe("PE");
});

it("retains completed dance history and suppresses the superseded summons and illness only on the joint-deaths route", () => {
  const before = start();
  const feast = storyMoment(2, 15, 18);
  const base = { ...before, calendar: { ...calendarFor(before), clock: storyMoment(2, 16, 9),
    milestones: { flower_festival_feast: feast, pianpian_danced: feast } } };
  const aftermath = { ...base, banquet_wine: { joint_deaths: true as const } };
  expect(aftermath.calendar.milestones.pianpian_danced).toEqual(feast);
  for (const milestone of ["pianpian_summons_sent", "pianpian_summons_attended", "pianpian_original_action_completed", "doduo_onset", "doduo_illness_death"] as const) {
    expect(calendarDue(aftermath).map(d => d.milestone)).not.toContain(milestone);
    expect(() => reduceEvent(aftermath, { type: "calendar_milestone", milestone })).toThrow();
  }
  expect(calendarDue({ ...base, banquet_wine: { plan_blocked: true } }).map(d => d.milestone)).toContain("pianpian_summons_sent");
});

it("has a concise afterword for workbench overrides without published epilogue prose", async () => {
  for (const text of ["# 旧版主持手册", '<a id="banquet-pe-epilogue"></a>\n### 历史尾声\n主持备忘']) {
    const index = createStoryIndex({ readText: async () => text });
    expect((await index.banquetAfterword()).join("")).toMatch(/桂林守住.*湘南反攻.*江上会师.*扬州光复。$/u);
  }
});

let db: Awaited<ReturnType<typeof createSqliteSandbox>> | undefined;
afterEach(async () => { await db?.dispose(); db = undefined; });

it("round-trips the wine route, grants the next-day audience and gate answer, and closes after Yangzhou", async () => {
  db = await createSqliteSandbox();
  const sqlite = db.open();
  const repo = new SqliteRepository(sqlite);
  const script: NarrativeProposal[] = [];
  const runtime = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource, narrator: {
    async propose() { const next = script.shift(); if (!next) throw new Error("Unexpected extra call"); return next; },
  } }, start());
  let state: PlayerSnapshot = await runtime.createCampaign({});
  const readBranch = () => repo.transaction(tx => tx.get<BranchRow>("branches", state.campaign_id, state.branch_id));
  async function act(text: string, result: NarrativeProposal) {
    script.push(result);
    const submitted = await submit(runtime, state, { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(runtime, state.campaign_id, submitted.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(turn.error).toBeNull();
    state = await runtime.getPlayerState(state.campaign_id);
  }
  await act("我看看大车。", draft("小二在街口收了一车宴酒。", beat("cart_seen")));
  await act("我去赴约。", draft("说定的物件已经交到你手里。", beat("prop_received")));
  await act("我进府去看厨库。", draft("你到了厨库院，认出了那批货。", move("prince_residence", "主府厨库院"), beat("stores_seen")));
  await act("我决定把那件事做完。", draft("事情已经办成。廊下有声响，守卫认出了你，追了上来。", beat("plan_completed"), beat("guard_recognized")));
  script.push({ ...draft("追逐尚无分晓。"), decision: { kind: "ordinary", difficulty_dc: 12, specialty_key: "physique",
    action_summary: "从这场追逐中脱身", success_stakes: "顺利离开。", failure_stakes: "未能离开。" } });
  const attempt = await submit(runtime, state, { command_type: "player_action", payload: { text: "我打算脱身回客店。" } });
  await waitTurn(runtime, state.campaign_id, attempt.turn_id!, t => t.phase === "awaiting_decision_confirmation");
  state = await runtime.getPlayerState(state.campaign_id);
  script.push(draft("你已经离开王府，回到了客店。", move("city_street", "客店")));
  const roll = await submit(runtime, state, { command_type: "submit_player_roll", payload: { decision_id: state.pending_decision!.decision_id, raw_roll: 17 } });
  const result = await waitTurn(runtime, state.campaign_id, roll.turn_id!, t => t.phase === "committed" || t.phase === "failed");
  expect(result.error).toBeNull();
  state = await runtime.getPlayerState(state.campaign_id);
  await act("我留在客店，次日再去。", draft("掌柜的儿子又来换门边的水。", { type: "story_time_advanced", minutes: 1080 }));
  expect((await readBranch())?.state).toMatchObject({ banquet_wine: { joint_deaths: true }, ending: { duoduo_news_known: false } });
  expect(JSON.stringify(state)).not.toMatch(/banquet_wine|joint_deaths|两王同亡/);
  const imported = await runtime.importSaveArchive(await runtime.exportSaveArchive(state.campaign_id));
  if (!imported.ok) throw new Error(imported.error.code);
  state = await runtime.getPlayerState(imported.campaign_id);
  expect((await readBranch())?.state.mansion?.chase).toEqual({ kind: "banquet_wine", rounds: 1, status: "escaped" });
  await act("我问清消息，进府找她。", draft("府里传来确讯，两位王爷同夜亡故。翩翩在堂里等着。",
    { type: "duoduo_outcome_known", outcome: "other_death", evidence: "两王同夜亡故的消息已经送到。" },
    move("prince_residence", "主府堂屋"), { type: "scene_contact", mode: "face_to_face", identified: true }));
  const question = "二位往哪里去？";
  await act("你愿意和我一道走么？", {
    ...draft("", { type: "plan_agreed" }, beat("gate_question")),
    blocks: [{ kind: "dialogue", speaker: "pianpian", text: "我愿意。咱们这就走吧。" }, { kind: "dialogue", speaker: "门房", text: question }],
    response_point: { type: "npc_question_pending", question },
  });
  expect(state.response_point).toMatchObject({ type: "npc_question_pending", question });
  await act("我陪她回乡养病。", draft("门房听完便让开了。你们一道出了府门。", beat("gate_cleared"),
    { type: "pianpian_left_estate", together: true, evidence: "两人已出府。" }));
  await act("趁城门开着，我们一起出城。", draft("你和她一同出了北京。", { type: "pianpian_departed", via: "gate", together: true, evidence: "已同行离京。" }));
  expect(state.ending).toMatchObject({ outcome: "PE", phase: "afterword" });
  expect(state.latest_blocks.at(-1)?.text).toContain("两王因宴酒");
  script.push({ ...draft(""), blocks: [{ kind: "ooc_answer", text: "接着看后日谈即可。" }] });
  const aside = await submit(runtime, state, { command_type: "ooc_question", payload: { text: "我还能继续看么？" } });
  await waitTurn(runtime, state.campaign_id, aside.turn_id!, t => t.phase === "committed");
  state = await runtime.getPlayerState(state.campaign_id);
  expect(state.ending?.phase).toBe("afterword");
  expect(state.latest_blocks.map(b => b.kind)).toEqual(["ooc_question", "ooc_answer"]);
  const afterword = await submit(runtime, state, { command_type: "continue_narration", payload: {} });
  await waitTurn(runtime, state.campaign_id, afterword.turn_id!, t => t.phase === "committed");
  state = await runtime.getPlayerState(state.campaign_id);
  expect(state.ending?.phase).toBe("finished");
  const paragraphs = state.latest_blocks.map(b => b.text);
  const quoted = (await storySource.readText("00_开团与主持手册.md")).split('<a id="banquet-pe-epilogue"></a>')[1]!.split("# 第八章")[0]!
    .split(/\r?\n/u).filter(line => line.startsWith("> ")).map(line => line.slice(2));
  expect(paragraphs).toEqual(quoted);
  expect(paragraphs).toHaveLength(5);
  const history = paragraphs.join("");
  expect(history).toMatch(/桂林城里仍用永历年号.*李定国率军大举反攻.*舟师相应.*扬州光复。$/u);
  expect(history.match(/扬州光复/g)).toHaveLength(1);
  expect(script).toHaveLength(0);
});
