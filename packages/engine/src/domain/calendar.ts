import { CalendarMilestoneSchema } from "@xueluo/contracts/internal";
import type { CalendarEvent, CalendarMilestone, CalendarState, StoryLocation, StoryMoment, WorldState } from "@xueluo/contracts/internal";
import { addStoryDays, addStoryMinutes, compareStoryDates, compareStoryMoments, describeStoryMoment, getStoryMoment, storyMoment } from "./story-clock.js";
import { afterMansionMove, insideMainMansion, ordinaryDayVisitWindow } from "./mansion.js";

export { addStoryDays, addStoryMinutes, compareStoryDates, compareStoryMoments, describeStoryMoment, getStoryMoment, storyDate, storyMoment } from "./story-clock.js";

export class InvalidCalendarEvent extends Error {}
export class MissingLegacyMilestonePrerequisite extends InvalidCalendarEvent {}

/** Use current place names for play while keeping historical states and event replay intact. */
export function currentScene(state: WorldState): WorldState["scene"] {
  const label = templeMoveLabel(state.location, state.scene.location_label);
  return label && label !== state.scene.location_label ? { ...state.scene, location_label: label } : state.scene;
}

export function calendarFor(state: WorldState): CalendarState {
  return state.calendar ?? {
    clock: getStoryMoment(state), milestones: {},
    wall: { site: "main_residence", discovered_at: null },
    first_entry: null, disguised_residence_visit: false,
    recognized_pianpian: state.identity_known && (state.visibility === "face_to_face" || state.visibility === "behind_wall"),
    sachet: { held_by: "pianpian", intent: "retain", last_handoff: null },
  };
}

export function calendarHas(state: WorldState, milestone: CalendarMilestone): boolean {
  return state.calendar?.milestones[milestone] !== undefined;
}

export function hasRecognizedPianpian(state: WorldState): boolean {
  return state.calendar?.recognized_pianpian === true ||
    (state.identity_known && ["face_to_face", "behind_wall"].includes(state.visibility));
}

export function advanceStoryClock(state: WorldState, minutes: number): WorldState {
  if (!Number.isSafeInteger(minutes) || minutes <= 0) throw new InvalidCalendarEvent("Invalid story duration");
  const calendar = calendarFor(state);
  const clock = addStoryMinutes(calendar.clock, minutes);
  return {
    ...state, elapsed_minutes: state.elapsed_minutes + minutes, calendar: { ...calendar, clock },
    scene: { ...state.scene, ...describeStoryMoment(clock) },
  };
}

interface Schedule {
  requires?: readonly CalendarMilestone[];
  fixed?: StoryMoment;
  offset?: readonly [days: number, hour: number];
  transit?: readonly [departure: CalendarMilestone, days: number];
}
const feb = (day: number, hour: number) => storyMoment(2, day, hour);
const firstDoduoOnset = feb(16, 0);
const defaultDoduoOnset = feb(25, 8);
const firstWardMorning = feb(11, 6);
const firstTransferMorning = feb(12, 6);

export function isTempleRearHall(location: StoryLocation, label?: string): boolean {
  return location === "observation_ward" || location === "pox_temple_laundry" ||
    (location === "pox_temple" && (label === "痘神庙墙边" || label === "痘神庙后殿"));
}

function nextWardInspection(state: WorldState, calendar: CalendarState): StoryMoment | null {
  if (!isTempleRearHall(state.location, state.scene.location_label)) return null;
  const { date, minute_of_day } = calendar.clock;
  if (compareStoryDates(date, firstWardMorning.date) < 0) return firstWardMorning;
  const inspected = calendar.milestones.observation_inspected;
  const missingFinding = unresolvedWardInspection(calendar);
  if (missingFinding) return missingFinding;
  const nextDay = minute_of_day >= 12 * 60 || (inspected && compareStoryDates(inspected.date, date) === 0);
  return { date: nextDay ? addStoryDays(date, 1) : date, minute_of_day: firstWardMorning.minute_of_day };
}

function unresolvedWardInspection(calendar: CalendarState): StoryMoment | undefined {
  const inspected = calendar.milestones.observation_inspected;
  if (inspected && calendar.inspection_result === undefined &&
    compareStoryDates(inspected.date, calendar.clock.date) === 0 &&
    inspected.minute_of_day >= firstWardMorning.minute_of_day && inspected.minute_of_day < 12 * 60) return inspected;
}

