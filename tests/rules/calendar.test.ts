import { describe, expect, it } from "vitest";

import { StoryDateSchema } from "@xueluo/contracts/internal";
import type { CalendarMilestone, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import {
  addStoryDays, advanceStoryClock, assertCurrentCalendarEvent, calendarDue, calendarFor, calendarHas, compareStoryMoments,
  defaultSceneWeather, getStoryMoment, mayMeetPianpian, nextCalendarDeadline, shelterTransferWindowOpen, storyDate, storyMoment,
} from "../../packages/engine/src/domain/calendar.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { storyTimeMismatch } from "../../packages/engine/src/domain/story-clock.js";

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
  it.each([13, 14])("places Old Lin's greeting at the actual rite on February %i", day => {
    const state = at(2, day, 10);
    const meeting = { type: "calendar_milestone", milestone: "laolintou_met_pianpian" } as const;
    expect(() => assertCurrentCalendarEvent(state, meeting)).toThrow();
    const during = reduceEvent(state, happened("huode_rite", storyMoment(2, day, 9)));
    expect(calendarDue(during).some(e => e.milestone === meeting.milestone)).toBe(true);
    expect(() => assertCurrentCalendarEvent(during, meeting)).not.toThrow();
    const met = reduceEvent(during, meeting);
    expect(calendarFor(met).milestones.laolintou_met_pianpian).toEqual(storyMoment(2, day, 10));
    expect(met.knowledge).toEqual(state.knowledge);
    expect(met.facts).toEqual(state.facts);
    const tomorrow = at(2, day + 1, 10, during);
    expect(() => assertCurrentCalendarEvent(tomorrow, meeting)).toThrow();
    expect(() => assertCurrentCalendarEvent(tomorrow, { ...meeting, occurred_at: getStoryMoment(during) })).not.toThrow();
  });
  it.each([
    [1349, "ahead"], [1350, undefined], [1380, undefined], [1381, "overshot"],
  ] as const)("checks 将近子时 against the 23:00 boundary at minute %i", (minute_of_day, mismatch) => {
    const from = storyMoment(2, 10, 22);
    expect(storyTimeMismatch([{ kind: "narration", text: "将近子时，巷口静了。" }],
      from, { date: from.date, minute_of_day })).toBe(mismatch);
  });

  it("places the approaching 丑 hour after midnight and checks the recorded advance", () => {
    const from = storyMoment(2, 30, 23.5);
    const blocks = [{ kind: "narration", text: "约莫丑时将到，更夫经过巷口。" }];
    expect(storyTimeMismatch(blocks, from, from)).toBe("ahead");
    expect(storyTimeMismatch(blocks, from, storyMoment(3, 1, 0.5))).toBeUndefined();
    expect(storyTimeMismatch(blocks, from, storyMoment(3, 1, 1.5))).toBe("overshot");
    expect(storyTimeMismatch([{ kind: "narration", text: "次日将近丑时，巷口静了。" }],
      from, storyMoment(3, 1, 0.5))).toBeUndefined();
  });

  it("rejects an earlier same-evening hour or an explicitly dated morning", () => {
    const from = storyMoment(2, 10, 23.5);
    const dusk = [{ kind: "narration", text: "将近戌时，巷口静了。" }];
    expect(storyTimeMismatch(dusk, from, from)).toBe("backward");
    expect(storyTimeMismatch(dusk, from, storyMoment(2, 11, 0))).toBe("backward");
    expect(storyTimeMismatch(dusk, from, storyMoment(2, 11, 18.75))).toBeUndefined();
    expect(storyTimeMismatch([{ kind: "narration", text: "二月初十清晨，巷口静了。" }],
      from, storyMoment(2, 11, 7))).toBe("backward");
    expect(storyTimeMismatch([{ kind: "narration", text: "二月初十，将近戌时，巷口静了。" }],
      from, storyMoment(2, 11, 18.75))).toBe("backward");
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

  it("keeps default dates as candidates and preserves clear snow and encounter windows", () => {
    const pending = nextCalendarDeadline(openingState());
    expect(pending?.milestone).toBe("player_first_sleep");
    const beforeD0 = at(3, 6, 17);
    expect(calendarHas(beforeD0, "doduo_onset")).toBe(false);
    expect(calendarDue(beforeD0).some(({ milestone }) => milestone === "report_sent")).toBe(false);
    expect(defaultSceneWeather(at(2, 13, 19))).toBe("snowing");
    expect(defaultSceneWeather(at(2, 14, 12))).toBe("snowing");
    expect(defaultSceneWeather(at(2, 15, 6))).toBe("snow_on_ground");
    const temple = { ...at(2, 11, 10), location: "pox_temple" as const };
    expect(mayMeetPianpian(temple)).toBe(true);
    expect(mayMeetPianpian(at(2, 13, 10, temple))).toBe(false);
    expect(mayMeetPianpian(at(2, 11, 10))).toBe(false);
  });

  it("recalculates the chain from the actual onset and separates sending, receiving, and execution", () => {
    const start = onset(3, 27);
    expect(calendarFor(start).milestones.doduo_onset).toEqual(storyMoment(3, 27, 8));
    const dayOne = at(3, 28, 18, start);
    expect(calendarDue(dayOne).some(({ milestone }) => milestone === "report_sent")).toBe(true);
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
    expect(calendarDue(eighth).some(({ milestone }) => milestone === "chunxing_questioned")).toBe(false);
    expect(() => reduceEvent(eighth, happened("chunxing_questioned"))).toThrow();
    expect(calendarHas(eighth, "courtyard_rules_enforced")).toBe(false);
    expect(() => reduceEvent(eighth, happened("chunxing_statement"))).toThrow();
  });

  it.each([15, 16, 20, 25, 26])("checks current D0 on lunar February %i without losing replayed dates", day => {
    const state = at(2, day, 23);
    const actual = { type: "calendar_milestone", milestone: "doduo_onset", basis: "independent_onset" } as const;
    if (day >= 16 && day <= 25) expect(() => assertCurrentCalendarEvent(state, actual)).not.toThrow();
    else expect(() => assertCurrentCalendarEvent(state, actual)).toThrow("New D0");
    expect(calendarFor(reduceEvent(state, actual)).milestones.doduo_onset).toEqual(storyMoment(2, day, 23));
  });

  it("offers February 25 as the D0 default and keeps the actual D0 and D+7 endpoints for recovered entry", () => {
    const midway = at(2, 24, 20);
    const prepared = { ...midway, calendar: { ...calendarFor(midway), milestones: {
      pianpian_original_action_completed: storyMoment(2, 15, 21),
    } } };
    expect(calendarDue(prepared).some(({ milestone }) => milestone === "doduo_onset")).toBe(false);
    expect(nextCalendarDeadline(prepared)).toEqual({ milestone: "doduo_onset", due: storyMoment(2, 25, 8) });
    const day25 = at(2, 25, 23, prepared);
    const onsetEvent = { type: "calendar_milestone", milestone: "doduo_onset" } as const;
    assertCurrentCalendarEvent(day25, onsetEvent);
    const confirmed = reduceEvent(day25, onsetEvent);
    const enter = { type: "scene_moved", method: "recovered_entry", location: "city_street" } as const;
    expect(calendarFor(reduceEvent(confirmed, enter)).first_entry?.occurred_at).toEqual(storyMoment(2, 25, 23));
    const day7 = at(3, 2, 23, confirmed);
    expect(calendarFor(reduceEvent(day7, enter)).first_entry?.occurred_at).toEqual(storyMoment(3, 2, 23));
    expect(() => reduceEvent(at(3, 3, 7, day7), enter)).toThrow("outside D0 to D+7");
  });

  it("offers inspection only with the player actually in the ward and allows an actual return", () => {
    const away = { ...at(2, 11, 6), location: "city_street" as const };
    const inspection = { type: "calendar_milestone", milestone: "observation_inspected" } as const;
    expect(calendarDue(away).some(({ milestone }) => milestone === inspection.milestone)).toBe(false);
    expect(() => assertCurrentCalendarEvent(away, inspection)).toThrow("player to be present");
    const returned = reduceEvent(away, { type: "scene_moved", method: "travel", location: "observation_ward" });
    expect(calendarDue(returned)).toContainEqual({ milestone: inspection.milestone, due: storyMoment(2, 11, 6) });
    expect(() => assertCurrentCalendarEvent(returned, inspection)).not.toThrow();
  });

  it("keeps day-eleven fever-only morning, records day-twelve actual finding, and closes the disposition on departure", () => {
    const check = { type: "calendar_milestone", milestone: "observation_inspected", inspection_result: "fever_only" } as const;
    const fever = { ...at(2, 11, 7), location: "pox_temple_laundry" as const };
    let state: WorldState = fever;
    expect(calendarDue(state)).toContainEqual({ milestone: check.milestone, due: storyMoment(2, 11, 6) });
    expect(() => assertCurrentCalendarEvent(state, { ...check, inspection_result: "rash" })).toThrow("without a rash");
    assertCurrentCalendarEvent(state, check);
    state = reduceEvent(state, check);
    expect(calendarFor(state).inspection_result).toBe("fever_only");
    expect(() => reduceEvent(state, check)).toThrow();
    expect(shelterTransferWindowOpen(state)).toBe(false);
    expect(calendarDue(state).some(({ milestone }) => milestone === check.milestone)).toBe(false);
    const night = at(2, 11, 21, state);
    expect(() => assertCurrentCalendarEvent(night, check)).toThrow("morning");
    expect(nextCalendarDeadline(night)).toEqual({ milestone: check.milestone, due: storyMoment(2, 12, 6) });
    const next = at(2, 12, 7, night);
    expect(shelterTransferWindowOpen(next)).toBe(false);
    expect(() => assertCurrentCalendarEvent(next, { type: "calendar_milestone", milestone: "observation_inspected" })).toThrow("actual");
    assertCurrentCalendarEvent(next, { ...check, inspection_result: "rash" });
    const found = reduceEvent(next, { ...check, inspection_result: "rash" });
    expect(shelterTransferWindowOpen(found)).toBe(true);
    const left = reduceEvent(found, { type: "scene_moved", location: "city_street", method: "travel" });
    const returned = reduceEvent(left, { type: "scene_moved", location: "observation_ward", method: "travel" });
    expect(shelterTransferWindowOpen(returned)).toBe(false);
    expect(calendarDue(returned).some(({ milestone }) => milestone === check.milestone)).toBe(false);
  });

  it("replays an old inspection verbatim and fills its missing finding just once without changing its time", () => {
    const oldEvent = { type: "calendar_milestone", milestone: "observation_inspected" } as const;
    const ward = { ...at(2, 13, 7), location: "observation_ward" as const };
    const legacy = reduceEvent(ward, oldEvent);
    expect(Object.hasOwn(calendarFor(legacy), "inspection_result")).toBe(false);
    const afternoon = at(2, 13, 15, legacy);
    expect(calendarDue(afternoon)).toContainEqual({ milestone: oldEvent.milestone, due: storyMoment(2, 13, 7) });
    expect(shelterTransferWindowOpen(afternoon)).toBe(false);
    const finding = { ...oldEvent, inspection_result: "rash" } as const;
    assertCurrentCalendarEvent(afternoon, finding);
    const confirmed = reduceEvent(afternoon, finding);
    expect(calendarFor(confirmed).milestones.observation_inspected).toEqual(storyMoment(2, 13, 7));
    expect(shelterTransferWindowOpen(confirmed)).toBe(true);
    expect(() => reduceEvent(confirmed, { ...finding, inspection_result: "recovered" })).toThrow();
    expect(() => reduceEvent(afternoon, { ...finding, occurred_at: storyMoment(2, 13, 8) })).toThrow();
    expect(shelterTransferWindowOpen(at(2, 14, 7, confirmed))).toBe(false);
    const replayed = reduceEvent(at(2, 14, 7, confirmed), oldEvent);
    expect(Object.hasOwn(calendarFor(replayed), "inspection_result")).toBe(false);
  });

  it("keeps a delayed dispatch in transit until the actual journey can finish", () => {
    const started = onset();
    const sent = reduceEvent(at(3, 11, 18, started), happened("report_sent"));
    const early = at(3, 12, 12, sent);
    expect(() => reduceEvent(early, happened("report_received"))).toThrow();
    expect(calendarDue(early).some(({ milestone }) => milestone === "report_received")).toBe(false);
    const delivered = at(3, 14, 11, early);
    expect(calendarDue(delivered).some(({ milestone }) => milestone === "report_received")).toBe(true);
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
    expect(calendarDue(dusk).some(({ milestone }) => milestone === "pianpian_cost_taken")).toBe(false);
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
