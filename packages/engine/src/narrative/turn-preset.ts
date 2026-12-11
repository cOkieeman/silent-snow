import { LocationSchema, SceneMethodSchema, type CalendarEvent, type CalendarMilestone, type StoryContext } from "@xueluo/contracts/internal";
import { VisibilitySchema } from "@xueluo/contracts";
import { assertCurrentCalendarEvent, calendarDue, calendarFor, calendarHas, getStoryMoment, InvalidCalendarEvent, isMainResidenceWall, isTempleRearHall,
  mayMeetPianpian, reduceCalendarEvent, shelterTransferWindowOpen } from "../domain/calendar.js";
import { playerSleepAuthorization } from "../domain/fast-forward.js";
import { insideMainMansion } from "../domain/mansion.js";
import { awaitingBanquetExit, banquetNight } from "../domain/banquet.js";
import { canEavesdrop, gateRisk } from "../domain/rules.js";

type State = StoryContext["state"];

function previewCalendarEvent(state: State, event: CalendarEvent): State | undefined {
  try {
    assertCurrentCalendarEvent(state, event);
    return reduceCalendarEvent(state, event);
  } catch (error) {
    if (error instanceof InvalidCalendarEvent) return undefined;
    throw error;
  }
}

function movementOptions(state: State) {
  const options: Extract<CalendarEvent, { type: "scene_moved" }>[] = [];
  for (const location of LocationSchema.options) {
    if (location === state.location) continue;
    for (const method of SceneMethodSchema.options) {
      if (method === "travel") continue;
      if (method === "shelter_transfer" && !shelterTransferWindowOpen(state)) continue;
      const event = { type: "scene_moved", location, method } as const;
      if (previewCalendarEvent(state, event)) options.push(event);
    }
  }
  return options;
}

const gateGuidance = [
  "靠近、排队、受查、回应官差都可以留在原地。官差尚未收到答案时，问完停下；已答则接写官差听到答话后的反应。不要替知宥作答。",
  "走几步、回答姓名来处和等待官差开口本身不需要判定。确实另有玩家想做的冒险行动，且成败不同才提议检定。",
  "初十仅可能发热。不能因脸红、发冷或玩家强装镇定就凭空发现疹子。是否起疑依眼前查验及已经锁定的判定。",
  "官差若建议转送，留一次让玩家自己上车、拒绝或另想办法的机会。只等官差或只回答姓名都不表示同意转送。",
  '仅发热、已接受转送而且确实到庙交接时，用 {"type":"scene_moved","location":"observation_ward","method":"observation_transfer"}。公开叙述写明板车到庙并交给看院人。仅上车、仍在途中时暂不填写地点变化。',
  "实际交接后可先收住，落簿问话也可接在这个回合。看院人问话时可由旁白交代身份，对白省略 speaker；把回答留给知宥。",
  '实际确认正常放行并已进城时，用 {"type":"scene_moved","location":"city_street","method":"city_admitted"}；守卫问话、招手上前或玩家打算进城都还没有放行。',
];

const wardGuidance = [
  "看院人可以落簿问话、照料和交待门规。没有需要玩家回答的问题或有影响的选择时，用 free_action，避免重复确认姓名和已做过的动作。",
  "看院人问话可直接写入带归属的旁白，也可以交代身份后用对白并省略 speaker。不要把看院人标作守卫或身份不明。",
  "痘神庙前殿烧香，后殿的病铺和衣架同处一室。从铺边走到衣架旁不记转场。旧档的东偏院和晾衣处都从后殿接续。",
  "看院人每天早晨来后殿看一次红疹与发热。入庙时即告知晨检见痘当天送出城。十一日晨检仍有热无疹继续留观，十一日白日晨检过后发现痘疹；十二日早上若仍在后殿，晨检查见痘疹当即送往城外旧场院。只记本人在场的实际晨检，不补记离庙期间的检查。",
  "实际晨检用 observation_inspected，inspection_result 依当晨所见填 fever_only（无疹仍热）、rash（见疹）或 recovered（无疹退烧）。十二晨及以后当晨见疹才在当日转送，抵达收容场院并交接才记 shelter_transfer；无疹退热准入城，无疹仍热继续留观。",
  "夜间看院人守门，没有例行查房。玩家授权夜间尝试离庙后，若大门离院检定成功、正文已到庙外，用 scene_moved / travel 记城内实际去处。失败照锁定后果，不能记已离庙。",
];

const courtyardGuidance = [
  "当面照当前可见内容写。隔墙只写声音、实际听见的话和墙外所见；不补院内镜头、私记、未收到的消息或未经确认的人名。与门上人、春杏等其他人物交谈不使用 scene_contact。",
  "calendar.default_candidates 只是待检查的时间节点。发报、抵达、回令、交接和实施分别落账。未真正得到消息时可以写外部动静和自由行动，不能用 player_observed 或 npc_learned 暗填未证实的情报。",
  "旧缝封堵后仍可按实际距离判断能否听见声音；不能把它写成还能递物。",
];

