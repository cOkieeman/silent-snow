import type { WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { reduceEnding } from "./ending.js";

import { reduceCalendarEvent } from "./calendar.js";
import { reduceMansionEvent } from "./mansion.js";
import { onBanquetShore, reduceBanquetScene } from "./banquet.js";
import { reduceWineBeat } from "./banquet-wine.js";
import { recordHostChange } from "./host.js";

export function openingState(): WorldState {
  return {
    scene: { lunar_date: "顺治六年二月初十", time_of_day: "傍晚", location_label: "永定门外" },
    location: "yongding_gate", visibility: "offstage", identity_known: false, player_specialty: null,
    intro_pending: true, gate_queue: true, gate_tutorial_used: false,
    elapsed_minutes: 0, response_point: { type: "free_action" }, relationships: "none", facts: [],
    knowledge: {}, reflection: [], inventory: [], cg06_doorway: false,
  };
}

const add = (values: string[], value: string) => values.includes(value) ? values : [...values, value];

function clearStage(state: WorldState): WorldState {
  if (state.active_stage === undefined) return state;
  const { active_stage: _cleared, ...rest } = state;
  return rest;
}

export function reduceEvent(state: WorldState, event: WorldEvent): WorldState {
  switch (event.type) {
    case "host_recorded": return recordHostChange(state, event.change, event.sachet_received);
    case "fate_resolved": {
      const next = reduceEnding(state, event);
      if (!next.host) return next.visibility !== "face_to_face" || !next.identity_known ? clearStage(next) : next;
      return { ...next, host: { ...next.host, fate_requested: false, fate_survived: event.survived } };
    }
    case "banquet_opening_offered": case "banquet_opening_declined": case "banquet_entered":
    case "banquet_ice_exit": case "banquet_check_resolved": {
      const next = reduceBanquetScene(state, event);
      return next.scene === state.scene ? next : clearStage(next);
    }
    case "banquet_wine": return reduceWineBeat(state, event);
    case "mansion_front_entered": case "wall_opened": case "mansion_day_visit": case "mansion_private_talk": case "mansion_guards_returned":
    case "mansion_gate_report": case "mansion_message": case "mansion_chase_started": case "mansion_chase_step":
      return reduceMansionEvent(state, event);
    case "pianpian_cared_for": case "pianpian_settled_after_departure": case "departure_care_window": case "pianpian_health_observed":
    case "pianpian_left_estate": case "pianpian_departed": case "zhiyou_died":
    case "duoduo_outcome_known": case "ending_opportunity": case "reconciliation_spoken":
    case "ending_announced": case "ending_phase_changed": {
      const next = reduceEnding(state, event);
      return next.visibility !== "face_to_face" || !next.identity_known ||
        next.scene.location_label !== state.scene.location_label ? clearStage(next) : next;
    }
    case "calendar_milestone":
    case "inquiry_verified":
    case "story_time_advanced":
      return reduceCalendarEvent(state, event);
    case "scene_moved": {
      const next = clearStage(reduceCalendarEvent(state, event));
      if (state.banquet_scene?.opportunity === "open" && onBanquetShore(state) && !onBanquetShore(next)) {
        return { ...next, banquet_scene: { ...state.banquet_scene, opportunity: "spent" } };
      }
      return next;
    }
    case "scene_contact": {
      const next = reduceCalendarEvent(state, event);
      return next.visibility === "face_to_face" && next.identity_known ? next : clearStage(next);
    }
    case "wall_discovered":
    case "sachet_transfer":
      return reduceCalendarEvent(state, event);
    case "intro_entered": return { ...state, intro_pending: false };
    case "specialty_selected": return { ...state, player_specialty: event.specialty };
    case "left_gate_queue": return {
      ...state, gate_queue: false, location: "road", scene: { ...state.scene, location_label: "永定门外的路上" },
    };
    case "time_elapsed": {
      const elapsed_minutes = state.elapsed_minutes + event.minutes;
      return { ...state, elapsed_minutes };
    }
    case "player_observed": return { ...state, facts: add(state.facts, event.fact) };
    case "npc_learned": {
      const learned = add(state.knowledge[event.npc] ?? [], event.fact);
      const shared = event.source === "heard_from_player" || event.publicly_known;
      return { ...state, knowledge: { ...state.knowledge, [event.npc]: learned },
        ...(shared ? { shared_knowledge: add(state.shared_knowledge ?? [], event.fact).slice(-1000) } : {}) };
    }
    case "npc_reflected": return { ...state, reflection: add(state.reflection, event.observation) };
    case "help_offered": return { ...state, relationships: "offered" };
    case "help_considered": return { ...state, relationships: "considering" };
    case "plan_agreed": return { ...state, relationships: "agreed" };
    case "permission_obtained": return { ...state, relationships: "permitted" };
    case "departure_completed": return { ...state, relationships: "completed" };
    case "item_transferred": return {
      ...state, inventory: event.action === "received" ? add(state.inventory, event.item) : state.inventory.filter((item) => item !== event.item),
    };
    case "tutorial_used": return { ...state, gate_tutorial_used: true };
    case "stage_expression_set": return state.visibility === "face_to_face" && state.identity_known
      ? { ...state, active_stage: event.asset_id } : state;
    case "response_point_set": return { ...state, response_point: event.response_point };
  }
}

export function reduceEvents(state: WorldState, events: readonly WorldEvent[]): WorldState {
  return events.reduce(reduceEvent, state);
}