/** Fresh proposals follow the current release. Replaying a saved event preserves its date. */
export function assertCurrentCalendarEvent(state: WorldState, event: CalendarEvent, presentSince?: StoryMoment): void {
  if (event.type !== "calendar_milestone") return;
  if (event.milestone === "laolintou_met_pianpian") {
    const rite = calendarFor(state).milestones.huode_rite;
    const meeting = event.occurred_at ?? getStoryMoment(state);
    if (!rite || compareStoryDates(rite.date, meeting.date) !== 0) {
      throw new MissingLegacyMilestonePrerequisite("The meeting at the close of the rite needs its actual ritual date");
    }
  }
  if (event.milestone === "doduo_onset") {
    const date = (event.occurred_at ?? getStoryMoment(state)).date;
    if (compareStoryDates(date, firstDoduoOnset.date) < 0 || compareStoryDates(date, defaultDoduoOnset.date) > 0) {
      throw new InvalidCalendarEvent("New D0 must fall between lunar 2/16 and 2/25");
    }
  }
  if (event.milestone === "observation_inspected") {
    if (!isTempleRearHall(state.location, state.scene.location_label)) throw new InvalidCalendarEvent("Ward inspection requires the player to be present");
    const now = getStoryMoment(state);
    const calendar = calendarFor(state);
    const completing = event.inspection_result && unresolvedWardInspection(calendar);
    const occurred = event.occurred_at ?? completing ?? now;
    if (compareStoryDates(occurred.date, now.date) !== 0 || compareStoryMoments(occurred, firstWardMorning) < 0 ||
        (!completing && compareStoryMoments(occurred, presentSince ?? now) < 0) ||
        occurred.minute_of_day < firstWardMorning.minute_of_day || occurred.minute_of_day >= 12 * 60) {
      throw new InvalidCalendarEvent("Ward inspection must take place in the morning");
    }
    if (compareStoryMoments(occurred, firstTransferMorning) < 0 && event.inspection_result && event.inspection_result !== "fever_only") {
      throw new InvalidCalendarEvent("The day-eleven morning inspection finds fever without a rash");
    }
    if (compareStoryMoments(occurred, firstTransferMorning) >= 0 && !event.inspection_result) {
      throw new InvalidCalendarEvent("Record the ward inspection result actually observed this morning");
    }
  } else if (event.inspection_result !== undefined) {
    throw new InvalidCalendarEvent("An inspection result requires a ward inspection");
  }
}

export function shelterTransferWindowOpen(state: WorldState): boolean {
  const { clock, milestones, inspection_result } = calendarFor(state);
  const inspected = milestones.observation_inspected;
  return isTempleRearHall(state.location, state.scene.location_label) && !!inspected && inspection_result === "rash" &&
    compareStoryMoments(inspected, firstTransferMorning) >= 0 && compareStoryDates(inspected.date, clock.date) === 0;
}

