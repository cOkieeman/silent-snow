import type { EndingEvent, EndingState, WorldState } from "@xueluo/contracts/internal";
import { fateRollEligible } from "./rules.js";

export function endingFor(state: WorldState): EndingState {
  return state.ending ?? {
    health:"no_symptoms", left_estate:false, departed_via:null, together:false, zhiyou_alive:true,
    duoduo:"unknown", duoduo_news_known:false, closure_ready:false, safe_reunion:false,
    reconciliation:"unspoken", reconciliation_notes:[], outcome:null, phase:"playing",
  };
}

function unresolvedDepartureRisk(state: WorldState): boolean {
  const e = endingFor(state);
  return fateRollEligible({
    symptomsEstablished:e.health === "ill_at_risk", actuallyDeparted:e.left_estate && e.departed_via !== null,
    unresolvedMortalRisk:e.fate_due_at_departure !== false, sufficientCare:e.care_received === true || e.health === "care_secured",
    previouslyRolled:e.health === "risk_resolved" || e.health === "dead",
  });
}

export function shouldRollFate(state: WorldState): boolean {
  if (state.host) return state.host.fate_requested === true && state.host.fate_survived === undefined;
  // Historical checkpoints without a host ledger may already have offered the die.
  // Restore their old pending choice when replaying that exact checkpoint.
  const window = state.ending?.departure_care_window;
  return unresolvedDepartureRisk(state) && (window === undefined || window === "spent");
}

// Pre-host events are only applied when replaying a recorded history.
export function reduceEnding(state: WorldState, event: EndingEvent): WorldState {
  const e = { ...endingFor(state) };
  switch (event.type) {
    case "pianpian_cared_for":
      e.care_received = true;
      if (e.health === "ill_at_risk") e.health = "care_secured";
      break;
    case "pianpian_settled_after_departure": e.departure_care_window = "open"; break;
    case "departure_care_window": e.departure_care_window = event.status; break;
    case "pianpian_health_observed":
      e.health = event.health === "ill_at_risk" && e.care_received ? "care_secured" : event.health;
      break;
    case "pianpian_left_estate":
      e.left_estate = true;
      // Saved events from before the together field retain their original replay behavior.
      if (state.visibility === "face_to_face" &&
          (event.together ?? /你们|你(?:和|同|陪)她|她(?:和|同)你|你.{0,3}与她/u.test(event.evidence))) {
        return { ...state, ending: e, location: "city_street", cg06_doorway: false,
          scene: { ...state.scene, location_label: "城内街面" } };
      }
      if (state.visibility === "face_to_face") return { ...state, ending: e, visibility: "offstage", cg06_doorway: false };
      break;
    case "pianpian_departed":
      e.departed_via = event.via;
      e.fate_due_at_departure = e.health === "ill_at_risk";
      e.together = event.together;
      if (!event.together) return { ...state, ending: { ...e, safe_reunion: false }, visibility: "offstage", cg06_doorway: false };
      return { ...state, ending: e, location: "outside_beijing", cg06_doorway: false,
        scene: { ...state.scene, location_label: "北京城外" }, visibility: "face_to_face", identity_known: true, gate_queue: false };
    case "zhiyou_died": e.zhiyou_alive = false; break;
    case "duoduo_outcome_known": e.duoduo = event.outcome; e.duoduo_news_known = true; break;
    case "ending_opportunity":
      if (event.safe_reunion) e.safe_reunion = true;
      else e.closure_ready = true;
      break;
    case "reconciliation_spoken":
      e.reconciliation = event.settled ? "spoken" : "in_progress";
      e.reconciliation_notes = [...e.reconciliation_notes, event.note];
      break;
    case "fate_resolved":
      e.health = event.survived ? "risk_resolved" : "dead";
      e.fate_due_at_departure = false;
      break;
    case "ending_announced": e.outcome = event.outcome; e.phase = "announced"; break;
    case "ending_phase_changed":
      e.phase = event.phase;
      if (event.phase === "reconciliation") {
        return { ...state, ending:e, scene:{...state.scene,location_label:"两人歇脚的住处"},
          visibility:"face_to_face",identity_known:true };
      }
      break;
  }
  return { ...state, ending:e };
}
