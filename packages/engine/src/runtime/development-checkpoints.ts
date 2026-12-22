import type { IllustrationApproval, IllustrationId } from "../domain/scene-illustrations.js";
import { CampaignTitleSchema, SceneMetaSchema, VisibilitySchema, type GameRuntimePort, type PlayerSnapshot } from "@xueluo/contracts";
import { LocationSchema, RelationStageSchema, StoryDateSchema, WorldStateSchema,
  type CalendarState, type EndingState, type StoryMoment, type WorldState } from "@xueluo/contracts/internal";
import { z } from "zod";
import { calendarFor, isMainResidenceWall } from "../domain/calendar.js";
import { endingFor } from "../domain/ending.js";
import { atFrontCourtyard } from "../domain/mansion.js";
import { assertCheckpointTextVisible, InvalidProposal } from "../domain/narrative.js";
import { openingState, reduceEvent } from "../domain/reducer.js";
import { addStoryDays, describeStoryMoment, storyDate, storyMinuteForLabel, storyMoment } from "../domain/story-clock.js";
import { failure, GameRuntimeError } from "./projection.js";

export type DevelopmentCheckpointId = "S02" | "S03" | "S03_known_voice" | keyof typeof writerCheckpoints;

const writerSandboxSchema = z.strictObject({
  title: CampaignTitleSchema.optional(),
  month: z.number().int().min(2).max(4),
  day: z.number().int().min(1).max(30),
  time_of_day: z.string().trim().min(1).max(32).refine(label => storyMinuteForLabel(label) !== undefined),
  location: LocationSchema,
  location_label: z.string().trim().pipe(SceneMetaSchema.shape.location_label),
  visibility: VisibilitySchema,
  identity_known: z.boolean(),
  relationships: RelationStageSchema,
  milestones: z.strictObject({
    player_first_sleep: z.boolean().optional(),
    recognized_pianpian: z.boolean().optional(),
    wall_discovered: z.boolean().optional(),
    doduo_onset: z.boolean().optional(),
    courtyard_tightened: z.boolean().optional(),
    left_estate: z.boolean().optional(),
  }).optional(),
  opening_premise: z.string().trim().pipe(SceneMetaSchema.shape.location_label),
}).refine(({ month, day }) => StoryDateSchema.safeParse({ year: 1649, month, day }).success, { path: ["day"] });

export type WriterSandboxSpec = z.input<typeof writerSandboxSchema>;

export type PromptSegmentKind = "system_rules" | "manual" | "characters" | "supplement" |
  "lore_excerpt" | "scene_state" | "history" | "player_input";

export interface PromptSegment {
  id: string;
  kind: PromptSegmentKind;
  label: string;
  role: "system" | "user";
  characters: number;
  est_tokens: number;
  text: string;
  truncated: boolean;
}

export interface TurnPromptUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
}

export interface TurnRepairAttempt {
  attempt: number;
  stage: "writing" | "extracting" | "validating";
  reason: string;
  correction?: string;
  raw_output?: string;
}

export interface TurnSourceTrace {
  turn_id: string | null;
  sources: { ref: string; characters: number; truncated: boolean }[];
  history_omitted: number;
  branch_id?: string;
  status?: "generating" | "completed" | "failed";
  context_mode?: "full_document" | "segmented";
  active_packs?: string[];
  recalled_packs?: string[];
  omitted_packs?: string[];
  static_core_characters?: number;
  created_at?: string;
  model_label?: string;
  total_characters?: number;
  est_total_tokens?: number;
  usage?: TurnPromptUsage | null;
  segments?: PromptSegment[];
  raw_system?: string;
  raw_user?: string;
  writer_raw_output?: string | null;
  suggestions?: { source: "writer" | "auxiliary" | "none"; received: number; unwrapped: number; filtered?: number };
  extractor_raw_output?: string | null;
  assistant_blocks?: Array<{ kind: string; text: string; speaker?: string }>;
  repair_attempts?: TurnRepairAttempt[];
  cg?: IllustrationApproval & { candidates: IllustrationId[] };
  error_message?: string | null;
}

