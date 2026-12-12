import type { StoryContext } from "@xueluo/contracts/internal";
import { compareStoryDates, getStoryMoment, isTempleRearHall } from "../domain/calendar.js";
import { supplementRulesPath } from "../retrieval/index.js";
import type { DevelopmentCheckpointId } from "../runtime/development-checkpoints.js";

type WriterStage = Extract<DevelopmentCheckpointId, `W${string}`>;

// Free scenes keep the actual place in the label and may reuse a nearby background.
const writerStageLocations = [
  ["outside_beijing", /渡口|城外|官道|江南/u],
  ["huode_temple", /火德观/u],
  ["city_street", /衣饰铺|戏院|(?:京城|城内)街面|木料行/u],
  ["prince_residence_grooming", /梳妆|夜宴/u],
  ["courtyard_outer_wall", /外墙|墙缝/u],
  ["yongding_gate", /永定门|收容处/u],
  ["observation_ward", /观察院|痘神庙(?:东偏院|晾衣处|后殿)/u],
  ["pox_temple", /痘神庙/u],
  ["courtyard", /偏院|王府|里屋/u],
] as const;

function currentWriterStage(state: StoryContext["state"]): WriterStage {
  if (state.host?.supplement_stage) return state.host.supplement_stage;
  const { visibility, ending } = state;
  const location = writerStageLocations.find(([, label]) => label.test(state.scene.location_label))?.[0] ?? state.location;
  const { date } = getStoryMoment(state);
  const { month, day } = date;
  if (ending?.phase === "reconciliation" || ending?.phase === "afterword") return "W11_RECONCILIATION";
  if (ending?.left_estate || ending?.departed_via || location === "road" || location === "outside_beijing") {
    return "W10_DEPARTURE_FERRY_FATE";
  }
  if (location === "qianhai_shore" || location === "qianhai_banquet") return "W06_DAY15_BANQUET";
  if (location === "huode_temple") return "W04_HUODE_OLD_LIN";
  if (["clothing_shop", "theater", "city_street", "lumberyard"].includes(location)) return "W05_CITY_SHOP_INVESTIGATION";
  if (location === "prince_residence_grooming" || (month === 2 && day === 15)) return "W06_DAY15_BANQUET";
  const milestones = state.calendar?.milestones;
  const atEstate = location.startsWith("prince_residence") || location === "courtyard" || location === "courtyard_outer_wall";
  if (atEstate && milestones && (milestones.inquiry_order_received || milestones.courtyard_notified ||
      milestones.courtyard_rules_enforced || milestones.courtyard_guard_tightened || milestones.courtyard_crack_blocked ||
      (milestones.doduo_onset && compareStoryDates(date, milestones.doduo_onset.date) >= 8))) {
    return "W09_INQUIRY_TIGHTENED";
  }
  if (location === "courtyard_outer_wall" || visibility === "behind_wall" || visibility === "unknown_voice") {
    return "W08_COURTYARD_WALL_SACHET";
  }
  if (location === "yongding_gate" || location === "reception_shelter" ||
      (isTempleRearHall(location) && month === 2 && day === 10)) return "W01_FIRST_NIGHT";
  if (location === "pox_temple" || isTempleRearHall(location)) {
    return month === 2 && day === 11 ? "W02_POX_TEMPLE_DAY11" : "W03_POX_TEMPLE_DAY12_TALK";
  }
  return "W07_COURTYARD_DAILY";
}

export function scopedSupplement(raw: string | null, state: StoryContext["state"]) {
  if (raw === null) return null;
  const headings = [...raw.matchAll(/^##[ \t]+\[(global|stage:[A-Z0-9_]+)\][^\r\n]*/gmu)];
  if (!headings.length) return { text: raw, label: supplementRulesPath + "（全局）" };

  const stage = currentWriterStage(state);
  const sections = new Map<string, string>();
  for (const [i, heading] of headings.entries()) {
    const key = heading[1]!;
    if (key !== "global" && key !== "stage:" + stage) continue;
    const body = raw.slice(heading.index! + heading[0].length, headings[i + 1]?.index).trim();
    if (body) sections.set(key, body);
  }
  const global = sections.get("global");
  const local = sections.get("stage:" + stage);
  if (!global && !local) return null;
  const scope = [global && "全局", local && stage.slice(0, 3)].filter(Boolean).join(" + ");
  return { text: [global, local].filter(Boolean).join("\n\n"), label: `${supplementRulesPath}（${scope}）` };
}
