import type { ResponsePoint, StoryBlock } from "@xueluo/contracts";
import type { BranchRow, CandidateRow } from "../runtime/records.js";

export interface ExpressionRevision {
  candidate_id: string;
  block_id: string;
  text: string;
  session_revision: number;
}

/** Preserve clause boundaries, numbers, quote direction and words other than an explicit speech attribution. */
function expressionKey(text: string) {
  let inDoubleQuote = false;
  let inSingleQuote = false;
  const normalized = text.normalize("NFC")
    .replace(/[！-～]/gu, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/["“”「」]/gu, c => {
      inDoubleQuote = c === '"' ? !inDoubleQuote : c === "“" || c === "「";
      return inDoubleQuote ? "“" : "”";
    })
    .replace(/['‘’『』]/gu, c => {
      inSingleQuote = c === "'" ? !inSingleQuote : c === "‘" || c === "『";
      return inSingleQuote ? "‘" : "’";
    })
    .replace(/(?<![0-9])。|。(?![0-9])/gu, ".").trim();
  const wrapped = normalized.replace(/[\t\n\r \u3000]+/gu, (gap, offset: number) => {
    const left = normalized.charAt(offset - 1);
    const right = normalized.charAt(offset + gap.length);
    // Whitespace may separate words or numbers in Latin text. Chinese line wrapping does not insert a word.
    if ((/\d/u.test(left) && /[.\-/+:]/u.test(right)) || (/[.\-/+:]/u.test(left) && /\d/u.test(right))) return " ";
    return /[\p{L}\p{N}]/u.test(left) && /[\p{L}\p{N}]/u.test(right) &&
      !/\p{Script=Han}/u.test(left + right) ? " " : "";
  });
  // Only a complete direct-speech attribution is interchangeable. The bare verb
  // in a sentence such as “她说到了渡口” describes a different construction.
  return wrapped.replace(/(^|[.!?。！？])([他她])说道?(?=:[“‘])/gu, "$1$2说");
}

export const sameExpression = (before: string, after: string) => expressionKey(before) === expressionKey(after);
export const editableExpression = (block: StoryBlock) => block.kind === "narration" || block.kind === "dialogue";
const authoredQuestion = "那你也记得，那时你怎样待我的吗？";
export const preservesAuthoredWords = (source: string, revised: string) =>
  !source.includes(authoredQuestion) || revised.includes(authoredQuestion);

export function displayBlocks(branch: Pick<BranchRow,"expression_revisions">, candidate: Pick<CandidateRow,"candidate_id"|"blocks">): StoryBlock[] {
  const revisions = branch.expression_revisions;
  if (!revisions?.length) return candidate.blocks;
  const texts = new Map<string,string>();
  for (const revision of revisions) {
    if (revision.candidate_id === candidate.candidate_id) texts.set(revision.block_id,revision.text);
  }
  return candidate.blocks.map(block => texts.has(block.block_id) ? { ...block, text:texts.get(block.block_id)! } : block);
}

export function displayResponsePoint(branch: BranchRow, candidate: Pick<CandidateRow, "candidate_id" | "blocks"> | null, point: ResponsePoint): ResponsePoint {
  if (point.type !== "npc_question_pending" || !candidate || !branch.expression_revisions?.length) return point;
  const source = candidate.blocks.at(-1);
  if (source?.kind !== "dialogue" || !source.text.includes(point.question)) return point;
  const revised = displayBlocks(branch,candidate).at(-1)!;
  if (source.text === point.question) return { ...point, question:revised.text };
  if (source.text === revised.text) return point;
  // A response may quote just part of the dialogue. Locate its characters across new
  // line wraps, then check their equivalence before presenting the revised question.
  const offset = source.text.indexOf(point.question);
  const characters = /\S\p{M}*/gu;
  const before = Array.from(source.text.slice(0, offset).matchAll(characters)).length;
  const after = Array.from(source.text.slice(offset + point.question.length).matchAll(characters)).length;
  const count = Array.from(point.question.matchAll(characters)).length;
  const revisedCharacters = Array.from(revised.text.matchAll(characters));
  for (const start of [before, revisedCharacters.length - after - count]) {
    const first = revisedCharacters[start];
    const last = revisedCharacters[start + count - 1];
    if (first && last) {
      const question = revised.text.slice(first.index, last.index + last[0].length);
      if (sameExpression(point.question, question)) return { ...point, question };
    }
  }
  return point;
}
