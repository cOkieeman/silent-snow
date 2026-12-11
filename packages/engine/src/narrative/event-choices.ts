import type { CalendarMilestone, StoryLocation, WorldEvent } from "@xueluo/contracts/internal";
import type { buildTurnPreset } from "./turn-preset.js";

type MoveEvent = Extract<WorldEvent, { type: "scene_moved" }>;
type ContactEvent = Extract<WorldEvent, { type: "scene_contact" }>;
type CalendarMilestoneEvent = Extract<WorldEvent, { type: "calendar_milestone" }>;
type ChoiceEvent = MoveEvent | ContactEvent | CalendarMilestoneEvent;

export interface EventChoice {
  choice: number;
  meaning: string;
  event: ChoiceEvent;
}

const moveMeaning: Record<MoveEvent["method"], string> = {
  city_admitted: "已经获准入城并到达",
  observation_transfer: "已经接受转送，抵达并与看院人交接，地点是",
  sick_entry: "已经带病入城并到达",
  recovered_entry: "已经病愈获准入城并到达",
  travel: "已经实际抵达",
  shelter_transfer: "按安排实际转送并抵达",
  residence_authorized: "得到允许后实际进入",
  residence_disguise: "以乔装身份实际进入",
  courtyard_authorized: "获准并实际进入",
  city_departure: "实际离京并到达",
};

const contactMeaning: Record<ContactEvent["mode"], string> = {
  face_to_face: "已经和翩翩当面相见",
  behind_wall: "实际隔墙或隔门听见，已确认是翩翩的声音",
  unknown_voice: "实际听见隔墙或隔门的声音，未辨认身份",
  offstage: "当前可见或可闻的接触已经结束",
};

const calendarMeaning: Partial<Record<CalendarMilestone, string>> = {
  huode_rite: "火德观道人已经入府开坛",
  laolintou_met_pianpian: "这场法事将散时，老林头实际向翩翩见了礼",
  player_first_sleep: "知宥确已首次睡着并经历扬州旧梦，准备睡或单纯等候不算",
  return_order_received: "回令实际送达并被接收",
  inquiry_order_received: "调查令实际送达并被接收",
  courtyard_notified: "偏院实际收到新的交代",
  courtyard_handover: "偏院看管与照护等事项已完成交接",
  courtyard_rules_enforced: "偏院当值者已开始实际执行新门规",
  chunxing_questioned: "春杏已实际受到提讯",
  chunxing_statement: "春杏的供述实际形成",
  statement_received: "供述已实际送达受命人",
  pianpian_questioned: "受命人已实际问过翩翩",
  courtyard_guard_tightened: "偏院看管已经实际加严",
  courtyard_crack_blocked: "偏院旧墙缝已经实际堵住",
};

export class EventChoiceError extends Error {}

export function buildEventChoices(
  preset: ReturnType<typeof buildTurnPreset>,
  locationLabels: Readonly<Partial<Record<StoryLocation, string>>>,
): EventChoice[] {
  const choices: EventChoice[] = [];
  const offered = new Set<string>();
  function offer(event: ChoiceEvent, meaning: string) {
    const key = JSON.stringify(event);
    if (offered.has(key)) return;
    offered.add(key);
    choices.push({ choice: choices.length + 1, meaning, event });
  }

  if ("calendar_focus" in preset && preset.calendar_focus) {
    for (const event of [preset.calendar_focus.event, ...(preset.calendar_focus.following ?? [])]) {
      const meaning = calendarMeaning[event.milestone];
      if (meaning) offer(event, meaning);
    }
  }
  for (const event of preset.scene_moves) {
    const locationLabel = locationLabels[event.location];
    if (locationLabel) offer(event, moveMeaning[event.method] + locationLabel);
  }
  for (const event of preset.scene_contacts) offer(event, contactMeaning[event.mode]);
  if ("calendar_events" in preset) for (const event of preset.calendar_events ?? []) {
    const meaning = event.milestone === "observation_inspected" && event.inspection_result
      ? { fever_only: "当晨看院人在后殿查见知宥无疹仍热，继续留观", rash: "当晨看院人在后殿亲见知宥身上还有红疹",
          recovered: "当晨看院人在后殿查见知宥既无疹也已退热，准予进城" }[event.inspection_result]
      : calendarMeaning[event.milestone];
    if (meaning) offer(event, meaning);
  }
  return choices;
}

export function resolveEventChoices(fields: Record<string, unknown>, choices: readonly EventChoice[]): void {
  if (!Array.isArray(fields.events)) return;
  fields.events = fields.events.map((event: unknown) => {
    if (!event || typeof event !== "object" || Array.isArray(event) || !Object.hasOwn(event, "choice")) return event;
    const { choice } = event as { choice: unknown };
    if (Object.keys(event).length !== 1 || typeof choice !== "number" || !Number.isInteger(choice)) {
      throw new EventChoiceError("proposal event choice must be a single integer field");
    }
    const candidate = choices[choice - 1];
    if (candidate?.choice !== choice) throw new EventChoiceError("proposal event choice is not offered for this draft");
    return structuredClone(candidate.event);
  });
}