export interface DevelopmentGameRuntime extends GameRuntimePort {
  createCheckpointCampaign(id: DevelopmentCheckpointId): Promise<PlayerSnapshot>;
  createCustomCheckpointCampaign(spec: WriterSandboxSpec): Promise<PlayerSnapshot>;
  getLastTurnTrace(campaignId: string): Promise<TurnSourceTrace | null>;
}

interface CheckpointSeed {
  title: string;
  opening: string;
  clock: StoryMoment;
  timeLabel?: string;
  location: WorldState["location"];
  locationLabel: string;
  visibility?: WorldState["visibility"];
  identified?: boolean;
  relationship?: WorldState["relationships"];
  calendar?: Partial<Omit<CalendarState, "clock">>;
  ending?: Partial<EndingState>;
}

function buildCheckpoint(seed: CheckpointSeed) {
  const initial = openingState();
  const visibility = seed.visibility ?? "offstage";
  const identified = visibility !== "unknown_voice" && seed.identified === true;
  const scene = { ...describeStoryMoment(seed.clock), location_label: seed.locationLabel };
  if (seed.timeLabel !== undefined) scene.time_of_day = seed.timeLabel;
  const state = WorldStateSchema.parse({
    ...initial, scene, location: seed.location, visibility, identity_known: identified,
    intro_pending: false, gate_queue: false, inventory: [], relationships: seed.relationship ?? "none",
    cg06_doorway: visibility === "face_to_face" && identified && seed.location === "courtyard",
    facts: [seed.opening],
    // Presets after the first night and the sandbox’s “旧忆已回笼” switch
    // explicitly start after the dream. Their milestone time may be the
    // checkpoint itself, so elapsed time alone cannot establish this.
    ...(seed.calendar?.milestones?.player_first_sleep && {
      host: { maps: [], notes: [], story_flags: ["first_dream_done"] },
    }),
    calendar: {
      ...calendarFor(initial), ...seed.calendar, clock: seed.clock,
      recognized_pianpian: visibility !== "unknown_voice" && (seed.calendar?.recognized_pianpian ?? identified),
    },
    ...(seed.ending && { ending: { ...endingFor(initial), ...seed.ending } }),
  });
  const situated = atFrontCourtyard(state) ? reduceEvent(state, { type: "mansion_front_entered" }) : state;
  return { state: situated, title: seed.title, opening: seed.opening };
}

const entry: CalendarState["first_entry"] = { occurred_at: storyMoment(2, 10, 19), method: "observation_transfer" };
const afterSleep = { player_first_sleep: storyMoment(2, 11, 6) };
const courtyardHistory = {
  ...afterSleep,
  pianpian_old_clothes_obtained: storyMoment(2, 11, 8),
  pianpian_cost_taken: storyMoment(2, 13, 18),
  flower_festival_grooming: storyMoment(2, 15, 18),
  flower_festival_feast: storyMoment(2, 15, 18),
  pianpian_danced: storyMoment(2, 15, 19),
  pianpian_summons_sent: storyMoment(2, 15, 20),
  pianpian_summons_attended: storyMoment(2, 15, 20),
  pianpian_original_action_completed: storyMoment(2, 15, 21),
  pianpian_illness_reported: storyMoment(2, 16, 9),
  pianpian_initial_exam: storyMoment(2, 16, 12),
  pianpian_courtyard_moved: storyMoment(2, 18, 9),
};
const onsetDate = storyDate(2, 25);
const sinceOnset = (days: number, hour: number): StoryMoment => ({ date: addStoryDays(onsetDate, days), minute_of_day: hour * 60 });
const inquiryHistory = {
  ...courtyardHistory,
  doduo_onset: sinceOnset(0, 8),
  physician_reassigned: sinceOnset(0, 9),
  report_sent: sinceOnset(1, 18),
  supplement_sent: sinceOnset(1, 18),
  report_received: sinceOnset(4, 18),
  supplement_received: sinceOnset(4, 18),
  return_order_sent: sinceOnset(4, 18),
  inquiry_order_sent: sinceOnset(4, 18),
  return_order_received: sinceOnset(7, 18),
  inquiry_order_received: sinceOnset(7, 18),
  courtyard_notified: sinceOnset(7, 18),
  courtyard_handover: sinceOnset(7, 18),
  courtyard_rules_enforced: sinceOnset(8, 7),
  chunxing_questioned: sinceOnset(8, 9),
  chunxing_statement: sinceOnset(10, 9),
  statement_received: sinceOnset(10, 10),
  pianpian_questioned: sinceOnset(10, 11),
  courtyard_guard_tightened: sinceOnset(10, 12),
  courtyard_crack_blocked: sinceOnset(10, 13),
};
const discoveredAt = storyMoment(2, 23, 18);

