import { ResponsePointSchema, StoryBlockSchema, SuggestedActionSchema } from "@xueluo/contracts";
import type { ResponsePoint, StoryBlock } from "@xueluo/contracts";
import { CalendarMilestoneSchema, NarrativeProposalSchema, PublicNpcRoleSchema } from "@xueluo/contracts/internal";
import type { NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { canEavesdrop, GATE_RULE, usefulOrdinaryRoll } from "./rules.js";
import { reduceEvent } from "./reducer.js";
import { assertBanquetCheck, awaitingBanquetExit, banquetNight, insideBanquet, InvalidBanquetEvent, onBanquetShore } from "./banquet.js";
import { approveWineBeat, missedWineAftermath, wineReunionAvailable } from "./banquet-wine.js";
import { assertCurrentCalendarEvent, calendarFor, calendarHas, getStoryMoment, hasRecognizedPianpian, InvalidCalendarEvent,
  isTempleRearHall, MissingLegacyMilestonePrerequisite, shelterTransferWindowOpen, templeMoveLabel } from "./calendar.js";
import { compareStoryDates, storyTimeMismatch } from "./story-clock.js";
import { fastForwardBudget, maxPlayerActionMinutes, narratesPlayerSleep, playerSleepAuthorization } from "./fast-forward.js";
import { checkFastForwardBoundary, narratedMinutes, writerWait } from "./fast-forward-boundary.js";
import { approvesEndingEvent, normalizePendingReconciliation, ReconciliationProposalError } from "./ending-evidence.js";
import { unresolvedDepartureRisk } from "./ending.js";
import { frontCourtyardArrival, insideMainMansion, InvalidMansionEvent, ordinaryDayVisitWindow } from "./mansion.js";
import { assertMansionEvidence, assertObservedAppearance, crossedIntoNamedFrontCourt, observerDoorwaySide, pursuingLockedObstacle, sightedWall, wallActuallyOpened, wallOpeningEstablished, witnessedDayVisit, witnessedDispatch } from "./mansion-evidence.js";

import { illustrations } from "./scene-illustrations.js";
import { summarizeZodIssues } from "../narrative/diagnostics.js";

export class InvalidProposal extends Error {
  constructor(message: string, readonly internalReason = message) { super(message); }
}

export class UnavailableNpcKnowledge extends InvalidProposal {
  constructor(readonly eventIndex: number) { super("Knowledge lacks a source"); }
}

export const trackedKnowledgeNpcs = ["pianpian", "guard"] as const;
export function canRecordNpcKnowledge(state: WorldState, npc: string): boolean {
  return npc === "pianpian" && state.visibility !== "offstage" ||
    npc === "guard" && state.location === "yongding_gate";
}

const internalTerms = [
  ...CalendarMilestoneSchema.options, ...Object.values(illustrations).map(cg => cg.observed),
  "default_candidates", "next_default_candidate", "doduo_onset_window", "calendar_milestone", "inquiry_verified", "original_records", "milestone_ids", "story_time_advanced", "reconciliation_notes",
  "cg_conditions", "future_events", "narrator_notes", "short_action_time_limit_minutes", "action_time_limit_minutes", "turn_preset", "calendar_events", "scene_moves",
  "scene_contacts", "eavesdropping_decision", "question_from", "last_dialogue", "fast_forward_question_option", "calendar_focus", "departure_focus",
  "evidence_from_block", "writer_issue", "player_agency", "unauthorized_transition", "wall_crack", "passage_fact", "快进时限", "后台节点",
  "shared_knowledge", "publicly_known", "previously_disclosed", "幕后人物记忆", "waited_minutes",
  "active_stage", "stage_expression_set", "prompt_trace", "raw_system", "raw_user", "repair_attempts",
  "suggested_actions", "language_repairs", "latin_words", "npc_knowledge_options", "minutes_until_next_dawn",
  "source_refs", "event_choices", "fast_forward_limit_minutes", "departure_evidence", "reconciliation_spoken",
  "departure_care_window", "pianpian_cared_for", "care_received", "death_cause",
  "pianpian_expression", "context_mode", "est_total_tokens", "inspection_result",
  "banquet_", "qianhai_", "mansion_", "beast_vision", "doorway_side", "mansion_side", "front_courtyard_seen", "day_visits",
  "current_visit", "private_talk", "current_talk_start", "gate_reports", "guards_returned_at", "report_index",
  "wall_opened", "wall_discovered", "discovered_at", "discovered_place", "opened_at", "west_wall_south",
  "separate_courtyard_wall", "主持用王府记录",
  "主持用宴酒记录", "banquet_wine", "cart_seen", "prop_received", "stores_seen", "guard_recognized", "plan_exposed",
  "plan_blocked", "plan_completed", "joint_deaths", "gate_question", "gate_cleared",
];
export const pianpianName = /林翩翩|翩翩|林姑娘|林氏|林悔儿|pianpian/iu;
const privateReflection = (note: string) => Array.from(note.replace(/[\p{P}\p{Z}\s]/gu, "")).length >= 5;
const reservedPhrases = [
  "Reflection", "主持私记", "私用索引", "00_开团与主持手册.md", "01_人物.md", "02_原作文本.md",
  "03_编剧补充规则.md", "04_原文世界书.json",
  "王府图/主持用", "王府图\\主持用", "豫王府平面图_主持全图", "豫王府平面图_按需显图",
];
type PublicScope = "response_point" | "fact" | "decision";

function rejectPrivate(scope?: PublicScope): never {
  const message = "Private narrative material";
  throw new InvalidProposal(message, scope ? `${message} (${scope})` : message);
}

function assertIdentityVisible(text: string, state: WorldState, scope?: PublicScope): void {
  if (!state.identity_known && state.visibility !== "offstage" && pianpianName.test(text)) rejectPrivate(scope);
}

function assertPublicPhrases(text: string, privatePhrases: readonly string[], scope?: PublicScope): void {
  const lower = text.toLowerCase();
  if (internalTerms.some(term => lower.includes(term)) ||
      privatePhrases.some(phrase => phrase.length >= 2 && lower.includes(phrase.toLowerCase()))) {
    rejectPrivate(scope);
  }
}

function describesUnseenFace(text: string): boolean {
  const unseenFace = /(?:她|翩翩|门内的人|墙后的人).{0,6}(?:垂眸|垂眼|低眉|抬起眼|眼圈.{0,2}红|眼神|眼眸|神色|脸上露出|侧脸|嘴角)/u;
  return text.split(/[。！？\n]/u).some(sentence =>
    unseenFace.test(sentence) && !/看不见|看不清|无法看见|想起|回忆/u.test(sentence));
}

export function assertCheckpointTextVisible(text: string, state: WorldState): void {
  assertPublicPhrases(text, reservedPhrases);
  if (!state.identity_known && pianpianName.test(text)) throw new InvalidProposal("Checkpoint reveals an unknown identity");
  if (state.visibility !== "face_to_face" && describesUnseenFace(text)) throw new InvalidProposal("Face is out of sight");
}

function assertVisible(text: string, context: StoryContext, scope?: PublicScope): void {
  const { state, history, command } = context;
  const playerWords = "text" in command.payload ? command.payload.text : "";
  const known = history.map((block) => block.text).join("\n") + "\n" + playerWords;
  const shared = new Set([...state.facts, ...(state.shared_knowledge ?? []), ...(context.previously_disclosed ?? [])]);
  const undisclosed = Object.values(state.knowledge).flat().filter(value => !shared.has(value) && !known.includes(value));
  assertPublicPhrases(text, [...state.reflection.filter(privateReflection), ...undisclosed, ...reservedPhrases], scope);
}

const suggestionMeta = /剧透|幕后|主持私记|内置规则|触发条件|解锁|插图|命运骰|终局|结局|好感度/u;

export function canShowSuggestedAction(text: string, state: WorldState): boolean {
  if (suggestionMeta.test(text) || state.ending?.phase === "finished" ||
      (pianpianName.test(text) && (state.visibility === "unknown_voice" || !hasRecognizedPianpian(state)))) return false;
  if ((state.visibility === "unknown_voice" || state.visibility === "behind_wall") && describesUnseenFace(text)) return false;
  try {
    assertPublicPhrases(text, [...reservedPhrases, ...state.reflection.filter(privateReflection)]);
    return true;
  } catch (error) {
    if (!(error instanceof InvalidProposal)) throw error;
    return false;
  }
}

function approveSuggestedActions(raw: unknown, context: StoryContext, state: WorldState, warn?: (reason: string) => void): string[] {
  if (!Array.isArray(raw)) {
    warn?.(raw === undefined ? "本轮没有生成推荐行动。" : "推荐行动格式无效，已忽略。");
    return [];
  }
  const actions = new Set<string>();
  let discarded = false;
  for (const item of raw.slice(0, 12)) {
    const parsed = SuggestedActionSchema.safeParse(typeof item === "string" ? item.trim() : item);
    if (!parsed.success || actions.has(parsed.data) || !canShowSuggestedAction(parsed.data, state) || actions.size === 3) {
      discarded = true;
      continue;
    }
    try {
      assertVisible(parsed.data, context);
      assertVisible(parsed.data, { ...context, state });
      actions.add(parsed.data);
    } catch (error) {
      if (!(error instanceof InvalidProposal)) throw error;
      discarded = true;
    }
  }
  if (discarded || raw.length > 12) warn?.("已过滤不合规格或超出公开信息范围的推荐行动。");
  return [...actions];
}

// A farewell can be listed before its dialogue by the extractor. Preserve all other event boundaries.
function recordBeforeFarewell(events: NarrativeProposal["events"], state: WorldState) {
  if (state.visibility === "offstage") return events;
  const exit = events.findIndex(event => event.type === "scene_contact" && event.mode === "offstage");
  if (exit < 0) return events;
  let end = exit + 1;
  for (const event of events.slice(end)) {
    if (event.type !== "npc_reflected" && !(event.type === "npc_learned" && event.npc === "pianpian")) break;
    end++;
  }
  return [...events.slice(0, exit), ...events.slice(exit + 1, end), events[exit]!, ...events.slice(end)];
}

function displaySpeaker(speaker: NonNullable<NarrativeProposal["blocks"][number]["speaker"]>, state: WorldState): NonNullable<StoryBlock["speaker"]> {
  if (speaker === "player") throw new InvalidProposal("Narrator spoke for the player");
  if (speaker === "guard") return { display_name: "守卫", speaker_id: speaker, identity_confirmed: true };
  if (speaker === "pianpian" && state.identity_known) {
    return { display_name: "林翩翩", speaker_id: speaker, identity_confirmed: true };
  }
  if (speaker === "unknown" || speaker === "pianpian" || state.visibility === "unknown_voice" || state.visibility === "behind_wall") {
    return { display_name: "未知声源", identity_confirmed: false };
  }
  return { display_name: speaker, identity_confirmed: true };
}

function questionFor(point: NarrativeProposal["response_point"], blocks: NarrativeProposal["blocks"], state: WorldState): NarrativeProposal["response_point"] {
  if (point.type !== "npc_question_pending") return point;
  const { asker_display_name: label, ...question } = point;
  let index = blocks.length - 1;
  while (index >= 0 && !blocks[index]!.text.includes(point.question)) index--;
  const anchor = index >= 0 ? blocks[index] : blocks.filter(block => block.kind === "dialogue").at(-1);
  const speaker = anchor?.speaker;
  if (speaker) return { ...question, asker_display_name: displaySpeaker(speaker, state).display_name };
  if (!label) return question;
  if (pianpianName.test(label) && !state.identity_known) return { ...question, asker_display_name: "未知声源" };
  const attribution = index >= 0 ? blocks.slice(Math.max(0, index - 1), index + 1) : blocks;
  if ((label === "守卫" || label === "未知声源" || PublicNpcRoleSchema.safeParse(label).success ||
      (label === "林翩翩" && state.identity_known)) && attribution.some(block => block.text.includes(label))) {
    return { ...question, asker_display_name: label };
  }
  return question;
}

export function lockedTutorialProposal(decision: StoryContext["decision"]): NarrativeProposal | undefined {
  if (decision?.rule_ref !== GATE_RULE || decision.raw_roll === null) return undefined;
  return {
    blocks: decision.succeeded ? [
      { kind: "narration", text: "高个朝前面望了望。「这么冷的天，怎么还挨个看？」" },
      { kind: "narration", text: "矮个压低了声音。「旗里怕出痘呀。我听人说，真出了痘，旗人十个里头要死八九个，汉人也要死三四个。城门上这才加了一道查验。」" },
      { kind: "narration", text: "高个搓了搓手。「我家老二发过，亏得熬过来了。」队伍还在原地。你打算怎么做？" },
    ] : [
      { kind: "narration", text: "风一阵紧过一阵，后半句话叫风声盖住了。等你再侧过耳去，两个人已经收了声。前头守卫还在查验，你仍站在队伍里。你打算怎么做？" },
    ],
    events: [], response_point: { type: "free_action" }, sources: [GATE_RULE],
  };
}

export function approveNarrative(context: StoryContext, raw: unknown, warn?: (reason: string) => void): {
  proposal: NarrativeProposal; events: WorldEvent[]; response: ResponsePoint; suggested_actions?: string[];
} {
  const parsed = NarrativeProposalSchema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidProposal("Malformed narrative", `Malformed narrative: ${summarizeZodIssues(parsed.error.issues)}`);
  }
  const proposal = normalizePendingReconciliation(parsed.data);
  const response = ResponsePointSchema.safeParse(proposal.response_point);
  if (!response.success) throw new InvalidProposal("Malformed response point");
  const { state, command, decision } = context;
  const isOoc = command.command_type === "ooc_question";
  const forward = command.command_type === "fast_forward";
  const forwardLimit = forward ? fastForwardBudget(state, command.payload.minutes) : 0;
  const playerAction = command.command_type === "player_action";
  const publicText = proposal.blocks.map((block) => block.text).join("\n");
  assertVisible(publicText, context);
  if (forward) {
    if (forwardLimit <= 0) throw new InvalidProposal("Fast forward has no authorization");
    const boundaryError = checkFastForwardBoundary(proposal);
    if (boundaryError) throw new InvalidProposal(boundaryError);
  }
  if (proposal.response_point.type === "npc_question_pending") {
    if (!proposal.response_point.question.trim()) throw new InvalidProposal("Empty pending question");
    assertVisible(proposal.response_point.question, context, "response_point");
  }
  if (proposal.blocks.some((block) => isOoc ? block.kind !== "ooc_answer" : !["narration", "dialogue"].includes(block.kind))) {
    throw new InvalidProposal("Engine-owned block kind");
  }
  if (proposal.blocks.some(block => block.speaker === "player")) throw new InvalidProposal("Narrator spoke for the player");
  const tutorial = lockedTutorialProposal(decision);
  const assertTurnIdentity = (at: WorldState) => {
    assertIdentityVisible(publicText, at);
    if (proposal.response_point.type === "npc_question_pending") {
      assertIdentityVisible(proposal.response_point.question, at, "response_point");
    }
  };
  if (isOoc || proposal.decision || tutorial) assertTurnIdentity(state);
  if (isOoc) {
    if (proposal.decision || proposal.events.length || proposal.presentation?.length) {
      throw new InvalidProposal("Out-of-character answer changes story");
    }
    return { proposal, events: [], response: state.response_point };
  }
  if (state.ending?.outcome && (proposal.decision ||
      proposal.events.some(event => event.type !== "reconciliation_spoken"))) {
    throw new InvalidProposal("Epilogue cannot rewrite the established outcome");
  }
  if (proposal.decision) {
    if (decision || proposal.events.length || command.command_type !== "player_action") throw new InvalidProposal("Unexpected decision");
    if (state.banquet_wine?.gate_question && !state.banquet_wine.gate_cleared &&
        state.response_point.type === "npc_question_pending" && /(?:出府|通行|放行|盘问|来由|府门|应答)/u.test(proposal.decision.action_summary)) {
      throw new InvalidProposal("The routine banquet gate answer requires no roll");
    }
    try { assertBanquetCheck(state, proposal.decision); }
    catch (error) {
      if (error instanceof InvalidBanquetEvent) throw new InvalidProposal("Invalid banquet check", error.message);
      throw error;
    }
    if (proposal.decision.kind === "gate_eavesdropping" && !canEavesdrop(state, command)) {
      throw new InvalidProposal("Teaching preconditions not met");
    }
    if (proposal.decision.kind === "ordinary") {
      if (!usefulOrdinaryRoll(proposal.decision, state.player_specialty)) throw new InvalidProposal("Roll cannot affect the outcome");
      for (const clue of [proposal.decision.action_summary, proposal.decision.success_stakes, proposal.decision.failure_stakes]) {
        assertVisible(clue, context, "decision");
        assertIdentityVisible(clue, state, "decision");
      }
      return { proposal, events: [], response: state.response_point };
    }
    // The result of the teaching check is still hidden. The same source gives its pre-roll setup.
    const preview: NarrativeProposal = {
      ...proposal, blocks: [{ kind: "narration", text: "前面两个人说着话。风声和队伍里的人声盖住了几句，得侧耳才能听清。" }],
      presentation: [],
    };
    return { proposal: preview, events: [], response: state.response_point };
  }
  if (tutorial) {
    const events: WorldEvent[] = [{ type: "tutorial_used" }, { type: "response_point_set", response_point: tutorial.response_point }];
    if (decision?.succeeded) events.unshift({ type: "player_observed", fact: "城门因畏痘加查。队中人转述，已出痘者中旗人十之八九、汉人十之三四未能熬过。" });
    return { proposal: tutorial, events, response: tutorial.response_point };
  }
  const events: WorldEvent[] = [];
  let next = state;
  let lastContact = state;
  let presentSince = getStoryMoment(state);
  let elapsed = 0;
  let reachedChoice = false;
  const narration = proposal.blocks.filter(block => block.kind === "narration").map(block => block.text).join("。");
  const ordered = recordBeforeFarewell(proposal.events, state);
  const autoChase = pursuingLockedObstacle(context) && !ordered.some(e => e.type === "mansion_chase_step");
  const stages: WorldEvent[] = autoChase ? [
    { type: "mansion_chase_step", via: "roll", success: decision!.succeeded! }, ...ordered,
  ] : [...ordered];
  if (ordered.some(event => event.type === "banquet_check_resolved")) {
    throw new InvalidProposal("Banquet check results come from the locked die");
  }
  if (context.banquet_check && decision?.succeeded != null) {
    stages.unshift({ type: "banquet_check_resolved", check: context.banquet_check, succeeded: decision.succeeded });
  }
  function recordMissingDayVisit() {
    if (command.command_type !== "player_action" || decision || !insideMainMansion(next) || !ordinaryDayVisitWindow(next) ||
        next.mansion?.current_visit || (next.mansion?.day_visits?.length ?? 0) >= 2 ||
        stages.some(event => event.type === "mansion_day_visit") || events.some(event => event.type === "mansion_day_visit")) return;
    const scene = witnessedDayVisit(narration, command.payload.text, next, proposal.blocks);
    if (!scene) return;
    if (next.mansion?.day_visits?.some(v => v.scene === scene)) throw new InvalidProposal("A second ordinary visit must show the other scene");
    const event = { type: "mansion_day_visit", scene } as const;
    next = reduceEvent(next, event);
    events.push(event);
  }
  const openingShown = wallActuallyOpened(narration) && (stages.some(e => e.type === "wall_discovered" || e.type === "wall_opened") ||
    (!!state.calendar?.wall.discovered_at && !state.calendar.wall.opened_at && /墙(?:边|身|缝|上)|西墙|西侧外墙|裂缝|松砖|墙砖/u.test(narration + state.scene.location_label)));
  if (openingShown && (!playerAction || !wallOpeningEstablished(command.payload.text, narration))) {
    throw new InvalidProposal("Opening the wall needs the player's choice and fallen bricks");
  }
  if (openingShown && state.calendar?.wall.discovered_at && !stages.some(e => e.type === "wall_opened")) {
    // On a return visit the opening belongs at the wall, before leaving it. An arrival can precede it.
    const wallStop = (label: string) => /墙|松砖/u.test(label);
    const arrival = stages.findIndex(e => e.type === "scene_moved" && !!e.location_label && wallStop(e.location_label));
    const leave = stages.findIndex((e, index) => e.type === "scene_moved" && index > arrival);
    stages.splice(leave < 0 ? stages.length : leave, 0, { type: "wall_opened" });
  }
  for (const proposed of stages) {
    let event: WorldEvent = proposed.type === "time_elapsed" ? { type: "story_time_advanced", minutes: proposed.minutes } : proposed;
    if (event.type === "pianpian_health_observed" && event.health === "ill_at_risk" && next.ending?.health === "care_secured") {
      // Renewed symptoms do not undo actual care, including care recorded by an older engine.
      continue;
    }
    // Older extractors report care as a health status. New turns retain the act even before any illness.
    if (event.type === "pianpian_health_observed" && event.health === "care_secured") {
      event = { type: "pianpian_cared_for", evidence: event.evidence };
    }
    const waitingObservation = event.type === "banquet_wine" && ["cart_seen", "joint_deaths"].includes(event.beat);
    if (forward && !waitingObservation && !["story_time_advanced", "player_observed", "scene_contact", "banquet_opening_offered"].includes(event.type)) {
      throw new InvalidProposal("Waiting does not authorize another action");
    }
    const before = next;
    try {
    switch (event.type) {
      case "banquet_wine":
        if (event.beat === "joint_deaths" && next.banquet_wine?.joint_deaths && !state.banquet_wine?.joint_deaths) continue;
        approveWineBeat(event, context, proposal);
        break;
      case "left_gate_queue":
        if (!playerAction || !next.gate_queue || next.location !== "yongding_gate" || decision?.succeeded === false) {
          throw new InvalidProposal("Leaving queue not authorized");
        }
        break;
      case "story_time_advanced": {
        elapsed += event.minutes;
        const outsideAuthorization = forward ? elapsed > forwardLimit || reachedChoice
          : !playerAction || elapsed > maxPlayerActionMinutes;
        if (outsideAuthorization) throw new InvalidProposal("Time elapsed outside the authorized interval");
        break;
      }
      case "scene_moved": {
        const venueDestination = insideBanquet({ ...next, location: event.location,
          scene: { ...next.scene, location_label: event.location_label ?? "" } });
        if (venueDestination && banquetNight(next) && !insideBanquet(next)) {
          throw new InvalidProposal("Banquet admission needs an actual entry");
        }
        if (!venueDestination && awaitingBanquetExit(next)) {
          throw new InvalidProposal("Banquet exit needs a separate player choice");
        }
        if (!playerAction || decision?.succeeded === false) {
          throw new InvalidProposal("Scene change lacks an authorized action and result");
        }
        if (event.location_label !== undefined) assertVisible(event.location_label, context, "fact");
        event = observerDoorwaySide(event, narration);
        if (!event.location.startsWith("prince_residence") || event.mansion_side === "outside") recordMissingDayVisit();
        const label = templeMoveLabel(event.location, event.location_label);
        if (label !== undefined && label !== event.location_label) event = { ...event, location_label: label };
        if (event.method === "travel" && isTempleRearHall(next.location, next.scene.location_label) && isTempleRearHall(event.location, label) &&
            label === "痘神庙后殿" && templeMoveLabel(next.location, next.scene.location_label) === label) continue;
        presentSince = getStoryMoment(next);
        // This specific transfer still records an official inspection route.
        if (event.method === "shelter_transfer" && !shelterTransferWindowOpen(next)) {
          throw new InvalidProposal("Shelter transfer is before the scheduled morning");
        }
        break;
      }
      case "scene_contact":
        if (event.mode !== "offstage" && event.mode !== next.visibility &&
            (decision?.succeeded === false || (!playerAction && !forward) || (next.location === "yongding_gate" && next.gate_queue) ||
             proposal.blocks.every(block => block.speaker === "guard"))) {
          throw new InvalidProposal("Invalid calendar or scene transition",
            "Invalid calendar or scene transition (scene_contact): No authorized contact in the narration");
        }
        if (forward && events.some(previous => previous.type === "scene_contact" && previous.mode !== "offstage")) {
          throw new InvalidProposal("Fast forward continued past a player choice");
        }
        if (event.mode === "face_to_face") {
          const identified = event.identified ?? (hasRecognizedPianpian(next) || calendarHas(next, "player_first_sleep"));
          // Preserve the legacy record shape for already identified contact.
          if (!identified) event = { ...event, identified: false };
        }
        break;
      case "wall_discovered": {
        if (decision?.succeeded === false) throw new InvalidProposal("Observation not earned");
        const place = sightedWall(next, narration);
        if (event.place && event.place !== place) throw new InvalidMansionEvent("Wall sight conflicts with this branch");
        event = { ...event, place };
        break;
      }
      case "mansion_front_entered": case "wall_opened": case "mansion_day_visit": case "mansion_guards_returned":
      case "mansion_private_talk": case "mansion_gate_report": case "mansion_message":
      case "mansion_chase_started": case "mansion_chase_step":
        if (event.type === "mansion_front_entered" && next.mansion?.front_courtyard_seen) continue;
        if (playerAction && event.type === "mansion_message" && event.outcome === "delivered") {
          const receipt = witnessedDispatch(next, proposal.blocks);
          if (receipt && receipt.word === event.word && !next.mansion?.messages?.some(message => message.report_index === receipt.index || message.word === receipt.word)) {
            const assignment = { ...event, outcome: "entrusted" } as const;
            assertMansionEvidence(assignment, next, context, proposal, events);
            next = reduceEvent(next, assignment);
            events.push(assignment);
          }
        }
        assertMansionEvidence(event, next, context, proposal, events);
        break;
      case "banquet_check_resolved":
        break;
      case "banquet_opening_offered":
        if ((!forward && !playerAction) || decision) throw new InvalidProposal("Shore choice requires waiting");
        break;
      case "banquet_opening_declined": case "banquet_entered": case "banquet_ice_exit":
        if (!playerAction || decision || events.some(e => e.type === "banquet_opening_offered")) {
          throw new InvalidProposal("Banquet movement needs a separate player choice");
        }
        if (event.type === "banquet_entered" && event.arrangement_fact && !state.facts.includes(event.arrangement_fact)) {
          throw new InvalidProposal("Banquet entry needs a previously established arrangement");
        }
        break;
      case "inquiry_verified":
        if (event.basis.kind === "corroborated" && !event.basis.accounts.every(({ fact }) => state.facts.includes(fact))) {
          throw new InvalidProposal("An alternative investigation needs prior corroboration");
        }
        break;
      case "calendar_milestone":
        if (event.milestone === "observation_inspected" && !event.inspection_result) {
          const { date } = event.occurred_at ?? getStoryMoment(next);
          if (date.month === 2 && (date.day === 11 || date.day === 12)) event = { ...event, inspection_result: "fever_only" };
        }
        if (event.statement && !state.facts.includes(event.statement)) {
          throw new InvalidProposal("An alternative statement must first be established in the story");
        }
        break;
      case "sachet_transfer": {
        const acrossCourtyardWall = event.from === "pianpian" && event.to === "player" &&
          ((next.location === "courtyard_outer_wall" && next.visibility !== "face_to_face") ||
           (next.location === "courtyard" && ["behind_wall", "unknown_voice"].includes(next.visibility)));
        if (acrossCourtyardWall && calendarFor(next).wall.site === "blocked_courtyard") {
          throw new InvalidProposal("The blocked courtyard crack cannot pass the sachet");
        }
        break;
      }
      case "npc_learned":
        if (!canRecordNpcKnowledge(next, event.npc)) {
          throw new UnavailableNpcKnowledge(proposal.events.indexOf(proposed));
        }
        if (!event.fact.trim() || (event.source === "heard_from_player" && !playerAction)) {
          throw new InvalidProposal("Knowledge lacks a source");
        }
        assertVisible(event.fact, context, "fact");
        assertVisible(event.fact, { ...context, state: next }, "fact");
        // Only approved evidence may mark an NPC observation safe beyond the history window.
        {
          const { publicly_known: _ignored, ...learned } = event;
          event = publicText.includes(learned.fact) || context.history.some(block => block.text.includes(learned.fact))
            ? { ...learned, publicly_known: true } : learned;
        }
        break;
      case "npc_reflected":
        if (next.visibility === "offstage" || decision) throw new InvalidProposal("Absent character reflection");
        if (privateReflection(event.observation) && publicText.includes(event.observation)) throw new InvalidProposal("Private reflection in player prose");
        break;
      case "player_observed":
        if (!event.fact.trim() || decision?.succeeded === false) throw new InvalidProposal("Observation not earned");
        assertVisible(event.fact, context, "fact");
        assertVisible(event.fact, { ...context, state: next }, "fact");
        break;
      case "help_offered":
        if (next.relationships !== "none" || next.visibility === "offstage" || !playerAction) {
          throw new InvalidProposal("Player did not offer help");
        }
        break;
      case "help_considered":
        if (next.relationships !== "offered" || next.visibility === "offstage") {
          throw new InvalidProposal("No outstanding offer to consider");
        }
        break;
      case "plan_agreed":
        if (wineReunionAvailable(next) && insideMainMansion(next) && next.visibility === "face_to_face" &&
            next.identity_known && playerAction && decision?.succeeded !== false &&
            !["agreed", "permitted", "completed"].includes(next.relationships) &&
            proposal.blocks.some(b => b.kind === "dialogue" && b.speaker === "pianpian")) break;
        if (state.relationships !== "considering" || next.relationships !== "considering" ||
            next.visibility === "offstage" || !playerAction) {
          throw new InvalidProposal("Agreement needs both participants");
        }
        break;
      default:
        if (event.type === "duoduo_outcome_known" && event.outcome === "by_zhiyou" &&
            banquetNight(next) && (insideBanquet(next) || onBanquetShore(next))) {
          if (context.banquet_check?.kind === "confrontation" && context.banquet_check.intent === "fatal" && decision?.succeeded) continue;
          throw new InvalidProposal("Banquet outcome needs the matching locked die");
        }
        try {
          if (approvesEndingEvent(event, next, context, proposal)) break;
        } catch (error) {
          const reason = error instanceof ReconciliationProposalError ? `: ${error.reason}` : "";
          throw new InvalidProposal("Unestablished story outcome", `Unestablished story outcome (${event.type})${reason}`);
        }
        throw new InvalidProposal("Event is engine-owned or outside the current story scope",
          `Event is engine-owned or outside the current story scope (${event.type})`);
    }
      if (event.type === "calendar_milestone") assertCurrentCalendarEvent(next, event, presentSince);
      next = reduceEvent(next, event);
      if (before.mansion?.chase?.status === "active" && insideMainMansion(before) && !insideMainMansion(next)) {
        throw new InvalidMansionEvent("An active chase cannot skip to an estate exit");
      }
      events.push(event);
      if (event.type === "story_time_advanced" && missedWineAftermath(next)) {
        const overnight = { type: "banquet_wine", beat: "joint_deaths" } as const;
        next = reduceEvent(next, overnight);
        events.push(overnight);
      }
      if (frontCourtyardArrival(before, next, event, narration)) {
        const entered = { type: "mansion_front_entered" } as const;
        next = reduceEvent(next, entered);
        events.push(entered);
      }
      if (event.type === "wall_discovered" && playerAction && !stages.some(item => item.type === "wall_opened") &&
          wallOpeningEstablished(command.payload.text, narration)) {
        const opened = { type: "wall_opened" } as const;
        next = reduceEvent(next, opened);
        events.push(opened);
      }
    }
    catch (error) {
      if (event.type === "calendar_milestone" && error instanceof MissingLegacyMilestonePrerequisite) {
        warn?.(`跳过旧线路里程碑 ${event.milestone}：${error.message}`);
        continue;
      }
      if (error instanceof InvalidCalendarEvent || error instanceof InvalidMansionEvent || error instanceof InvalidBanquetEvent || error instanceof RangeError) {
        throw new InvalidProposal("Invalid calendar or scene transition",
          `Invalid calendar or scene transition (${event.type}): ${error.message}`);
      }
      throw error;
    }
    if (next.visibility !== "offstage") lastContact = next;
    if (forward && (event.type === "player_observed" || event.type === "banquet_opening_offered" ||
        (event.type === "scene_contact" && event.mode !== "offstage"))) reachedChoice = true;
  }
  recordMissingDayVisit();
  if (playerAction && decision?.succeeded !== false && !next.mansion?.front_courtyard_seen &&
      crossedIntoNamedFrontCourt(next, command.payload.text, narration)) {
    const entered = { type: "mansion_front_entered" } as const;
    next = reduceEvent(next, entered);
    events.push(entered);
  }
  const receipt = playerAction && !decision && !events.some(event => event.type === "mansion_message") && witnessedDispatch(next, proposal.blocks);
  if (receipt && !next.mansion?.messages?.some(message => message.report_index === receipt.index || message.word === receipt.word)) {
    for (const outcome of ["entrusted", "delivered"] as const) {
      const event = { type: "mansion_message", outcome, word: receipt.word } as const;
      assertMansionEvidence(event, next, context, proposal, events);
      next = reduceEvent(next, event);
      events.push(event);
    }
  }
  const pendingWords = next.mansion?.messages ?? [];
  const minute = getStoryMoment(next).minute_of_day;
  if (playerAction && insideMainMansion(next) && (minute >= 18 * 60 || minute < 6 * 60) &&
      state.visibility !== "face_to_face" && next.visibility !== "face_to_face" && /(?:敲|叩|扣)(?:了几下|了|响)?门/u.test(command.payload.text) &&
      !/[「“『]|出声|开口|自报|我说|我答|我喊/u.test(command.payload.text) && !/认出你的声音|看清你的脸/u.test(narration) &&
      proposal.blocks.some(block => (block.kind === "dialogue" && block.speaker === "pianpian" && /知宥/u.test(block.text)) ||
        (block.kind === "narration" && /(?:她|翩翩|屋里的人).{0,8}(?:问|喊|唤|道|说)[：:「『“]{1,3}(?:方)?知宥/u.test(block.text)))) {
    throw new InvalidProposal("A knock alone cannot identify the night visitor");
  }
  try { assertObservedAppearance(narration, state, next, events); }
  catch (error) {
    if (error instanceof InvalidMansionEvent) throw new InvalidProposal("Invalid observer perspective", error.message);
    throw error;
  }
  if (pendingWords.some(record => record.outcome !== "delivered" && record.word.length >= 6 &&
    publicText.includes(record.word) && !pendingWords.some(delivery => delivery.outcome === "delivered" && delivery.report_index === record.report_index) &&
    !context.history.some(block => block.text.includes(record.word)))) {
    throw new InvalidProposal("Undelivered private message");
  }
  // Closing a door does not retroactively reveal the identity of an anonymous contact.
  const publicIdentity = next.visibility === "offstage" ? lastContact : next;
  if ((next.location === "pox_temple" || isTempleRearHall(next.location, next.scene.location_label)) && !hasRecognizedPianpian(state)) {
    const recognizedInProse = proposal.blocks.some(block => block.kind === "narration" &&
      block.text.split(/[。！？\n]/u).some(line =>
        /(?:认出了?|认得出|就是|^是)[^，。！？\n]{0,14}(?:林翩翩|翩翩)(?=[，、\s]|$)/u.test(line.trim()) &&
        !/认不出|没认出|并非|是不是|不是|也许|莫非|仿佛/u.test(line)));
    const namedByPlayer = playerAction && pianpianName.test(command.payload.text);
    if ((recognizedInProse || publicIdentity.identity_known) &&
        !calendarHas(state, "player_first_sleep") && !namedByPlayer) {
      throw new InvalidProposal("Temple first sight disclosed identity");
    }
    if (recognizedInProse && !publicIdentity.identity_known) throw new InvalidProposal("Temple recognition needs contact");
  }
  assertTurnIdentity(publicIdentity);
  for (const event of events) {
    if (event.type === "npc_learned" || event.type === "player_observed") assertIdentityVisible(event.fact, publicIdentity, "fact");
    if (event.type === "scene_moved" && event.location_label !== undefined) {
      assertIdentityVisible(event.location_label, publicIdentity, "fact");
    }
  }
  if (forward && elapsed === 0 && !reachedChoice && proposal.response_point.type !== "npc_question_pending") {
    throw new InvalidProposal("No elapsed time or actual interruption was established");
  }
  if (forward) {
    const writerMinutes = writerWait(raw);
    if (writerMinutes !== undefined) {
      if (elapsed !== writerMinutes) throw new InvalidProposal("Wait time does not match writer evidence");
    } else if (command.payload.until) {
      const totals = proposal.blocks.filter(block => block.kind === "narration").flatMap(block => narratedMinutes(block.text));
      if ((elapsed > 0 && !totals.includes(elapsed)) || (elapsed === 0 && totals.some(minutes => minutes > 0))) {
        throw new InvalidProposal("Targeted wait time does not match the narration");
      }
    }
  }
  if (playerAction) {
    const from = getStoryMoment(state);
    const to = getStoryMoment(next);
    if (!state.ending?.outcome &&
        proposal.blocks.some(block => block.kind === "narration" && narratesPlayerSleep(block.text))) {
      const sleep = playerSleepAuthorization(command.payload.text, from.minute_of_day);
      const crossesMidnight = compareStoryDates(to.date, from.date) > 0 ||
        storyTimeMismatch(proposal.blocks, from, { ...from, minute_of_day: 1439 }) === "ahead";
      if (!sleep || (sleep === "sleep" && crossesMidnight)) throw new InvalidProposal("Sleeping was not authorized");
    }
    const mismatch = storyTimeMismatch(proposal.blocks, from, to);
    if (mismatch === "backward") throw new InvalidProposal("Narration goes backward in story time");
    if (mismatch === "ahead") throw new InvalidProposal("Narrated time advance needs a matching event");
    if (mismatch === "overshot") throw new InvalidProposal("Elapsed time overshoots the narrated period");
  }
  if (!context.fate && unresolvedDepartureRisk(next) &&
      /(?:翩翩|她).{0,12}(?:活下来|活了下来|生还|没能活|死了|身亡|病故|病亡|痊愈|咽气|必死|肯定没事)|[五5]成|一半.{0,4}(?:希望|机会)|50\s*%|(?:1|一)[—至到-](?:10|十)/u.test(publicText)) {
    throw new InvalidProposal("Fate is still unresolved");
  }
  if (publicIdentity.visibility === "behind_wall" || publicIdentity.visibility === "unknown_voice") {
    if (proposal.blocks.some(b => b.kind === "narration" && describesUnseenFace(b.text))) {
      throw new InvalidProposal("Face is out of sight");
    }
  }
  if (proposal.response_point.type === "npc_question_pending") {
    assertVisible(proposal.response_point.question, { ...context, state: next }, "response_point");
  }
  const point = questionFor(proposal.response_point, proposal.blocks, publicIdentity);
  events.push({ type: "response_point_set", response_point: point });
  return { proposal: { ...proposal, response_point: point }, events, response: point,
    ...(context.fate || next.ending?.phase === "finished" ? {} : {
      suggested_actions: approveSuggestedActions(proposal.suggested_actions, context, next, warn),
    }),
  };
}

