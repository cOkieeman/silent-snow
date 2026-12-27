import { isJointIceCrossing, pursuerFallsThroughIce } from "./banquet-wine.js";
import { closedDayFor, stageForDate } from "./story-stage.js";
import { addStoryMinutes } from "./story-clock.js";
import { StoryBlockSchema, SuggestedActionSchema } from "@xueluo/contracts";
import type { ResponsePoint, StoryBlock } from "@xueluo/contracts";
import { CalendarMilestoneSchema, HostChangeSchema, NarrativeProposalSchema, PublicNpcRoleSchema, WorldStateSchema } from "@xueluo/contracts/internal";
import type { EpisodeRecap, HostChange, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { GATE_RULE } from "./rules.js";
import { reduceEvent } from "./reducer.js";
import { compareStoryMoments, currentScene, getStoryMoment, hasRecognizedPianpian } from "./calendar.js";
import { fastForwardBudget, maxPlayerActionMinutes } from "./fast-forward.js";
import { checkFastForwardBoundary, writerWait } from "./fast-forward-boundary.js";
import { changeForEvent, dispatchClosed, hostContact, isReflectionNote } from "./host.js";
import { reportsFateRoll } from "./fate-disclosure.js";
import { preserveSleepProgress, sleepClosureError } from "./sleep-closure.js";
import { illustrations } from "./scene-illustrations.js";
import { summarizeZodIssues } from "../narrative/diagnostics.js";
import { inSecondDream, isolateSecondDream } from "../narrative/conversation.js";
import { inventoryReferences, itemToken } from "../narrative/inventory-references.js";
import { matter } from "../narrative/private-journal.js";
import { archivedMatters, witnessedRelays } from "../narrative/event-tracking.js";
import { phraseMatcher } from "./phrase-match.js";

export class InvalidProposal extends Error {
  constructor(message: string, readonly internalReason = message) { super(message); }
}

const internalTerms = [
  "sleep", "authorization_quote", "at_date", "question_from_block", "key_items", "arsenic", "returned", "status", "exchanges", "key_item", "held_by", "sachet", "intent",
  "sachet_received", "closed_day", "story_flags", "dispatches", "appointments", "episode_recaps", "episode_recap", "reflection_note", "reflection_notes",
  "分日情节纪要", "active_packs", "omitted_packs", "recalled_packs", "static_core_characters",
  "first_dream_done", "gate_settled", "theatre_done", "dance_done", "address_clock", "updated_clock", "since_clock",
  "主持记录", "本轮存档核对", "出稿前核对", "旧事原文", "本轮事件核对", "本轮知情核对", "当时共同见闻", "omit_location", "【局部修正】", "ruling", "earlier_contact", "supplement_stage", "occurred_at",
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
const substantialPhrase = (note: string) => Array.from(note.replace(/[\p{P}\p{Z}\s]/gu, "")).length >= 5;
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
  if (/(?:常驻|详本|简本|后日谈|索引)[/\\]|装载\.json|stage\s*\/\s*closed|\b(?:stage|closed)\s*[:=]\s*\d+|(?<![\d/])1[0-6]\/(?:9|1[0-5])(?![\d/])/iu.test(text) ||
      /\b(?:T1b?|T[2-6]|CORE_00)\b/iu.test(text) || internalTerms.some(term => lower.includes(term)) ||
      privatePhrases.some(phrase => phrase.length >= 2 && lower.includes(phrase.toLowerCase()))) {
    rejectPrivate(scope);
  }
}

export function assertNoReservedPhrases(text: string): void {
  assertPublicPhrases(text, reservedPhrases);
}

function undelivered(entries: HostChange["dispatches"] = []) {
  return entries.flatMap(d => d.stage !== "delivered" && d.summary ? [d.summary] : []);
}

// A closed dispatch can be a paraphrase. Only the part actually heard or
// recorded publicly is known. Its unspoken wording remains private.
function messagePhrases(state: WorldState, additional: readonly string[] = []) {
  const messages = state.mansion?.messages ?? [];
  const delivered = new Set(messages.filter(m => m.outcome === "delivered" &&
    compareStoryMoments(m.at, getStoryMoment(state)) <= 0).map(m => m.report_index));
  const pending = messages.filter(m => !delivered.has(m.report_index)).map(m => m.word);
  const summaries = state.host?.dispatches?.flatMap(d => d.summary ? [d.summary] : []) ?? [];
  return [...pending, ...summaries, ...additional].filter(value => value.length >= 6);
}

function revealsMessage(text: string, state: WorldState, shared: ReadonlySet<string>, known = "", additional?: readonly string[]) {
  const phrases = messagePhrases(state, additional);
  if (!phrases.length || !phraseMatcher(phrases)(text)) return false;
  // Two independently disclosed fragments cannot certify an entire message.
  return phraseMatcher(phrases, [...shared, known].join("\u0000"))(text);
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

function publicEvidence(context: StoryContext) {
  const { state, history, command } = context;
  const playerWords = "text" in command.payload ? command.payload.text : "";
  const known = history.map((block) => block.text).join("\n") + "\u0000" + playerWords;
  const shared = new Set([...state.facts, ...(state.shared_knowledge ?? []), ...(context.previously_disclosed ?? [])]);
  return { known, shared };
}

function entrusted(rows: HostChange["exchanges"]) {
  return rows?.flatMap(e => e.stage === "entrusted" && e.note ? [e.note] : []) ?? [];
}

// A delivery releases only the matching branch-local exchange, never another pending note.
function privateExchanges(state: WorldState, updates: HostChange["exchanges"] = []) {
  const rows = new Map(state.host?.exchanges?.map(e => [e.id,e]));
  for (const e of updates) {
    const old = rows.get(e.id);
    if (e.stage === "received" && old?.from === e.from && old.to === e.to && old.item === e.item) rows.delete(e.id);
  }
  return [...entrusted([...rows.values()]), ...entrusted(updates)];
}

function assertVisible(text: string, context: StoryContext & { recovered?: string[]; pendingDispatches?: string[]; pendingItems?: string[] },
  scope?: PublicScope, existingFact = false): void {
  if (context.fate && reportsFateRoll(text)) throw new InvalidProposal("Fate narration must omit the roll");
  const { state } = context;
  if (context.stable_item_refs !== false && itemToken.test(text)) {
    const refs = inventoryReferences(state.inventory);
    for (const match of text.matchAll(/物#\d{6}(?!\d)/gu)) if (refs?.has(match[0])) rejectPrivate(scope);
  }
  const { shared, known } = publicEvidence(context);
  const undisclosed = Object.values(state.knowledge).flat().filter(value => !shared.has(value) && !known.includes(value));
  const items = context.pendingItems ?? entrusted(state.host?.exchanges);
  const pending = [...items, ...context.pendingDispatches ?? []];
  if (items.some(note => text.includes(note)) || revealsMessage(text, state, shared, known, pending)) rejectPrivate(scope);
  // A private reminder can repeat a fact the player already had. Only an
  // exact match in the parent state can authorize recording that fact again.
  // This turn's proposed disclosures cannot authorize themselves.
  const notes = [...context.recovered ?? [], ...state.host?.notes ?? []].map(noteBody)
    .filter(note => substantialPhrase(note) && !(existingFact && note === text));
  assertPublicPhrases(text, [...state.reflection.filter(substantialPhrase), ...notes,
    ...undisclosed, ...reservedPhrases], scope);
}

// Reuse the public disclosure boundary for optional, same-writer review.
// Proposed facts never authorize their own disclosure.
export function reviewVisibility(parent: StoryContext, change: HostChange) {
  const ctx = { ...parent, recovered: archivedMatters(parent), pendingDispatches: undelivered(change.dispatches), pendingItems: privateExchanges(parent.state, change.exchanges) };
  const privateLines = [...(change.notes ?? []).map(noteBody), ...change.reflection_notes ?? [],
    ...change.memories?.filter(m => !m.shared).map(m => m.fact) ?? []];
  return (text: string) => {
    try {
      assertVisible(text, ctx);
      assertIdentityVisible(text, parent.state);
      assertPublicPhrases(text, privateLines);
      return true;
    } catch { return false; }
  };
}

const suggestionMeta = /剧透|幕后|主持私记|内置规则|触发条件|解锁|插图|命运骰|终局|结局|好感度/u;

export function canShowSuggestedAction(text: string, state: WorldState): boolean {
  if (suggestionMeta.test(text) || state.ending?.phase === "finished" ||
      (pianpianName.test(text) && (state.visibility === "unknown_voice" || !hasRecognizedPianpian(state)))) return false;
  if ((state.visibility === "unknown_voice" || state.visibility === "behind_wall") && describesUnseenFace(text)) return false;
  try {
    if (entrusted(state.host?.exchanges).some(note => text.includes(note)) || revealsMessage(text, state, new Set([...state.facts, ...state.shared_knowledge ?? []]), "", entrusted(state.host?.exchanges))) return false;
    assertPublicPhrases(text, [...reservedPhrases, ...state.reflection.filter(substantialPhrase),
      ...(state.host?.notes ?? []).map(noteBody).filter(substantialPhrase)]);
    return true;
  } catch (error) {
    if (!(error instanceof InvalidProposal)) throw error;
    return false;
  }
}

export function suggestionText(item: unknown) {
  if (typeof item === "string") return item.trim();
  if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 1 ||
      !Object.hasOwn(item, "text") || !("text" in item) || typeof item.text !== "string") return;
  return item.text.trim();
}

function approveSuggestedActions(raw: unknown, context: StoryContext, state: WorldState, warn?: (reason: string) => void): string[] {
  if (!Array.isArray(raw)) {
    warn?.(raw === undefined ? "本轮没有生成推荐行动。" : "推荐行动格式无效，已忽略。");
    return [];
  }
  const actions = new Set<string>();
  let discarded = false;
  for (const item of raw.slice(0, 12)) {
    const parsed = SuggestedActionSchema.safeParse(suggestionText(item));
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

// Only a compaction produced in this process can assign a turn range.
// A narrator or a copied JSON object cannot advance the archival cursor.
// Once committed, normal replay uses the saved host_recorded event alone.
const generatedCards = new WeakSet<EpisodeRecap>();
export function withCompaction(proposal: NarrativeProposal, pending?: Pick<HostChange, "episode_recap" | "reflection_notes">): NarrativeProposal {
  if (!pending?.episode_recap || proposal.decision) return proposal;
  const notes = [...new Set([...proposal.ruling?.reflection_notes ?? [], ...pending.reflection_notes ?? []])].slice(-4);
  const card = { ...pending.episode_recap };
  generatedCards.add(card);
  return { ...proposal, ruling: { ...proposal.ruling, episode_recap: card, ...(notes.length && { reflection_notes: notes }) } };
}

function changesFor(proposal: NarrativeProposal, state: WorldState): HostChange[] {
  if (proposal.ruling && !proposal.events.length) {
    const { earlier_contact: earlier, sleep, ...raw } = proposal.ruling;
    const earlier_contact = earlier && anonymousContact(earlier);
    const change = anonymousContact(raw);
    if (sleep) {
      delete change.closed_day;
      if (sleep.outcome === "overnight_completed") {
        const computed = Math.min(15, stageForDate(addStoryMinutes(getStoryMoment(state), change.minutes ?? 0).date) - 1);
        if (computed > closedDayFor(state)) change.closed_day = computed;
      }
    }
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
  const changes = proposal.events.map(event => {
    const change = changeForEvent(event);
    if (!change || (event.type === "npc_learned" && event.publicly_known)) {
      throw new InvalidProposal("Event is engine-owned or outside the current story scope");
    }
    const parsed = HostChangeSchema.safeParse(change);
    if (!parsed.success) throw new InvalidProposal("Malformed story record");
    return parsed.data;
  });
  // validateProposal forbids mixed model output. The engine may attach
  // only its own recap after validation. Merge it into the final translated
  // change so no additional story transition or event slot is needed.
  if (proposal.ruling) {
    if (!proposal.ruling.episode_recap ||
        Object.keys(proposal.ruling).some(k => k !== "episode_recap" && k !== "reflection_notes")) {
      throw new InvalidProposal("Conflicting story records");
    }
    Object.assign(changes.at(-1)!, proposal.ruling);
  }
  return changes;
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
function validateIceRescue(context: StoryContext, proposal: NarrativeProposal, warn?: (reason: string) => void) {
  const { state, command } = context;
  const change = proposal.ruling;
  const narration = proposal.blocks.filter(b => b.kind === "narration").map(b => b.text).join("\n").replace(/\*/gu, "");
  const ice = /冰面|冰上|湖面|湖心/u;
  // After a failed public attack it is a pursuer, not Zhiyou, who falls through the ice.
  const jointCrossing = isJointIceCrossing(state);
  const pursuerFalls = pursuerFallsThroughIce(narration);
  if (change?.ice_rescue && (!jointCrossing || pursuerFalls)) throw new InvalidProposal("Ice rescue requires a joint banquet crossing");
  const leaves = (change?.location && change.location !== "qianhai_shore") ||
    (change?.location_label && !ice.test(change.location_label)) ||
    narration.split(/[。！？]/u).some(s => !/还没|尚未|离岸还有|未曾|不曾|若|打算/u.test(s) &&
      /(?:两人|二人|你们|一道|一同).{0,24}(?:(?:踏上|走上|上了|登上)了?(?:对岸|岸边|岸上|岸)|上岸了?)/u.test(s));
  if (!change?.ice_rescue) {
    if (leaves && jointCrossing && !pursuerFalls && !state.host?.ice_rescue && command.command_type === "player_action" && !context.decision && !context.fate &&
        state.location === "qianhai_shore" && state.visibility === "face_to_face" && state.identity_known &&
        ice.test(state.scene.location_label) &&
        !/折返|退回|原路|回宴|回台|绕岸|改道|不上冰|下冰回/u.test(command.payload.text))
      throw new InvalidProposal("Ice rescue skipped before landing");
    // Reject a performed but unrecorded rescue. Never infer a state change from prose.
    const performance = proposal.blocks.map(b => b.text).join("\n").replace(/\*/gu, "");
    if (/[+＋]\s*10(?!\d)/u.test(performance) && /加值(?:合计|总计|共计)|你已(?:经)?成功了/u.test(performance) &&
        /把骰子收起来|收起骰子|把骰子收好/u.test(performance)) {
      throw new InvalidProposal("Ice rescue performance missing ruling");
    }
    return;
  }
  const contact = hostContact(state, change);
  if (leaves || state.host?.ice_rescue || context.decision || context.fate || change.request_fate || change.ending ||
      command.command_type === "fast_forward" || contact.visibility !== "face_to_face" || !contact.identified ||
      proposal.response_point.type !== "free_action") {
    throw new InvalidProposal("Ice rescue must end once on the ice without a roll or ending");
  }
  // The scripted sequence, never a guessed outcome, determines the total.
  const scores = [...narration.matchAll(/[+＋]\s*(\d{1,2})(?!\d)/gu)];
  const sum = scores.reduce((total, match) => total + Number(match[1]), 0);
  const sequence = scores.map(match => match[1]).join(",");
  if (sequence !== "3,2,2,3,10" && sequence !== "3,2,2,3,3,10")
    throw new InvalidProposal("Ice rescue needs narration bonuses ending in +10 and the correct 加值合计");
  const totals = [...narration.matchAll(/加值(?:合计|总计|共计)/gu)];
  if (totals.length > 1 || (totals[0] && totals[0].index! < scores.at(-1)!.index!))
    throw new InvalidProposal("Ice rescue has ambiguous arithmetic");
  const parts = proposal.blocks.filter(b => b.kind === "narration");
  const closing = parts.find(b => /^[「“『\s*]*(?:把骰子收起来|收起骰子|把骰子收好)(?:吧)?[。！!」”』\s*]*$/u.test(b.text));
  for (const b of parts) {
    b.text = b.text.replace(/加值(?:合计|总计|共计)[：: \t*]*(?:[0-9０-９]{1,3}|二十[一二三四五六七八九]?)(?=[分点。！!」”』\s*]|$)/u,
      m => m.replace(/合计|总计|共计/u,"合计").replace(/(?:[0-9０-９]+|二十[一二三四五六七八九]?)$/u,String(sum)))
      .replace(/^([「“『\s*]*)(?:收起骰子|把骰子收好)(?:吧)?([。！!」”』\s*]*)$/u, "$1把骰子收起来吧$2")
      .replace(/^([「“『\s*]*)你已成功了([。！!」”』\s*]*)$/u, "$1你已经成功了$2");
  }
  if (!totals.length && closing) closing.text = "「你的加值合计 " + sum + "。」\n" + closing.text;
  const corrected = parts.map(b => b.text).join("\n").replace(/\*/gu, "");
  const actual = corrected.match(/加值合计[：: \t]*(\d+)/u);
  if (!actual || Number(actual[1]) !== sum || actual.index! < scores.at(-1)!.index! ||
      !/难度\s*(?:二十|20)(?!\d)[\s\S]*加值合计[\s\S]*把骰子收起来[\s\S]*你已经成功了[\s\S]*(?:抱|拥)/u.test(corrected))
    throw new InvalidProposal("Ice rescue must finish the difficulty twenty performance and embrace");
  if (corrected !== narration) warn?.("本地核对冰面演出加值与收骰台词。");
}

// Only a receipt on the host inventory ledger establishes a player handoff.
// Mentions in dialogue, planned deliveries and custody notes cannot do so.
function recordInventory(change: HostChange, state: WorldState): WorldEvent {
  const sachet = (name: string) =>
    /^(?:一[个只枚]|那只|这只)?(?:(?:林?翩翩|林姑娘)(?:送的|的|所赠的?)?)?(?:旧|绣花)?香囊(?:一[个只枚])?(?:[（(].*[）)])?$/u.test(name);
  if (!change.items_received?.some(sachet)) return { type: "host_recorded", change };
  let held = state.inventory.some(item => sachet(item) && !change.items_given?.includes(item));
  const items_received = change.items_received.filter(item => {
    if (!sachet(item)) return true;
    if (/暂存|代管中|尚未交|未送达|未交付|待转交|未找到/u.test(item) && !/已交还|已转交|已取回/u.test(item)) {
      throw new InvalidProposal("Pending sachet cannot be received");
    }
    if (held) return false;
    held = true;
    return true;
  });
  return { type: "host_recorded", change: { ...change, items_received },
    ...(state.calendar?.sachet.held_by !== "player" && { sachet_received: true }) };
}

function validateChange(change: HostChange, state: WorldState, context: StoryContext) {
  if (change.exchanges?.length) {
    const entries = new Map<string, NonNullable<HostChange["exchanges"]>[number]>(
      state.host?.exchanges?.map(e => [e.id,e]));
    for (const e of change.exchanges) {
      const old = entries.get(e.id);
      if (old && (e.from !== old.from || e.to !== old.to || e.item !== old.item ||
          (["received","declined"].includes(old.stage) && old.stage !== e.stage)))
        throw new InvalidProposal("Conflicting exchange history");
      entries.set(e.id,e);
    }
  }
  if (change.dispatches?.length) {
    const current = new Map(state.host?.dispatches?.map(d => [d.id, { kind: d.kind, stage: d.stage }]));
    for (const entry of change.dispatches) {
      const prior = current.get(entry.id);
      if (prior && (prior.kind !== entry.kind || (dispatchClosed(prior.stage) && prior.stage !== entry.stage))) {
        throw new InvalidProposal("Conflicting dispatch update");
      }
      current.set(entry.id, entry);
    }
  }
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
  const onset = state.calendar?.milestones.doduo_onset;
  const starts = change.milestones?.includes("doduo_onset");
  if (starts || change.onset_day !== undefined) {
    if (state.banquet_wine?.joint_deaths || state.host?.story_flags?.includes("joint_deaths") ||
        change.story_flags?.includes("joint_deaths")) throw new InvalidProposal("Joint deaths exclude onset");
    if (onset && change.onset_day !== undefined && (onset.date.month !== 2 || onset.date.day !== change.onset_day)) {
      throw new InvalidProposal("The selected onset day is already recorded");
    }
    if (starts && change.occurred_at &&
        compareStoryMoments(change.occurred_at, getStoryMoment(state)) > (change.minutes ?? 0)) {
      throw new InvalidProposal("Onset cannot be confirmed in the future");
    }
    if (starts && onset) {
      const elapsed = change.occurred_at ? compareStoryMoments(change.occurred_at, onset)
        : compareStoryMoments(getStoryMoment(state), onset) + (change.minutes ?? 0);
      if (elapsed !== 0) throw new InvalidProposal("Conflicting confirmed onset");
    }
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
       change.items_given?.length || change.exchanges?.some(e => e.from === "zhiyou") || change.milestones?.includes("player_first_sleep") || change.relationship || change.gate_queue !== undefined)) {
    throw new InvalidProposal("Waiting does not authorize another action");
  }
}

// Reject only a direct transition from waiting for a reply to narrating
// its completion. An NPC's answer and a player-directed reply are different.
function answersForPlayer(blocks: NarrativeProposal["blocks"], action: string) {
  const reply = /^(?:我)?(?:便|就|先)?(?:照实|如实|据实|直接)?(?:答(?:复|话|道|应)?|回答|回应|回话|报上|告知)/u;
  if (action.split(/[，。！？；\n]/u).some(s => reply.test(s.trim()))) return false;
  let waiting = false;
  for (const block of blocks) {
    if (block.kind !== "narration") { waiting = false; continue; }
    for (const line of block.text.split(/[。！？；\n]/u).map(s => s.trim()).filter(Boolean)) {
      if (waiting && /^(?:你|知宥)?(?:回?答|回话|说)完/u.test(line)) return true;
      waiting = /(?<!没|未|不)等着?(?:你|知宥)(?:回?答(?:话|复)?|回话|开口|作答)$/u.test(line);
    }
  }
  return false;
}

/** The host decides the fiction. This boundary validates shape, authority, privacy,
 * and the mechanics of persisting a complete, replayable turn. */
export function approveNarrative(parent: StoryContext, raw: unknown, warn?: (reason: string) => void): {
  proposal: NarrativeProposal; events: WorldEvent[]; response: ResponsePoint; suggested_actions?: string[];
} {
  // Protect restored private notes in every public field without merging
  // them into the state that will be reduced or saved.
  const context = { ...parent, recovered: archivedMatters(parent) };
  const parsed = NarrativeProposalSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidProposal("Malformed narrative", "Malformed narrative: " + summarizeZodIssues(parsed.error.issues));
  const proposal = parsed.data;
  if (proposal.ruling?.episode_recap) {
    // Zod returns a clone. Keep it eligible for the authored closing
    // passage, which must pass the same approval again after insertion.
    if (!generatedCards.has((raw as NarrativeProposal).ruling!.episode_recap!)) {
      throw new InvalidProposal("Only the engine can assign an episode recap");
    }
    generatedCards.add(proposal.ruling.episode_recap);
  }
  if (proposal.ruling?.reflection_notes) {
    const notes = proposal.ruling.reflection_notes.filter(isReflectionNote);
    if (notes.length) proposal.ruling.reflection_notes = notes;
    else delete proposal.ruling.reflection_notes;
  }
  const { state, command, decision } = context;
  const ooc = command.command_type === "ooc_question";
  const point = proposal.response_point;
  const text = proposal.blocks.map(block => block.text).join("\n");
  if (proposal.blocks.some(b => ooc ? b.kind !== "ooc_answer" : !["narration", "dialogue"].includes(b.kind))) {
    throw new InvalidProposal("Engine-owned block kind");
  }
  if (proposal.blocks.some(b => b.speaker === "player")) throw new InvalidProposal("Narrator spoke for the player");
  if (point.type === "npc_question_pending" && !point.question.trim()) throw new InvalidProposal("Empty pending question");
  if (command.command_type === "player_action" && !decision && !context.fate) {
    const previous = state.response_point;
    const continuing = previous.type === "npc_question_pending" && point.type === "npc_question_pending" &&
      previous.question === point.question && previous.asker_display_name === point.asker_display_name;
    // The composer can display the speaker alone. Require a visible exchange
    // for a *new* question, allowing indirect speech and unresolved earlier turns.
    if (point.type === "npc_question_pending" && !continuing && !/[?？]/u.test(point.question) &&
        !proposal.blocks.some(b => b.kind === "dialogue" || /[？?问询「“]/u.test(b.text) || b.text.includes(point.question))) {
      throw new InvalidProposal("Pending question missing from prose");
    }
    if (answersForPlayer(proposal.blocks, command.payload.text)) throw new InvalidProposal("Narrator spoke for the player");
  }
  if (ooc) {
    assertVisible(text, context);
    if (proposal.ruling || proposal.decision || proposal.events.length || proposal.presentation?.length) {
      throw new InvalidProposal("Out-of-character answer changes story");
    }
    assertIdentityVisible(text, state);
    return { proposal, events: [], response: state.response_point };
  }
  // A fixed narrator can bypass provider-side validation. Check event ownership
  // before discarding dream-only changes, including in restored legacy results.
  if (proposal.events.length && inSecondDream(context, proposal.blocks)) changesFor(proposal, state);
  isolateSecondDream(context, proposal);
  const sleepError = sleepClosureError(context, proposal);
  if (sleepError) throw new InvalidProposal(sleepError);
  if ((proposal.decision || proposal.ruling?.request_fate) && !state.host?.ice_rescue && isJointIceCrossing(state) &&
      (/冰面|冰上|湖面|湖心/u.test(state.scene.location_label) || /崴脚|冰缝|冰窟/u.test(text))) {
    throw new InvalidProposal("Joint ice crossing requires no roll");
  }
  if (proposal.decision) {
    assertVisible(text, context);
    checkDecision(context, proposal);
    assertIdentityVisible(text, state);
    return { proposal, events: [], response: state.response_point };
  }

  validateIceRescue(context, proposal, warn);
  const changes = changesFor(proposal, state);
  preserveSleepProgress(state, changes);
  // A message may reach the player this turn. Only an explicit public fact
  // can release character knowledge; private notes and reflections stay private.
  const disclosed = changes.flatMap(change => [
    ...(change.facts ?? []), ...(change.memories ?? []).filter(memory => memory.shared).map(memory => memory.fact),
  ]);
  const updates = changes.flatMap(change => change.dispatches ?? []);
  const pendingItems = privateExchanges(state, changes.flatMap(c => c.exchanges ?? []));
  const pendingDispatches = [...pendingItems, ...undelivered(updates), ...proposal.events.flatMap(event =>
    event.type === "mansion_message" && event.outcome !== "delivered" ? [event.word] : [])];
  const mentionsMessage = phraseMatcher(messagePhrases(state, pendingDispatches));
  const accepted = disclosed.filter(value => !mentionsMessage(value));
  const relays = witnessedRelays(context, changes, proposal);
  if (!relays) rejectPrivate();
  accepted.push(...relays);
  const visible = { ...context, pendingItems, pendingDispatches, previously_disclosed: [...(context.previously_disclosed ?? []), ...accepted] };
  assertVisible(text, visible);
  // New shared memories must not silently publish a private relay for later turns.
  if (disclosed.length > 1 && mentionsMessage(disclosed.join("\n"))) {
    const { shared, known } = publicEvidence(visible);
    if (revealsMessage(disclosed.join("\n"), state, shared, known, pendingDispatches)) rejectPrivate("fact");
  }
  for (const value of disclosed) {
    if (context.fate || pendingItems.some(note => value.includes(note)) || mentionsMessage(value)) assertVisible(value, visible, "fact");
  }
  const privateNotes = changes.flatMap(change => [...change.notes ?? [], ...change.reflection_notes ?? []])
    .map(noteBody).filter(substantialPhrase);
  assertPublicPhrases(text, privateNotes);
  const events: WorldEvent[] = [];
  let next = state;
  let heard = state;
  let minutes = 0;
  for (const change of changes) {
    validateChange(change, next, context);
    minutes += change.minutes ?? 0;
    if (minutes > maxPlayerActionMinutes) throw new InvalidProposal("Time elapsed outside the authorized interval");
    const event = recordInventory(change, next);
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
  if (changes.some(change => change.memories?.some(memory => !memory.shared))) {
    const updated = { ...visible, state: next };
    assertVisible(text, updated);
    for (const change of changes) if (change.location_label) assertVisible(change.location_label, updated, "fact");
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
    assertVisible(point.question, { ...visible, state: next }, "response_point");
    assertIdentityVisible(point.question, heard, "response_point");
  }
  const response: ResponsePoint = next.ending?.phase === "finished" ? { type: "ended_or_epilogue" }
    : questionFor(point, proposal.blocks, heard);
  events.push({ type: "response_point_set", response_point: response });
  return { proposal, events, response,
    ...(context.fate || next.host?.fate_requested || next.ending?.phase === "finished" ? {} : {
      suggested_actions: approveSuggestedActions(proposal.suggested_actions, visible, next, warn),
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
