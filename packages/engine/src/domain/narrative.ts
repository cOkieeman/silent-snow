import { StoryBlockSchema, SuggestedActionSchema } from "@xueluo/contracts";
import type { ResponsePoint, StoryBlock } from "@xueluo/contracts";
import { CalendarMilestoneSchema, HostChangeSchema, NarrativeProposalSchema, PublicNpcRoleSchema, WorldStateSchema } from "@xueluo/contracts/internal";
import type { HostChange, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { GATE_RULE } from "./rules.js";
import { reduceEvent } from "./reducer.js";
import { currentScene, hasRecognizedPianpian } from "./calendar.js";
import { fastForwardBudget, maxPlayerActionMinutes } from "./fast-forward.js";
import { checkFastForwardBoundary, writerWait } from "./fast-forward-boundary.js";
import { changeForEvent, hostContact } from "./host.js";
import { illustrations } from "./scene-illustrations.js";
import { summarizeZodIssues } from "../narrative/diagnostics.js";
import { inventoryReferences, itemToken } from "../narrative/inventory-references.js";
import { matter } from "../narrative/private-journal.js";

export class InvalidProposal extends Error {
  constructor(message: string, readonly internalReason = message) { super(message); }
}

const internalTerms = [
  "主持记录", "本轮存档核对", "出稿前核对", "omit_location", "【局部修正】", "ruling", "earlier_contact", "supplement_stage", "occurred_at",
  ...CalendarMilestoneSchema.options, ...Object.values(illustrations).map(cg => cg.observed),
  "host_recorded", "gate_wine", "asked_aside", "stood_aside", "onset_day", "ice_rescue", "request_fate", "fate_requested", "fate_survived", "authored_passage", "items_given", "items_received", "location_label",
  "default_candidates", "next_default_candidate", "doduo_onset_window", "calendar_milestone", "inquiry_verified", "original_records", "milestone_ids", "story_time_advanced", "reconciliation_notes",
  "cg_conditions", "future_events", "narrator_notes", "short_action_time_limit_minutes", "action_time_limit_minutes", "turn_preset", "calendar_events", "scene_moves",
  "scene_contacts", "eavesdropping_decision", "question_from", "last_dialogue", "fast_forward_question_option", "calendar_focus", "departure_focus",
  "evidence_from_block", "writer_issue", "player_agency", "unauthorized_transition", "wall_crack", "passage_fact", "快进时限", "后台节点",
  "shared_knowledge", "publicly_known", "previously_disclosed", "幕后人物记忆", "waited_minutes",
  "active_stage", "stage_expression_set", "prompt_trace", "raw_system", "raw_user", "repair_attempts",
  "suggested_actions", "language_repairs", "latin_words", "npc_knowledge_options", "minutes_until_next_dawn",
  "source_refs", "event_choices", "fast_forward_limit_minutes", "departure_evidence", "reconciliation_spoken",
  "departure_care_window", "pianpian_cared_for", "pianpian_settled_after_departure", "awaiting_settlement", "care_received", "death_cause",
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
const noteBody = (note: string) => matter(note)?.text ?? note;
const reservedPhrases = [
  "【待办·", "【已结·",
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

function assertVisible(text: string, context: StoryContext, scope?: PublicScope, existingFact = false): void {
  const { state, history, command } = context;
  if (context.stable_item_refs !== false && itemToken.test(text)) {
    const refs = inventoryReferences(state.inventory);
    for (const match of text.matchAll(/物#\d{6}(?!\d)/gu)) if (refs?.has(match[0])) rejectPrivate(scope);
  }
  const playerWords = "text" in command.payload ? command.payload.text : "";
  const known = history.map((block) => block.text).join("\n") + "\n" + playerWords;
  const shared = new Set([...state.facts, ...(state.shared_knowledge ?? []), ...(context.previously_disclosed ?? [])]);
  const messages = state.mansion?.messages ?? [];
  const pending = messages.filter(m => m.outcome !== "delivered" && m.word.length >= 6 &&
    !messages.some(other => other.outcome === "delivered" && other.report_index === m.report_index));
  const undisclosed = [...Object.values(state.knowledge).flat(), ...pending.map(m => m.word)]
    .filter(value => !shared.has(value) && !known.includes(value));
  // A private reminder can repeat a fact the player already had. Only an
  // exact match in the parent state can authorize recording that fact again.
  // This turn's proposed disclosures cannot authorize themselves.
  const notes = (state.host?.notes ?? []).map(noteBody)
    .filter(note => privateReflection(note) && !(existingFact && note === text));
  assertPublicPhrases(text, [...state.reflection.filter(privateReflection), ...notes,
    ...undisclosed, ...reservedPhrases], scope);
}

const suggestionMeta = /剧透|幕后|主持私记|内置规则|触发条件|解锁|插图|命运骰|终局|结局|好感度/u;

export function canShowSuggestedAction(text: string, state: WorldState): boolean {
  if (suggestionMeta.test(text) || state.ending?.phase === "finished" ||
      (pianpianName.test(text) && (state.visibility === "unknown_voice" || !hasRecognizedPianpian(state)))) return false;
  if ((state.visibility === "unknown_voice" || state.visibility === "behind_wall") && describesUnseenFace(text)) return false;
  try {
    assertPublicPhrases(text, [...reservedPhrases, ...state.reflection.filter(privateReflection),
      ...(state.host?.notes ?? []).map(noteBody).filter(privateReflection)]);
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

function displaySpeaker(speaker: NonNullable<NarrativeProposal["blocks"][number]["speaker"]>, state: WorldState): NonNullable<StoryBlock["speaker"]> {
  if (speaker === "player") throw new InvalidProposal("Narrator spoke for the player");
  if (speaker === "guard") return { display_name: "守卫", speaker_id: speaker, identity_confirmed: true };
  if (speaker === "pianpian" && state.identity_known) {
    return { display_name: "林翩翩", speaker_id: speaker, identity_confirmed: true };
  }
  if (speaker === "unknown" || speaker === "pianpian") {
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

// An explicitly unidentified voice behind a wall has one representation in saves.
// This conversion can only narrow visibility. Never infer a speaker from the prose.
function anonymousContact(contact: HostChange): HostChange {
  return contact.visibility === "behind_wall" && contact.identified === false
    ? { ...contact, visibility: "unknown_voice" } : contact;
}

function changesFor(proposal: NarrativeProposal, state: WorldState): HostChange[] {
  if (proposal.ruling) {
    if (proposal.events.length) throw new InvalidProposal("Conflicting story records");
    const { earlier_contact: earlier, ...raw } = proposal.ruling;
    const earlier_contact = earlier && anonymousContact(earlier);
    const change = anonymousContact(raw);
    const { visibility, identified, moved } = hostContact(state, change);
    // Recognition survives departure in the calendar. There is no current
    // speaker to identify offstage, and this flag cannot establish a meeting.
    if (visibility === "offstage" && change.identified) delete change.identified;
    if (!earlier_contact) return [change];
    if (change.visibility === "offstage" || (moved && visibility === "offstage")) return [earlier_contact, change];
    // Some hosts repeat unchanged contact in both fields. Only fold an
    // equivalent record; never infer a departure or upgrade an unknown voice.
    if (earlier_contact.visibility !== visibility) throw new InvalidProposal("Ambiguous contact order");
    if (earlier_contact.identified !== undefined && earlier_contact.identified !== identified) {
      throw new InvalidProposal("Conflicting identity and visibility");
    }
    return [change];
  }
  if (!proposal.events.length) return [{}];
  return proposal.events.map(event => {
    const change = changeForEvent(event);
    if (!change || (event.type === "npc_learned" && event.publicly_known)) {
      throw new InvalidProposal("Event is engine-owned or outside the current story scope");
    }
    const parsed = HostChangeSchema.safeParse(change);
    if (!parsed.success) throw new InvalidProposal("Malformed story record");
    return parsed.data;
  });
}

function checkDecision(context: StoryContext, proposal: NarrativeProposal) {
  const { state, command } = context;
  const roll = proposal.decision!;
  if (context.decision || context.fate || proposal.events.length ||
      Object.keys(proposal.ruling ?? {}).length || command.command_type !== "player_action") {
    throw new InvalidProposal("Unexpected decision");
  }
  // The exceptional scripted roll is disclosed to the player and cannot be reused elsewhere.
  if (roll.kind === "gate_eavesdropping" && (state.location !== "yongding_gate" || !state.gate_queue ||
      state.gate_tutorial_used || roll.difficulty_dc !== 10 || roll.specialty_key !== "cunning")) {
    throw new InvalidProposal("Teaching preconditions not met");
  }
  for (const text of [roll.action_summary, roll.success_stakes, roll.failure_stakes]) {
    assertVisible(text, context, "decision");
    assertIdentityVisible(text, state, "decision");
  }
}

// Only an explicit host ruling designates the scripted rescue. The displayed
// bonuses belong to this performance, never to a die or a permanent stat.
function validateIceRescue(context: StoryContext, proposal: NarrativeProposal) {
  const { state, command } = context;
  const change = proposal.ruling;
  const narration = proposal.blocks.filter(b => b.kind === "narration").map(b => b.text).join("\n").replace(/\*/gu, "");
  if (!change?.ice_rescue) {
    // Reject a performed but unrecorded rescue. Never infer a state change from prose.
    if (/[+＋]\s*10(?!\d)/u.test(narration) && /加值合计\s*\d/u.test(narration) && narration.includes("把骰子收起来")) {
      throw new InvalidProposal("Ice rescue performance missing ruling");
    }
    return;
  }
  const contact = hostContact(state, change);
  if (state.host?.ice_rescue || context.decision || context.fate || change.request_fate || change.ending ||
      command.command_type === "fast_forward" || contact.visibility !== "face_to_face" || !contact.identified ||
      proposal.response_point.type !== "free_action") {
    throw new InvalidProposal("Ice rescue must end once on the ice without a roll or ending");
  }
  const scores = [...narration.matchAll(/[+＋]\s*(\d{1,2})(?!\d)/gu)];
  const totals = [...narration.matchAll(/加值合计\s*(\d+)/gu)];
  const sum = scores.reduce((total, match) => total + Number(match[1]), 0);
  // §5.8 permits omitting only the shared moment just before the final +10.
  const sequence = scores.map(match => match[1]).join(",");
  if ((sequence !== "3,2,2,3,10" && sequence !== "3,2,2,3,3,10") ||
      totals.length !== 1 || Number(totals[0]![1]) !== sum ||
      totals[0]!.index! < scores.at(-1)!.index!) {
    throw new InvalidProposal("Ice rescue needs narration bonuses ending in +10 and the correct 加值合计");
  }
}

function validateChange(change: HostChange, state: WorldState, context: StoryContext) {
  if (change.location_label && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/iu.test(change.location_label.trim())) {
    throw new InvalidProposal("Internal identifier used as a location label");
  }
  const visibility = change.visibility ?? state.visibility;
  if (change.identified && (visibility === "unknown_voice" || visibility === "offstage") ||
      visibility === "behind_wall" && (change.visibility || change.identified !== undefined) && !(change.identified ?? hasRecognizedPianpian(state))) {
    throw new InvalidProposal("Conflicting identity and visibility");
  }
  if (change.onset_day !== undefined && state.host?.onset_day !== undefined && change.onset_day !== state.host.onset_day) {
    throw new InvalidProposal("The selected onset day is already recorded");
  }
  if (change.gate_wine && (state.host?.gate_wine === "arrived" ||
      (state.host?.gate_wine === "stood_aside" && change.gate_wine === "asked_aside"))) {
    throw new InvalidProposal("The gate encounter cannot be replayed");
  }
  if (change.request_fate && (context.fate || state.host?.fate_requested || state.host?.fate_survived !== undefined ||
      state.ending?.health === "risk_resolved" ||
      state.ending?.outcome || change.ending)) throw new InvalidProposal("Conflicting fate request");
  if (change.ending && (!(change.ending.outcome ?? state.ending?.outcome) ||
      (state.ending?.outcome && change.ending.outcome && change.ending.outcome !== state.ending.outcome))) {
    throw new InvalidProposal("Invalid ending record");
  }
  if (change.memories?.some(({ npc }) => ["__proto__", "constructor", "prototype"].includes(npc))) {
    throw new InvalidProposal("Invalid character identifier");
  }
  if (context.command.command_type === "fast_forward" &&
      (change.location && change.location !== state.location ||
       change.location_label && change.location_label !== currentScene(state).location_label ||
       change.items_given?.length || change.milestones?.includes("player_first_sleep") || change.relationship || change.gate_queue !== undefined)) {
    throw new InvalidProposal("Waiting does not authorize another action");
  }
}

/** The host decides the fiction. This boundary validates shape, authority, privacy,
 * and the mechanics of persisting a complete, replayable turn. */
export function approveNarrative(context: StoryContext, raw: unknown, warn?: (reason: string) => void): {
  proposal: NarrativeProposal; events: WorldEvent[]; response: ResponsePoint; suggested_actions?: string[];
} {
  const parsed = NarrativeProposalSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidProposal("Malformed narrative", "Malformed narrative: " + summarizeZodIssues(parsed.error.issues));
  const proposal = parsed.data;
  const { state, command, decision } = context;
  const ooc = command.command_type === "ooc_question";
  const point = proposal.response_point;
  const text = proposal.blocks.map(block => block.text).join("\n");
  if (proposal.blocks.some(b => ooc ? b.kind !== "ooc_answer" : !["narration", "dialogue"].includes(b.kind))) {
    throw new InvalidProposal("Engine-owned block kind");
  }
  if (proposal.blocks.some(b => b.speaker === "player")) throw new InvalidProposal("Narrator spoke for the player");
  if (point.type === "npc_question_pending" && !point.question.trim()) throw new InvalidProposal("Empty pending question");
  if (ooc) {
    assertVisible(text, context);
    if (proposal.ruling || proposal.decision || proposal.events.length || proposal.presentation?.length) {
      throw new InvalidProposal("Out-of-character answer changes story");
    }
    assertIdentityVisible(text, state);
    return { proposal, events: [], response: state.response_point };
  }
  if (proposal.decision) {
    assertVisible(text, context);
    checkDecision(context, proposal);
    assertIdentityVisible(text, state);
    return { proposal, events: [], response: state.response_point };
  }

  validateIceRescue(context, proposal);
  const changes = changesFor(proposal, state);
  // A message may reach the player this turn. Only an explicit public fact
  // can release character knowledge; private notes and reflections stay private.
  const disclosed = changes.flatMap(change => [
    ...(change.facts ?? []), ...(change.memories ?? []).filter(memory => memory.shared).map(memory => memory.fact),
  ]);
  const visible = disclosed.length ? {
    ...context, previously_disclosed: [...(context.previously_disclosed ?? []), ...disclosed],
  } : context;
  assertVisible(text, visible);
  const privateNotes = changes.flatMap(change => change.notes ?? []).map(noteBody).filter(privateReflection);
  assertPublicPhrases(text, privateNotes);
  const events: WorldEvent[] = [];
  let next = state;
  let heard = state;
  let minutes = 0;
  for (const change of changes) {
    validateChange(change, next, context);
    minutes += change.minutes ?? 0;
    if (minutes > maxPlayerActionMinutes) throw new InvalidProposal("Time elapsed outside the authorized interval");
    const event = { type: "host_recorded", change } as const;
    try { next = reduceEvent(next, event); }
    catch (error) {
      if (error instanceof RangeError) throw new InvalidProposal("Time elapsed outside the authorized interval");
      throw error;
    }
    events.push(event);
    if (next.visibility !== "offstage") heard = next;
    for (const value of [...(change.facts ?? []), ...(change.location_label ? [change.location_label] : [])]) {
      const existingFact = value !== change.location_label && state.facts.includes(value);
      assertPublicPhrases(value, existingFact ? privateNotes.filter(note => note !== value) : privateNotes, "fact");
      assertVisible(value, visible, "fact", existingFact);
      assertIdentityVisible(value, heard, "fact");
    }
  }
  if (command.command_type === "fast_forward") {
    const limit = fastForwardBudget(state, command.payload.minutes);
    const waited = writerWait(raw);
    if (waited !== undefined && waited !== minutes) throw new InvalidProposal("Wait time does not match writer evidence");
    if (!limit || minutes > limit) {
      throw new InvalidProposal("Time elapsed outside the authorized interval");
    }
    if (!minutes && point.type === "free_action" && !proposal.ruling && !proposal.events.length) {
      throw new InvalidProposal("No elapsed time or actual interruption was established");
    }
    const boundary = checkFastForwardBoundary(proposal);
    if (boundary) throw new InvalidProposal(boundary);
  }
  if (decision?.rule_ref === GATE_RULE) events.push({ type: "tutorial_used" });
  if (context.fate) {
    const event = { type: "fate_resolved", survived: context.fate.survived } as const;
    events.push(event);
    next = reduceEvent(next, event);
  }
  if (!WorldStateSchema.safeParse(next).success) throw new InvalidProposal("Invalid resulting state");
  // A private memory supplied alongside this draft is not a public utterance.
  if (proposal.ruling?.memories?.some(memory => !memory.shared)) {
    const updated = { ...visible, state: next };
    assertVisible(text, updated);
    if (proposal.ruling.location_label) assertVisible(proposal.ruling.location_label, updated, "fact");
  }
  assertIdentityVisible(text, heard);
  if ((heard.visibility === "behind_wall" || heard.visibility === "unknown_voice") &&
      proposal.blocks.some(b => b.kind === "narration" && describesUnseenFace(b.text))) {
    throw new InvalidProposal("Face is out of sight");
  }
  if (point.type === "npc_question_pending") {
    if (next.ending?.phase === "finished" || proposal.ruling?.authored_passage) {
      throw new InvalidProposal("Ending must wait for the player's answer");
    }
    assertVisible(point.question, visible, "response_point");
    assertVisible(point.question, { ...context, state: next }, "response_point");
    assertIdentityVisible(point.question, heard, "response_point");
  }
  const response: ResponsePoint = next.ending?.phase === "finished" ? { type: "ended_or_epilogue" }
    : questionFor(point, proposal.blocks, heard);
  events.push({ type: "response_point_set", response_point: response });
  return { proposal, events, response,
    ...(context.fate || next.host?.fate_requested || next.ending?.phase === "finished" ? {} : {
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
  if (state.visibility === "offstage" && events.some(event => event.type === "host_recorded" || event.type === "scene_contact")) {
    let at = context.state;
    for (const event of events) {
      at = reduceEvent(at, event);
      if (at.visibility !== "offstage") heard = at;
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
