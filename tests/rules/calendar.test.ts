import { describe, expect, it } from "vitest";

import { StoryDateSchema } from "@xueluo/contracts/internal";
import type { CalendarMilestone, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import {
  addStoryDays, advanceStoryClock, calendarFor, calendarHas, compareStoryMoments, getStoryMoment, storyDate, storyMoment,
} from "../../packages/engine/src/domain/calendar.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";

function at(month: number, day: number, hour: number, state: WorldState = openingState()): WorldState {
  const target = storyMoment(month, day, hour);
  return advanceStoryClock(state, compareStoryMoments(target, getStoryMoment(state)));
}

const happened = (milestone: CalendarMilestone, occurred_at?: ReturnType<typeof storyMoment>): WorldEvent =>
  ({ type: "calendar_milestone", milestone, ...(occurred_at ? { occurred_at } : {}) });

function onset(month = 3, day = 6): WorldState {
  return reduceEvent(at(month, day, 8), { type: "calendar_milestone", milestone: "doduo_onset", basis: "independent_onset" });
}

describe("R25 actual story dates and transitions", () => {
  it.each([13, 14])("replays Old Lin's greeting at the recorded rite on February %i", day => {
    const state = at(2, day, 10);
    const rite = happened("huode_rite", storyMoment(2, day, 9));
    const meeting = happened("laolintou_met_pianpian", storyMoment(2, day, 10));
    expect(() => reduceEvent(state, meeting)).toThrow();
    const met = reduceEvents(state, [rite, meeting]);
    expect(calendarFor(met).milestones.laolintou_met_pianpian).toEqual(storyMoment(2, day, 10));
    expect(met.knowledge).toEqual(state.knowledge);
    expect(met.facts).toEqual(state.facts);
    const delayed = reduceEvents(at(2, day + 1, 10), [rite, meeting]);
    expect(calendarFor(delayed).milestones).toEqual(calendarFor(met).milestones);
  });

  it.each([
    [2, 10, 22, 60, 2, 10, 23, "深夜"],
    [2, 10, 23.5, 30, 2, 11, 0, "凌晨"],
    [2, 30, 23.5, 90, 3, 1, 1, "凌晨"],
    [3, 29, 23.5, 390, 4, 1, 6, "清晨"],
    [3, 29, 23.5, 750, 4, 1, 12, "正午"],
  ] as const)("advances the host clock from %i/%i at %s by %i minutes", (m, d, h, minutes, month, day, hour, period) => {
    const start = at(m, d, h);
    const next = reduceEvent(start, { type: "host_recorded", change: { minutes } });
    expect(getStoryMoment(next)).toEqual(storyMoment(month, day, hour));
    expect(next.scene.time_of_day).toBe(period);
    expect(next.elapsed_minutes - start.elapsed_minutes).toBe(minutes);
    expect(calendarFor(next).milestones).toEqual({});
    expect(getStoryMoment(start)).toEqual(storyMoment(m, d, h));
  });

  it("keeps the current clock on a zero-minute host change and rejects negative elapsed time and year overflow", () => {
    const last = at(12, 30, 23);
    const still = reduceEvent(last, { type: "host_recorded", change: { minutes: 0 } });
    expect(getStoryMoment(still)).toEqual(getStoryMoment(last));
    expect(() => advanceStoryClock(last, -1)).toThrow("Invalid story duration");
    expect(() => reduceEvent(last, { type: "host_recorded", change: { minutes: 60 } })).toThrow(RangeError);
    expect(getStoryMoment(last)).toEqual(storyMoment(12, 30, 23));
  });

  it("uses the 1649 Qing lunar month lengths, including the short third month", () => {
    expect(addStoryDays(storyDate(2, 29), 1)).toEqual(storyDate(2, 30));
    expect(addStoryDays(storyDate(2, 30), 1)).toEqual(storyDate(3, 1));
    expect(addStoryDays(storyDate(3, 29), 1)).toEqual(storyDate(4, 1));
    expect(addStoryDays(storyDate(4, 1), -1)).toEqual(storyDate(3, 29));
    expect(StoryDateSchema.safeParse({ year: 1649, month: 3, day: 30 }).success).toBe(false);
  });

  it("replays legacy minute-only events exactly and anchors a new event once", () => {
    const opening = openingState();
    const legacy = reduceEvents(opening, [{ type: "time_elapsed", minutes: 361 }]);
    expect(legacy).toEqual({ ...opening, elapsed_minutes: 361 });
    expect(getStoryMoment(legacy)).toEqual({ date: storyDate(2, 11), minute_of_day: 1 });
    const next = reduceEvent(legacy, { type: "story_time_advanced", minutes: 119 });
    expect(next.scene).toMatchObject({ lunar_date: "顺治六年二月十一", time_of_day: "凌晨" });
    expect(getStoryMoment(next)).toEqual(storyMoment(2, 11, 2));
    expect(next.elapsed_minutes).toBe(480);
    expect(getStoryMoment(reduceEvent(next, { type: "story_time_advanced", minutes: 60 }))).toEqual(storyMoment(2, 11, 3));
  });

  it("records host encounters and milestones only on request, without imposing default encounter windows", () => {
    const temple = { ...at(2, 13, 10), location: "pox_temple" as const };
    const met = reduceEvent(temple, { type: "host_recorded", change: { visibility: "face_to_face", identified: true } });
    expect(met).toMatchObject({ location: "pox_temple", visibility: "face_to_face", identity_known: true });
    const next = reduceEvent(met, { type: "host_recorded", change: { minutes: 5 * 1440 } });
    expect(getStoryMoment(next)).toEqual(storyMoment(2, 18, 10));
    expect(calendarFor(next).milestones).toEqual({});
    expect(next.visibility).toBe("face_to_face");
    expect(next.facts).toEqual(temple.facts);
  });

  it("recalculates the chain from the actual onset and separates sending, receiving, and execution", () => {
    const start = onset(3, 27);
    expect(calendarFor(start).milestones.doduo_onset).toEqual(storyMoment(3, 27, 8));
    const dayOne = at(3, 28, 18, start);
    expect(calendarHas(dayOne, "report_sent")).toBe(false);
    expect(() => reduceEvent(dayOne, happened("report_received"))).toThrow();
    const sent = reduceEvent(dayOne, happened("report_sent"));
    expect(calendarHas(sent, "report_sent")).toBe(true);
    expect(calendarHas(sent, "report_received")).toBe(false);
    const dayFour = at(4, 2, 10, sent);
    const reply = reduceEvents(dayFour, [happened("report_received"), happened("return_order_sent")]);

    const seventhMorning = at(4, 5, 9, reply);
    expect(() => reduceEvent(seventhMorning, happened("return_order_received"))).toThrow();
    const received = reduceEvent(at(4, 5, 14, seventhMorning), happened("return_order_received"));
    expect(calendarHas(received, "courtyard_notified")).toBe(false);
    expect(() => reduceEvent(received, happened("courtyard_rules_enforced"))).toThrow();
    const eighth = at(4, 6, 9, received);
    expect(() => reduceEvent(eighth, happened("chunxing_questioned"))).toThrow();
    expect(calendarHas(eighth, "courtyard_rules_enforced")).toBe(false);
    expect(() => reduceEvent(eighth, happened("chunxing_statement"))).toThrow();
  });

  it.each([15, 16, 20, 25, 26])("retains actual D0 on lunar February %i in both legacy and host records", day => {
    const state = at(2, day, 23);
    const actual = { type: "calendar_milestone", milestone: "doduo_onset", basis: "independent_onset" } as const;
    const replayed = reduceEvent(state, actual);
    const host = reduceEvent(state, { type: "host_recorded", change: { milestones: ["doduo_onset"] } });
    expect(calendarFor(replayed).milestones.doduo_onset).toEqual(storyMoment(2, day, 23));
    expect(calendarFor(host).milestones).toEqual(calendarFor(replayed).milestones);
    expect(host.knowledge).toEqual(state.knowledge);
    expect(host.facts).toEqual(state.facts);
  });

  it("preserves old recovered entries at the recorded D0 and D+7 endpoints", () => {
    const midway = at(2, 24, 20);
    const prepared = { ...midway, calendar: { ...calendarFor(midway), milestones: {
      pianpian_original_action_completed: storyMoment(2, 15, 21),
    } } };
    const day25 = at(2, 25, 23, prepared);
    expect(calendarHas(day25, "doduo_onset")).toBe(false);
    const onsetEvent = { type: "calendar_milestone", milestone: "doduo_onset" } as const;
    const confirmed = reduceEvent(day25, onsetEvent);
    const enter = { type: "scene_moved", method: "recovered_entry", location: "city_street" } as const;
    expect(calendarFor(reduceEvent(confirmed, enter)).first_entry?.occurred_at).toEqual(storyMoment(2, 25, 23));
    const day7 = at(3, 2, 23, confirmed);
    expect(calendarFor(reduceEvent(day7, enter)).first_entry?.occurred_at).toEqual(storyMoment(3, 2, 23));
    expect(() => reduceEvent(at(3, 3, 7, day7), enter)).toThrow("outside D0 to D+7");
  });

  it("records a host's inspection without inventing a finding or forcing a departure upon return", () => {
    const away = { ...at(2, 11, 6), location: "city_street" as const };
    const returned = reduceEvent(away, { type: "host_recorded", change: { location: "observation_ward" } });
    expect(calendarHas(returned, "observation_inspected")).toBe(false);
    const inspected = reduceEvent(returned, {
      type: "host_recorded", change: { milestones: ["observation_inspected"], inspection_result: "fever_only" },
    });
    expect(calendarFor(inspected).milestones.observation_inspected).toEqual(storyMoment(2, 11, 6));
    const following = reduceEvent(inspected, {
      type: "host_recorded", change: { minutes: 1440, milestones: ["observation_inspected"], inspection_result: "rash" },
    });
    expect(calendarFor(following).inspection_result).toBe("rash");
    expect(calendarFor(following).milestones.observation_inspected).toEqual(storyMoment(2, 12, 6));
    expect(following.location).toBe("observation_ward");
    expect(calendarFor(inspected).inspection_result).toBe("fever_only");
  });

  it("replays old ward findings exactly and clears the disposition on departure", () => {
    const check = { type: "calendar_milestone", milestone: "observation_inspected", inspection_result: "fever_only" } as const;
    const fever = { ...at(2, 11, 7), location: "pox_temple_laundry" as const };
    const state = reduceEvent(fever, check);
    expect(calendarFor(state).inspection_result).toBe("fever_only");
    expect(() => reduceEvent(state, check)).toThrow();
    const next = at(2, 12, 7, state);
    const found = reduceEvent(next, { ...check, inspection_result: "rash" });
    expect(calendarFor(found).inspection_result).toBe("rash");
    const left = reduceEvent(found, { type: "scene_moved", location: "city_street", method: "travel" });
    const returned = reduceEvent(left, { type: "scene_moved", location: "observation_ward", method: "travel" });
    expect(calendarFor(returned).inspection_result).toBeNull();
    expect(calendarFor(returned).milestones.observation_inspected).toEqual(storyMoment(2, 12, 7));
  });

  it("replays an old inspection verbatim and fills its missing finding just once without changing its time", () => {
    const oldEvent = { type: "calendar_milestone", milestone: "observation_inspected" } as const;
    const ward = { ...at(2, 13, 7), location: "observation_ward" as const };
    const legacy = reduceEvent(ward, oldEvent);
    expect(Object.hasOwn(calendarFor(legacy), "inspection_result")).toBe(false);
    const afternoon = at(2, 13, 15, legacy);
    const finding = { ...oldEvent, inspection_result: "rash" } as const;
    const confirmed = reduceEvent(afternoon, finding);
    expect(calendarFor(confirmed).inspection_result).toBe("rash");
    expect(calendarFor(confirmed).milestones.observation_inspected).toEqual(storyMoment(2, 13, 7));
    expect(() => reduceEvent(confirmed, { ...finding, inspection_result: "recovered" })).toThrow();
    expect(() => reduceEvent(afternoon, { ...finding, occurred_at: storyMoment(2, 13, 8) })).toThrow();
    const replayed = reduceEvent(at(2, 14, 7, confirmed), oldEvent);
    expect(Object.hasOwn(calendarFor(replayed), "inspection_result")).toBe(false);
  });

  it("keeps a delayed dispatch in transit until the actual journey can finish", () => {
    const started = onset();
    const sent = reduceEvent(at(3, 11, 18, started), happened("report_sent"));
    const early = at(3, 12, 12, sent);
    expect(() => reduceEvent(early, happened("report_received"))).toThrow();
    const delivered = at(3, 14, 11, early);
    expect(calendarHas(reduceEvent(delivered, happened("report_received")), "report_received")).toBe(true);
  });

  it("requires an actual pre-existing crack and chooses its site only once, at the move", () => {
    const early = { ...at(2, 14, 12), location: "prince_residence" as const };
    const examined = reduceEvent(early, { type: "wall_discovered" });
    const present = at(2, 18, 12, early);
    const records = [happened("pianpian_old_clothes_obtained", storyMoment(2, 11, 9)),
      happened("pianpian_cost_taken", storyMoment(2, 13, 18)), happened("pianpian_illness_reported", storyMoment(2, 16, 9)), happened("pianpian_initial_exam", storyMoment(2, 16, 12)), happened("pianpian_courtyard_moved")];
    expect(calendarFor(reduceEvents(present, records)).wall.site).toBe("courtyard");
    expect(calendarFor(reduceEvents(at(2, 18, 12, examined), records)).wall.site).toBe("main_residence");
    expect(() => reduceEvent(present, happened("courtyard_crack_blocked"))).toThrow();
  });

  it("distinguishes sick first admission from waiting outside to recover", () => {
    const gate = at(2, 11, 8);
    const sick = reduceEvent(gate, { type: "scene_moved", method: "sick_entry", location: "lumberyard" });
    expect(calendarFor(sick).first_entry).toEqual({ method: "sick_entry", occurred_at: storyMoment(2, 11, 8) });
    const unofficial = reduceEvent(gate, { type: "scene_moved", method: "travel", location: "lumberyard",
      location_label: "木料行后巷" });
    expect(unofficial.scene.location_label).toBe("木料行后巷");
    expect(calendarFor(unofficial).first_entry).toBeNull();
    const started = onset();
    const lastAllowed = reduceEvent(at(3, 13, 16, started), { type: "scene_moved", method: "recovered_entry", location: "city_street" });
    expect(calendarFor(lastAllowed).first_entry?.occurred_at).toEqual(storyMoment(3, 13, 16));
    expect(() => reduceEvent(at(3, 14, 9, started), { type: "scene_moved", method: "recovered_entry", location: "city_street" })).toThrow();
  });

  it("keeps plan interruption, actual hanging appointment, and old cost independent", () => {
    const dayEleven = reduceEvent(at(2, 11, 9), happened("pianpian_old_clothes_obtained"));
    const paused = reduceEvent(at(2, 13, 16, dayEleven), happened("pianpian_plan_paused"));
    const dusk = at(2, 13, 18, paused);
    expect(() => reduceEvent(dusk, happened("pianpian_cost_taken"))).toThrow();

    const action = reduceEvent(at(2, 13, 18, dayEleven), happened("pianpian_cost_taken"));
    const night = at(2, 15, 20, action);
    const performance = reduceEvents(night, [
      happened("flower_festival_feast"), happened("pianpian_danced"), happened("pianpian_summons_sent"),
      happened("pianpian_plan_paused"),
    ]);
    expect(calendarHas(performance, "pianpian_cost_taken")).toBe(true);
    expect(calendarHas(performance, "pianpian_summons_attended")).toBe(false);
    expect(() => reduceEvent(performance, happened("pianpian_original_action_completed"))).toThrow();
  });

  it("requires a prior established person before identifying a voice behind the wall", () => {
    const outside = { ...at(2, 11, 10), location: "courtyard_outer_wall" as const };
    expect(() => reduceEvent(outside, { type: "scene_contact", mode: "behind_wall" })).toThrow("voice");
    const anonymous = reduceEvent(outside, { type: "scene_contact", mode: "unknown_voice" });
    expect(anonymous.identity_known).toBe(false);
    const temple = { ...at(2, 11, 10), location: "pox_temple" as const };
    const seen = reduceEvent(temple, { type: "scene_contact", mode: "face_to_face" });
    const moved = reduceEvent(seen, { type: "scene_moved", method: "travel", location: "courtyard_outer_wall" });
    expect(moved.identity_known).toBe(false);
    const recognized = reduceEvent(moved, { type: "scene_contact", mode: "behind_wall" });
    expect(recognized).toMatchObject({ identity_known: true, visibility: "behind_wall" });
  });
  it("stores the actual sachet holder separately from permission to deliver", () => {
    const day = at(2, 17, 9);
    expect(calendarFor(day).sachet.held_by).toBe("pianpian");
    const safekept = reduceEvent(day, { type: "sachet_transfer", from: "pianpian", to: "laolintou", intent: "hold" });
    expect(calendarFor(safekept).sachet).toMatchObject({ held_by: "laolintou", intent: "hold" });
    expect(() => reduceEvent(safekept, { type: "sachet_transfer", from: "laolintou", to: "player", intent: "deliver_to_player" })).toThrow();
    const returned = reduceEvent(safekept, { type: "sachet_transfer", from: "laolintou", to: "pianpian", intent: "return_to_pianpian" });
    const given = reduceEvent(returned, { type: "sachet_transfer", from: "pianpian", to: "player", intent: "deliver_to_player" });
    expect(calendarFor(given).sachet.held_by).toBe("player");
  });
});