export function projectBlocks(proposal: NarrativeProposal, context: StoryContext, id: string, state: WorldState,
  events: readonly WorldEvent[] = []): StoryBlock[] {
  const { turn_id, command, decision } = context;
  const blocks: Array<Omit<StoryBlock, "block_id" | "turn_id" | "candidate_id" | "seq">> = [];
  if (command.command_type === "player_action" || command.command_type === "ooc_question") {
    blocks.push({ kind: command.command_type === "player_action" ? "player_action" : "ooc_question", text: command.payload.text });
  }
  if (decision?.raw_roll != null) {
    const outcome = decision.succeeded ? "成功" : "失败";
    const disclosure = decision.source_disclosure ? decision.source_disclosure + " " : "";
    blocks.push({ kind: "decision_result", decision_snapshot: { ...decision, status: "resolved" },
      text: disclosure + `${decision.raw_roll} + ${decision.bonus} = ${decision.total}，难度 ${decision.difficulty_dc}，${outcome}。` });
  }
  // A same-turn encounter can include dialogue before everyone parts again.
  let heard = state.visibility === "offstage" ? context.state : state;
  if (state.visibility === "offstage" && events.some(event => event.type === "scene_contact" && event.mode !== "offstage")) {
    let at = context.state;
    for (const event of events) {
      at = reduceEvent(at, event);
      if (event.type === "scene_contact" && at.visibility !== "offstage") heard = at;
    }
  }
  for (const block of proposal.blocks) {
    let speaker: StoryBlock["speaker"];
    if (command.command_type !== "ooc_question" && block.speaker) {
      if (block.speaker === "pianpian" && heard.visibility === "offstage") throw new InvalidProposal("Absent character speech");
      speaker = displaySpeaker(block.speaker, heard);
    }
    blocks.push({ kind: command.command_type === "ooc_question" ? "ooc_answer" : block.kind, text: block.text, ...(speaker ? { speaker } : {}) });
  }
  return blocks.map((block, seq) => StoryBlockSchema.parse({ ...block, block_id: `${id}_${seq}`, turn_id, candidate_id: id, seq }));
}