// Earliest default dates are advisory. Confirmed events may move within causal bounds in the current playthrough.
const schedule: Partial<Record<CalendarMilestone, Schedule>> = {
  player_first_sleep: { fixed: feb(10, 20) },
  observation_inspected: { fixed: firstWardMorning },
  gu_fu_arranged: { fixed: feb(12, 14) },
  pianpian_old_clothes_obtained: { fixed: feb(11, 8) },
  laolintou_gate_dispute: { fixed: feb(11, 9) },
  laolintou_huode_stay: { fixed: feb(11, 12) },
  huode_rite: { fixed: feb(13, 9) },
  laolintou_met_pianpian: { requires: ["huode_rite"] },
  pianpian_cost_taken: { fixed: feb(13, 18), requires: ["pianpian_old_clothes_obtained"] },
  flower_festival_grooming: { fixed: feb(15, 18) },
  flower_festival_feast: { fixed: feb(15, 18) },
  pianpian_danced: { fixed: feb(15, 18), requires: ["flower_festival_feast"] },
  pianpian_summons_sent: { fixed: feb(15, 20), requires: ["pianpian_danced"] },
  pianpian_summons_attended: { fixed: feb(15, 20), requires: ["pianpian_summons_sent"] },
  pianpian_original_action_completed: { fixed: feb(15, 20), requires: ["pianpian_cost_taken", "pianpian_summons_attended"] },
  pianpian_illness_reported: { fixed: feb(16, 9) },
  pianpian_initial_exam: { fixed: feb(16, 12), requires: ["pianpian_illness_reported"] },
  pianpian_courtyard_moved: { fixed: feb(18, 9), requires: ["pianpian_initial_exam"] },
  laolintou_notified_of_move: { requires: ["pianpian_courtyard_moved"] },
  doduo_onset: { fixed: defaultDoduoOnset, requires: ["pianpian_original_action_completed"] },
  physician_reassigned: { offset: [0, 9], requires: ["doduo_onset"] },
  report_sent: { offset: [1, 18], requires: ["doduo_onset"] },
  report_received: { offset: [4, 9], requires: ["report_sent"], transit: ["report_sent", 3] },
  return_order_sent: { offset: [4, 10], requires: ["report_received"] },
  return_order_received: { offset: [7, 14], requires: ["return_order_sent"], transit: ["return_order_sent", 3] },
  supplement_sent: { offset: [1, 18], requires: ["report_sent"] },
  supplement_received: { offset: [4, 9], requires: ["report_received", "supplement_sent"], transit: ["supplement_sent", 3] },
  inquiry_order_sent: { offset: [4, 10], requires: ["supplement_received"] },
  inquiry_order_received: { offset: [7, 14], requires: ["inquiry_order_sent"], transit: ["inquiry_order_sent", 3] },
  courtyard_notified: { offset: [7, 18], requires: ["inquiry_order_received", "pianpian_courtyard_moved"] },
  courtyard_handover: { offset: [7, 18], requires: ["courtyard_notified"] },
  courtyard_rules_enforced: { offset: [8, 7], requires: ["courtyard_handover"] },
  chunxing_questioned: { offset: [8, 9], requires: ["inquiry_order_received"] },
  chunxing_statement: { offset: [10, 9], requires: ["chunxing_questioned"] },
  statement_received: { offset: [10, 10], requires: ["chunxing_statement"] },
  pianpian_questioned: { offset: [10, 11], requires: ["statement_received"] },
  courtyard_guard_tightened: { offset: [10, 12], requires: ["pianpian_questioned", "pianpian_courtyard_moved"] },
  courtyard_crack_blocked: { offset: [10, 13], requires: ["courtyard_guard_tightened"] },
  doduo_illness_death: { offset: [12, 8], requires: ["doduo_onset"] },
  death_report_received: { offset: [12, 14], requires: ["doduo_illness_death"] },
  dorgon_mourning_arrival: { offset: [12, 18], requires: ["death_report_received"] },
  investigation_reported: { requires: ["dorgon_mourning_arrival"] },
};

const planEvents = new Set<CalendarMilestone>(["pianpian_cost_taken", "pianpian_original_action_completed"]);
function planPaused(calendar: CalendarState): boolean {
  const paused = calendar.milestones.pianpian_plan_paused;
  const resumed = calendar.milestones.pianpian_plan_resumed;
  return !!paused && (!resumed || compareStoryMoments(resumed, paused) < 0);
}

export interface CalendarDeadline {
  milestone: CalendarMilestone;
  due: StoryMoment;
}

function illnessEstablished(state: WorldState, calendar: CalendarState): boolean {
  const illness = state.ending?.health;
  return !!calendar.milestones.pianpian_cost_taken ||
    illness === "ill_at_risk" || illness === "care_secured" || illness === "risk_resolved";
}

const investigationMilestones = new Set<CalendarMilestone>([
  "supplement_sent", "supplement_received", "inquiry_order_sent", "inquiry_order_received",
  "courtyard_notified", "courtyard_handover", "courtyard_rules_enforced", "chunxing_questioned",
  "chunxing_statement", "statement_received", "pianpian_questioned", "courtyard_guard_tightened", "courtyard_crack_blocked",
]);
const courtyardMilestones = new Set<CalendarMilestone>([
  "pianpian_courtyard_moved", "courtyard_notified", "courtyard_handover", "courtyard_rules_enforced",
  "courtyard_guard_tightened", "courtyard_crack_blocked",
]);
const defaultDeathMilestones = new Set<CalendarMilestone>([
  "doduo_illness_death", "death_report_received", "dorgon_mourning_arrival", "investigation_reported",
]);
const replacedBanquetMilestones = new Set<CalendarMilestone>([
  "flower_festival_feast", "pianpian_danced", "pianpian_summons_sent", "pianpian_summons_attended",
  "pianpian_original_action_completed", "doduo_onset", ...defaultDeathMilestones,
]);
const witnessNames = {
  chunxing: /春杏/u, physician: /府医|郎中|大夫/u, steward: /管事/u, summons_attendant: /经手人|传召人|当差/u,
};

function estateControlsPianpian(state: WorldState): boolean {
  return !(state.ending?.left_estate || state.ending?.departed_via || state.ending?.health === "dead");
}

