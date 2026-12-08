import type { PresentationSuggestion, WorldState } from "@xueluo/contracts/internal";
import { getStoryMoment } from "./calendar.js";

// Private visual descriptions condensed from 00#cg. Only the asset metadata is projected.
export const illustrations = {
  cg01: { width: 1344, height: 896, observed: "laundry_mutual_glance",
    view: "痘神庙一带，正在拾衣的女子从衣物间抬眼，与知宥当场相望。能望见彼此的矮墙也可。" },
  cg02: { width: 928, height: 1232, observed: "temple_prayer_distant_back",
    view: "隔着殿里的距离，知宥亲眼看见神像前礼拜的背影，未看清侧脸。" },
  cg03: { width: 928, height: 1232, observed: "temple_prayer_near_profile",
    view: "近处亲眼看清翩翩礼拜时合掌低眉的侧脸，远处只见背影则用远景。" },
  cg04: { width: 1672, height: 941, observed: "disguised_crowd_sighting",
    view: "知宥借乔装合情入府，在王府院里的人群中亲眼望见翩翩。" },
  cg05: { width: 1344, height: 896, observed: "grooming_before_dance",
    view: "知宥在府中亲眼见翩翩为献舞理妆、着装或作临场准备。" },
  cg06: { width: 1024, height: 1536, observed: "low_and_thoughtful",
    view: "已经认出的翩翩就在眼前，神情低落，尚在思量去留。静坐或默然对望也算。" },
  cg07: { width: 1536, height: 1024, observed: "shared_life_outside",
    view: "两人已平安离京，后日谈里实际一起度过的城外生活，而非对日后的约定。" },
} as const satisfies Record<Exclude<PresentationSuggestion["kind"], "pianpian_expression">,
  { width: number; height: number; observed: PresentationSuggestion["observed"]; view: string }>;
export type IllustrationId = keyof typeof illustrations;
export type IllustrationBlockReason = "already_exposed" | "ooc_question" | "intro_pending" | "visibility" | "story_phase";
export interface IllustrationApproval {
  selected: IllustrationId[];
  approved: IllustrationId | null;
  blocked: { id: IllustrationId; reason: IllustrationBlockReason }[];
}

export const illustrationAssetId = (id: IllustrationId) => "cg_" + id.slice(2);

export function isAfterword(state: WorldState): boolean {
  return state.ending?.phase === "afterword" || state.ending?.phase === "finished";
}

function allowsStage(id: IllustrationId, state: WorldState, allowArrival: boolean): boolean {
  const ending = state.ending;
  if (id === "cg07") {
    return !!ending && isAfterword(state) && ending.left_estate && !!ending.departed_via && ending.together &&
      ending.zhiyou_alive && !!ending.outcome && !["BE", "NE"].includes(ending.outcome) &&
      ending.health !== "ill_at_risk" && ending.health !== "dead";
  }
  if (ending?.departed_via || ending?.outcome) return false;

  const { date } = getStoryMoment(state);
  const { location } = state;
  if (id === "cg01" || id === "cg02" || id === "cg03") {
    const templeArea = ["pox_temple", "pox_temple_laundry", "observation_ward", "city_street"].includes(location);
    return date.month === 2 && date.day >= 10 && date.day < 15 && (templeArea || allowArrival);
  }
  const palaceArea = location.startsWith("prince_residence") || location === "courtyard" || location === "courtyard_outer_wall";
  const palacePhase = date.month > 2 || (date.month === 2 && date.day >= 13);
  if (id === "cg06") return palaceArea || (allowArrival && palacePhase);
  return palacePhase && (palaceArea || allowArrival);
}

export function illustrationBlockReason(id: IllustrationId, state: WorldState, exposed: ReadonlySet<string>,
  allowArrival = false): IllustrationBlockReason | undefined {
  if (exposed.has(illustrationAssetId(id))) return "already_exposed";
  if (state.intro_pending) return "intro_pending";
  // Arrival previews consider the scene a player action may reach. Commit checks the actual final state.
  if (!allowArrival || id === "cg07") {
    if (state.visibility === "behind_wall" || state.visibility === "unknown_voice" ||
        (state.visibility === "offstage" && id !== "cg07") ||
        (id === "cg06" && !state.identity_known)) return "visibility";
  }
  if (!allowsStage(id, state, allowArrival)) return "story_phase";
}

export function possibleIllustrations(state: WorldState, exposed: ReadonlySet<string> = new Set(), allowArrival = false): IllustrationId[] {
  return (Object.keys(illustrations) as IllustrationId[]).filter(id => !illustrationBlockReason(id, state, exposed, allowArrival));
}
