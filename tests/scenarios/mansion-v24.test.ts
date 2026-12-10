import { afterEach, beforeEach, expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { observedAppearance } from "../../packages/engine/src/domain/mansion.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { sandbox = await createSqliteSandbox(); });
afterEach(async () => { await sandbox.dispose(); });

function seed(): WorldState {
  const start = openingState();
  const clock = storyMoment(2, 13, 22);
  return {
    ...start, intro_pending: false, gate_queue: false, location: "city_street", player_specialty: "writing",
    scene: { ...describeStoryMoment(clock), location_label: "主府外街" },
    calendar: { ...calendarFor(start), clock, milestones: { player_first_sleep: storyMoment(2, 11, 6) } },
  };
}

async function openSession(initial = seed()) {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  let draft: NarrativeProposal;
  const runtime = await createFixtureRuntime({
    sqlite, http: offlineHttp, secrets: memorySecrets(), storySource, narrator: { propose: async () => draft },
  }, initial);
  async function act(current: PlayerSnapshot, text: string, prose: string, events: WorldEvent[], phase: "committed" | "failed" = "committed") {
    draft = { blocks: [{ kind: "narration", text: prose }], events, response_point: { type: "free_action" }, sources: [] };
    const result = await submit(runtime, current, { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(runtime, current.campaign_id, result.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.phase, JSON.stringify(turn.error)).toBe(phase);
    if (phase === "failed") expect(turn.error?.code).toBe("INVALID_PROPOSAL");
    return runtime.getPlayerState(current.campaign_id);
  }
  async function state(snapshot: PlayerSnapshot) {
    return repo.transaction(async tx =>
      (await tx.get<{ state: WorldState }>("branches", snapshot.campaign_id, snapshot.branch_id))!.state);
  }
  async function reject(current: PlayerSnapshot, action: string, prose: string, events: WorldEvent[]) {
    const original = await state(current);
    const failed = await act(current, action, prose, events, "failed");
    expect(await state(failed)).toEqual(original);
    const fork = await submit(runtime, failed, { command_type: "backtrack_to_turn", payload: { turn_id: current.turn_id! } });
    return fork.snapshot;
  }
  return { sqlite, runtime, act, state, reject };
}

const enter = { type: "scene_moved", method: "residence_authorized", location: "prince_residence", location_label: "主府前院" } as const;
const leave = { type: "scene_moved", method: "travel", location: "city_street", location_label: "主府外街" } as const;

it("commits the named player's poised chess stone without an extractor event", async () => {
  const initial = seed();
  initial.location = "prince_residence";
  initial.calendar!.clock = storyMoment(2, 13, 14);
  initial.scene = { ...describeStoryMoment(initial.calendar!.clock), location_label: "主府西路小院" };
  initial.identity_known = true;
  initial.visibility = "face_to_face";
  const session = await openSession(initial);
  const root = await session.runtime.createCampaign({});
  const prose = "窗前摆着一副棋盘，林翩翩坐在里手，正拈着一粒白子悬在盘上，偏着头在想。她对面的东厢位子上坐着春杏。翩翩在你眼里仍是人形。";
  const snap = await session.act(root, "我来见翩翩。", prose, []);
  expect((await session.state(snap)).mansion?.day_visits).toEqual([{ scene: "chess", at: initial.calendar!.clock }]);
});

it("round-trips two gate reports, a relay and a missed afternoon delivery without mixing addresses", async () => {
  const initial = seed();
  const noon = storyMoment(2, 13, 12);
  initial.calendar!.clock = noon;
  initial.scene = { ...describeStoryMoment(noon), location_label: "主府外街" };
  let session = await openSession(initial);
  const root = await session.runtime.createCampaign({});
  let snap = await session.act(root, "我从火德观走去府门。", "你停在主府门外。", [{ ...leave, location: "prince_residence_doorway", location_label: "主府门外" }]);
  const report = (address: string): WorldEvent => ({ type: "mansion_gate_report", participant: "zhiyou", address, word: "求见" });
  const message = (outcome: "entrusted" | "intermediary" | "delivered" | "missed", word: string): WorldEvent => ({ type: "mansion_message", outcome, word });
  snap = await session.reject(snap, "我只报姓名。", "门房记下你的姓名。", [report("火德观")]);
  snap = await session.reject(snap, "我在旁等。", "门房撵走老林头，今日不再替他通报。", [{ type: "mansion_gate_report", participant: "laolintou", word: "求见" }]);
  snap = await session.act(snap, "请去瑞和客店回话。", "门房应下，替你捎话。", [report("瑞和客店")]);
  snap = await session.act(snap, "我稍等。", "管事托春杏去一趟。", [message("entrusted", "台前相见")]);
  snap = await session.act(snap, "我托掌柜代收。", "春杏托掌柜转交口信。", [message("intermediary", "台前相见")]);
  snap = await session.reject(snap, "我看告示。", "墙上贴着鸣玉园告示。", [message("delivered", "台前相见")]);
  snap = await session.act(snap, "我看告示。", "墙上贴着鸣玉园告示。", []);
  expect((await session.state(snap)).mansion?.messages?.at(-1)?.outcome).toBe("intermediary");
  snap = await session.act(snap, "请去火德观回话。", "门房应下，替你捎话。", [report("火德观")]);
  snap = await session.act(snap, "我在府外等到午后。", "过了一个时辰，管事托春杏再去一趟。", [{ type: "story_time_advanced", minutes: 120 }, message("entrusted", "桥边碰面")]);
  snap = await session.reject(snap, "我问掌柜。", "掌柜当面向你转达口信。", [message("delivered", "桥边碰面")]);

  snap = await session.act(snap, "我再等一个时辰。", "一个时辰过去，春杏在火德观扑空。", [{ type: "story_time_advanced", minutes: 120 }, message("missed", "桥边碰面")]);
  snap = await session.act(snap, "我回客店问掌柜。", "你回到瑞和客店。掌柜当面向你转达口信。", [{ ...leave, location_label: "瑞和客店" }, message("delivered", "台前相见")]);
  const expected = { gate_reports: ["瑞和客店", "火德观"].map(address => ({ participant: "zhiyou", word: "求见", address, at: noon })),
    messages: [
      { report_index: 0, outcome: "entrusted", word: "台前相见", at: noon },
      { report_index: 0, outcome: "intermediary", word: "台前相见", at: noon },
      { report_index: 1, outcome: "entrusted", word: "桥边碰面", at: storyMoment(2, 13, 14) },
      { report_index: 1, outcome: "missed", word: "桥边碰面", at: storyMoment(2, 13, 16) },
      { report_index: 0, outcome: "delivered", word: "台前相见", at: storyMoment(2, 13, 16) },
    ] };
  const check = async (current: PlayerSnapshot) => {
    const state = await session.state(current);
    expect(state.mansion?.gate_reports).toEqual(expected.gate_reports);
    expect(state.mansion?.messages).toEqual(expected.messages);
    expect(state.calendar?.clock).toEqual(storyMoment(2, 13, 16));
  };
  await check(snap);
  await session.sqlite.close();
  session = await openSession();
  await check(await session.runtime.getPlayerState(root.campaign_id));
  const key = { passphrase: "gate-roundtrip" };
  const archive = await session.runtime.exportSaveArchive(root.campaign_id, key);
  const imported = await session.runtime.importSaveArchive(archive, key);
  if (!imported.ok) throw Error(imported.error.code);
  expect(imported.campaign_id).not.toBe(root.campaign_id);
  await check(await session.runtime.getPlayerState(imported.campaign_id));
});

it.each(["private_meeting", "assassination"] as const)("commits only effective obstacles and forks before the %s pursuit", async kind => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  let front = await session.act(root, "我进前院。", "你跨入前院。", [enter]);
  const cup = "海成护住茶碗，护卫喝住了你。";
  front = await session.reject(front, "我看海成。", cup, [{ type: "mansion_chase_started", kind: "assassination" }]);
  const before = await session.act(front, "我看海成。", "海成护住茶碗。", []);
  const assassination = kind === "assassination";
  let chase = await session.act(before, assassination ? "我挥刀刺向多铎。" : "我从廊下出来。",
    assassination ? "你一刀刺向多铎，护卫喝住了你。" : "护卫撞见了你，立即喝住你追上来。", [{ type: "mansion_chase_started", kind }]);
  const plan = { type: "mansion_chase_step", via: "plan", success: true } as const;
  chase = await session.reject(chase, "我推倒货架。", "过了一更。", [plan]);
  const step = await session.act(chase, "我推倒货架。", "货架拦住追兵。", [plan]);
  const expected = { kind, rounds: 1, status: assassination ? "active" : "escaped" };
  expect((await session.state(step)).mansion?.chase).toEqual(expected);
  let final = step;
  if (assassination) {
    const second = await session.act(step, "我踢翻木桶。", "木桶绊倒追兵。", [plan]);
    expect((await session.state(second)).mansion?.chase).toEqual({ kind, rounds: 2, status: "active" });
    final = await session.act(second, "我钻进窄巷。", "转过巷口，你终于甩开追兵。", [plan]);
    expect((await session.state(final)).mansion?.chase).toEqual({ kind, rounds: 3, status: "escaped" });
  }

  const fork = await submit(session.runtime, final, { command_type: "backtrack_to_turn", payload: { turn_id: chase.turn_id! } });
  const earlier = await submit(session.runtime, fork.snapshot, { command_type: "activate_branch", payload: { branch_id: before.branch_id } });
  const clean = await submit(session.runtime, earlier.snapshot, { command_type: "backtrack_to_turn", payload: { turn_id: before.turn_id! } });
  expect((await session.state(clean.snapshot)).mansion?.chase).toBeUndefined();
  const restored = await submit(session.runtime, clean.snapshot, { command_type: "activate_branch", payload: { branch_id: step.branch_id } });
  expect((await session.state(restored.snapshot)).mansion?.chase).toEqual(assassination ? { kind, rounds: 3, status: "escaped" } : expected);
});

it("records the patrol approaching without starting the chase until discovery", async () => {
  const initial = seed();
  initial.location = "prince_residence";
  initial.scene.location_label = "主府西路小院";
  initial.visibility = "face_to_face";
  initial.identity_known = true;
  initial.mansion = { current_talk_start: 0, private_talk: ["问候", "答话"].map(summary => ({ beat: "exchange", summary, at: initial.calendar!.clock })) };
  const session = await openSession(initial);
  let snap = await session.runtime.createCampaign({});
  snap = await session.act(snap, "我推门听听。", "脚步声就在院墙外的夹道上，已经近了。执灯的是个豺脸的府卫。", [{ type: "mansion_private_talk", beat: "guard_approaches", summary: "府卫走近" }]);
  expect((await session.state(snap)).mansion?.chase).toBeUndefined();
  snap = await session.act(snap, "我从房里出来。", "侍卫举灯照见你，立刻追了上来。", [{ type: "mansion_chase_started", kind: "private_meeting" }]);
  snap = await session.act(snap, "我拉倒木架堵门。", "木架挡住追兵。", [{ type: "mansion_chase_step", via: "plan", success: true }]);
  expect((await session.state(snap)).mansion?.chase).toMatchObject({ rounds: 1, status: "escaped" });
});

it("retains both doorway perspectives and counts only the pair's exchanges before guards actually return", async () => {
  const initial = seed();
  const night = storyMoment(2, 15, 21);
  initial.calendar!.clock = night;
  Object.assign(initial.calendar!.milestones, { pianpian_danced: night, pianpian_summons_sent: night });
  initial.scene = { ...describeStoryMoment(night), location_label: "主府外街" };
  initial.visibility = "face_to_face";
  initial.identity_known = true;
  let session = await openSession(initial);
  let snap = await session.runtime.createCampaign({});
  const neutral = { ...leave, location: "prince_residence_doorway", location_label: "主府门边" } as const;
  snap = await session.act(snap, "我走到门边。", "你停在门边。", [neutral]);
  expect(observedAppearance(await session.state(snap), "haicheng")).toBe("human");
  snap = await session.act(snap, "我进府去找她。", "你跨进府门，在西路小院与她当面相见。", [{ ...enter, method: "travel", location_label: "主府西路小院" }, { type: "scene_contact", mode: "face_to_face" }]);
  const exchange = { type: "mansion_private_talk", beat: "exchange", summary: "答话" } as const;
  snap = await session.reject(snap, "我低声问她。", "春杏对门房交代。", [exchange]);
  snap = await session.act(snap, "我低声问她。", "翩翩低声答你。", [exchange]);
  snap = await session.act(snap, "我走到门边。", "你和她一道停在门边。", [neutral, { type: "scene_contact", mode: "face_to_face" }]);
  expect(observedAppearance(await session.state(snap), "haicheng")).toBe("black_bear");
  expect((await session.state(snap)).mansion?.current_talk_start).toBe(0);
  snap = await session.act(snap, "我又问她。", "她低声答了你。", [exchange]);
  const warning = { ...exchange, beat: "guard_approaches" } as const;
  const boots = "廊外守卫的靴声渐近。";
  snap = await session.reject(snap, "我听着。", boots, [warning]);
  snap = await session.reject(snap, "我听着。", "护卫随王爷明日才回府。", [{ type: "mansion_guards_returned" }]);
  snap = await session.act(snap, "我听着。", "护卫随王爷进府当差。", [{ type: "mansion_guards_returned" }]);
  snap = await session.reject(snap, "我停步。", "你的脚步停了。", [warning]);
  snap = await session.act(snap, "我听着。", boots, [warning]);
  const saved = await session.state(snap);
  expect(saved.mansion?.private_talk?.map(item => item.beat)).toEqual(["exchange", "exchange", "guard_approaches"]);
  expect(saved.mansion?.guards_returned_at).toEqual(night);
  await session.sqlite.close();
  session = await openSession();
  snap = await session.runtime.getPlayerState(snap.campaign_id);
  expect(await session.state(snap)).toEqual(saved);
  snap = await session.act(snap, "我出去。", "你跨出府门。", [neutral]);
  expect((await session.state(snap)).mansion?.current_talk_start).toBeUndefined();
  expect(observedAppearance(await session.state(snap), "haicheng")).toBe("human");
});

it("distinguishes a night knock from an audible introduction, then unlocks the wall map on current sight", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  let snap = await session.act(root, "我到小院门前。", "你到了小院门前。", [{ ...enter, location_label: "主府西路小院" }]);
  snap = await session.reject(snap, "我叩门。", "屋里的人问：「知宥，是你吗？」", []);
  snap = await session.act(snap, "我叩门。", "屋里的人问：「谁？」", []);
  expect((await session.state(snap)).mansion?.private_talk).toBeUndefined();
  expect((await session.state(snap)).mansion?.day_visits).toBeUndefined();
  snap = await session.act(snap, "我叩门，开口自报姓名。", "屋里的人认出你的声音。她问：「知宥，是你吗？」", []);
  snap = await session.act(snap, "我出府。", "你走出府门。", [leave]);
  snap = await session.act(snap, "我走到西墙南段。", "你停在王府西侧外墙南段。", [{ ...leave, location: "courtyard_outer_wall", location_label: "主府西侧外墙南段" }]);
  expect(snap.unlocked_map_asset_ids).toEqual([]);
  snap = await session.act(snap, "我看看墙。", "昨日落的雪已经化了，你看见王府西墙南段有一道裂缝。", [{ type: "wall_discovered" }]);
  expect(snap.unlocked_map_asset_ids).toEqual(["map_mansion_perimeter"]);
  expect((await session.state(snap)).calendar?.wall.opened_at).toBeUndefined();
  snap = await session.act(snap, "我不推门，伸手抽出松砖。", "松砖应声落地。", []);
  expect((await session.state(snap)).calendar?.wall.opened_at).toBeDefined();
  expect(snap.unlocked_map_asset_ids).toEqual(["map_mansion_perimeter"]);
});

it("preserves an implicitly recorded GLM brick opening across encrypted migration", async () => {
  const session = await openSession();
  let snap = await session.runtime.createCampaign({});
  snap = await session.act(snap, "我到主府西墙。", "你停在主府西墙南段。", [{ ...leave, location: "courtyard_outer_wall", location_label: "主府西侧外墙南段" }]);
  snap = await session.act(snap, "我看看墙。", "主府西墙南段有一道裂缝。", [{ type: "wall_discovered" }]);
  snap = await session.act(snap, "我不推门，伸手把那块松砖抽出来。", "砖出来了。墙上留下一个一砖宽的豁口。", []);
  const wall = (await session.state(snap)).calendar!.wall;
  expect(wall.opened_at).toBeDefined();
  const key = { passphrase: "wall-roundtrip" };
  const imported = await session.runtime.importSaveArchive(await session.runtime.exportSaveArchive(snap.campaign_id, key), key);
  if (!imported.ok) throw Error(imported.error.code);
  expect((await session.state(await session.runtime.getPlayerState(imported.campaign_id))).calendar!.wall).toEqual(wall);
});

it("uses the final observer position after consecutive moves in one committed turn", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const door = { ...leave, location: "prince_residence_doorway", location_label: "主府门边" } as const;
  const hall = { ...enter, location_label: "主府西偏厅" };
  const street = await session.act(root, "我随人进偏厅，取了东西再回外街门边。", "你到了西偏厅，取过包袱，又沿原路回到外街，在门边停步。",
    [hall, leave, door]);
  const outside = await session.state(street);
  expect(outside.location).toBe(door.location);
  expect(outside.mansion?.doorway_side).toBe("outside");
  expect(observedAppearance(outside, "haicheng")).toBe("human");
  const inside = await session.act(street, "我回偏厅，再随人走到门边。", "你回了偏厅，又随人走到门边停下。", [{ ...hall, method: "travel" }, door]);
  const returned = await session.state(inside);
  expect(returned.location).toBe(door.location);
  expect(returned.mansion?.doorway_side).toBe("inside");
  expect(observedAppearance(returned, "haicheng")).toBe("black_bear");
  expect(inside.unlocked_map_asset_ids).toEqual([]);
});

