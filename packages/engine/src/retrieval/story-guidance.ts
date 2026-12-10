import type { StoryContext } from "@xueluo/contracts/internal";
import { getStoryMoment, mayMeetPianpian } from "../domain/calendar.js";

export function involvesMansion(state: StoryContext["state"], text: string) {
  return state.location.startsWith("prince_residence") || state.location === "courtyard" ||
    state.location === "courtyard_outer_wall" || /主府|王府|府门|门房|院墙|裂缝|春杏|捎话|回信/u.test(state.scene.location_label + text) ||
    state.mansion?.chase?.status === "active" || Boolean(state.mansion?.gate_reports?.length);
}

export function involvesPianpian(state: StoryContext["state"], text: string) {
  if (state.visibility !== "offstage" || state.location === "courtyard" ||
      state.location === "courtyard_outer_wall" || mayMeetPianpian(state) ||
      state.ending?.phase === "reconciliation") return true;
  const { month, day } = getStoryMoment(state).date;
  return month === 2 && day >= 11 && day <= 15 &&
    /翩翩|林姑娘|上香|烧香|进庙|拜神|痘神庙/u.test(text);
}

export function discussingDeparture(state: StoryContext["state"], text: string, history: StoryContext["history"] = []) {
  const recentActions = history.filter(block => block.kind === "player_action").slice(-2);
  return state.relationships === "offered" || state.relationships === "considering" ||
    /活下去|舍不得死|想活|跟我走|带你走|带她走|同行|出城|离开|劝留|为什么非|非得是你|刺杀|打算|计划|收手|停手|报仇|将来|以后|心事|病讯|敬重|看重|看轻|配得上|大事|自尊/u.test(text) ||
    recentActions.some(block => /带你走|带她走|跟我走|一起离开|一起出城/u.test(block.text));
}

export function afterOriginalAction(state: StoryContext["state"]) {
  const { month, day } = getStoryMoment(state).date;
  const milestones = state.calendar?.milestones;
  if (milestones?.pianpian_original_action_completed) return true;
  if (milestones?.pianpian_plan_paused && !milestones.pianpian_plan_resumed) return false;
  return Boolean(milestones?.doduo_onset || state.ending?.health === "ill_at_risk" ||
    month > 2 || (month === 2 && day > 15));
}