const writerCheckpoints = {
  W01_FIRST_NIGHT: {
    title: "痘神庙后殿 · 初夜留观", opening: "你还发着热。看院人将你领到痘神庙后殿，指了靠边的病铺。铺上叠着薄被，衣架上搭着几件旧衫。",
    clock: storyMoment(2, 10, 20), timeLabel: "夜", location: "observation_ward", locationLabel: "痘神庙后殿",
    calendar: { first_entry: entry },
  },
  W02_POX_TEMPLE_DAY11: {
    title: "痘神庙后殿 · 二月十一梦醒", opening: "昨夜梦里，扬州的旧事又回来了。你在痘神庙后殿的病铺上睁开眼。",
    clock: storyMoment(2, 11, 6), location: "observation_ward", locationLabel: "痘神庙后殿",
    calendar: { first_entry: entry, milestones: afterSleep },
  },
  W03_POX_TEMPLE_DAY12_TALK: {
    title: "痘神庙后殿 · 二月十二取扇", opening: "昨日你与林翩翩在衣架旁相认。她走得急，团扇落在筐边，两人也没约下再见的时辰。今晨看院人查过，你仍有热、没起疹，如今腕上才见几粒红点。林翩翩走进后殿来取扇，抬眼看见了你。",
    clock: storyMoment(2, 12, 14), location: "observation_ward", locationLabel: "痘神庙后殿",
    visibility: "face_to_face", identified: true,
    calendar: { first_entry: entry, milestones: { ...afterSleep, observation_inspected: storyMoment(2, 12, 7) }, inspection_result: "fever_only" },
  },
  W04_HUODE_OLD_LIN: {
    title: "火德观法事 · 老林头", opening: "你到了火德观。道人抱着法器从西厢出来，老林头穿着借来的道袍，在前廊等着一道进府。",
    clock: storyMoment(2, 13, 9), location: "huode_temple", locationLabel: "火德观",
    identified: true, calendar: { first_entry: entry, milestones: afterSleep },
  },
  W05_CITY_SHOP_INVESTIGATION: {
    title: "京城街面 · 衣饰铺", opening: "你进了衣饰铺，柜前摞着布匹。掌柜刚送走一位客人，回身收起账簿。",
    clock: storyMoment(2, 14, 14), location: "clothing_shop", locationLabel: "衣饰铺",
    identified: true, calendar: { first_entry: entry, milestones: afterSleep },
  },
  W06_DAY15_BANQUET: {
    title: "花朝小宴 · 梳妆前", opening: "你进了王府梳妆室。林翩翩在镜台前，侍女捧来她今晚献舞的衣饰。",
    clock: { date: storyDate(2, 15), minute_of_day: 1100 }, location: "prince_residence_grooming", locationLabel: "王府梳妆室",
    visibility: "face_to_face", identified: true, calendar: { first_entry: entry, milestones: afterSleep },
  },
  W07_COURTYARD_DAILY: {
    title: "王府偏院 · 当面", opening: "你按先前的约到偏院门边。林翩翩开了门，与你说起上回尚未谈定的事。",
    clock: storyMoment(2, 22, 14), location: "courtyard", locationLabel: "偏院门边",
    visibility: "face_to_face", identified: true, relationship: "considering",
    calendar: { first_entry: entry, milestones: courtyardHistory, wall: { site: "courtyard", discovered_at: null } },
  },
  W08_COURTYARD_WALL_SACHET: {
    title: "偏院外墙 · 墙缝", opening: "你摸到偏院外墙的旧缝。砖后有人说话，你听出是林翩翩。",
    clock: discoveredAt, location: "courtyard_outer_wall", locationLabel: "偏院外墙",
    visibility: "behind_wall", identified: true, relationship: "considering",
    calendar: { first_entry: entry, milestones: courtyardHistory, wall: { site: "courtyard", discovered_at: discoveredAt } },
  },
  W09_INQUIRY_TIGHTENED: {
    title: "偏院外墙 · 门禁已紧", opening: "偏院门口添了当值的人，外墙那条旧缝也已封上。你站在墙边，听见林翩翩压低了声音。",
    clock: sinceOnset(10, 14), location: "courtyard_outer_wall", locationLabel: "偏院外墙",
    visibility: "behind_wall", identified: true, relationship: "considering",
    calendar: {
      first_entry: entry, milestones: inquiryHistory, wall: { site: "blocked_courtyard", discovered_at: discoveredAt },
      inquiry: { basis: { kind: "original" }, verified_at: sinceOnset(1, 18), original_records: {
        summons_attended: courtyardHistory.pianpian_summons_attended,
        illness_reported: courtyardHistory.pianpian_illness_reported,
        courtyard_moved: courtyardHistory.pianpian_courtyard_moved,
      } },
    },
  },
  W10_DEPARTURE_FERRY_FATE: {
    title: "北京城外 · 渡口", opening: "你和林翩翩已经离开王府。渡口的船还靠着岸，她仍发着热。",
    clock: storyMoment(3, 23, 6), location: "outside_beijing", locationLabel: "北京城外渡口",
    visibility: "face_to_face", identified: true, relationship: "agreed",
    calendar: { first_entry: entry, milestones: courtyardHistory },
    ending: { left_estate: true, health: "ill_at_risk" },
  },
  W11_RECONCILIATION: {
    title: "江南水岸 · 客舍", opening: "你和林翩翩乘船到了江南，在水边的客舍歇下。她的病已稳住，有些旧话还没说完。",
    clock: storyMoment(4, 2, 9), location: "outside_beijing", locationLabel: "江南水岸客舍",
    visibility: "face_to_face", identified: true, relationship: "completed",
    calendar: { first_entry: entry, milestones: courtyardHistory },
    ending: {
      left_estate: true, departed_via: "boat", together: true, health: "risk_resolved", outcome: "HE",
      phase: "reconciliation", duoduo: "illness", duoduo_news_known: true, safe_reunion: true,
    },
  },
} satisfies Record<string, CheckpointSeed>;