it("commits only an actual front courtyard entry and rolls its map back on a fork", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const hall = await session.act(root, "我随门房去偏厅。", "你随门房进了西偏厅。", [{ ...enter, location_label: "主府西偏厅" }]);
  let outside = hall;
  for (const place of ["前院门外", "前院对面", "前院入口前"]) {
    outside = await session.act(outside, "我停在门外远望。", `你走到${place}，并未进去。你遥望前院。`,
      [{ ...enter, method: "travel", location_label: place }]);
    expect(outside.unlocked_map_asset_ids).toEqual([]);
  }
  const inside = await session.act(outside, "我跨入前院。", "你跨入前院。", [{ ...enter, method: "travel" }]);
  expect(inside.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard"]);
  const fork = await submit(session.runtime, inside, { command_type: "backtrack_to_turn", payload: { turn_id: outside.turn_id! } });
  expect(fork.snapshot.unlocked_map_asset_ids).toEqual([]);
  expect((await session.state(fork.snapshot)).mansion?.front_courtyard_seen).toBeUndefined();
});

it("commits audible chess and a later rehearsal exactly once, not the dusty board", async () => {
  const initial = seed();
  const clock = storyMoment(2, 12, 14);
  initial.calendar!.clock = clock;
  initial.scene = { ...describeStoryMoment(clock), location_label: "主府外街" };
  const session = await openSession(initial);
  const root = await session.runtime.createCampaign({});
  const room = { ...enter, location_label: "主府西路小院" };
  const visit = "我去见翩翩。";
  const board = await session.act(root, visit, "案上搁着一只蒙尘的棋盘。", [room]);
  expect((await session.state(board)).mansion?.day_visits).toBeUndefined();
  const chess = "窗纸里透出两个人影。一粒棋子轻轻落下，春杏说「姑娘，这里你方才就想下了吧？」屋里的人应了一声，过了一会儿才又听见一声落子。";
  const first = await session.act(board, visit, chess, []);
  const same = await session.act(first, visit, chess, []);
  expect((await session.state(same)).mansion?.day_visits).toEqual([{ at: clock, scene: "chess" }]);
  const left = await session.act(same, "我回街上。", "你走出府门。", [leave]);
  const back = await session.act(left, visit, "你走进小院，林翩翩正在练舞。", [room]);
  expect((await session.state(back)).mansion?.day_visits?.map(item => item.scene)).toEqual(["chess", "dance"]);
});