type MilestoneEvent = Extract<CalendarEvent, { type: "calendar_milestone" }>;

const estateStages: ReadonlyArray<{ milestones: readonly CalendarMilestone[]; guidance: string }> = [
  {
    milestones: ["return_order_received", "inquiry_order_received", "courtyard_notified", "courtyard_handover"],
    guidance: "回令、调查令分别在实际送到时记账。傍晚才通知偏院和交接钥匙、供给、照护与守门。来打听、见到人影或知道消息在路上不能算送达。交接不等于新门规已执行。",
  },
  {
    milestones: ["courtyard_rules_enforced", "chunxing_questioned"],
    guidance: "新门规从当值人实际开始核对时记账。春杏在主府受到提讯是另一件事，知宥只知道当场所见或确实收到的消息。",
  },
  {
    milestones: ["chunxing_statement", "statement_received", "pianpian_questioned", "courtyard_guard_tightened", "courtyard_crack_blocked"],
    guidance: "成供、受命人实际收到、问翩翩、加强看管依次成立。最后只有柜子实际贴墙封住偏院现存裂缝，才记封缝。可分别记录已经发生的后台事件，正文只交代知宥实际所见所闻，不能替他看供词或墙内搬柜。",
  },
];

function focusEstateCalendar(state: State, due: ReturnType<typeof calendarDue>) {
  for (const { milestones, guidance } of estateStages) {
    if (!due.some(({ milestone }) => milestones.includes(milestone))) continue;
    // A preview enumerates legal proposals for the prompt. It never changes the live state.
    let preview = state;
    const events: MilestoneEvent[] = [];
    for (const milestone of milestones) {
      const event: MilestoneEvent = { type: "calendar_milestone", milestone };
      const next = previewCalendarEvent(preview, event);
      if (!next) continue;
      events.push(event);
      preview = next;
    }
    const [event, ...following] = events;
    if (event) return { event, guidance, ...(following.length ? { following } : {}) };
  }
}

function departureFocus(ctx: StoryContext) {
  const { state, command } = ctx;
  if (command.command_type !== "player_action" || !state.ending?.left_estate ||
      state.ending.departed_via || state.ending.health === "dead") return;

  return {
    example: { type: "pianpian_departed", via: "gate", together: true, evidence_from_block: 1 },
    guidance: "陆路实际通过城界才算离京。水路须船已启行，登船或停泊等候还不算离京。",
  };
}