function allowsMilestone(state: WorldState, calendar: CalendarState, milestone: CalendarMilestone): boolean {
  if (state.banquet_wine?.joint_deaths && replacedBanquetMilestones.has(milestone)) return false;
  const doduo = state.ending?.duoduo;
  if ((doduo === "by_zhiyou" || doduo === "other_death") && defaultDeathMilestones.has(milestone)) return false;
  if (milestone === "investigation_reported" && !calendar.inquiry) return false;
  if (courtyardMilestones.has(milestone) && !estateControlsPianpian(state)) return false;
  if (!investigationMilestones.has(milestone)) return true;
  if (!calendar.inquiry || !estateControlsPianpian(state)) return false;
  if (milestone === "pianpian_questioned" && calendar.inquiry.basis.kind === "original" &&
      !calendar.milestones.pianpian_courtyard_moved) return false;
  if (milestone === "chunxing_questioned" && calendar.inquiry.basis.kind === "corroborated") {
    return calendar.inquiry.basis.accounts.some(({ witness, fact }) => witness === "chunxing" || fact.includes("春杏"));
  }
  return true;
}

function witnessAccountEstablished(state: WorldState, witness: keyof typeof witnessNames, fact: string): boolean {
  return state.facts.includes(fact) && witnessNames[witness].test(fact) &&
    /(?:亲见|亲耳|亲眼|当面|经手|当值|核对|核实|亲自|原簿|登记|实际交接)/u.test(fact);
}

function verifyInquiry(state: WorldState, calendar: CalendarState, event: Extract<CalendarEvent, {type: "inquiry_verified"}>): WorldState {
  const { basis } = event;
  const onset = calendar.milestones.doduo_onset;
  if (calendar.inquiry || !onset || !estateControlsPianpian(state) || compareStoryMoments(calendar.clock, onset) < 0) {
    throw new InvalidCalendarEvent("No live inquiry to verify");
  }
  if (basis.kind === "corroborated") {
    const [first, second] = basis.accounts;
    if (first.witness === second.witness || first.fact === second.fact ||
        !basis.accounts.every(({ witness, fact }) => witnessAccountEstablished(state, witness, fact) &&
          /(?:偏院|翩翩|林氏|赴召|花朝|私召|病讯|问诊|报病|门规|牵连|失踪|探望|当夜|香囊)/u.test(fact))) {
      throw new InvalidCalendarEvent("The alternative inquiry requires independent established accounts");
    }
    return { ...state, calendar: { ...calendar, inquiry: { basis, verified_at: calendar.clock } } };
  }
  const summons_attended = calendar.milestones.pianpian_summons_attended;
  const illness_reported = calendar.milestones.pianpian_illness_reported;
  const courtyard_moved = calendar.milestones.pianpian_courtyard_moved;
  if (!summons_attended || !illness_reported || !courtyard_moved ||
      compareStoryMoments(summons_attended, illness_reported) > 0 ||
      compareStoryMoments(illness_reported, courtyard_moved) > 0 ||
      compareStoryMoments(courtyard_moved, calendar.clock) > 0) {
    throw new InvalidCalendarEvent("The original investigation's records were not all confirmed");
  }
  return { ...state, calendar: { ...calendar, inquiry: {
    basis, verified_at: calendar.clock, original_records: { summons_attended, illness_reported, courtyard_moved },
  } } };
}

function defaultDate(state: WorldState, calendar: CalendarState, key: CalendarMilestone): StoryMoment | null {
  if (key === "observation_inspected") return nextWardInspection(state, calendar);
  const item = schedule[key];
  if (!allowsMilestone(state, calendar, key) || !item || calendar.milestones[key] || (planEvents.has(key) && planPaused(calendar)) ||
      item.requires?.some((required) => !calendar.milestones[required])) return null;
  if (key === "pianpian_illness_reported" && !illnessEstablished(state, calendar)) return null;
  if (key === "courtyard_crack_blocked" && calendar.wall.site !== "courtyard") return null;
  const start = calendar.milestones.doduo_onset;
  if (item.offset && !start) return null;
  let due = item.fixed ?? (item.offset && start
    ? { date: addStoryDays(start.date, item.offset[0]), minute_of_day: item.offset[1] * 60 }
    : null);
  if (key === "laolintou_met_pianpian") {
    const rite = calendar.milestones.huode_rite!;
    if (compareStoryDates(calendar.clock.date, rite.date) !== 0) return null;
    due = rite;
  }
  if (due && item.transit) {
    const departure = calendar.milestones[item.transit[0]]!;
    const carried = addStoryDays(departure.date, item.transit[1]);
    if (compareStoryDates(due.date, carried) < 0) due = { ...due, date: carried };
  }
  if (due && key === "supplement_sent" && calendar.inquiry && compareStoryMoments(due, calendar.inquiry.verified_at) < 0) due = calendar.inquiry.verified_at;
  for (const requirement of item.requires ?? []) {
    const occurred = calendar.milestones[requirement]!;
    if (due && compareStoryMoments(due, occurred) < 0) due = occurred;
  }
  return key === "doduo_onset" && due && compareStoryDates(due.date, defaultDoduoOnset.date) > 0 ? null : due;
}

