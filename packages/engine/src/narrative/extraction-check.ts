import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { observedWall } from "../domain/mansion-evidence.js";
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
  const prose = proposal.blocks.filter(block => block.kind === "narration").map(block => block.text).join("。");
  if (places.some(({ location, location_label }) => observedWall({ ...ctx.state, location,
    scene: { ...ctx.state.scene, location_label: location_label ?? "" } }, prose))) return {
    reason: "extractor omitted a visible wall discovery",
    correction: "正文已写知宥当场看见了墙缝。按那一步实际站位补 wall_discovered.place，主府取 west_wall_south，独立偏院取 separate_courtyard_wall。发现与随后推开、离开依发生次序分别记账。",
  };
}
