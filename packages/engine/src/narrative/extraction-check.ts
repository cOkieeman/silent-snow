import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { calendarFor } from "../domain/calendar.js";
import type { buildTurnPreset } from "./turn-preset.js";

export function missingTeachingDecision(proposal: NarrativeProposal, ctx: StoryContext, preset: ReturnType<typeof buildTurnPreset>) {
  if (!preset.eavesdropping_decision || proposal.decision || ctx.fate) return;
  return {
    reason: "extractor missed gate eavesdropping decision",
    correction: '本轮玩家已主动细听，且仍满足永定门教学条件。按 turn_preset.eavesdropping_decision 补齐 decision 和成败说明，events 填 []。不要代掷或写出结果。',
  };
}

export function missingGateRiskDecision(proposal: NarrativeProposal, preset: ReturnType<typeof buildTurnPreset>) {
  if (!preset.gate_risk || proposal.decision) return;
  return {
    reason: "extractor missed ordinary gate risk decision",
    correction: '明确的抹雪蒙混或从阻拦中脱身须先判定。用普通 decision 写本次尝试及成败后果，events 填 []，不得直接结算。',
  };
}

// A plainly narrated first sight needs its own event even if the player does not touch the wall.
// An instruction, a rumour or the player's own guess is not evidence of a discovery.
export function missingWallDiscovery(proposal: NarrativeProposal, ctx: StoryContext) {
  const wall = calendarFor(ctx.state).wall;
  if (wall.discovered_at || wall.site === "blocked_courtyard" || proposal.decision ||
      proposal.events.some(event => event.type === "wall_discovered")) return;
  const places = [{ location: ctx.state.location, location_label: ctx.state.scene.location_label },
    ...proposal.events.flatMap(event => event.type === "scene_moved" ? [event] : [])];
  if (!places.some(({ location, location_label }) => {
    const main = location.startsWith("prince_residence") || /主府|王府|主院/u.test(location_label ?? "");
    return wall.site === "main_residence" ? main : !main && location === "courtyard_outer_wall";
  })) return;
  const seen = proposal.blocks.some(block => block.kind === "narration" && block.text.split(/[。！？\n]/u).some(sentence =>
    !/据说|听说|听人|传言|想起|记得|倘若|也许|仿佛|似乎|是否|没有|没能|未曾|并无|并未|没见|没看|看不|找不到|不知|若有|「|『|“/u.test(sentence) &&
    /墙|松砖/u.test(sentence) &&
    /(?:你.{0,8}(?:看见|发现|看清|瞧见|望见)|(?:眼前|面前|墙上|墙面|砖墙|墙根|墙身|墙角|墙头|墙脚).{0,16}(?:有|现出|露出|显出)).{0,35}(?:裂缝|细缝|一道缝|松砖)/u.test(sentence)));
  if (seen) return {
    reason: "extractor omitted a visible wall discovery",
    correction: "正文已写知宥当场看见了墙缝。按那一步实际站位补 wall_discovered.place，主府取 west_wall_south，独立偏院取 separate_courtyard_wall。发现与随后推开、离开依发生次序分别记账。",
  };
}
