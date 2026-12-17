import type { HostChange, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { advanceStoryClock, calendarFor, currentScene, hasRecognizedPianpian, locationLabel } from "./calendar.js";
import { endingFor } from "./ending.js";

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
export function recordHostChange(state: WorldState, change: HostChange): WorldState {
  // Adopt an old display alias only once. New location labels are the host's own.
  const base = state.host ? state : { ...state, scene: currentScene(state) };
  const next = change.minutes ? advanceStoryClock(base, change.minutes) : { ...base };
  const host = next.host ?? { notes: [], maps: [] };
  next.host = {
    ...host,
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
