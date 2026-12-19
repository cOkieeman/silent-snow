import { afterEach, expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import { STORY_VERSION } from "@xueluo/contracts";
import type { BanquetWineEvent, HostChange, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { lockRoll, makeDecision } from "../../packages/engine/src/domain/rules.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { createStoryIndex, manualPath } from "../../packages/engine/src/retrieval/index.js";
import type { BranchRow } from "../../packages/engine/src/runtime/records.js";
import { dynamicTrial } from "../support/dynamic-replay.js";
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
function draft(text: string, ruling: HostChange = {}): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events: [], ruling, sources: [], response_point: { type: "free_action" } };
}

function gateContext(text: string): StoryContext {
  const base = start();
  const clock = storyMoment(2, 16, 9);
  const state: WorldState = { ...base, location: "prince_residence_doorway", visibility: "face_to_face",
    relationships: "agreed", calendar: { ...calendarFor(base), clock },
    scene: { ...describeStoryMoment(clock), location_label: "府门" },
    banquet_wine: { joint_deaths: true, gate_question: true },
    response_point: { type: "npc_question_pending", question: "二位往哪里去？", asker_display_name: "门房" },
  };
  return { state, story_version: STORY_VERSION, campaign_id: "game", branch_id: "branch",
    turn_id: "turn", generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [],
    command: { campaign_id: "game", branch_id: "branch", operation_id: "action", expected_state_version: 0,
      expected_session_revision: 0, command_type: "player_action", payload: { text } } };
}

it.each(["我不回答门房，转头问她冷不冷。", "我说出缘由。"])("lets the host keep the gate question open after %s", action => {
  const ctx = gateContext(action);
  const prose = "她把手缩进袖里，门房还等着你开口。";
  const approved = approveNarrative(ctx, { ...draft(prose),
    response_point: { type: "npc_question_pending", question: "二位往哪里去？", asker_display_name: "门房" },
  });
  expect(approved.proposal.blocks[0]?.text).toBe(prose);
  expect(approved.events).not.toContainEqual(beat("gate_cleared"));
  expect(approved.response).toEqual(ctx.state.response_point);
  expect(reduceEvents(ctx.state, approved.events).relationships).toBe("agreed");
});

it.each(["我拒绝回答门房。", "我只低头看着门槛。", "我陪她回乡养病。"])("accepts the host's clearance without imposing a prescribed answer (%s)", action => {
  const ctx = gateContext(action);
  const approved = approveNarrative(ctx, draft("那人敛了袖，朝阶下一引。", { relationship: "permitted" }));
  expect(reduceEvents(ctx.state, approved.events).relationships).toBe("permitted");
  expect(approved.response.type).toBe("free_action");
});

it("does not infer a change from a familiar phrase in prose", () => {
  const ctx = gateContext("回乡侍疾。");
  const approved = approveNarrative(ctx, draft("门房听完便让开了。"));
  expect(reduceEvents(ctx.state, approved.events).relationships).toBe("agreed");
});

it("keeps a failed die locked when returning to the host and does not start a pursuit automatically", () => {
  const base = start();
  const state = reduceEvents(base, [move("prince_residence", "厨库院"), beat("prop_received"), beat("stores_seen")]);
  const decision = lockRoll(makeDecision("die", "turn", { kind: "ordinary", difficulty_dc: 12,
    specialty_key: null, action_summary: "应对眼前的变故", success_stakes: "这件事做成了。", failure_stakes: "没能做成。" }, null), 2);
  const ctx: StoryContext = { state, decision, story_version: STORY_VERSION, campaign_id: "game", branch_id: "branch",
    turn_id: "turn", generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [],
    command: { campaign_id: "game", branch_id: "branch", operation_id: "action", expected_state_version: 0,
      expected_session_revision: 0, command_type: "player_action", payload: { text: "我试着办成先前那件事。" } } };
  expect(() => approveNarrative(ctx, { ...draft("这件事还得看运气。"), decision: { kind: "ordinary",
    difficulty_dc: 12, specialty_key: null, action_summary: "再试一次", success_stakes: "成了。", failure_stakes: "没成。" } }))
    .toThrow(/Unexpected decision/);
  const actual = reduceEvents(state, approveNarrative(ctx, draft("你只能暂时放下此事。")).events);
  expect(actual.banquet_wine?.plan_completed).toBeUndefined();
  expect(actual.mansion?.chase).toBeUndefined();
});