export function buildTurnPreset(ctx: StoryContext) {
  const { state, command, decision } = ctx;
  const type = command.command_type;
  const withoutChanges = { scene_moves: [], scene_contacts: [] };
  if (type === "ooc_question") return { ...withoutChanges, guidance: ["只回复场外问题。blocks 只含 ooc_answer，events 为空。"] };

  if (state.ending?.outcome) {
    return { ...withoutChanges, guidance: ["结局已确定。只延续已经成立的结局及生活事实。除本轮实际完成的 reconciliation_spoken，不提新事件。"] };
  }

  const guidance: string[] = [];
  const { date, minute_of_day: minute } = getStoryMoment(state);
  if (state.response_point.type === "npc_question_pending") {
    guidance.push("本轮输入可包含给上一问的直接答复。不要复述上一问；只在 NPC 确实另问了一个需要本人回答的新问题时设置新的 npc_question_pending。");
  }
  if (state.location === "yongding_gate") guidance.push(...gateGuidance);
  const inRearHall = isTempleRearHall(state.location, state.scene.location_label);
  if (inRearHall) guidance.push(...wardGuidance);
  if (state.location === "courtyard" || state.location === "courtyard_outer_wall") guidance.push(...courtyardGuidance);
  const theaterVisit = state.location === "theater" && date.month === 2 && date.day === 14;
  if (theaterVisit) guidance.push("只记戏院当场见闻。春杏报戏或认人是普通配角交谈。帐前听声和进帐当面分别按实际接触程度记账。北京台上的京剧与扬州回忆里的影子戏分开。");
  const atResidenceGate = (state.location === "prince_residence_doorway" && !insideMainMansion(state)) ||
    isMainResidenceWall(state.location, state.scene.location_label);
  if (atResidenceGate) guidance.push("府门报名、留下回话地点是外头发生的事。没有实际进门或与翩翩接触就不填转场或 scene_contact。春杏的当面捎话只在实际遇见并送达时记所见所闻。");
  const possibleBanquetReturn = atResidenceGate && date.month === 2 && date.day === 15 && minute >= 20 * 60 &&
    calendarFor(state).wall.site === "main_residence" && !calendarHas(state, "pianpian_summons_sent");
  if (possibleBanquetReturn) guidance.push('十五夜候召时实际由主府裂缝进主院，用 scene_moved / travel 和 prince_residence。先记实际初见墙缝、推开松砖，再记确已抵达和接触。主院不等于迁院后的偏院。');
  const departure = departureFocus(ctx);
  const risk = decision ? undefined : gateRisk(state, command);
  const contacts = VisibilitySchema.options.flatMap(mode => {
    if (mode === state.visibility && !(mode === "face_to_face" && !state.identity_known)) return [];
    // Presets highlight expected encounters. Free encounters are extracted directly from the draft.
    if (mode !== "offstage" && type === "continue_narration") return [];
    if (mode === "face_to_face" && state.visibility !== "face_to_face" && !mayMeetPianpian(state) &&
        !(state.location === "courtyard" && (state.cg06_doorway || calendarHas(state, "pianpian_courtyard_moved")))) return [];
    if ((mode === "behind_wall" || mode === "unknown_voice") && !theaterVisit &&
        !["courtyard", "courtyard_outer_wall", "prince_residence_doorway"].includes(state.location)) return [];
    const event = { type: "scene_contact", mode } as const;
    return previewCalendarEvent(state, event) ? [event] : [];
  });
  const atCourtyard = state.location === "courtyard" || state.location === "courtyard_outer_wall";
  const atEstate = atCourtyard || state.location.startsWith("prince_residence");
  const due = (atEstate || inRearHall) && type === "player_action" ? calendarDue(state) : [];
  const calendarFocus = focusEstateCalendar(state, due);
  const calendarEvents: MilestoneEvent[] = atCourtyard
    ? due.flatMap(({ milestone }) => milestone !== "doduo_onset" ? [{ type: "calendar_milestone", milestone }] : []) : [];
  if (type === "player_action" && date.month === 2 && (date.day === 13 || date.day === 14) && insideMainMansion(state)) {
    guidance.push("火德观道人入府做法事，按手册 5.5 和人物附件演父女照面。法事开始与散场见礼分开记录；知宥亲见或实际听人转述才记入他的见闻。");
    for (const key of ["huode_rite", "laolintou_met_pianpian"] as const) {
      if (due.some(({ milestone }) => milestone === key)) calendarEvents.push({ type: "calendar_milestone", milestone: key });
    }
  }
  if (atEstate && type === "player_action") {
    const onset = { type: "calendar_milestone", milestone: "doduo_onset" } as const;
    if (previewCalendarEvent(state, onset)) calendarEvents.push(onset);
  }
  if (inRearHall && due.some(({ milestone }) => milestone === "observation_inspected")) {
    for (const inspection_result of ["fever_only", "rash", "recovered"] as const) {
      const event = { type: "calendar_milestone", milestone: "observation_inspected", inspection_result } as const;
      if (previewCalendarEvent(state, event)) calendarEvents.push(event);
    }
  }
  if (type === "player_action" && !calendarHas(state, "player_first_sleep")) {
    const sleep = { type: "calendar_milestone", milestone: "player_first_sleep" } as const;
    if (playerSleepAuthorization(command.payload.text, getStoryMoment(state).minute_of_day)) calendarEvents.push(sleep);
  }
  const moves = type === "player_action" ? movementOptions(state) : [];
  if (type === "player_action" && possibleBanquetReturn) {
    moves.push({ type: "scene_moved", method: "travel", location: "prince_residence" });
  }
  if (type === "player_action" && inRearHall && (minute >= 20 * 60 || minute < 6 * 60) && decision?.succeeded) {
    moves.push({ type: "scene_moved", method: "travel", location: "city_street" });
  }
  return {
    ...(calendarFocus ? { calendar_focus: calendarFocus } : {}),
    ...(banquetNight(state) || awaitingBanquetExit(state) ? { banquet_scene: state.banquet_scene ?? {},
      ...(ctx.banquet_check ? { locked_banquet_check: ctx.banquet_check } : {}) } : {}),
    guidance,
    // These are preconditions checked against the current world. Actual action and prose are still required.
    scene_moves: moves,
    scene_contacts: contacts,
    ...(risk ? { gate_risk: risk } : {}),
    ...(departure ? { departure_focus: departure } : {}),
    ...(calendarEvents.length ? { calendar_events: calendarEvents } : {}),
    ...(type === "player_action" && !decision && canEavesdrop(state, command)
      ? { eavesdropping_decision: { kind: "gate_eavesdropping", difficulty_dc: 10, specialty_key: "cunning" } }
      : {}),
  };
}
