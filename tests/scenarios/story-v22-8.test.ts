import { afterEach, beforeEach, expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal, StoryMoment, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, mayMeetPianpian, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { describeStoryMoment } from "../../packages/engine/src/domain/story-clock.js";
import { buildTurnPreset } from "../../packages/engine/src/narrative/turn-preset.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { sandbox = await createSqliteSandbox(); });
afterEach(async () => { await sandbox.dispose(); });

function at(clock: StoryMoment, location: WorldState["location"], location_label: string): WorldState {
  const base = openingState();
  return { ...base, intro_pending: false, gate_queue: false, location,
    scene: { ...describeStoryMoment(clock), location_label }, calendar: { ...calendarFor(base), clock } };
}

const draft = (text: string, events: NarrativeProposal["events"] = []): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events, response_point: { type: "free_action" }, sources: [],
});

async function boot(seed: WorldState, ...proposals: NarrativeProposal[]) {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  const presets: ReturnType<typeof buildTurnPreset>[] = [];
  const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), http: offlineHttp, storySource, narrator: {
    propose: async context => {
      presets.push(buildTurnPreset(context));
      const next = proposals.shift();
      if (!next) throw new Error("Unexpected test proposal request");
      return next;
    },
  } }, seed);
  const initial = await runtime.createCampaign({});
  async function act(snapshot: PlayerSnapshot, text: string) {
    const requested = await submit(runtime, snapshot, { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(runtime, snapshot.campaign_id, requested.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    return { turn, snapshot: await runtime.getPlayerState(snapshot.campaign_id) };
  }
  async function state() {
    return repo.transaction(async tx => (await tx.get<{ state: WorldState }>("branches", initial.campaign_id, initial.branch_id))!.state);
  }
  return { runtime, initial, act, state, presets };
}

it.each([2, 3])("validates that an actual D0 and recovered first entry in one turn are within D+7 (March %i)", async day => {
  const guard = await boot(at(storyMoment(3, day, 9), "road", "永定门外官道"), draft("官差看过你额上的痘痂，放你过了城门。", [
    { type: "calendar_milestone", milestone: "doduo_onset", basis: "independent_onset", occurred_at: storyMoment(2, 25, 19) },
    { type: "scene_moved", method: "recovered_entry", location: "city_street" },
  ]));
  const result = await guard.act(guard.initial, "病已好，我去城门受查进城。");
  expect(result.turn.phase).toBe(day === 2 ? "committed" : "failed");
  const calendar = calendarFor(await guard.state());
  expect(calendar.first_entry?.occurred_at).toEqual(day === 2 ? storyMoment(3, 2, 9) : undefined);
  expect(calendar.milestones.doduo_onset).toEqual(day === 2 ? storyMoment(2, 25, 19) : undefined);
});

it.each([12, 3])("applies only the locked night ward decision (%i) to the actual exit", async raw_roll => {
  const decision: NonNullable<NarrativeProposal["decision"]> = {
    kind: "ordinary", action_summary: "趁看院人打盹从庙门离开", difficulty_dc: 10, specialty_key: "cunning",
    success_stakes: "从庙门走到街上。", failure_stakes: "惊动看院人，暂时留在院内。",
  };
  const departure = { type: "scene_moved", method: "travel", location: "city_street" } as const;
  const ward = await boot({ ...at(storyMoment(2, 11, 21), "observation_ward", "痘神庙东偏院"), player_specialty: "writing" },
    { ...draft("看院人的头垂了下去，侧路通着外头的庙门。"), decision },
    draft("你过了庙门，靴底已经踏到门外街面的青砖。", [departure]));
  const accepted = await submit(ward.runtime, ward.initial, { command_type: "player_action", payload: { text: "趁看院人打盹，我从大门离开。" } });
  const ready = await waitState(ward.runtime, ward.initial.campaign_id, s => s.turn_phase === "awaiting_decision_confirmation");
  await submit(ward.runtime, ready, { command_type: "submit_player_roll", payload: { decision_id: ready.pending_decision!.decision_id, raw_roll } });
  const result = await waitTurn(ward.runtime, ready.campaign_id, accepted.turn_id!, t => t.phase === "committed" || t.phase === "failed");
  expect(result.phase).toBe(raw_roll === 12 ? "committed" : "failed");
  expect(ward.presets[1]!.scene_moves.some(move => move.method === "travel" && move.location === "city_street")).toBe(raw_roll === 12);
  expect((await ward.state()).location).toBe(raw_roll === 12 ? "city_street" : "observation_ward");
});

it("keeps the February 14 opera encounter and curtain conversation separate from backstage admission", async () => {
  const seed = at(storyMoment(2, 14, 14), "city_street", "戏院门外");
  seed.calendar!.recognized_pianpian = true;
  const opera = await boot(seed,
    draft("你进了戏院，台上正唱《荆轲刺秦王》。春杏从薄纱前走过，叫了声方公子。", [
      { type: "scene_moved", method: "travel", location: "theater" },
    ]),
    draft("你站在帐外，隔着薄纱听出那是林翩翩的声音。", [{ type: "scene_contact", mode: "behind_wall" }]),
    draft("你依她所请掀开薄纱，见林翩翩在桌旁等候。", [{ type: "scene_contact", mode: "face_to_face" }]));
  const arrived = await opera.act(opera.initial, "我进戏院看看今儿唱什么。");
  expect(arrived.turn.phase).toBe("committed");
  expect(mayMeetPianpian(await opera.state())).toBe(true);
  const listened = await opera.act(arrived.snapshot, "我走到帐边，从外头同她说话。");
  expect(listened.turn.phase).toBe("committed");
  expect(listened.snapshot.stage.visibility_mode).toBe("behind_wall");
  expect(opera.presets[1]!.scene_contacts).toContainEqual({ type: "scene_contact", mode: "behind_wall" });
  const met = await opera.act(listened.snapshot, "她许我进去的话，我掀帘进去坐。");
  expect(met.turn.phase).toBe("committed");
  expect(met.snapshot.stage.visibility_mode).toBe("face_to_face");
});

it("keeps registration at the residence gate and the actual message delivery on the same day outside the estate", async () => {
  const gate = await boot(at(storyMoment(2, 13, 10), "prince_residence_doorway", "多铎主府门边"),
    draft("门房应下，将你报的姓名和客店去处捎了进去。", [
      { type: "player_observed", fact: "门房接下了方知宥的姓名与回话去处" },
    ]), draft("你到了客店。过了两刻钟，春杏到堂里捎来戏约。", [
      { type: "scene_moved", method: "travel", location: "city_street", location_label: "回话约定的客店" },
      { type: "story_time_advanced", minutes: 30 },
      { type: "player_observed", fact: "春杏当面捎了二月十四的戏约" },
    ]));
  const leftWord = await gate.act(gate.initial, "我报方知宥求见，请往瑞和客店捎话。");
  expect(leftWord.turn.phase).toBe("committed");
  expect(leftWord.snapshot.scene_meta.location_label).toBe("多铎主府门边");
  const message = await gate.act(leftWord.snapshot, "我回瑞和客店等一会儿回话。");
  expect(message.turn.phase).toBe("committed");
  expect(message.snapshot.scene_meta).toMatchObject({ lunar_date: "顺治六年二月十三", location_label: "回话约定的客店" });
  expect((await gate.state()).facts).toContain("春杏当面捎了二月十四的戏约");
  expect(message.snapshot.stage.visibility_mode).toBe("offstage");
});

it("allows discovering and using the main residence crack after the banquet, before any move to the separate courtyard", async () => {
  const seed = at(storyMoment(2, 15, 21), "courtyard_outer_wall", "多铎主府外墙");
  seed.calendar!.recognized_pianpian = true;
  seed.calendar!.milestones.pianpian_danced = storyMoment(2, 15, 19);
  const wall = await boot(seed, draft("你发现主府墙边的裂缝，推开松砖进了主院。林翩翩已经回来，正站在灯下。", [
    { type: "wall_discovered" },
    { type: "scene_moved", method: "travel", location: "prince_residence", location_label: "多铎主府院内" },
    { type: "scene_contact", mode: "face_to_face" },
  ]));
  const result = await wall.act(wall.initial, "我沿着主府墙摸过去，若发现松砖，就推开砖块进去找她。");
  expect(result.turn.phase).toBe("committed");
  const state = await wall.state();
  expect(state).toMatchObject({ location: "prince_residence", visibility: "face_to_face", identity_known: true });
  expect(mayMeetPianpian(state)).toBe(true);
  expect(calendarFor(state).wall).toEqual({ site: "main_residence", discovered_at: storyMoment(2, 15, 21),
    discovered_place: "west_wall_south", opened_at: storyMoment(2, 15, 21) });
  expect(calendarFor(state).milestones.pianpian_courtyard_moved).toBeUndefined();
  expect(wall.presets[0]!.scene_moves).toContainEqual({ type: "scene_moved", method: "travel", location: "prince_residence" });
});
