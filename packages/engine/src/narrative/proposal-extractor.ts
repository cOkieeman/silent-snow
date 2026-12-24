import { NarrativeProposalSchema, type HostRuling, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import { fastForwardQuestion, narratedMinutes, rememberWait } from "../domain/fast-forward-boundary.js";
import { fastForwardBudget } from "../domain/fast-forward.js";
import { InvalidProposal } from "../domain/narrative.js";
import { DepartureEvidenceReferenceError, resolveDepartureEvidenceReferences } from "./departure-evidence.js";
import { decodeModelOutput, discardUnavailablePresentation, ModelOutputSyntaxError, syntaxCorrection } from "./model-output.js";
import { summarizeZodIssues } from "./diagnostics.js";
import { appointmentFormat, departureEvidenceInstructions } from "./prompt-instructions.js";
import {
  canonicalSource, forwardQuestionCorrection, ProposalRejection, validateProposal,
} from "./proposal-validator.js";
import { modelRuling, parseWriterDraft, WriterOutputError } from "./writer.js";
import { withoutRecordStamp } from "./record-sources.js";
import { inventoryReferences, itemToken, resolveGivenItem } from "./inventory-references.js";

export function dialogueReference(blocks: NarrativeProposal["blocks"], fastForward: boolean): string | undefined {
  if (fastForward) return fastForwardQuestion(blocks);
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.kind === "dialogue") return block.text.trim().slice(0, 4096);
  }
}

function knownResponseCopy(input: unknown) {
  const checked = NarrativeProposalSchema.shape.response_point.safeParse(input);
  if (checked.success) return checked.data;
  if (input !== null && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 2 &&
      "type" in input && input.type === "npc_question_pending" &&
      "question_from" in input && input.question_from === "last_dialogue") {
    return { type: "npc_question_pending", question_from: "last_dialogue" } as const;
  }
}

function discardRedundantResponseEvents(fields: Record<string, unknown>, question: string | undefined) {
  if (!Array.isArray(fields.events) || !fields.events.length) return;
  const point = knownResponseCopy(fields.response_point);
  if (!point) return;
  fields.events = fields.events.filter((event: unknown) => {
    if (event === null || typeof event !== "object" || !("type" in event) || event.type !== point.type) return true;
    const copy = knownResponseCopy(event);
    if (!copy || copy.type !== point.type) return true;
    if (copy.type !== "npc_question_pending" || point.type !== "npc_question_pending") return false;
    if ("question" in copy && "question" in point) return copy.question !== point.question;
    if ("question_from" in copy && "question_from" in point) return false;
    return question !== ("question" in copy ? copy.question : "question" in point ? point.question : undefined);
  });
}

function canClearWaitReference(fields: Record<string, unknown>, blocks: NarrativeProposal["blocks"], index?: number): boolean {
  const last = blocks.at(-1);
  const cited = index === undefined ? blocks.filter(block => block.kind === "dialogue").at(-1) : blocks[index - 1];
  if (last?.kind !== "narration" || /[?？]/u.test(cited?.text ?? "") ||
      blocks.some(block => (block.kind === "narration" || block.speaker) && /[?？]/u.test(block.text))) return false;
  const narrated = narratedMinutes(last.text);
  return Array.isArray(fields.events) && fields.events.some(event =>
    (event?.type === "story_time_advanced" || event?.type === "time_elapsed") && narrated.includes(event.minutes));
}

function groundInterruptedWait(proposal: NarrativeProposal, limit: number): NarrativeProposal {
  if (proposal.response_point.type !== "npc_question_pending") return proposal;
  const { blocks, events } = proposal;
  const isElapsed = (event: NarrativeProposal["events"][number]) =>
    event.type === "story_time_advanced" || event.type === "time_elapsed";
  const reported = events.filter(isElapsed).reduce((total, event) => total + event.minutes, 0);
  if (!reported || reported > limit) return proposal;
  const firstInterruption = events.findIndex(event => event.type === "player_observed" ||
    (event.type === "scene_contact" && event.mode !== "offstage"));
  if (firstInterruption >= 0 && events.slice(firstInterruption + 1).some(isElapsed)) return proposal;

  // The wait limit is not evidence of time passing. A direct interruption can happen immediately.
  const stated = new Set(blocks.slice(0, -1).filter(block => block.kind === "narration").flatMap(block => narratedMinutes(block.text)));
  if (stated.has(reported)) return proposal;
  const elapsed = Math.min(reported, stated.size === 1 ? [...stated][0]! : 0);
  if (elapsed === reported) return proposal;
  const firstElapsed = events.findIndex(isElapsed);
  return { ...proposal, events: events.flatMap<NarrativeProposal["events"][number]>((event, index) => !isElapsed(event) ? [event] :
    index === firstElapsed && elapsed > 0 ? [{ type: "story_time_advanced", minutes: elapsed }] : []) };
}