it("persists unmistakable daytime visits when extraction returned just a move or no events", async () => {
  const initial = seed();
  const clock = storyMoment(2, 12, 14);
  initial.calendar!.clock = clock;
  initial.scene = { ...describeStoryMoment(clock), location_label: "主府外街" };
  const session = await openSession(initial);
  const start = await session.runtime.createCampaign({});
  const room = { ...enter, location_label: "主府西路小院" };
  const visit = "我专程来见林翩翩，在小院停下看看她在做什么。";
  const first = await session.act(start, visit, "你进了小院，亲眼看见林翩翩正在树下练舞。春杏替她数着拍子。", [room]);
  expect((await session.state(first)).mansion?.day_visits).toEqual([{ scene: "dance", at: clock }]);
  const outside = await session.act(first, "我回街上去。", "你走出了府门。", [leave]);
  const back = await session.act(outside, visit, "你又进了小院，在窗边停下来。", [room]);
  const rumour = await session.act(back, "我听听旁边几人说话。", "听门房说林翩翩正在和春杏下棋。你眼前一位管事正与车夫对弈。", []);
  expect((await session.state(rumour)).mansion?.day_visits).toHaveLength(1);
  const others = await session.act(rumour, visit, "你看见门房和车夫正在下棋。林翩翩在旁边看棋。", []);
  expect((await session.state(others)).mansion?.day_visits).toHaveLength(1);
  const second = await session.act(others, visit, "隔着窗，你看见林翩翩与春杏正在下棋。", []);
  expect((await session.state(second)).mansion?.day_visits).toEqual([{ scene: "dance", at: clock }, { scene: "chess", at: clock }]);
});

