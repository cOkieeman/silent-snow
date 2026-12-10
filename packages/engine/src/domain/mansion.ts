import type { CalendarEvent, MansionEvent, MansionState, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { getStoryMoment } from "./story-clock.js";

export class InvalidMansionEvent extends Error {}
export function unquotedNarration(text: string) {
  let depth = 0;
  let visible = "";
  for (const character of text) {
    if ("「『“".includes(character)) { if (depth++ === 0) visible += "；"; }
    else if ("」』”".includes(character)) depth = Math.max(0, depth - 1);
    else if (!depth) visible += character;
  }
  return visible;
}
function requireFact(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvalidMansionEvent(message);
}

export function labelledDoorwaySide(label: string) {
  if (/(?:(?:府|大|南)门|门槛)(?:的)?(?:外|以外)|府外/u.test(label)) return "outside";
  if (/(?:(?:府|大|南)门|门槛)(?:的)?(?:内|里|以内)|府内|院内|内院|前院|西偏厅|书房|后寝|梳妆/u.test(label)) return "inside";
}

/** The observer's side of the threshold decides how people look, even when looking across it. */
export function insideMainMansion(state: WorldState): boolean {
  if (state.location === "prince_residence_doorway") {
    if (state.mansion?.doorway_side) return state.mansion.doorway_side === "inside";
    // Older records kept the actual room/threshold in the label rather than a separate side.
    return labelledDoorwaySide(state.scene.location_label) === "inside";
  }
  return state.location === "prince_residence" || state.location === "prince_residence_grooming";
}

export function observedAppearance(state: WorldState, person: "pianpian" | "laolintou" | "known_han" | "haicheng" | "household") {
  if (!insideMainMansion(state) || person === "pianpian" || person === "laolintou" || person === "known_han") return "human";
  return person === "haicheng" ? "black_bear" : "beast";
}

export function afterMansionMove(from: WorldState, next: WorldState, move: Extract<CalendarEvent, {type:"scene_moved"}>): WorldState {
  if (!from.mansion && move.mansion_side === undefined && move.location !== "prince_residence_doorway") return next;
  if (move.mansion_side !== undefined) requireFact(move.location === "prince_residence_doorway", "Threshold side requires a mansion doorway");
  const mansion = { ...from.mansion };
  if (move.location === "prince_residence_doorway") mansion.doorway_side = move.mansion_side ??
    labelledDoorwaySide(move.location_label ?? "") ?? (insideMainMansion(from) ? "inside" : "outside");
  else delete mansion.doorway_side;
  const arrived = { ...next, mansion };
  if (!insideMainMansion(arrived) || !insideMainMansion(from)) {
    delete mansion.current_visit;
    delete mansion.current_talk_start;
  }
  return arrived;
}

export function ordinaryDayVisitWindow(state: WorldState) {
  const { date, minute_of_day } = getStoryMoment(state);
  return date.month === 2 && date.day >= 11 && date.day <= 14 &&
    minute_of_day >= (date.day === 11 ? 12 : 6) * 60 && minute_of_day < 18 * 60 &&
    !state.calendar?.milestones.pianpian_courtyard_moved;
}

/** Current (including undelivered) messages are tied to the actual gate report on this branch. */
export function messageReportIndex(mansion: MansionState, event: Extract<MansionEvent, {type:"mansion_message"}>) {
  const reports = mansion.gate_reports ?? [];
  if (event.outcome === "entrusted") return reports.map(report => report.participant).lastIndexOf("zhiyou");
  const latest = new Map(mansion.messages?.map(item => [item.report_index, item]));
  const matches = [...latest.values()].filter(item => item.word === event.word && (item.outcome === "entrusted" ||
    (item.outcome === "intermediary" && event.outcome === "delivered")));
  requireFact(matches.length === 1, "Delivery must identify one pending dispatch");
  return matches[0]!.report_index;
}

function recordMessage(mansion: MansionState, event: Extract<MansionEvent, {type:"mansion_message"}>, at: ReturnType<typeof getStoryMoment>) {
  const reports = mansion.gate_reports ?? [];
  const index = messageReportIndex(mansion, event);
  const report = reports[index];
  requireFact(report?.address, "Chunxing needs a return address given by the player");
  const messages = mansion.messages ?? [];
  const prior = messages.filter(item => item.report_index === index).at(-1);
  const allowed = event.outcome === "entrusted" ? !prior :
    prior?.outcome === "entrusted" || (event.outcome === "delivered" && prior?.outcome === "intermediary");
  requireFact(allowed, "Delivery must follow the actual entrustment or accepted relay");
  return [...messages, { outcome: event.outcome, word: event.word, at, report_index: index }];
}

export function reduceMansionEvent(state: WorldState, event: MansionEvent): WorldState {
  const mansion = state.mansion ?? {};
  const at = getStoryMoment(state);
  switch (event.type) {
    case "mansion_front_entered":
      requireFact(insideMainMansion(state), "Front courtyard has not been entered");
      return { ...state, mansion: { ...mansion, front_courtyard_seen: true } };
    case "wall_opened": {
      const wall = state.calendar?.wall;
      requireFact(state.calendar && wall?.discovered_at && wall.site !== "blocked_courtyard" && !wall.opened_at,
        "Only the discovered, unblocked wall can be opened");
      // The approval records location evidence in wall_discovered and checks the physical action again.
      const main = ["prince_residence", "prince_residence_doorway", "city_street"].includes(state.location) ||
        (state.location === "courtyard_outer_wall" && /主府|王府|主院/u.test(state.scene.location_label));
      const near = wall.site === "main_residence" ? main : !main && ["courtyard", "courtyard_outer_wall"].includes(state.location);
      requireFact(near, "Player is not at this wall");
      return { ...state, calendar: { ...state.calendar, wall: { ...wall, opened_at: at } } };
    }
    case "mansion_day_visit": {
      const visits = mansion.day_visits ?? [];
      requireFact(insideMainMansion(state) && ordinaryDayVisitWindow(state) && !mansion.current_visit &&
        visits.length < 2 && !visits.some(visit => visit.scene === event.scene), "Ordinary daytime visit is absent or repeats a scene");
      return { ...state, mansion: { ...mansion, day_visits: [...visits, { scene: event.scene, at }], current_visit: event.scene } };
    }
    case "mansion_private_talk": {
      requireFact(insideMainMansion(state) && state.visibility !== "offstage", "Private conversation requires actual contact in the mansion");
      const history = mansion.private_talk ?? [];
      const start = mansion.current_talk_start ?? history.length;
      if (event.beat === "guard_approaches") {
        const current = history.slice(start);
        requireFact(current.some(beat => beat.beat === "reflection_completed") || current.filter(beat => beat.beat === "exchange").length >= 2,
          "Give the private conversation time before the warning");
        const milestones = state.calendar?.milestones;
        requireFact(!(at.date.month === 2 && at.date.day === 15 && milestones?.pianpian_danced && !mansion.guards_returned_at),
          "No guard has returned to the empty mansion");
      }
      return { ...state, mansion: { ...mansion, current_talk_start: start,
        private_talk: [...history, { beat: event.beat, summary: event.summary, at }] } };
    }
    case "mansion_guards_returned":
      requireFact(at.date.month === 2 && at.date.day === 15 && !!state.calendar?.milestones.pianpian_danced && !mansion.guards_returned_at,
        "Guard return needs the actual fifteenth-night banquet");
      return { ...state, mansion: { ...mansion, guards_returned_at: at } };
    case "mansion_gate_report":
      requireFact(state.location === "prince_residence_doorway" || (state.location === "city_street" &&
        /府|门房/u.test(state.scene.location_label)), "Gate report requires the actual gate");
      return { ...state, mansion: { ...mansion, gate_reports: [...(mansion.gate_reports ?? []), { participant: event.participant,
        word: event.word, ...(event.address ? { address: event.address } : {}), at }] } };
    case "mansion_message":
      return { ...state, mansion: { ...mansion, messages: recordMessage(mansion, event, at) } };
    case "mansion_chase_started":
      requireFact(insideMainMansion(state) && mansion.chase?.status !== "active", "Pursuit starts only at an actual mansion incident");
      return { ...state, mansion: { ...mansion, chase: { kind: event.kind, rounds: 0, status: "active" } } };
    case "mansion_chase_step": {
      const chase = mansion.chase;
      requireFact(chase?.status === "active" && (event.via !== "plan" || event.success), "No unresolved pursuit obstacle or feasible plan");
      const rounds = chase.rounds + 1;
      const status = chase.kind === "private_meeting"
        ? (event.success ? "escaped" : rounds === 3 ? "caught" : "active")
        : (!event.success ? "caught" : rounds === 3 ? "escaped" : "active");
      return { ...state, mansion: { ...mansion, chase: { kind: chase.kind, rounds, status } } };
    }
  }
}

/** A room label or the player's own physical position. Instructions to wait there and views from afar are not arrivals. */
export function atFrontCourtyard(state: WorldState, narration: string) {
  if (!insideMainMansion(state) || state.location === "prince_residence_grooming") return false;
  const label = state.scene.location_label;
  const exterior = /^[的之]?(?:外|(?:大?门|入口)(?:口)?(?:以?外|前|对面)|对面)/u;
  const clauses = unquotedNarration(narration).split(/[。！？；，\n]/u)
    .filter(line => !/遥望|远望|望向|想起|听说|据说|打算|准备|正要|正想|还未|尚未|未曾|并未|没有|没能|仿佛|如果|要是|让你|请你|待会|从前|当年/u.test(line));
  const destination = /(?:^\s*|你(?:已经|已|才|也|正|如今)?)(?:从前院(?:门外|对面|入口前))?(?:站在|走到|来到|走进|跨入|踏入|进了|跨进|踏进|抵达|身在|身处|立在|到了)(?:了)?(?:王府的?|府里的?)?前院/u;
  const footing = /(?:你(?:的)?|^\s*)(?:双脚|脚跟|脚尖|脚底|脚掌|鞋底|靴底|脚|靴子)(?:已经|正|已|稳稳地?)?(?:落|踏|踩|站)(?:了)?在?前院|你(?:的)?脚下(?:已是|正是|就是)前院/u;
  let outsideDestination = false;
  for (const line of clauses) {
    if (/前院的(?:青砖|石板|砖地)(?:就)?在你脚下/u.test(line)) return true;
    const arrival = destination.exec(line) ?? footing.exec(line);
    if (!arrival) continue;
    if (!exterior.test(line.slice(arrival.index + arrival[0].length))) return true;
    outsideDestination = true;
  }
  const front = label.indexOf("前院");
  return !outsideDestination && front !== -1 && !/望前院/u.test(label) && !exterior.test(label.slice(front + 2));
}
export function frontCourtyardArrival(from: WorldState, to: WorldState, event: WorldEvent, narration: string) {
  return event.type === "scene_moved" && !to.mansion?.front_courtyard_seen && insideMainMansion(to) &&
    event.location !== "prince_residence_grooming" &&
    (atFrontCourtyard(to, narration) ||
      (event.location === "prince_residence" && !insideMainMansion(from) && !event.location_label &&
       (event.method === "residence_authorized" || event.method === "residence_disguise") &&
       unquotedNarration(narration).split(/[，。！？；\n]/u).some(line =>
         !/正要|将要|尚未|还未|没有|远望|想起|打算|若|待你/u.test(line) &&
         /(?:^\s*|你)(?:已经|已|这才|随着[^，。]{1,6})?(?:迈过|跨过|穿过|跨进|踏入|走进)(?:王府|主府)?(?:正门|南门|府门)/u.test(line))));
}
