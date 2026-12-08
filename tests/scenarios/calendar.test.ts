import { describe, expect, it } from "vitest";

import type { NarrativeProposal, WorldState } from "@xueluo/contracts/internal";
import { createGameRuntime } from "@xueluo/engine";
import {
  advanceStoryClock, calendarFor, compareStoryMoments, getStoryMoment, storyMoment,
} from "../../packages/engine/src/domain/calendar.js";
import { createFixedNarrator } from "../../packages/engine/src/narrative/index.js";
import { openingState, reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const proposal = (text: string, events: NarrativeProposal["events"]): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], sources: [], events, response_point: { type: "free_action" },
});

it.each([
  { label: "immediately after the usual morning inspection", day: 12, hour: 6, inspectionDay: 12, allowed: false },
  { label: "before the morning transfer", day: 13, hour: 5, inspectionDay: 12, allowed: false },
  { label: "on the usual transfer morning", day: 13, hour: 6, inspectionDay: 12, allowed: true },
  { label: "after a delayed inspection", day: 15, hour: 9, inspectionDay: 15, allowed: true },
])("handles shelter transfer $label", async ({ day, hour, inspectionDay, allowed }) => {
  const sqlite = await createSqliteSandbox();
  try {
    const ward = reduceEvent({ ...openingState(), intro_pending: false }, {
      type: "scene_moved", location: "observation_ward", method: "observation_transfer",
    });
    const clock = storyMoment(2, day, hour);
    const displayedWard = advanceStoryClock(ward, compareStoryMoments(clock, getStoryMoment(ward)));
    const inspected = reduceEvent(displayedWard, {
      type: "calendar_milestone", milestone: "observation_inspected", occurred_at: storyMoment(2, inspectionDay, 6),
    });
    const runtime = await createFixtureRuntime({
      sqlite: sqlite.open(), storySource, http: offlineHttp, secrets: memorySecrets(),
      narrator: createFixedNarrator(() => proposal("板车已经把你送到城外场院，棚下的经手人接过了簿子。", [
        { type: "scene_moved", location: "reception_shelter", method: "shelter_transfer" },
      ])),
    }, inspected);
    const initial = await runtime.createCampaign({});
    const result = await submit(runtime, initial, {
      command_type: "player_action", payload: { text: "我同意转送，跟着官差上板车。" },
    });
    const settled = await waitTurn(runtime, initial.campaign_id, result.turn_id!,
      ({ phase }) => phase === "committed" || phase === "failed");
    const current = await runtime.getPlayerState(initial.campaign_id);
    if (allowed) {
      expect(settled).toMatchObject({ phase: "committed", error: null });
      expect(current.scene_meta.location_label).toBe("永定门外收容场院");
    } else {
      expect(settled).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
      expect(current.scene_meta).toEqual(initial.scene_meta);
      expect(current.state_version).toBe(initial.state_version);
    }
  } finally {
    await sqlite.dispose();
  }
});