function scheduledCandidates(state: WorldState): CalendarDeadline[] {
  const calendar = calendarFor(state);
  return CalendarMilestoneSchema.options.flatMap((milestone) => {
    try {
      const due = defaultDate(state, calendar, milestone);
      return due ? [{ milestone, due }] : [];
    } catch (error) {
      if (error instanceof RangeError) return [];
      throw error;
    }
  }).sort((left, right) => compareStoryMoments(left.due, right.due));
}

export function calendarDue(state: WorldState): CalendarDeadline[] {
  const clock = getStoryMoment(state);
  return scheduledCandidates(state).filter(({ due }) => compareStoryMoments(due, clock) <= 0);
}

export function nextCalendarDeadline(state: WorldState): CalendarDeadline | null {
  const clock = getStoryMoment(state);
  return scheduledCandidates(state).find(({ due }) => compareStoryMoments(due, clock) > 0) ?? null;
}

export function mayMeetPianpian(state: WorldState): boolean {
  const { month, day } = getStoryMoment(state).date;
  if (month !== 2) return false;
  if (["pox_temple", "pox_temple_laundry", "observation_ward"].includes(state.location)) return day === 11 || day === 12;
  if (residence.has(state.location)) return ordinaryDayVisitWindow(state) || (day >= 13 && day <= 17 && !state.calendar?.milestones.pianpian_courtyard_moved);
  if (state.location === "clothing_shop") return day === 11 || day === 12 || day === 14;
  return state.location === "theater" && day === 14;
}

export function isMainResidenceWall(location: StoryLocation, label: string): boolean {
  return location === "courtyard_outer_wall" && /主府|主院|王府/u.test(label) && !label.includes("偏院");
}

const labels: Record<StoryLocation, string> = {
  yongding_gate: "永定门外", road: "永定门外的路上", reception_shelter: "永定门外收容场院",
  observation_ward: "痘神庙后殿", pox_temple: "痘神庙前殿", pox_temple_laundry: "痘神庙后殿",
  huode_temple: "花市火德观", lumberyard: "木料行后场", city_street: "城内街面", clothing_shop: "衣饰铺",
  theater: "戏院", prince_residence: "多铎主府", prince_residence_doorway: "多铎主府门边",
  prince_residence_grooming: "多铎主府梳妆处", courtyard: "偏院门边", courtyard_outer_wall: "偏院门外",
  outside_beijing: "北京城外",
  qianhai_shore: "前海岸边", qianhai_banquet: "前海岸上宴区",
};
// Older events omitted labels. Replay them verbatim for archive snapshot verification.
// New proposals persist the canonical temple label at approval time.
const legacyTempleLabels: Partial<Record<StoryLocation, string>> = {
  observation_ward: "痘神庙东偏院", pox_temple: "痘神庙", pox_temple_laundry: "痘神庙晾衣处",
};
export function templeMoveLabel(location: StoryLocation, label?: string): string | undefined {
  if (location === "pox_temple" && (!label || label === "痘神庙" || label === "痘神庙大殿")) return labels.pox_temple;
  if (isTempleRearHall(location, label) && (label === undefined ||
      ["痘神庙墙边", "痘神庙东偏院", "痘神庙东偏院观察院", "痘神庙晾衣处"].includes(label))) return labels.observation_ward;
  return label;
}
const outside = new Set<StoryLocation>(["yongding_gate", "road", "reception_shelter", "outside_beijing"]);
const residence = new Set<StoryLocation>(["prince_residence", "prince_residence_doorway", "prince_residence_grooming"]);
const publicStops = new Set<StoryLocation>([
  "city_street", "pox_temple", "observation_ward", "pox_temple_laundry", "huode_temple", "lumberyard", "clothing_shop", "theater", "courtyard_outer_wall",
]);