export const languageRepairInstruction = '若请求列出 latin_words，顺手填 language_repairs 对象，将各词原样作为键，值写成贴合该句的自然清初汉语，只用一至十个汉字。只替换这些词，保留原意、说话人、时长、行动与已锁定结果。不确定的词省略。';

function repairDraftLanguage(blocks: NarrativeProposal["blocks"], terms: readonly string[], replacements: unknown,
  ctx: StoryContext, waitedMinutes: number | undefined) {
  const fixed = new Map<string, string>();
  if (replacements && typeof replacements === "object" && !Array.isArray(replacements)) {
    for (const word of terms) {
      if (!Object.hasOwn(replacements, word)) continue;
      const value = (replacements as Record<string, unknown>)[word];
      if (typeof value === "string" && /^[\p{Script=Han}]{1,10}$/u.test(value)) fixed.set(word, value);
    }
  }
  const rewrite = (text: string) => text.replace(/[ \t]*([A-Za-z]+)[ \t]*/g, (match, word: string) => fixed.get(word) ?? match);
  const revised = blocks.map(block => ({ ...block, text: rewrite(block.text) }));
  if (fixed.size) {
    try {
      parseWriterDraft(JSON.stringify({ blocks: revised, waited_minutes: waitedMinutes }),
        ctx.command.command_type === "fast_forward" ? "wait" : "story");
      return { blocks: revised, rewrite };
    } catch (error) {
      if (!(error instanceof WriterOutputError)) throw error;
    }
  }
  return { blocks, rewrite: (text: string) => text };
}

