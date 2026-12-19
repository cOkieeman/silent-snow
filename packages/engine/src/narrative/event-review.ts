import type { HostChange, StoryContext, StoryMoment } from "@xueluo/contracts/internal";
import { fastForwardBudget, maxPlayerActionMinutes } from "../domain/fast-forward.js";
import { addStoryMinutes, compareStoryMoments, describeTraditionalMoment, getStoryMoment,
  storyMinuteForLabel, storyMoment } from "../domain/story-clock.js";
import { adoptedMoments } from "./memory-order.js";
import { reviewPrefix } from "./recent-history.js";

type Dispatch = NonNullable<HostChange["dispatches"]>[number];
type Progress =
  | { kind: Dispatch["kind"]; stage: Dispatch["stage"] | "agreed" }
  | { kind: "appointment"; stage: NonNullable<HostChange["appointments"]>[number]["stage"]; at: StoryMoment }
  | { kind: "dance"; stage: "onstage" | "watching" | "interrupted" | "declined" | "presented" | "experienced" | "told" };

// Optional annotations on adopted turns, never parsed from dialogue or proposals.
// Keep the same matter_id for revisions. Each flashback has its own id, separate
// from the performance. An appointment's at is the agreed time, not the turn time.
export type EventEvidence = Progress & { candidate_id: string; matter_id: string };
export type EventEntry = Progress & { candidate_id?: string; matter_id: string; since?: StoryMoment; latest?: StoryMoment };
export interface EventCheck {
  kind: "gate" | "theatre" | "relay" | "delivery" | "sunset" | "appointment" | "dance" | "visibility"
    | "calendar" | "illness" | "dream" | "farewell" | "ward";
  source: string;
  window: string;
  choice: boolean;
  scope?: "player" | "zhiyou";
  stage?: Progress["stage"];
  matter_id?: string;
  candidate_id?: string;
}
export type TimedCheck = { at: StoryMoment; check: EventCheck };
interface JournalSchedule {
  entries: readonly EventEntry[];
  checks: readonly TimedCheck[];
}

const compare = compareStoryMoments;
const feb = (day: number, label: string): StoryMoment =>
  ({ ...storyMoment(2, day), minute_of_day: storyMinuteForLabel(label)! });
const gate = "常驻/4_春杏捎话.md#gate-visits";
const theatre = "常驻/4_春杏捎话.md#theatre-14";
const dance = "详本/15.md#dance-15";
const closed = new Set<Progress["stage"]>(["missed", "delivered", "cancelled", "met"]);

export function currentEntries(ctx: StoryContext, now: StoryMoment, evidence: readonly EventEvidence[],
  journal: readonly EventEntry[] = []) {
  const current = new Map<string, EventEntry>();
  const { gate_reports, messages } = ctx.state.mansion ?? {};
  gate_reports?.forEach((report, index) => {
    if (report.participant !== "zhiyou" || compare(report.at, now) > 0) return;
    const matter_id = "gate:" + index;
    current.set("gate/" + matter_id, { kind: "gate", matter_id, since: report.at,
      stage: report.address ? "reported" : "name_only" });
  });
  for (const message of messages ?? []) {
    const entry = current.get("gate/gate:" + message.report_index);
    if (entry?.kind !== "gate" || entry.stage === "name_only" || closed.has(entry.stage) ||
      compare(message.at, entry.latest ?? entry.since!) < 0 || compare(message.at, now) > 0) continue;
    entry.stage = message.outcome;
    entry.latest = message.at;
  }
  const apply = (entry: EventEntry) => {
    const key = entry.kind + "/" + entry.matter_id;
    const prior = current.get(key);
    const previous = prior?.latest ?? prior?.since;
    // Old typed reports and adopted journal updates can coexist after migration.
    // An undated hint cannot replace a known outcome, even after a scene change.
    if (prior && (closed.has(prior.stage) || (previous && (!entry.latest || compare(entry.latest, previous) < 0)) ||
      (prior.stage === "intermediary" && !closed.has(entry.stage)))) return;
    current.set(key, { ...entry, since: prior?.since ?? entry.since });
  };
  for (const entry of journal) apply(entry);
  const byTurn = new Map<string, EventEvidence[]>();
  for (const item of evidence) {
    const list = byTurn.get(item.candidate_id) ?? [];
    list.push(item);
    byTurn.set(item.candidate_id, list);
  }
  for (const turn of evidence.length ? adoptedMoments({ ...ctx, history: reviewPrefix(ctx) }) : []) {
    for (const item of byTurn.get(turn.candidate_id) ?? []) {
      apply({ ...item, since: turn.clock, latest: turn.clock });
    }
  }
  // The adopted structured projection is authoritative for its own ids.
  // A vague reschedule must suppress an older precise time as well.
  for (const row of ctx.state.host?.appointments ?? []) {
    if (compare(row.updated_clock, now) > 0) continue;
    const key = "appointment/" + row.id;
    if (!row.at) current.delete(key);
    else current.set(key, { kind: "appointment", matter_id: row.id, stage: row.stage, at: row.at, latest: row.updated_clock });
  }
  for (const row of ctx.state.host?.dispatches ?? []) {
    if (compare(row.updated_clock, now) > 0) continue;
    const key = row.kind + "/" + row.id;
    const since = row.kind === "gate" ? row.address_clock ?? current.get(key)?.since : row.since_clock;
    current.set(key, { kind: row.kind, matter_id: row.id, stage: row.stage, since, latest: row.updated_clock });
  }
  return current;
}

