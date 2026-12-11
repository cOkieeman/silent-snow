import type { BanquetWineEvent, NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { endingFor } from "./ending.js";
import { insideMainMansion, InvalidMansionEvent } from "./mansion.js";
import { getStoryMoment } from "./story-clock.js";

function requireBeat(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new InvalidMansionEvent(reason);
}

function afterFeastDay(state: WorldState) {
  const { month, day } = getStoryMoment(state).date;
  return month > 2 || (month === 2 && day > 15);
}

export function winePlanEffective(state: WorldState) {
  const wine = state.banquet_wine;
  const outcome = endingFor(state).duoduo;
  return wine?.plan_completed && !wine.plan_exposed && !wine.plan_blocked && !wine.joint_deaths &&
    (outcome === "unknown" || outcome === "alive_confirmed");
}

/** The court news need not have reached the player when the offstage evening ends. */
export function missedWineAftermath(state: WorldState) {
  return winePlanEffective(state) && afterFeastDay(state);
}

export function wineReunionAvailable(state: WorldState) {
  return !!state.banquet_wine?.joint_deaths && !endingFor(state).left_estate && afterFeastDay(state);
}

export function approveWineBeat(event: BanquetWineEvent, ctx: StoryContext, proposal: NarrativeProposal) {
  if (["prop_received", "plan_completed", "gate_cleared"].includes(event.beat)) {
    requireBeat(ctx.command.command_type === "player_action" && ctx.decision?.succeeded !== false,
      "Banquet choice requires a successful authorized action");
  }
  if (event.beat === "gate_question") {
    requireBeat(proposal.response_point.type === "npc_question_pending" &&
      proposal.blocks.some(block => block.kind === "dialogue" && (block.speaker === "guard" || block.speaker === "门房")),
      "The gatekeeper is waiting for the player's answer");
  }
  if (event.beat === "gate_cleared") requireBeat(ctx.state.banquet_wine?.gate_question &&
    ctx.state.response_point.type === "npc_question_pending", "The gatekeeper must first put the question to the player");
}

export function reduceWineBeat(state: WorldState, event: BanquetWineEvent): WorldState {
  const wine = state.banquet_wine ?? {};
  const { date, minute_of_day } = getStoryMoment(state);
  const end = endingFor(state);
  const inEstate = insideMainMansion(state);
  const beforeFeast = date.month === 2 && date.day >= 10 && date.day <= 15 && !wine.joint_deaths;
  requireBeat(!wine[event.beat], "Banquet fact already recorded");
  const next = { ...state, banquet_wine: { ...wine, [event.beat]: true as const } };
  switch (event.beat) {
    case "cart_seen":
      requireBeat(beforeFeast, "Wine delivery belongs before the feast");
      break;
    case "prop_received":
      requireBeat(beforeFeast, "Banquet story item belongs before the feast");
      break;
    case "stores_seen":
      requireBeat(beforeFeast && inEstate, "Stores scene requires an actual visit in the residence");
      break;
    case "plan_completed":
      requireBeat(beforeFeast && inEstate && wine.prop_received && wine.stores_seen &&
        !wine.plan_blocked && !wine.plan_exposed && state.mansion?.chase?.status !== "active" &&
        !state.calendar?.milestones.flower_festival_feast,
        "Banquet plan lacks its established story facts");
      return { ...next, mansion: { ...state.mansion, chase: { kind: "banquet_wine", rounds: 0, status: "active" } } };
    case "guard_recognized":
      requireBeat(wine.plan_completed, "Guard recognition needs the encounter");
      break;
    case "plan_exposed":
    case "plan_blocked":
      requireBeat(beforeFeast && (wine.plan_completed || wine.stores_seen), "No current banquet plan");
      break;
    case "joint_deaths":
      requireBeat(winePlanEffective(state) && (afterFeastDay(state) ||
        (date.month === 2 && date.day === 15 && minute_of_day >= 18 * 60)),
        "The joint banquet outcome has not occurred");
      return { ...next, ending: { ...end, duoduo: "other_death", duoduo_news_known: false } };
    case "gate_question":
    case "gate_cleared":
      requireBeat(wineReunionAvailable(state) && (inEstate || state.location === "prince_residence_doorway") &&
        state.visibility === "face_to_face" && state.identity_known && state.relationships === "agreed",
        "The two have not yet agreed to leave the residence together");
      if (event.beat === "gate_cleared") {
        requireBeat(wine.gate_question, "The gatekeeper has not asked a question");
        return { ...next, relationships: "permitted" };
      }
      break;
  }
  return next;
}
