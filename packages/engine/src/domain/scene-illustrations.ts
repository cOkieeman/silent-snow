import type { PresentationSuggestion, WorldState } from "@xueluo/contracts/internal";

// Private visual descriptions condensed from 00#cg. Only the asset metadata is projected.
export const illustrations = {
  cg01: { width: 1344, height: 896, observed: "laundry_mutual_glance",
    view: "痘神庙后殿，正在衣架旁拾衣的女子从衣物间抬眼，与知宥当场相望。" },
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

function isAfterword(state: WorldState): boolean {
  const ending = state.ending;
  return !!ending?.outcome && ending.together && (ending.phase === "afterword" || ending.phase === "finished");
}

function unavailable(id: IllustrationId, state: WorldState, exposed: ReadonlySet<string>): IllustrationBlockReason | undefined {
  if (exposed.has(illustrationAssetId(id))) return "already_exposed";
  if (state.intro_pending) return "intro_pending";
  // Keep the epilogue image private until the host opens the epilogue.
  if (id === "cg01" && (state.location === "qianhai_shore" || state.location === "qianhai_banquet")) return "story_phase";
  if (id === "cg07" && !isAfterword(state)) return "story_phase";
}

export function illustrationBlockReason(id: IllustrationId, state: WorldState, exposed: ReadonlySet<string>): IllustrationBlockReason | undefined {
  const reason = unavailable(id, state, exposed);
  if (reason) return reason;
  if (state.visibility === "behind_wall" || state.visibility === "unknown_voice" ||
      (state.visibility === "offstage" && id !== "cg07") ||
      (id === "cg06" && !state.identity_known)) return "visibility";
}

export function possibleIllustrations(state: WorldState, exposed: ReadonlySet<string> = new Set()): IllustrationId[] {
  // The opening view can change during the turn. Only the committed scene controls visibility.
  return (Object.keys(illustrations) as IllustrationId[]).filter(id => !unavailable(id, state, exposed));
}