export function eventWindow(ctx: StoryContext, elapsedMinutes?: number) {
  const { command, state } = ctx;
  if (ctx.fact_edit || state.intro_pending || state.ending?.phase === "finished" ||
    !["player_action", "continue_narration", "fast_forward"].includes(command.command_type)) return;
  const now = getStoryMoment(state);
  const budget = command.command_type === "fast_forward" ? fastForwardBudget(state, command.payload.minutes)
    : maxPlayerActionMinutes;
  const elapsed = elapsedMinutes ?? (command.command_type === "fast_forward" ? budget : 0);
  const minutes = Number.isSafeInteger(elapsed) && elapsed >= 0 ? Math.min(elapsed, budget) : 0;
  const end = addStoryMinutes(now, Math.min(minutes, compare(storyMoment(12, 30), now) + 1439));
  return { now, end };
}

// Recompute after each adopted decision. A choice marks a possible stop,
// not permission to execute that step or any later checkpoint.
export function reviewEvents(ctx: StoryContext, evidence: readonly EventEvidence[] = [],
  elapsedMinutes?: number, schedule?: JournalSchedule): EventCheck[] {
  const window = eventWindow(ctx, elapsedMinutes);
  if (!window) return [];
  const { now, end } = window;
  const { state } = ctx;
  const due = (at: StoryMoment) => compare(at, end) <= 0;
  const checks = schedule?.checks.filter(row => due(row.at)) ?? [];
  const add = (at: StoryMoment, kind: EventCheck["kind"], source: string, window: string,
    choice: boolean, entry?: EventEntry, scope?: EventCheck["scope"]) => {
    if (due(at)) checks.push({ at, check: { kind, source, window, choice, ...(scope && { scope }),
      ...(entry && { matter_id: entry.matter_id, stage: entry.stage }),
      ...(entry?.candidate_id && { candidate_id: entry.candidate_id }) } });
  };
  const recorded = (at?: StoryMoment) => at && compare(at, now) <= 0 ? at : undefined;
  const milestones = state.calendar?.milestones;
  const paused = recorded(milestones?.pianpian_plan_paused);
  const resumed = recorded(milestones?.pianpian_plan_resumed);
  const sunset = feb(13, "日落");
  if (compare(now, sunset) <= 0 && !recorded(milestones?.pianpian_cost_taken) &&
    (!paused || (resumed && compare(resumed, paused) >= 0))) {
    add(sunset, "sunset", "详本/13.md L7", "十三日日落，核对干预和实际行动", false);
  }
  const current = currentEntries(ctx, now, evidence, schedule?.entries);
  const entries = [...current.values()];
  const flags = state.host?.story_flags;
  if (!flags?.includes("theatre_done") &&
      compare(now, feb(14, "日斜")) <= 0 && !entries.some(e => e.kind === "theatre")) {
    add(feb(14, "清晨"), "theatre", "详本/14.md#theatre-show", "十四日白天至日斜，核对是否赴戏、相遇及散戏安排", true);
  }
  const danced = recorded(milestones?.pianpian_danced);
  const canDance = !flags?.includes("dance_done") && !flags?.includes("joint_deaths") &&
    !state.banquet_wine?.joint_deaths &&
    (!danced || compare(danced, feb(15, "傍晚")) < 0);
  // A fact known before the performance says nothing about attendance.
  const hasPerformance = entries.some(e => e.kind === "dance" && e.stage !== "experienced" && e.stage !== "told");
  if (canDance && compare(now, storyMoment(2, 16)) < 0 && !hasPerformance) {
    add(feb(15, "傍晚"), "dance", "详本/15.md L8", "十五日傍晚至夜，核对所在处和能否观舞，登台后停", true);
  }
  for (const e of entries) {
    if (e.kind === "appointment") {
      const minute = e.at.minute_of_day;
      const exact = minute % 15 ? "（" + Math.floor(minute / 60) + ":" + String(minute % 60).padStart(2, "0") + "）" : "";
      if (e.stage === "agreed") add(e.at, "appointment", "常驻/4_春杏捎话.md L57–71",
        describeTraditionalMoment(e.at) + exact + "，核对赴约情况", true, e);
      continue;
    }
    if (e.kind === "dance") {
      if (e.stage === "presented" || e.stage === "told" || e.stage === "experienced") {
        add(now, "visibility", "常驻/1_主持与判定.md L81 / 详本/15.md#dance-15", "仅核对此段往事的见闻", false,
          e, e.stage === "presented" ? "player" : "zhiyou");
      } else if (canDance && e.stage !== "declined") {
        add(now, "dance", dance, e.stage === "onstage" ? "笛响前停，等玩家" :
          e.stage === "interrupted" ? "从中断处核对去向" : "若仍留看且无变故，曲终停", true, e);
      }
      continue;
    }
    const source = e.kind === "gate" ? gate : theatre;
    if (e.stage === "intermediary") add(now, "relay", source, "代收后核对能否转告及本人是否听见", false, e);
    if (e.stage === "name_only") add(now, "gate", gate, "仅传姓名，另有下落才能派人", false, e);
    if (e.stage === "reported") add(now, "gate", gate, "留址后核对是否禀到、是否实际派人", false, e);
    const afterTheatreNight = e.kind === "theatre" && compare(now, storyMoment(2, 15)) >= 0;
    if (e.stage === "thinking") add(now, "theatre", theatre,
      afterTheatreNight ? "十四夜已过，只核对当时是否另托邀约" : "散戏回府独处后，核对是否仍想问、是否另托邀约", false, e);
    if (e.stage === "agreed" && !current.has("appointment/" + e.matter_id)) {
      add(now, "appointment", theatre, "散戏已有约，核对原约及变更", true, e);
    }
    if (e.stage !== "entrusted") continue;
    const afternoon = gateAfternoon(e);
    if (afterTheatreNight || (afternoon && compare(now, storyMoment(2, afternoon + 1)) >= 0)) {
      add(now, "delivery", source, "已跨日，只核对原差事结果，不重新派人或判定失约", false, e);
      continue;
    }
    const at = afternoon ? feb(afternoon, "正午") : now;
    const when = afternoon ? "留址当日下午" : e.kind === "gate" ? "回府及传话所需时辰" : "散戏回府后至当夜";
    add(at, "delivery", source, when + "，核对原报去处、是否碰面、扑空或代收，遇本人等答", true, e);
  }
  return checks.sort((a, b) => compare(a.at, b.at)).map(item => item.check);
}

export function gateAfternoon(entry: EventEntry) {
  if (entry.kind !== "gate" || !entry.since) return;
  const { date, minute_of_day } = entry.since;
  if (date.month === 2 && [11, 12].includes(date.day) &&
    minute_of_day >= storyMinuteForLabel("清晨")! && minute_of_day < storyMinuteForLabel("傍晚")!) return date.day;
}
