import { NarrativeProposalSchema, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import { fastForwardQuestion, narratedMinutes, rememberWait } from "../domain/fast-forward-boundary.js";
import { fastForwardBudget } from "../domain/fast-forward.js";
import { InvalidProposal, trackedKnowledgeNpcs } from "../domain/narrative.js";
import { DepartureEvidenceReferenceError, resolveDepartureEvidenceReferences } from "./departure-evidence.js";
import { EventChoiceError, resolveEventChoices, type EventChoice } from "./event-choices.js";
import { decodeModelOutput, discardUnavailablePresentation, ModelOutputSyntaxError } from "./model-output.js";
import { departureEvidenceInstructions } from "./prompt-instructions.js";
import {
  canonicalSource, forwardQuestionCorrection, ProposalRejection, validateProposal, WriterReviewRejection,
} from "./proposal-validator.js";
import { parseWriterDraft, WriterOutputError } from "./writer.js";

const writerReviewCorrections = {
  player_agency: "不要替知宥作答或作出新的决定。玩家已授权如实回答、例行登记或回房睡下的部分可以简述，不能替他另作承诺、撒谎或决定。",
  unauthorized_transition: "正文让知宥未经授权换了地点，或跨过了本局尚未成立的关键条件。请停在当前实际进展或下一次交给玩家的选择处。",
  unresolved_risk: "这个行动有实际风险，而成败仍未判定。写到玩家尝试之后、结果未揭晓时为止，留给填表员提出普通判定。",
} as const;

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

export const languageRepairInstruction = '若请求列出 latin_words，顺手填 language_repairs 对象，将各词原样作为键，值写成贴合该句的自然清初汉语，只用一至十个汉字。只替换这些词，保留原意、说话人、时长、行动与已锁定结果。照替换后的语义记账。不确定的词省略。如果要报告 writer_issue，仍只返回该字段。';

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
  const revised = blocks.map(block => block.text === ctx.fact_edit?.replacement ? block : { ...block, text: rewrite(block.text) });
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

export async function extractProposal(text: string, blocks: NarrativeProposal["blocks"], ctx: StoryContext, refs: readonly string[],
  choices: readonly EventChoice[], allowsOffstageIllustration: boolean, languageWords: readonly string[],
  waitedMinutes: number | undefined, warn: (reason: string) => void) {
  let input: unknown;
  try { input = decodeModelOutput(text); }
  catch (error) {
    if (!(error instanceof ModelOutputSyntaxError)) throw error;
    throw new ProposalRejection(error.message,
      "上一份回复无法解析为完整 JSON。请检查括号、引号和结尾，只输出一个 JSON 对象。");
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ProposalRejection("proposal extraction is not an object", "只返回包含 events 和 response_point 的 JSON 对象。");
  }
  if (Object.keys(input).length === 1 && "writer_issue" in input && typeof input.writer_issue === "string" &&
      Object.hasOwn(writerReviewCorrections, input.writer_issue)) {
    const issue = input.writer_issue as keyof typeof writerReviewCorrections;
    throw new WriterReviewRejection("extractor flagged writer issue: " + issue, writerReviewCorrections[issue]);
  }
  if (Object.hasOwn(input, "blocks")) {
    throw new ProposalRejection("proposal extraction attempts to replace blocks", "正文 blocks 已固定。从回复删除 blocks，只提取事件、回应点及可选字段。");
  }
  const { language_repairs, ...metadata } = input as Record<string, unknown>;
  const remaining = languageWords.length ? repairDraftLanguage(blocks, languageWords, language_repairs, ctx, waitedMinutes) : undefined;
  blocks = remaining?.blocks ?? blocks;
  if (remaining && blocks.some(block => /[A-Za-z]/u.test(block.text))) {
    warn("正戏仍有英文词未能可靠改写，保留原句并继续审核。");
  }
  const fields = { ...metadata, blocks } as Record<string, unknown>;
  const dialogue = dialogueReference(blocks, ctx.command.command_type === "fast_forward");
  if (remaining && fields.response_point && typeof fields.response_point === "object" &&
      "question" in fields.response_point && typeof fields.response_point.question === "string") {
    fields.response_point = { ...fields.response_point, question: remaining.rewrite(fields.response_point.question) };
  }
  // A copy of the actual response carries no world event. Other invalid entries stay visible to Zod.
  discardRedundantResponseEvents(fields, dialogue);
  if (ctx.command.command_type === "player_action" && Array.isArray(fields.events) && !fields.decision) {
    fields.events = fields.events.filter((event: unknown) => {
      if (!event || typeof event !== "object" || Array.isArray(event)) return true;
      const entry = event as Record<string, unknown>;
      if (entry.type !== "npc_learned" || typeof entry.npc !== "string" ||
          trackedKnowledgeNpcs.some(npc => npc === entry.npc) ||
          typeof entry.fact !== "string" || !entry.fact.trim() ||
          (entry.source !== "heard_from_player" && entry.source !== "observed_in_scene") ||
          Object.keys(entry).some(key => !["type", "npc", "fact", "source"].includes(key))) return true;
      warn("省略非记忆追踪角色的知悉事件，保留正文。");
      return false;
    });
  }
  try {
    resolveEventChoices(fields, choices);
    resolveDepartureEvidenceReferences(fields);
  }
  catch (error) {
    if (error instanceof EventChoiceError) {
      throw new ProposalRejection(error.message,
        '只按本轮实际发生的事实引用 event_choices 中的现有编号，例如 {"choice":1}。这类对象只含 choice，没重要变化用 events: []。');
    }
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