function move(state: WorldState, calendar: CalendarState, event: Extract<CalendarEvent, {type: "scene_moved"}>): WorldState {
  const { location, method } = event;
  const from = state.location;
  const enter = method === "city_admitted" || method === "observation_transfer" || method === "sick_entry" || method === "recovered_entry";
  const label = event.location_label ?? legacyTempleLabels[location] ?? labels[location];
  if (location === from && label === state.scene.location_label &&
      (event.mansion_side === undefined || (event.mansion_side === "inside") === insideMainMansion(state))) throw new InvalidCalendarEvent("Scene must change");
  if (enter) {
    const expected = method === "observation_transfer" ? "observation_ward" : method === "sick_entry" ? "lumberyard" : "city_street";
    const wardRelease = isTempleRearHall(from, state.scene.location_label) && (method === "city_admitted" || method === "recovered_entry") &&
      calendar.inspection_result === "recovered" && !!calendar.milestones.observation_inspected &&
      compareStoryDates(calendar.milestones.observation_inspected.date, calendar.clock.date) === 0;
    if ((!outside.has(from) && !wardRelease) || location !== expected || (method === "observation_transfer" && from !== "yongding_gate")) {
      throw new InvalidCalendarEvent("Invalid city entry");
    }
    if (!wardRelease && !calendar.first_entry && method === "recovered_entry" && calendar.milestones.doduo_onset) {
      const sinceOnset = compareStoryDates(calendar.clock.date, calendar.milestones.doduo_onset.date);
      if (sinceOnset < 0 || sinceOnset > 7) throw new InvalidCalendarEvent("Recovered first entry outside D0 to D+7");
    }
    if (!calendar.first_entry) calendar = { ...calendar, first_entry: { occurred_at: calendar.clock, method } };
  } else if (method === "shelter_transfer") {
    if (!isTempleRearHall(from, state.scene.location_label) || location !== "reception_shelter" || !calendar.milestones.observation_inspected) {
      throw new InvalidCalendarEvent("Transfer requires the actual ward inspection");
    }
  } else if (method === "residence_authorized" || method === "residence_disguise") {
    if (!publicStops.has(from) || location !== "prince_residence") throw new InvalidCalendarEvent("Residence admission must start outside");
    if (method === "residence_disguise") {
      calendar = { ...calendar, milestones: { ...calendar.milestones, residence_admitted_in_disguise: calendar.clock } };
    }
  } else if (method === "courtyard_authorized") {
    if (from !== "courtyard_outer_wall" || location !== "courtyard" || !calendar.milestones.pianpian_courtyard_moved) {
      throw new InvalidCalendarEvent("Courtyard meeting not established");
    }
  } else if (method === "city_departure") {
    if (outside.has(from) || location !== "outside_beijing") throw new InvalidCalendarEvent("No actual city departure");
  }
  const disguise = method === "residence_disguise" ||
    (calendar.disguised_residence_visit && residence.has(from) && residence.has(location));
  if (isTempleRearHall(from, state.scene.location_label) && !isTempleRearHall(location, label) && calendar.inspection_result) {
    calendar = { ...calendar };
    calendar.inspection_result = null;
  }
  return afterMansionMove(state, {
    ...state, calendar: { ...calendar, disguised_residence_visit: disguise, recognized_pianpian: hasRecognizedPianpian(state) },
    location, gate_queue: false, identity_known: false, visibility: "offstage",
    cg06_doorway: label === labels[location] && (location === "courtyard" || location === "prince_residence_doorway"),
    scene: { ...state.scene, ...describeStoryMoment(calendar.clock), location_label: label },
  }, event);
}

