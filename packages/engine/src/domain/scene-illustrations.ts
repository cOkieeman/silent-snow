import { isJointIceCrossing } from "./banquet-wine.js";
import { getStoryMoment } from "./calendar.js";
import type { PresentationSuggestion, WorldState } from "@xueluo/contracts/internal";

// Private visual descriptions condensed from 00#cg. Only the asset metadata is projected.
export const illustrations = {
  cg01: { width: 1344, height: 896, observed: "laundry_mutual_glance",
    view: "痘神庙后殿，正在衣架旁拾衣的女子从衣物间抬眼，与知宥当场相望。" },
  cg02: { width: 928, height: 1232, observed: "temple_prayer_distant_back",
    view: "隔着殿里的距离，知宥亲眼看见神像前礼拜的背影，未看清侧脸。" },
  cg03: { width: 928, height: 1232, observed: "temple_prayer_near_profile",
    view: "近处亲眼看清翩翩礼拜时合掌低眉的侧脸，远处只见背影则用远景。" },
  cg04: { width: 1344, height: 896, observed: "disguised_crowd_sighting",
    view: "知宥借乔装合情入府，在王府院里遇见翩翩。" },
  cg05: { width: 1344, height: 896, observed: "grooming_before_dance",
    view: "知宥在府中亲眼见翩翩为献舞理妆、着装或作临场准备。" },
  cg06: { width: 1024, height: 1536, observed: "low_and_thoughtful",
    view: "已经认出的翩翩就在眼前，神情低落，尚在思量去留。静坐或默然对望也算。" },
  cg07: { width: 1536, height: 1024, observed: "shared_life_outside",
    view: "仅 PE 已宣布，后日谈首次写两人离京后在城外同行。" },
  cg08: { width: 1344, height: 896, observed: "butterfly_confided",
    view: "偏院首夜确已见蝶，翩翩第一次亲口讲给知宥听（隔墙也算）或指给他看。独见、转述、蝶纹不算。画面不增加知宥所知。" },
  cg09: { width: 928, height: 1232, observed: "snow_dance",
    view: "二月十三至十五赴宴前，知宥进主府亲见翩翩在积雪中庭练舞。只听拍子、梳妆或献舞不算。" },
  cg10: { width: 960, height: 1200, observed: "veil_greeting",
    view: "二月十四鸣玉园，知宥亲见翩翩隔薄纱招手让他过去。只见身影或散场照面不算。" },
  cg11: { width: 1024, height: 1024, observed: "banquet_debut",
    view: "十五夜知宥亲见翩翩献舞，隔湖也算。登台只给文字；曲终，见她走下木台，当轮末尾展示。只见登台、只听见乐声或中途离开都不出图。" },
  cg12: { width: 1089, height: 1445, observed: "shared_carriage_escape",
    view: "仅宣布 HE 当轮，两人确实同乘一辆马车逃出北京。分头出城再会合、无名、PE 马车均不选。" },
  cg13: { width: 1344, height: 896, observed: "secret_chess_game",
    view: "二月十三至十五赴宴前，知宥瞒着翩翩潜入主府，她正下棋且不知他来了，第一次停给玩家时展示。隔窗听棋也算，画面只给玩家，知宥仍只知人影、落子声和说话声。" },
  cg14: { width: 1344, height: 896, observed: "embrace_on_ice",
    view: "仅十五夜宴酒联手事成、席间会合后从台后相扶过湖，翩翩把知宥拉上冰，俯身紧紧抱住他，当轮末尾展示。追兵坠湖不出图。" },
  cg15: { width: 960, height: 1200, observed: "sickbed_visit",
    view: "二月十六日起，知宥到翩翩实际住处探病，亲眼见她卧在病榻上。听说、托人问候或隔墙听见声音都不出图。" },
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
  return ending?.outcome === "PE" && ending.together && (ending.phase === "afterword" || ending.phase === "finished");
}

function unavailable(id: IllustrationId, state: WorldState, exposed: ReadonlySet<string>): IllustrationBlockReason | undefined {
  if (exposed.has(illustrationAssetId(id))) return "already_exposed";
  if (state.intro_pending) return "intro_pending";
  // Keep the epilogue image private until the host opens the epilogue.
  if (id === "cg01" && (state.location === "qianhai_shore" || state.location === "qianhai_banquet")) return "story_phase";
  if (id === "cg07" && !isAfterword(state)) return "story_phase";
  const { month, day } = getStoryMoment(state).date;
  if (id === "cg08" && state.location !== "courtyard" && state.location !== "courtyard_outer_wall" &&
      (month < 2 || (month === 2 && day < 16))) return "story_phase";
  if ((id === "cg09" || id === "cg13") && (month !== 2 || day < 13 || day > 15)) return "story_phase";
  if (id === "cg10" && (month !== 2 || day !== 14)) return "story_phase";
  if (id === "cg15" && (month < 2 || (month === 2 && day < 16))) return "story_phase";
  if ((id === "cg11" || id === "cg14") && (month !== 2 || day !== 15)) return "story_phase";
  if (id === "cg12" && state.ending?.outcome && (state.ending.outcome !== "HE" || !state.ending.together ||
      !["announced", "reconciliation"].includes(state.ending.phase))) return "story_phase";
}

export function illustrationBlockReason(id: IllustrationId, state: WorldState, exposed: ReadonlySet<string>): IllustrationBlockReason | undefined {
  const reason = unavailable(id, state, exposed);
  if (reason) return reason;
  const { date: { day }, minute_of_day } = getStoryMoment(state);
  const lake = state.location === "qianhai_shore" || state.location === "qianhai_banquet";
  if (id === "cg13" && (state.location !== "prince_residence" || (day === 15 && minute_of_day >= 1080))) return "story_phase";
  if (id === "cg14" && (!lake || minute_of_day < 1080 || (!state.host?.ice_rescue && !isJointIceCrossing(state)))) return "story_phase";
  if ((id === "cg14" || id === "cg15") && state.visibility !== "face_to_face") return "visibility";
  if (id === "cg08" || id === "cg13") {
    return state.visibility === "offstage" ? "visibility" : undefined;
  }
  if (id === "cg09" && ((day === 15 && minute_of_day >= 18 * 60) ||
      state.location !== "prince_residence")) return "story_phase";
  if (id === "cg10" && state.location !== "theater") return "story_phase";
  if (id === "cg11" && (minute_of_day < 18 * 60 || !lake)) return "story_phase";
  if (id === "cg12" && state.ending?.outcome !== "HE") return "story_phase";
  if (state.visibility === "behind_wall" || state.visibility === "unknown_voice" ||
      (state.visibility === "offstage" && id !== "cg07" && id !== "cg11" && id !== "cg12") ||
      (id === "cg06" && !state.identity_known)) return "visibility";
}

export function possibleIllustrations(state: WorldState, exposed: ReadonlySet<string> = new Set()): IllustrationId[] {
  // The opening view can change during the turn. Only the committed scene controls visibility.
  return (Object.keys(illustrations) as IllustrationId[]).filter(id =>
    !unavailable(id, state, exposed) && (id !== "cg12" || !!state.ending?.left_estate || state.ending?.outcome === "HE"));
}
