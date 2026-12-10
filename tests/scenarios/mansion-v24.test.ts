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
  async function act(current: PlayerSnapshot, text: string, prose: string, events: WorldEvent[]) {
    draft = { blocks: [{ kind: "narration", text: prose }], events, response_point: { type: "free_action" }, sources: [] };
    const result = await submit(runtime, current, { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(runtime, current.campaign_id, result.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.phase).toBe("committed");
    return runtime.getPlayerState(current.campaign_id);
  }
  async function state(snapshot: PlayerSnapshot) {
    return repo.transaction(async tx =>
      (await tx.get<{ state: WorldState }>("branches", snapshot.campaign_id, snapshot.branch_id))!.state);
  }
  return { sqlite, runtime, act, state };
}

const enter = { type: "scene_moved", method: "residence_authorized", location: "prince_residence", location_label: "主府前院" } as const;
const leave = { type: "scene_moved", method: "travel", location: "city_street", location_label: "主府外街" } as const;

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