function recordMilestone(state: WorldState, calendar: CalendarState, event: Extract<CalendarEvent, {type: "calendar_milestone"}>): WorldState {
  const { milestone, basis, statement } = event;
  const previous = calendar.milestones[milestone];
  const missingFinding = milestone === "observation_inspected" && event.inspection_result ? unresolvedWardInspection(calendar) : undefined;
  const occurred = event.occurred_at ?? missingFinding ?? calendar.clock;
  // A new day's check advances the milestone. Completing a legacy check keeps its original clock.
  const duplicate = previous && (milestone !== "observation_inspected" || compareStoryDates(occurred.date, previous.date) <= 0);
  if ((duplicate && !(missingFinding && compareStoryMoments(occurred, missingFinding) === 0)) ||
      compareStoryMoments(occurred, calendar.clock) > 0 ||
      (basis && milestone !== "doduo_onset")) throw new InvalidCalendarEvent("Unexpected calendar event timing");
  const item = schedule[milestone];
  const requirements = milestone === "doduo_onset" && basis === "independent_onset" ? [] : item?.requires ?? [];
  if (requirements.some(key => calendar.milestones[key] && compareStoryMoments(occurred, calendar.milestones[key]!) < 0)) {
    throw new InvalidCalendarEvent("A confirmed preceding event occurred later");
  }
  // The default pacing still pauses around 20:00, but actual first sleep can begin at dusk.
  const earliest = milestone === "player_first_sleep" ? feb(10, 18) : milestone === "doduo_onset" ? undefined : item?.fixed;
  if (earliest && compareStoryMoments(occurred, earliest) < 0) {
    throw new InvalidCalendarEvent("The fixed scene has not begun");
  }
  if (!allowsMilestone(state, calendar, milestone)) throw new MissingLegacyMilestonePrerequisite("The event's actual case or location conditions no longer hold");
  if (planEvents.has(milestone) && planPaused(calendar)) throw new MissingLegacyMilestonePrerequisite("Original action is paused");
  if (milestone === "supplement_sent" && calendar.inquiry &&
      compareStoryMoments(occurred, calendar.inquiry.verified_at) < 0) {
    throw new InvalidCalendarEvent("A supplement cannot precede its verification");
  }
  const alternateStatement = milestone === "chunxing_statement" && calendar.inquiry?.basis.kind === "corroborated";
  if ((alternateStatement && (!statement || !witnessAccountEstablished(state, "chunxing", statement) ||
       calendar.inquiry?.basis.kind === "corroborated" && calendar.inquiry.basis.accounts.some(({ fact }) => fact === statement) ||
       /十五日.{0,14}她亲口.{0,12}知道.{0,4}染病/u.test(statement))) ||
      (statement && !alternateStatement)) {
    throw new InvalidCalendarEvent("A changed inquiry needs an actual new statement");
  }
  if (milestone === "pianpian_illness_reported" &&
      (!illnessEstablished(state, calendar) || (calendar.milestones.pianpian_cost_taken &&
       compareStoryMoments(occurred, calendar.milestones.pianpian_cost_taken) < 0))) {
    throw new InvalidCalendarEvent("No actual illness to report");
  }
  if (requirements.some(key => !calendar.milestones[key])) {
    throw new MissingLegacyMilestonePrerequisite("A confirmed preceding event is missing");
  }
  if (item?.offset) {
    const start = calendar.milestones.doduo_onset;
    if (!start || compareStoryDates(occurred.date, addStoryDays(start.date, item.offset[0])) < 0 ||
        (compareStoryDates(occurred.date, addStoryDays(start.date, item.offset[0])) === 0 &&
         item.offset[0] > 0 && occurred.minute_of_day < item.offset[1] * 60)) {
      throw new InvalidCalendarEvent("Relative date has not arrived");
    }
  }
  if (item?.transit) {
    const departure = calendar.milestones[item.transit[0]]!;
    if (compareStoryDates(occurred.date, addStoryDays(departure.date, item.transit[1])) < 0) {
      throw new InvalidCalendarEvent("Message has not completed the journey");
    }
  }
  if (milestone === "pianpian_plan_resumed" && !planPaused(calendar)) throw new InvalidCalendarEvent("Plan is not paused");
  if (milestone === "residence_admitted_in_disguise") throw new InvalidCalendarEvent("Record admission with a scene move");
  let wall = calendar.wall;
  if (milestone === "pianpian_courtyard_moved" &&
      (!wall.discovered_at || compareStoryMoments(wall.discovered_at, occurred) > 0)) {
    wall = { site: "courtyard", discovered_at: null };
  }
  if (milestone === "courtyard_crack_blocked") {
    if (wall.site !== "courtyard") throw new InvalidCalendarEvent("No courtyard crack to block");
    wall = { ...wall, site: "blocked_courtyard" };
  }
  const updated = { ...calendar, wall, milestones: { ...calendar.milestones, [milestone]: occurred } };
  if (milestone === "observation_inspected") {
    if (event.inspection_result) updated.inspection_result = event.inspection_result;
    else delete updated.inspection_result;
  }
  if (statement && calendar.inquiry) updated.inquiry = { ...calendar.inquiry, statement };
  return { ...state, calendar: updated };
}