/** Only the host may create facts and decide what the player must answer. */
export function hostProposal(ctx: StoryContext, blocks: NarrativeProposal["blocks"], result: HostRuling, waitedMinutes?: number) {
  const { response_point = { type: "free_action" }, decision, presentation, suggested_actions, ...ruling } = result;
  if (ctx.record_times !== false && ctx.history_moments?.some(m => m.records?.length)) {
    if (ruling.notes) ruling.notes = ruling.notes.map(withoutRecordStamp);
    if (ruling.facts) ruling.facts = ruling.facts.map(withoutRecordStamp);
    if (ruling.memories) ruling.memories = ruling.memories.map(m => ({ ...m, fact: withoutRecordStamp(m.fact) }));
  }
  if (ruling.items_given?.length || ruling.items_received?.length) {
    const refs = inventoryReferences(ctx.state.inventory, ctx.stable_item_refs);
    // Keep legacy short references exact and preserve handoffs established
    // by the opening premise even when the item was never inventoried.
    if (ruling.items_given) ruling.items_given = ruling.items_given.map(item =>
      ctx.stable_item_refs === false ? refs?.get(item) ?? item : resolveGivenItem(item, ctx.state.inventory, refs));
    if (ctx.stable_item_refs !== false) {
      // A stale or ambiguous key isn't a physical object, even on an empty
      // branch. Preserve literal names already present in legacy inventories.
      const plain = (item: string) => !itemToken.test(item) || ctx.state.inventory.includes(item);
      // A wait cannot authorize a handoff. Leave even malformed attempts
      // visible to the existing command authorization check.
      if (ruling.items_given && ctx.command.command_type !== "fast_forward") {
        ruling.items_given = ruling.items_given.filter(plain);
      }
      // A host may invent a number before a fully named incoming item. Only
      // unwrap that exact wire form. A copied current key cannot mint an item.
      if (ruling.items_received) ruling.items_received = ruling.items_received.flatMap(item => {
        if (plain(item)) return [item];
        const prefixed = /^(物#\d{6})[ \t]+(\p{Script=Han}.*)$/u.exec(item);
        if (!prefixed || refs?.has(prefixed[1]!) || itemToken.test(prefixed[2]!)) return [];
        return [prefixed[2]!];
      });
    }
  }
  // A check may echo the current position without settling anything. Normalize
  // only those exact echoes; changes and private notes still go through approval.
  if (decision && ctx.command.command_type === "player_action" && !ctx.decision && !ctx.fate) {
    if (ruling.minutes === 0) delete ruling.minutes;
    if (ruling.location === ctx.state.location) delete ruling.location;
    if (ruling.gate_queue === ctx.state.gate_queue) delete ruling.gate_queue;
  }
  if (waitedMinutes !== undefined) {
    if (ruling.minutes !== undefined && ruling.minutes !== waitedMinutes) {
      throw new ProposalRejection("proposal conflicting wait durations", "等待的实际时长须与 waited_minutes 相符。");
    }
    ruling.minutes = waitedMinutes;
  }
  return validateProposal({ blocks, events: [], ruling, response_point, decision, presentation, suggested_actions, sources: [] }, ctx);
}

/** The helper endpoint never receives a writeable copy of the ruling. */
export function annotateProposal(text: string, proposal: NarrativeProposal, ctx: StoryContext, terms: readonly string[]) {
  const raw = decodeModelOutput(text, false);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid annotations");
  const { language_repairs, suggested_actions } = raw as Record<string, unknown>;
  const repaired = terms.length ? repairDraftLanguage(proposal.blocks, terms, language_repairs, ctx,
    ctx.command.command_type === "fast_forward" ? proposal.ruling?.minutes : undefined) : undefined;
  const response = proposal.response_point;
  return {
    ...proposal,
    ...(repaired ? { blocks: repaired.blocks,
      response_point: response.type === "npc_question_pending" ? { ...response, question: repaired.rewrite(response.question) } : response } : {}),
    suggested_actions: proposal.suggested_actions ?? suggested_actions,
  };
}

export async function extractProposal(text: string, blocks: NarrativeProposal["blocks"], ctx: StoryContext, refs: readonly string[],
  allowsOffstageIllustration: boolean, languageWords: readonly string[],
  waitedMinutes: number | undefined, warn: (reason: string) => void) {
  let input: unknown;
  try { input = decodeModelOutput(text); }
  catch (error) {
    if (!(error instanceof ModelOutputSyntaxError)) throw error;
    throw new ProposalRejection(error.message, syntaxCorrection(error.kind));
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ProposalRejection("proposal extraction is not an object", "只返回包含 events 和 response_point 的 JSON 对象。");
  }
  if (Object.hasOwn(input, "blocks")) {
    throw new ProposalRejection("proposal extraction attempts to replace blocks", "正文 blocks 已固定。从回复删除 blocks，只提取事件、回应点及可选字段。");
  }
  // Retired review flags carry no story authority. A flag alone is still an
  // incomplete transcript, so the helper must return actual protocol fields.
  const { language_repairs, writer_issue: _retiredReview, ...metadata } = input as Record<string, unknown>;
  const remaining = languageWords.length ? repairDraftLanguage(blocks, languageWords, language_repairs, ctx, waitedMinutes) : undefined;
  blocks = remaining?.blocks ?? blocks;
  if (remaining && blocks.some(block => /[A-Za-z]/u.test(block.text))) {
    warn("正戏仍有英文词未能可靠改写，保留原句并继续审核。");
  }
  if (Object.hasOwn(metadata, "ruling")) {
    const parsed = modelRuling.safeParse(metadata.ruling);
    if (!parsed.success || Object.keys(metadata).some(key => key !== "ruling" && key !== "suggested_actions")) {
      const reason = parsed.success ? "unexpected top-level fields" : summarizeZodIssues(parsed.error.issues);
      throw new ProposalRejection("proposal malformed ruling: " + reason,
        "只返回一个 ruling 对象，建议行动可放在顶层 suggested_actions。时间、回应点和状态一律放入 ruling。检查 ruling 内的字段和类型：" + reason +
        (reason.includes("$.appointments") ? "。" + appointmentFormat : "") +
        (reason.includes("$.memories") ? '。memories 每项格式 {"npc":"角色编号","fact":"实际得知的事","shared":true}，双方都知道才用 true，没有新记忆填 []。' : ""));
    }
    return hostProposal(ctx, blocks, { ...parsed.data, suggested_actions: parsed.data.suggested_actions ?? metadata.suggested_actions }, waitedMinutes);
  }
  const fields = { ...metadata, blocks } as Record<string, unknown>;
  const dialogue = dialogueReference(blocks, ctx.command.command_type === "fast_forward");
  if (remaining && fields.response_point && typeof fields.response_point === "object" &&
      "question" in fields.response_point && typeof fields.response_point.question === "string") {
    fields.response_point = { ...fields.response_point, question: remaining.rewrite(fields.response_point.question) };
  }
  // A copy of the actual response carries no world event. Other invalid entries stay visible to Zod.
  discardRedundantResponseEvents(fields, dialogue);
  try {
    resolveDepartureEvidenceReferences(fields);
  }
  catch (error) {
    if (!(error instanceof DepartureEvidenceReferenceError)) throw error;
    throw new ProposalRejection(error.message, departureEvidenceInstructions);
  }
  const proposesFaceToFace = Array.isArray(fields.events) && fields.events.some(event =>
    event?.type === "scene_contact" && event.mode === "face_to_face");
  discardUnavailablePresentation(fields, {
    allowsOffstageIllustration, visibility: proposesFaceToFace ? "face_to_face" : ctx.state.visibility,
  });
  {
    const point = fields.response_point;
    if (point && typeof point === "object" && "question_from_block" in point) {
      const index = point.question_from_block;
      if (ctx.command.command_type !== "fast_forward" || !("type" in point) || point.type !== "npc_question_pending" ||
          Object.keys(point).some(key => !["type", "question_from_block", "asker_display_name"].includes(key)) ||
          typeof index !== "number" || !Number.isInteger(index) || index < 1 || index > blocks.length) {
        throw new ProposalRejection("proposal invalid fast-forward question block reference", forwardQuestionCorrection);
      }
      const question = fastForwardQuestion(blocks, index);
      if (!question) {
        if (canClearWaitReference(fields, blocks, index)) fields.response_point = { type: "free_action" };
        else throw new ProposalRejection("proposal fast-forward reference is not an NPC question", forwardQuestionCorrection);
      } else {
        if (index !== blocks.length) throw new InvalidProposal("Fast forward continued past a player choice");
        fields.response_point = { type: "npc_question_pending", question,
          ...("asker_display_name" in point ? { asker_display_name: point.asker_display_name } : {}) };
      }
    } else if (point && typeof point === "object" && Object.hasOwn(point, "question_from")) {
      const reference = point as Record<string, unknown>;
      const fastForward = ctx.command.command_type === "fast_forward";
      if (reference.type !== "npc_question_pending" || reference.question_from !== "last_dialogue" ||
          Object.keys(reference).some(key => !["type", "question_from", "asker_display_name"].includes(key))) {
        throw new ProposalRejection("proposal question_from has an invalid reference shape",
          '使用 question_from 时，response_point 填 {"type":"npc_question_pending","question_from":"last_dialogue"}，可另填已公开的 asker_display_name。');
      }
      if (!dialogue && fastForward && !canClearWaitReference(fields, blocks)) {
        throw new ProposalRejection("proposal question_from does not reference final dialogue",
          forwardQuestionCorrection);
      }
      fields.response_point = dialogue ? { type: "npc_question_pending", question: dialogue,
        ...(Object.hasOwn(reference, "asker_display_name") ? { asker_display_name: reference.asker_display_name } : {}) } : { type: "free_action" };
    }
    if (!Object.hasOwn(fields, "sources")) fields.sources = [];
    if (Array.isArray(fields.sources) && fields.sources.every(ref => typeof ref === "string")) {
      const canonical: string[] = [];
      for (const [i, ref] of fields.sources.entries()) canonical.push(await canonicalSource(ref, refs, i));
      fields.sources = canonical;
    }
  }
  const proposal = validateProposal(fields, ctx);
  if (proposal.events.some(event => event.type === "pianpian_left_estate" && event.together === undefined)) {
    throw new ProposalRejection("proposal pianpian_left_estate is missing together",
      'pianpian_left_estate 需要布尔值 together。实际与知宥同行时填 true，实际独行时填 false。尚未离府就省略事件。');
  }
  if (proposal.events.some(event => event.type === "sachet_transfer" && event.via === undefined)) {
    throw new ProposalRejection("proposal sachet_transfer is missing via",
      'sachet_transfer 的 via 按实际传递路线填 in_person 或 wall_crack。尚未实际交接就省略事件。');
  }
  if (ctx.command.command_type !== "fast_forward") return proposal;
  if (waitedMinutes === undefined) return groundInterruptedWait(proposal, fastForwardBudget(ctx.state, ctx.command.payload.minutes));
  rememberWait(proposal, waitedMinutes);
  return proposal;
}