/** Synthetic prehistory for integration and author review. Each opening describes only
 * what the player already knows at this point, before the first generated reply. */
export function developmentCheckpoint(id: DevelopmentCheckpointId) {
  if (id !== "S02" && id !== "S03" && id !== "S03_known_voice") {
    if (typeof id === "string" && Object.hasOwn(writerCheckpoints, id)) {
      return buildCheckpoint(writerCheckpoints[id]);
    }
    throw new GameRuntimeError(failure("INVALID_INPUT"));
  }
  const atDoor = id === "S02";
  const heardKnownVoice = id === "S03_known_voice";
  const opening = atDoor
    ? "你按回帖约定到偏院门边归还旧物。门开着，林翩翩站在门内，你看得清她的脸。"
    : heardKnownVoice
      ? "你站在偏院门外。隔着关紧的门，你听见说话声，认出是林翩翩的声音。"
      : "你站在偏院门外。隔着关紧的门，你听见里面有人说话，还分辨不出是谁。";
  const state: WorldState = {
    ...openingState(),
    scene: { lunar_date: "顺治六年三月十二", time_of_day: "午后", location_label: atDoor ? "偏院门边" : "偏院门外" },
    location: atDoor ? "courtyard" : "courtyard_outer_wall",
    visibility: atDoor ? "face_to_face" : heardKnownVoice ? "behind_wall" : "unknown_voice",
    identity_known: atDoor || heardKnownVoice,
    intro_pending: false, gate_queue: false, inventory: [], cg06_doorway: atDoor,
    facts: [opening],
  };
  const title = atDoor ? "开发检查点 · 偏院当面" : heardKnownVoice ? "开发检查点 · 隔门辨声" : "开发检查点 · 隔门听声";
  return { state, title, opening };
}