function transferSachet(state: WorldState, calendar: CalendarState, event: Extract<CalendarEvent, {type: "sachet_transfer"}>): WorldState {
  const { from, to, intent } = event;
  const transfer = calendar.sachet;
  if (from !== transfer.held_by || from === to) throw new InvalidCalendarEvent("Sachet not held by sender");
  if (event.via === "wall_crack") {
    const { site, discovered_at } = calendar.wall;
    const nearby = site === "main_residence" ? ["prince_residence", "prince_residence_doorway", "city_street"]
      : ["courtyard", "courtyard_outer_wall"];
    if (site === "blocked_courtyard" || !discovered_at || !nearby.includes(state.location)) {
      throw new InvalidCalendarEvent("No established open crack for the sachet");
    }
  }
  const dispatch = from === "pianpian" && (to === "chunxing" || to === "laolintou") &&
    ["hold", "deliver_if_lost", "deliver_to_player"].includes(intent) && !calendar.milestones.laolintou_departed;
  const delivery = to === "player" && intent === "deliver_to_player" &&
    (from === "pianpian" || (from === "laolintou" &&
      (transfer.intent === "deliver_to_player" || (transfer.intent === "deliver_if_lost" && state.ending?.health === "dead"))));
  const intermediary = from === "chunxing" && to === "laolintou" && intent === transfer.intent &&
    !calendar.milestones.laolintou_departed;
  const returned = to === "pianpian" && (from === "laolintou" || from === "chunxing") && intent === "return_to_pianpian";
  if (!dispatch && !delivery && !intermediary && !returned) throw new InvalidCalendarEvent("Sachet instruction does not authorize this handoff");
  return { ...state, calendar: { ...calendar, sachet: { held_by: to, intent, last_handoff: calendar.clock } } };
}

export function reduceCalendarEvent(state: WorldState, event: CalendarEvent): WorldState {
  if (event.type === "story_time_advanced") return advanceStoryClock(state, event.minutes);
  const calendar = calendarFor(state);
  if (event.type === "calendar_milestone") return recordMilestone(state, calendar, event);
  if (event.type === "inquiry_verified") return verifyInquiry(state, calendar, event);
  if (event.type === "scene_moved") return move(state, calendar, event);
  if (event.type === "sachet_transfer") return transferSachet(state, calendar, event);
  if (event.type === "wall_discovered") {
    // Pre-24.1 events had no place field. Their narrower label classification is part of encrypted archive replay.
    const atMainResidence = ["prince_residence", "prince_residence_doorway", "city_street"].includes(state.location) ||
      (state.location === "courtyard_outer_wall" && (event.place ? event.place === "west_wall_south" :
        /主府|主院/u.test(state.scene.location_label) && !state.scene.location_label.includes("偏院")));
    const searched = atMainResidence
      ? "main_residence" : state.location === "courtyard_outer_wall" ? "courtyard" : null;
    if (searched !== calendar.wall.site || calendar.wall.discovered_at) throw new InvalidCalendarEvent("Crack not here or already discovered");
    if (event.place && event.place !== (searched === "main_residence" ? "west_wall_south" : "separate_courtyard_wall")) {
      throw new InvalidCalendarEvent("First sight was at the other wall");
    }
    return { ...state, calendar: { ...calendar, wall: { ...calendar.wall, discovered_at: calendar.clock,
      ...(event.place ? { discovered_place: event.place } : {}) } } };
  }
  const known = hasRecognizedPianpian(state);
  if (event.mode === "behind_wall" && !known) {
    throw new InvalidCalendarEvent("This voice has not been established");
  }
  // Recorded contacts from older saves omitted identified and already represented recognition.
  const identified = (event.mode === "face_to_face" && event.identified !== false) || event.mode === "behind_wall";
  return { ...state, calendar: { ...calendar, recognized_pianpian: known || identified }, visibility: event.mode, identity_known: identified };
}

export function defaultSceneWeather(state: WorldState): "snowing" | "snow_on_ground" | null {
  const { date, minute_of_day } = getStoryMoment(state);
  if (date.month !== 2 || date.day < 13 || date.day > 15) return null;
  if (date.day < 15 || minute_of_day < 360) return "snowing";
  return "snow_on_ground";
}

export function calendarNarrativeContext(state: WorldState) {
  const calendar = calendarFor(state);
  return {
    clock: calendar.clock, established: calendar.milestones, default_candidates: calendarDue(state),
    ...(calendar.inspection_result ? { inspection_result: calendar.inspection_result } : {}),
    next_default_candidate: nextCalendarDeadline(state), first_entry: calendar.first_entry,
    ...(calendar.milestones.doduo_onset ? {} : { doduo_onset_window: { earliest: firstDoduoOnset.date, latest: defaultDoduoOnset.date } }),
    wall: calendar.wall, sachet: calendar.sachet, disguised_residence_visit: calendar.disguised_residence_visit,
    mansion: state.mansion ?? {}, beast_vision: insideMainMansion(state),
    inquiry: calendar.inquiry ?? null, milestone_ids: CalendarMilestoneSchema.options, encounter_opportunity: mayMeetPianpian(state), default_weather: defaultSceneWeather(state), scene_locations: labels,
  };
}