it("unlocks the front map when the writer places the player on its stones but the extractor only records a generic mansion move", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const generic = { type: "scene_moved", method: "travel", location: "prince_residence" } as const;
  const arrived = await session.act(root, "我随领路人跨过大门，走进前院。",
    "你迈过门槛的那一步，脚跟落在前院的石板上。领路人回头招手。", [generic]);
  expect(arrived.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard"]);
  expect((await session.state(arrived)).mansion?.front_courtyard_seen).toBe(true);
  const elsewhere = await session.runtime.createCampaign({});
  const sideGate = await session.act(elsewhere, "我想走进前院，先跟他走。", "你从侧门进来，跟着管事留在门房，听他说前院尚未开门。",
    [{ ...generic, location_label: "主府西侧门房" }]);
  expect(sideGate.unlocked_map_asset_ids).toEqual([]);
});

it("keeps mansion sight after changing rooms, an overnight stay, a SQLite restart and a branch switch", async () => {
  let session = await openSession();
  const root = await session.runtime.createCampaign({});
  const front = await session.act(root, "我随领路人进去。", "你跨进前院，脚下青砖光滑。", [enter]);
  expect(front.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard"]);
  expect(observedAppearance(await session.state(front), "household")).toBe("beast");
  const side = await session.act(front, "我随他去西偏厅。", "你走进了西偏厅，檐下垂着灯。", [
    { type: "scene_moved", method: "travel", location: "prince_residence", location_label: "主府西偏厅" },
  ]);
  expect(observedAppearance(await session.state(side), "haicheng")).toBe("black_bear");
  const dawn = await session.act(side, "我留在这里睡到天亮。", "你和衣睡下。天亮时，西偏厅外又响起脚步声。", [
    { type: "story_time_advanced", minutes: 480 },
  ]);
  await session.sqlite.close();
  session = await openSession();
  const reloaded = await session.runtime.getPlayerState(root.campaign_id);
  expect(reloaded).toEqual(dawn);
  const inside = await session.state(reloaded);
  expect(inside.calendar?.clock).toEqual(storyMoment(2, 14, 6));
  expect(observedAppearance(inside, "household")).toBe("beast");
  for (const person of ["laolintou", "pianpian"] as const) expect(observedAppearance(inside, person)).toBe("human");
  const outside = await session.act(reloaded, "我出府回街上。", "你走出府门，踏上街面。", [leave]);
  expect(observedAppearance(await session.state(outside), "haicheng")).toBe("human");
  const again = await session.act(outside, "我递帖，再进去。", "门子放了你进去，你走入前院。", [enter]);
  expect(observedAppearance(await session.state(again), "haicheng")).toBe("black_bear");
  const fork = await submit(session.runtime, again, { command_type: "backtrack_to_turn", payload: { turn_id: outside.turn_id! } });
  expect(fork.snapshot.branch_id).not.toBe(again.branch_id);
  expect(observedAppearance(await session.state(fork.snapshot), "household")).toBe("human");
  const original = await submit(session.runtime, fork.snapshot, { command_type: "activate_branch", payload: { branch_id: again.branch_id } });
  expect(observedAppearance(await session.state(original.snapshot), "household")).toBe("beast");
  expect(original.snapshot.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard"]);
});

it("restores an unresolved private-meeting chase on backtrack after a concrete escape succeeded", async () => {
  const session = await openSession();
  const root = await session.runtime.createCampaign({});
  const front = await session.act(root, "我递上来帖，随人进院。", "你进了前院，走廊里只余一盏灯。", [enter]);
  const discovered = await session.act(front, "我从廊下出来。", "护卫从拐角转过来，撞见了你，立即喝住你追上来。", [
    { type: "mansion_chase_started", kind: "private_meeting" },
  ]);
  const escaped = await session.act(discovered, "我把小车推过去堵住廊口，趁空绕进人群。", "小车横在廊口挡住追兵，你趁乱脱身。", [
    { type: "mansion_chase_step", via: "plan", success: true },
  ]);
  expect((await session.state(escaped)).mansion?.chase).toEqual({ kind: "private_meeting", status: "escaped", rounds: 1 });
  const branch = await submit(session.runtime, escaped, { command_type: "backtrack_to_turn", payload: { turn_id: discovered.turn_id! } });
  expect((await session.state(branch.snapshot)).mansion?.chase).toEqual({ kind: "private_meeting", status: "active", rounds: 0 });
  expect(branch.snapshot.allowed_commands).not.toContain("fast_forward");
  expect((await session.state(escaped)).mansion?.chase?.status).toBe("escaped");
});
