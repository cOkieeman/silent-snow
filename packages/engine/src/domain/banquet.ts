import type { BanquetCheck, BanquetSceneEvent, DecisionProposal, WorldState } from "@xueluo/contracts/internal";
import { getStoryMoment, reduceCalendarEvent } from "./calendar.js";
import { endingFor } from "./ending.js";

export class InvalidBanquetEvent extends Error {}
function requireScene(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvalidBanquetEvent(message);
}

export function banquetNight(state: WorldState) {
  const { date, minute_of_day } = getStoryMoment(state);
  return date.month === 2 && date.day === 15 && minute_of_day >= 18 * 60;
}

// Earlier campaigns kept the venue in the free location label under the city backdrop.
export function insideBanquet(state: WorldState) {
  if (state.location === "qianhai_banquet") return true;
  const label = state.scene.location_label;
  return state.location === "city_street" && /前海|什刹海/u.test(label) &&
    /席间|席上|宴席|宴区|宾席|客席/u.test(label) && !/对岸|岸边|入口|门口|之外|区外|席外|远望/u.test(label);
}
export function onBanquetShore(state: WorldState) {
  if (state.location === "qianhai_shore") return state.scene.location_label !== "前海冰水中";
  return state.location === "city_street" && /前海|什刹海/u.test(state.scene.location_label) &&
    !/街巷|冰水中/u.test(state.scene.location_label) && !insideBanquet(state);
}

export function awaitingBanquetExit(state: WorldState) {
  return insideBanquet(state) && !!state.banquet_scene?.confrontation && !state.banquet_scene.exit;
}

function checkAvailable(state: WorldState, check: BanquetCheck) {
  if (check.kind === "street_exit") {
    requireScene(awaitingBanquetExit(state), "Street departure needs a separate unresolved exit");
    return;
  }
  requireScene(banquetNight(state), "The Qianhai banquet is not taking place");
  const scene = state.banquet_scene;
  if (check.kind === "ice_entry") {
    requireScene(onBanquetShore(state) && (!scene?.entry || scene.entry === "fell_in"), "Ice entry requires an approach from the shore");
  } else if (check.kind === "confrontation") {
    const end = endingFor(state);
    requireScene(insideBanquet(state) && !scene?.confrontation && end.zhiyou_alive &&
      (end.duoduo === "unknown" || end.duoduo === "alive_confirmed"), "The banquet confrontation is unavailable or already resolved");
  }
}

export function assertBanquetCheck(state: WorldState, proposal: DecisionProposal) {
  const check = proposal.banquet_check;
  if (!check) return;
  requireScene(proposal.kind === "ordinary", "Banquet checks use an ordinary roll");
  checkAvailable(state, check);
  if (check.kind === "confrontation") {
    requireScene(proposal.specialty_key === (check.approach === "quiet" ? "cunning" : "physique"),
      "The banquet approach and specialty must agree");
  }
}

export function reduceBanquetScene(state: WorldState, event: BanquetSceneEvent): WorldState {
  const exit = event.type === "banquet_ice_exit" || (event.type === "banquet_check_resolved" && event.check.kind === "street_exit");
  requireScene(exit ? awaitingBanquetExit(state) : banquetNight(state), "No current banquet scene for this action");
  const scene = { ...state.banquet_scene };
  let next = state;
  const move = (location: "qianhai_banquet" | "qianhai_shore" | "city_street", location_label: string) =>
    reduceCalendarEvent(state, { type: "scene_moved", method: "travel", location, location_label });
  switch (event.type) {
    case "banquet_opening_offered":
      requireScene(onBanquetShore(state) && !scene.opportunity && (!scene.entry || scene.entry === "fell_in"), "The shore opportunity is only offered once");
      scene.opportunity = "open";
      break;
    case "banquet_opening_declined":
      requireScene(onBanquetShore(state) && scene.opportunity === "open", "No pending shore opportunity");
      scene.opportunity = "spent";
      break;
    case "banquet_entered":
      requireScene(onBanquetShore(state) && (!scene.entry || scene.entry === "fell_in") &&
        (event.arrangement_fact ? state.facts.includes(event.arrangement_fact) : scene.opportunity === "open"),
      "Entry needs the player's shore choice or an established arrangement");
      scene.entry = event.arrangement_fact ? "arranged" : "street";
      scene.opportunity = "spent";
      next = move("qianhai_banquet", "前海岸上宴区");
      break;
    case "banquet_check_resolved": {
      const { check, succeeded } = event;
      checkAvailable(state, check);
      if (check.kind === "ice_entry") {
        scene.entry = succeeded ? "ice" : "fell_in";
        if (succeeded || scene.opportunity) scene.opportunity = "spent";
        next = succeeded ? move("qianhai_banquet", "前海岸上宴区") : move("qianhai_shore", "前海冰水中");
      } else if (check.kind === "confrontation") {
        scene.confrontation = { approach: check.approach, succeeded };
        if (succeeded && check.intent === "fatal") {
          next = { ...state, ending: { ...endingFor(state), duoduo: "by_zhiyou", duoduo_news_known: true } };
        }
      } else {
        scene.exit = { route: "street", succeeded };
        if (succeeded) next = move("city_street", "前海附近街巷");
      }
      break;
    }
    case "banquet_ice_exit":
      scene.exit = { route: "ice", succeeded: true };
      next = move("qianhai_shore", "前海对岸");
      break;
  }
  return { ...next, banquet_scene: scene };
}