function invalidSandbox(message: string): never {
  throw new GameRuntimeError({ ...failure("INVALID_INPUT"), message });
}

const sandboxMessages: Readonly<Record<string, string>> = {
  month: "农历月份须在二月至四月之间。",
  day: "这个农历日期不存在。顺治六年三月只有二十九日。",
  time_of_day: "时段无法识别。可填写清晨、上午、午后等时段，或巳正二刻、14:30 这样的时刻。",
  location: "请选择工作台列表中的地点。",
  location_label: "请填写有效的地点名称。",
  title: "请填写有效的存档标题。",
  visibility: "请选择工作台列表中的可见性。",
  identity_known: "请确认是否已辨明身份。",
  relationships: "请选择工作台列表中的关系阶段。",
  milestones: "请检查沙盒的剧情节点勾选。",
  opening_premise: "请填写可公开给玩家看的开场前史。",
};

export function customCheckpoint(spec: WriterSandboxSpec) {
  const parsed = writerSandboxSchema.safeParse(spec);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    invalidSandbox(typeof field === "string" && Object.hasOwn(sandboxMessages, field)
      ? sandboxMessages[field]! : "沙盒设置包含无法识别的内容。请检查配态表单。");
  }
  const { month, day, time_of_day, location, location_label, visibility, identity_known, relationships, milestones, opening_premise } = parsed.data;
  const clock = { date: storyDate(month, day), minute_of_day: storyMinuteForLabel(time_of_day)! };
  const inCourtyard = location === "courtyard" ||
    (location === "courtyard_outer_wall" && !isMainResidenceWall(location, location_label));
  const wallSite = milestones?.courtyard_tightened ? "blocked_courtyard" : inCourtyard ? "courtyard" : "main_residence";
  const checkpoint = buildCheckpoint({
    title: parsed.data.title ?? "编剧沙盒", opening: opening_premise,
    clock, timeLabel: time_of_day, location, locationLabel: location_label, visibility, identified: identity_known, relationship: relationships,
    calendar: {
      milestones: {
        ...(milestones?.player_first_sleep && { player_first_sleep: clock }),
        ...(milestones?.doduo_onset && { doduo_onset: clock }),
        ...(milestones?.courtyard_tightened && { courtyard_guard_tightened: clock }),
      },
      wall: milestones?.wall_discovered
        ? { site: wallSite, discovered_at: clock, discovered_place: wallSite === "main_residence" ? "west_wall_south" : "separate_courtyard_wall" }
        : { site: wallSite, discovered_at: null },
      recognized_pianpian: milestones?.recognized_pianpian || identity_known,
    },
    ...(milestones?.left_estate && { ending: { left_estate: true } }),
  });
  const publicFields = [
    ["存档标题", checkpoint.title], ["地点名称", checkpoint.state.scene.location_label], ["开场前史", checkpoint.opening],
  ] as const;
  for (const [field, text] of publicFields) {
    try {
      assertCheckpointTextVisible(text, checkpoint.state);
    } catch (error) {
      if (!(error instanceof InvalidProposal)) throw error;
      if (error.message === "Checkpoint reveals an unknown identity") {
        invalidSandbox(`身份尚未辨明，请把${field}中的姓名或可辨身份称谓改成匿名描述。`);
      }
      if (error.message === "Face is out of sight") {
        invalidSandbox(`当前不可见人物面容，请改写${field}中的面容或神态描写。`);
      }
      invalidSandbox(`请从${field}中移除幕后规则或内部术语，只保留玩家可知的内容。`);
    }
  }
  return checkpoint;
}
