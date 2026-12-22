import type { HostChange, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { advanceStoryClock, calendarFor, currentScene, hasRecognizedPianpian, locationLabel } from "./calendar.js";
import { endingFor } from "./ending.js";
import { compareStoryMoments } from "./story-clock.js";
import { storyStageFor } from "./story-stage.js";

type Host = NonNullable<WorldState["host"]>;
type Dispatch = NonNullable<Host["dispatches"]>[number];
type Appointment = NonNullable<Host["appointments"]>[number];

// Reflections are protected by exact substring matching in all public fields.
// A date prefix cannot turn a short line of dialogue into a private analysis.
export function isReflectionNote(note: string): boolean {
  const body = note.trim().replace(/^【[^】]*】\s*/u, "");
  return note.length <= 240 && body.length >= 10 && /她|翩翩|林姑娘|林悔儿/u.test(body) &&
    !/[“”「」『』‘’"你您]|(?<!自)我|【(?:待办|已结)·|好感(?:度|分)|[<>\u0000]/u.test(note);
}

export function dispatchClosed(stage: Dispatch["stage"]) {
  return stage === "delivered" || stage === "missed" || stage === "cancelled";
}

// The last write wins ties in story time. Discard resolved records before
// sacrificing an active one, preserving chronological order in the snapshot.
function bounded<T extends Dispatch | Appointment>(entries: Map<string, T>, closed: (entry: T) => boolean) {
  const rows = [...entries.values()];
  if (rows.length <= 32) return rows;
  rows.sort((a, b) => compareStoryMoments(a.updated_clock, b.updated_clock));
  let excess = rows.length - 32;
  return rows.filter(row => {
    if (!excess || !closed(row)) return true;
    excess--;
    return false;
  }).slice(-32);
}

function recordMatters(host: Host, change: HostChange, clock: Dispatch["updated_clock"]) {
  if (change.story_flags?.length) host.story_flags = append(host.story_flags ?? [], change.story_flags).slice(-16);
  if (change.dispatches?.length) {
    const rows = new Map((host.dispatches ?? []).map(d => [d.id, d]));
    for (const entry of change.dispatches) {
      const prior = rows.get(entry.id);
      if (prior && (dispatchClosed(prior.stage) || prior.kind !== entry.kind)) continue;
      rows.delete(entry.id);
      rows.set(entry.id, {
        ...prior, ...entry, since_clock: prior?.since_clock ?? clock, updated_clock: clock,
        ...(entry.stage === "reported" && !prior?.address_clock ? { address_clock: clock } : {}),
      });
    }
    host.dispatches = bounded(rows, row => dispatchClosed(row.stage));
  }
  if (change.key_items) host.key_items = { ...host.key_items, ...change.key_items };
  if (change.exchanges?.length) {
    const rows = new Map(host.exchanges?.map(e => [e.id, e]));
    for (const entry of change.exchanges) {
      const prior = rows.get(entry.id);
      rows.delete(entry.id);
      rows.set(entry.id, { ...prior, ...entry, at: prior?.at ?? clock, updated_clock: clock });
    }
    // Never evict an undelivered note to make room for a later gift.
    for (const [id, entry] of rows) {
      if (rows.size <= 64) break;
      if (entry.stage === "received" || entry.stage === "declined") rows.delete(id);
    }
    host.exchanges = [...rows.values()];
  }
  if (change.appointments?.length) {
    const rows = new Map((host.appointments ?? []).map(a => [a.id, a]));
    for (const entry of change.appointments) {
      // A new, approximate arrangement intentionally drops the old exact time.
      rows.delete(entry.id);
      rows.set(entry.id, { ...entry, updated_clock: clock });
    }
    host.appointments = bounded(rows, row => row.stage !== "agreed" && row.stage !== "proposed");
  }
  const recap = change.episode_recap;
  if (recap) {
    const cards = host.episode_recaps ?? [];
    if (!cards.some(card => card.from_turn === recap.from_turn && card.to_turn === recap.to_turn)) {
      host.episode_recaps = cards.length < 32 ? [...cards, recap] : [...cards.slice(0, 2), ...cards.slice(-29), recap];
    }
  }
}

function append<T>(existing: readonly T[], additions: readonly T[] = []): T[] {
  return [...new Set([...existing, ...additions])].slice(-1000);
}

/** Resolve omitted contact fields identically during normalization and replay. */
export function hostContact(state: WorldState, change: HostChange) {
  const moved = (change.location !== undefined && change.location !== state.location) ||
    (change.location_label !== undefined && change.location_label !== currentScene(state).location_label);
  const visibility = change.visibility ?? (moved ? "offstage" : state.visibility);
  const identified = (visibility === "behind_wall" || visibility === "face_to_face") &&
    (change.identified ?? (change.visibility === undefined ? state.identity_known : hasRecognizedPianpian(state)));
  return { moved, visibility, identified };
}

/** Replay the recorded change verbatim. No prose, manuscript or proposed route is consulted. */
export function recordHostChange(state: WorldState, change: HostChange, sachetReceived = false): WorldState {
  // Adopt an old display alias only once. New location labels are the host's own.
  const base = state.host ? state : { ...state, scene: currentScene(state) };
  const next = change.minutes ? advanceStoryClock(base, change.minutes) : { ...base };
  const host = next.host ?? { notes: [], maps: [] };
  next.host = {
    ...host,
    ...(change.closed_day !== undefined ? {
      closed_day: Math.min(15, storyStageFor(next) - 1, Math.max(host.closed_day ?? 9, change.closed_day)),
    } : {}),
    // Preserve ordering, including a return to a previously held position.
    notes: change.notes ? [...host.notes, ...change.notes].slice(-1000) : host.notes,
    maps: append(host.maps, change.maps),
    ...(change.onset_day !== undefined ? { onset_day: change.onset_day } : {}),
    ...(change.gate_wine ? { gate_wine: change.gate_wine } : {}),
    ...(change.ice_rescue ? { ice_rescue: true } : {}),
    ...(change.request_fate ? { fate_requested: true } : {}),
  };
  // This selection applies to the next story prompt only. OOC never writes an event.
  if (change.supplement_stage) next.host.supplement_stage = change.supplement_stage;
  else delete next.host.supplement_stage;
  const calendar = calendarFor(next);
  recordMatters(next.host, change, calendar.clock);
  if (change.reflection_notes?.length) {
    const notes = change.reflection_notes.filter(isReflectionNote);
    if (notes.length) next.reflection = append(state.reflection, notes);
  }
  const { moved, visibility, identified } = hostContact(state, change);
  if (moved) {
    next.location = change.location ?? state.location;
    next.scene = { ...next.scene, location_label: change.location_label ?? locationLabel(next.location) };
    if (next.location !== state.location) next.gate_queue = false;
    next.cg06_doorway = false;
  }
  if (change.gate_queue !== undefined) next.gate_queue = change.gate_queue;
  next.visibility = visibility;
  next.identity_known = identified;
  if (moved || visibility !== "face_to_face" || !identified) delete next.active_stage;
  const recognized = hasRecognizedPianpian(state) || next.identity_known;
  if (recognized || change.milestones?.length || change.inspection_result !== undefined) {
    const milestones = { ...calendar.milestones };
    for (const key of change.milestones ?? []) milestones[key] = change.occurred_at ?? calendar.clock;
    next.calendar = { ...calendar, milestones, recognized_pianpian: recognized,
      ...(change.inspection_result !== undefined ? { inspection_result: change.inspection_result } : {}) };
  }
  if (change.key_items?.sachet) {
    const { held_by, intent } = change.key_items.sachet;
    const current = next.calendar ?? calendar;
    next.calendar = { ...current, sachet: { held_by, intent, last_handoff: current.clock } };
  } else if (sachetReceived) {
    const current = next.calendar ?? calendar;
    next.calendar = { ...current, sachet: {
      held_by: "player", intent: "deliver_to_player", last_handoff: current.clock,
    } };
  }
  if (change.relationship) next.relationships = change.relationship;
  if (change.facts?.length) next.facts = append(state.facts, change.facts);
  if (change.items_given || change.items_received) {
    next.inventory = append(state.inventory.filter(item => !change.items_given?.includes(item)), change.items_received);
  }
  for (const memory of change.memories ?? []) {
    const prior = Object.hasOwn(next.knowledge, memory.npc) ? next.knowledge[memory.npc]! : [];
    next.knowledge = { ...next.knowledge, [memory.npc]: append(prior, [memory.fact]) };
    if (memory.shared) next.shared_knowledge = append(next.shared_knowledge ?? [], [memory.fact]);
  }
  if (change.ending) {
    const ending = endingFor(state);
    next.ending = { ...ending, ...change.ending,
      phase: change.ending.phase ?? (ending.phase === "playing" ? "announced" : ending.phase) };
  }
  return next;
}

// Older two-stage adapters can still send the former vocabulary. Translate their
// stated facts to the new log, without replaying the old rulebook on new prose.
export function changeForEvent(event: WorldEvent): HostChange | undefined {
  switch (event.type) {
    case "intro_entered": case "specialty_selected": case "tutorial_used": case "response_point_set":
    case "stage_expression_set": case "fate_resolved": case "banquet_check_resolved": case "host_recorded":
      return undefined;
    case "time_elapsed": case "story_time_advanced": return { minutes: event.minutes };
    case "scene_moved": return { location: event.location, location_label: event.location_label };
    case "left_gate_queue": return { gate_queue: false, location: "road", location_label: "永定门外的路上" };
    case "scene_contact": return { visibility: event.mode, identified: event.identified };
    case "player_observed": return { facts: [event.fact] };
    case "npc_learned": return { memories: [{ npc: event.npc, fact: event.fact, shared: event.source === "heard_from_player" }] };
    case "npc_reflected": return { notes: [event.observation] };
    case "sachet_transfer": return event.to === "player" && event.intent === "deliver_to_player"
      ? { items_received: ["香囊"] } : { notes: [JSON.stringify(event)] };
    case "item_transferred": return event.action === "received" ? { items_received: [event.item] } : { items_given: [event.item] };
    case "help_offered": return { relationship: "offered" };
    case "help_considered": return { relationship: "considering" };
    case "plan_agreed": return { relationship: "agreed" };
    case "permission_obtained": return { relationship: "permitted" };
    case "departure_completed": return { relationship: "completed" };
    case "calendar_milestone": return { milestones: [event.milestone], occurred_at: event.occurred_at, inspection_result: event.inspection_result };
    case "mansion_message": return event.outcome === "delivered" ? { facts: [event.word] } :
      { memories: [{ npc: "intermediary", fact: event.word }] };
    case "mansion_front_entered": return { maps: ["map_mansion_courtyard"] };
    case "wall_discovered": return { maps: event.place === "west_wall_south" ? ["map_mansion_perimeter"] : [],
      notes: [JSON.stringify(event)] };
    case "ending_announced": return { ending: { outcome: event.outcome } };
    case "ending_phase_changed": return { ending: { phase: event.phase === "playing" ? undefined : event.phase } };
    default: return { notes: [JSON.stringify(event)] };
  }
}