it("replays legacy saves with recognition, discovery, and interruption independent of each other and of a direct PE", () => {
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
  expect(calendarFor(late).milestones.pianpian_summons_sent).toBeUndefined();
  // The same saved facts can lead to different outcomes at the host's discretion.
  for (const outcome of ["PE", "BE", "OTHER"] as const) {
    const ctx = { ...gateContext("我听完下文。"), state: late };
    const { events } = approveNarrative(ctx, draft("雪落在阶前。", { ending: { outcome } }));
    expect(reduceEvents(late, events).ending).toMatchObject({ outcome, phase: "announced" });
  }
  expect(reduceEvents(late, [{ type: "ending_announced", outcome: "PE" }]).ending?.outcome).toBe("PE");
  expect(late.ending?.outcome).toBeNull();
});

it("replays legacy completed dance history and suppresses the superseded summons and illness only on the joint-deaths route", () => {
  const before = start();
  const feast = storyMoment(2, 15, 18);
  const base = { ...before, calendar: { ...calendarFor(before), clock: storyMoment(2, 16, 9),
    milestones: { flower_festival_feast: feast, pianpian_danced: feast } } };
  const aftermath = { ...base, banquet_wine: { joint_deaths: true as const } };
  expect(aftermath.calendar.milestones.pianpian_danced).toEqual(feast);
  for (const milestone of ["pianpian_summons_sent", "pianpian_summons_attended", "pianpian_original_action_completed", "doduo_onset", "doduo_illness_death"] as const) {
    expect(() => reduceEvent(aftermath, { type: "calendar_milestone", milestone })).toThrow();
  }
  const blocked = reduceEvent({ ...base, banquet_wine: { plan_blocked: true } },
    { type: "calendar_milestone", milestone: "pianpian_summons_sent" });
  expect(calendarFor(blocked).milestones.pianpian_summons_sent).toEqual(base.calendar.clock);
});

it("keeps all four dance memories private after the detailed banquet book leaves the prompt", async () => {
  const { ctx } = await dynamicTrial("dance");
  const clock = storyMoment(2, 16, 8);
  ctx.state.calendar = { ...calendarFor(ctx.state), clock };
  ctx.state.scene = { ...ctx.state.scene, ...describeStoryMoment(clock) };
  ctx.state.host = { maps: [], notes: [], closed_day: 15 };
  ctx.history_moments![0]!.records = [];
  const built = await buildStoryContext(createStoryIndex(storySource), ctx);
  expect(built.trace.active_packs).toEqual(expect.arrayContaining(["16/15", "简本/15.md"]));
  expect(built.trace.omitted_packs).toContain("详本/15.md");
  expect(built.writer.system).not.toContain("好春杏，这一回你背过身去敲");
  const rows: { 内容: string; 范围?: string }[] = JSON.parse(built.writer.user).近期经过;
  for (const [opening, fact] of [
    ["崇祯十六年的春天", "她端茶时偷看姐姐跳舞。"],
    ["有一晚，客人散得早", "她在房里试着下腰。"],
    ["她最喜欢的却是另一处舞步", "她在月下过桥时跳了一步。"],
    ["北京前几日落了雪", "春杏在雪地替她打拍子。"],
  ] as const) {
    expect(rows.find(row => row.内容.startsWith(opening))?.范围).toContain("仅玩家");
    expect(() => built.review!(draft("你望着湖面。", { facts: [fact] })))
      .toThrow(expect.objectContaining({ internalReason: "context boundary: player-only intercut" }));
  }
  expect(() => built.review!(draft("你记得她的鞋恰好在最后一声檀板响时落了地。"))).not.toThrow();
});