describe("R25 persisted calendar and reachable locations", () => {
  it("persists an authorized overnight journey from the gate to a real early encounter", async () => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const shared = { http: offlineHttp, secrets: memorySecrets(), storySource };
      const responses = [
        proposal("天亮后，守卫照例问了几句便放过你。你已经走进城里。", [
          { type: "time_elapsed", minutes: 12 * 60 },
          { type: "scene_moved", location: "city_street", method: "city_admitted" },
        ]),
        proposal("你进到痘神庙晾衣处。她抬眼，你看见对面的女子。", [
          { type: "scene_moved", location: "pox_temple_laundry", method: "travel" },
          { type: "scene_contact", mode: "face_to_face" },
        ]),
      ];
      const runtime = await createFixtureRuntime({
        ...shared, sqlite, narrator: createFixedNarrator(() => responses.shift()!),
      }, { ...openingState(), intro_pending: false });
      const initial = await runtime.createCampaign({ title: "日历走查" });
      const cid = initial.campaign_id;
      const entered = await submit(runtime, initial, {
        command_type: "player_action", payload: { text: "我在城门外休息等到天亮，然后请求进城。" },
      });
      await waitTurn(runtime, cid, entered.turn_id!, ({ phase }) => phase === "committed");
      const inTown = await runtime.getPlayerState(cid);
      expect(inTown.scene_meta).toEqual({
        lunar_date: "顺治六年二月十一", time_of_day: "清晨", location_label: "城内街面",
      });
      expect(inTown.stage.background_asset_id).toBeNull();

      const visited = await submit(runtime, inTown, {
        command_type: "player_action", payload: { text: "我去痘神庙晾衣处看看。" },
      });
      await waitTurn(runtime, cid, visited.turn_id!, ({ phase }) => phase === "committed");
      const atTemple = await runtime.getPlayerState(cid);
      expect(atTemple.scene_meta.location_label).toBe("痘神庙晾衣处");
      expect(atTemple.stage).toEqual({
        visibility_mode: "face_to_face", background_asset_id: null, character_asset_id: null,
      });
      const recorded = await sqlite.query<{ payload: string }>("SELECT payload FROM xl_events WHERE campaign_id=? ORDER BY rowid", [cid]);
      expect(recorded.map(({ payload }) => JSON.parse(payload).event.type)).toContain("story_time_advanced");
      expect(recorded.map(({ payload }) => JSON.parse(payload).event.type)).not.toContain("time_elapsed");
      await sqlite.close();

      const reopened = await createGameRuntime({ ...shared, sqlite: database.open() });
      expect(await reopened.getPlayerState(cid)).toEqual(atTemple);
      const back = await submit(reopened, atTemple, { command_type: "backtrack_to_turn", payload: { turn_id: entered.turn_id! } });
      expect(back.snapshot.scene_meta).toEqual(inTown.scene_meta);
      expect(back.snapshot.stage.visibility_mode).toBe("offstage");
    } finally {
      await database.dispose();
    }
  });

  it("moves the date across the historical short month, preserves actual dispatch, and resists fabricated receipt", async () => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const opening = { ...openingState(), intro_pending: false };
      const date = storyMoment(3, 29, 18);
      const askedAt = advanceStoryClock(opening, compareStoryMoments(date, getStoryMoment(opening)));
      const seeded = reduceEvent(askedAt, {
        type: "calendar_milestone", milestone: "doduo_onset",
        occurred_at: storyMoment(3, 28, 8), basis: "independent_onset",
      });
      const script = [
        proposal("你在近处歇了一个晚上，又等了一天。", [
          { type: "time_elapsed", minutes: 1440 },
          { type: "calendar_milestone", milestone: "report_sent" },
        ]),
        proposal("你仍等在原地。", [{ type: "calendar_milestone", milestone: "report_received" }]),
      ];
      const runtime = await createFixtureRuntime({
        sqlite, storySource, http: offlineHttp, secrets: memorySecrets(),
        narrator: createFixedNarrator(() => script.shift()!),
      }, seeded);
      const initial = await runtime.createCampaign({ title: "回令在途" });
      const cid = initial.campaign_id;
      const waited = await submit(runtime, initial, {
        command_type: "player_action", payload: { text: "我在附近休息，等到明日同一时辰。" },
      });
      await waitTurn(runtime, cid, waited.turn_id!, ({ phase }) => phase === "committed");
      const current = await runtime.getPlayerState(cid);
      expect(current.scene_meta.lunar_date).toBe("顺治六年四月初一");
      expect(current).not.toHaveProperty("calendar");
      expect(JSON.stringify(current)).not.toContain("report_sent");
      const reported = await sqlite.query<{ payload: string }>("SELECT payload FROM xl_branches WHERE campaign_id=? AND id=?", [cid, current.branch_id]);
      const calendar = calendarFor((JSON.parse(reported[0]!.payload) as { state: WorldState }).state);
      expect(calendar.milestones.report_sent).toEqual(storyMoment(4, 1, 18));
      expect(calendar.milestones.report_received).toBeUndefined();

      const forged = await submit(runtime, current, { command_type: "player_action", payload: { text: "我继续等一等。" } });
      const rejected = await waitTurn(runtime, cid, forged.turn_id!, ({ phase }) => phase === "failed");
      expect(rejected.error?.code).toBe("INVALID_PROPOSAL");
      expect((await runtime.getPlayerState(cid)).scene_meta).toEqual(current.scene_meta);
      const actual = await sqlite.query<{ payload: string }>("SELECT payload FROM xl_branches WHERE campaign_id=? AND id=?", [cid, current.branch_id]);
      expect(calendarFor((JSON.parse(actual[0]!.payload) as { state: WorldState }).state).milestones.report_received).toBeUndefined();
    } finally {
      await database.dispose();
    }
  });

  it.each([
    {
      label: "a festival before its date", input: "我在街角看看。", text: "街上还很安静。",
      event: { type: "calendar_milestone", milestone: "flower_festival_feast" },
    },
    {
      label: "an invented illness report", input: "我看看街面的情形。", text: "街面照常开着铺子。",
      event: { type: "calendar_milestone", milestone: "pianpian_illness_reported" },
    },
    {
      label: "courtyard admission with no established approach", input: "我去问能否进府。", text: "门房朝墙那头看去。",
      event: { type: "scene_moved", location: "courtyard", method: "courtyard_authorized" },
    },
    {
      label: "an intermediary who does not hold the sachet", input: "我向老林头打听香囊。", text: "老林头抚了抚袖口。",
      event: { type: "sachet_transfer", from: "laolintou", to: "player", intent: "deliver_to_player" },
    },
  ] as const)("rejects $label without replacing the committed state", async ({ input, text, event }) => {
    const database = await createSqliteSandbox();
    try {
      const clock = storyMoment(2, 14, 12);
      const anchor = advanceStoryClock(openingState(), compareStoryMoments(clock, getStoryMoment(openingState())));
      const seed = { ...anchor, intro_pending: false, location: "city_street" as const };
      const runtime = await createFixtureRuntime({
        sqlite: database.open(), storySource, http: offlineHttp, secrets: memorySecrets(),
        narrator: createFixedNarrator(() => proposal(text, [event])),
      }, seed);
      const initial = await runtime.createCampaign({});
      const result = await submit(runtime, initial, { command_type: "player_action", payload: { text: input } });
      const refused = await waitTurn(runtime, initial.campaign_id, result.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(refused).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
      const current = await runtime.getPlayerState(initial.campaign_id);
      expect(current.scene_meta).toEqual(initial.scene_meta);
      expect(current.state_version).toBe(initial.state_version);
      expect((await runtime.getHistory(initial.campaign_id, current.branch_id)).blocks).toEqual([]);
    } finally {
      await database.dispose();
    }
  });
});