it("has a concise afterword for workbench overrides without published epilogue prose", async () => {
  for (const text of ["# 旧版主持手册", '<a id="banquet-pe-epilogue"></a>\n### 历史尾声\n主持备忘']) {
    const index = createStoryIndex({ readText: async path => {
      if (path !== manualPath) throw new Error("missing");
      return text;
    } });
    expect((await index.banquetAfterword()).join("")).toMatch(/桂林守住.*永历六年.*永历八年夏末，扬州光复。$/u);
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
  await act("我看看大车。", draft("小二在街口收了一车宴酒。", { notes: ["已见板车"] }));
  await act("我去赴约。", draft("说定的物件已经交到你手里。", { items_received: ["信物"] }));
  await act("我进府去看厨库。", draft("你到了厨库院，认出了那批货。", { location: "prince_residence", location_label: "主府厨库院", notes: ["已见宴酒"] }));
  await act("我决定把那件事做完。", draft("事情已经办成。廊下有声响，守卫认出了你，追了上来。",
    { notes: ["守卫认出知宥", "酒事未败露", "追逐开始"] }));
  script.push({ ...draft("追逐尚无分晓。"), decision: { kind: "ordinary", difficulty_dc: 12, specialty_key: "physique",
    action_summary: "从这场追逐中脱身", success_stakes: "顺利离开。", failure_stakes: "未能离开。" } });
  const attempt = await submit(runtime, state, { command_type: "player_action", payload: { text: "我打算脱身回客店。" } });
  await waitTurn(runtime, state.campaign_id, attempt.turn_id!, t => t.phase === "awaiting_decision_confirmation");
  state = await runtime.getPlayerState(state.campaign_id);
  script.push(draft("你已经离开王府，回到了客店。", { location: "city_street", location_label: "客店", notes: ["追逐结束"] }));
  const roll = await submit(runtime, state, { command_type: "submit_player_roll", payload: { decision_id: state.pending_decision!.decision_id, raw_roll: 17 } });
  const result = await waitTurn(runtime, state.campaign_id, roll.turn_id!, t => t.phase === "committed" || t.phase === "failed");
  expect(result.error).toBeNull();
  state = await runtime.getPlayerState(state.campaign_id);
  await act("我留在客店，次日再去。", draft("掌柜的儿子又来换门边的水。", { minutes: 1080, notes: ["两王同亡，消息尚未到达"] }));
  const notes = ["已见板车", "已见宴酒", "守卫认出知宥", "酒事未败露", "追逐开始", "追逐结束", "两王同亡，消息尚未到达"];
  expect((await readBranch())?.state.host?.notes).toEqual(notes);
  expect(JSON.stringify(state)).not.toMatch(/banquet_wine|joint_deaths|两王同亡/);
  const imported = await runtime.importSaveArchive(await runtime.exportSaveArchive(state.campaign_id));
  if (!imported.ok) throw new Error(imported.error.code);
  state = await runtime.getPlayerState(imported.campaign_id);
  expect((await readBranch())?.state.host?.notes).toEqual(notes);
  await act("我问清消息，进府找她。", draft("府里传来确讯，两位王爷同夜亡故。翩翩在堂里等着。",
    { location: "prince_residence", location_label: "主府堂屋", visibility: "face_to_face", identified: true,
      facts: ["两王同夜亡故的消息已经送到。"] }));
  const question = "二位往哪里去？";
  await act("你愿意和我一道走么？", {
    ...draft("", { relationship: "agreed" }),
    blocks: [{ kind: "dialogue", speaker: "pianpian", text: "我愿意。咱们这就走吧。" }, { kind: "dialogue", speaker: "门房", text: question }],
    response_point: { type: "npc_question_pending", question },
  });
  expect(state.response_point).toMatchObject({ type: "npc_question_pending", question });
  await act("我陪她回乡养病。", draft("门房听完便让开了。你们一道出了府门。",
    { relationship: "permitted", location: "city_street", visibility: "face_to_face", identified: true }));
  await act("趁城门开着，我们一起出城。", {
    ...draft("你和她一同出了北京。", { location: "outside_beijing", visibility: "face_to_face", identified: true,
      ending: { outcome: "PE", phase: "afterword" } }),
    response_point: { type: "continue_allowed" },
  });
  expect(state.ending).toMatchObject({ outcome: "PE", phase: "afterword" });
  expect(state.latest_blocks.at(-1)?.text).toBe("你和她一同出了北京。");
  script.push({ events: [], sources: [], response_point: { type: "free_action" },
    blocks: [{ kind: "ooc_answer", text: "接着看后日谈即可。" }] });
  const aside = await submit(runtime, state, { command_type: "ooc_question", payload: { text: "我还能继续看么？" } });
  await waitTurn(runtime, state.campaign_id, aside.turn_id!, t => t.phase === "committed");
  state = await runtime.getPlayerState(state.campaign_id);
  expect(state.ending?.phase).toBe("afterword");
  expect(state.latest_blocks.map(b => b.kind)).toEqual(["ooc_question", "ooc_answer"]);
  script.push(draft("若干年后。", { authored_passage: "banquet_afterword", ending: { phase: "finished" } }));
  const afterword = await submit(runtime, state, { command_type: "continue_narration", payload: {} });
  await waitTurn(runtime, state.campaign_id, afterword.turn_id!, t => t.phase === "committed");
  state = await runtime.getPlayerState(state.campaign_id);
  expect(state.ending?.phase).toBe("finished");
  const paragraphs = state.latest_blocks.map(b => b.text);
  const quoted = (await storySource.readText("后日谈/PE.md")).split('<a id="banquet-pe-epilogue"></a>')[1]!
    .split(/\r?\n/u).filter(line => line.startsWith("> ")).map(line => line.slice(2));
  expect(paragraphs).toEqual(quoted);
  expect(paragraphs).toHaveLength(21);
  const history = paragraphs.join("");
  expect(history).toMatch(/桂林城里仍用永历年号.*李定国率军大举反攻.*与海上舟师遥相呼应.*永历八年夏末，扬州光复。.*决定也要回扬州看一看。$/u);
  expect(history.match(/扬州光复/g)).toHaveLength(1);
  expect(script).toHaveLength(0);
});
