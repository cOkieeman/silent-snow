import type { Visibility } from "@xueluo/contracts";
import { PresentationSuggestionSchema } from "@xueluo/contracts/internal";

const chinesePreface = /^(?:(?:好(?:的)?|当然)[，,。！!]\s*)?(?:(?:以下|下面)(?:是|为)?|这是)?\s*(?:本轮的?\s*)?(?:JSON(?:\s*格式(?:的)?)?(?:\s*(?:主持)?提案)?|(?:主持)?提案(?:\s*JSON)?)\s*[：:]\s*/iu;
const englishPreface = /^(?:here(?: is|[’']s) (?:the )?(?:requested )?)?JSON(?: (?:proposal|response))?\s*:\s*/iu;
const storyPreface = /^(?:(?:好(?:的)?|当然)[，,。！!]\s*)?(?:(?:以下|下面)(?:是|为)?|这是)\s*(?:本轮的?\s*)?(?:剧情)?正文\s*[：:]\s*/u;
const closingNote = /(?<=[}`])\s+(?:以上(?:是|为)?(?:本轮的?)?(?:\s*JSON\s*)?(?:主持)?(?:提案|回复|正文)?[。.!！]?|End of JSON[.!]?)$/iu;
const wholeFence = /^```(?:json\b)?([\s\S]*)```$/iu;

const openingThink = /^<think\s*>/iu;
const nextThinkTag = /<\/?think\s*>/iu;
const proseFields = new Set([
  "text", "question", "fact", "evidence", "note", "observation", "action_summary", "success_stakes", "failure_stakes",
]);
const proseLists = new Set(["facts", "notes"]);

type RepairKind = "unescaped_quote" | "trailing_comma";
export type ModelOutputRepair = RepairKind | "raw_line_break" | "empty_question_slots" | "missing_closing_brace" | "hoisted_presentation" | "deduped_waited_minutes" | "omitted_completed_closed_day" | "question_from_block" | "question_index" | "sleep_fields" | "illustration_marker" | "player_echo"
  | "extra_closing_brace" | "ruling_fields" | "exchange_id" | "question_number"
  | "narration_spacing" | "empty_speaker" | "block_envelope" | "block_kind" | "empty_ruling" | "plain_narration"
  | "empty_list" | "return_id" | "wire_decoration" | "single_reply" | "ordinary_exchange_id";
type SyntaxKind = RepairKind | "empty_document" | "non_json_prose" | "truncated" | "trailing_content" |
  "invalid_escape" | "invalid_separator" | "invalid_syntax";

function syntaxKind(body: string, message: string, offset: number | undefined, repair?: RepairKind): SyntaxKind {
  if (!body) return "empty_document";
  if (!/^(?:[\[{"\d-]|true\b|false\b|null\b)/u.test(body)) return "non_json_prose";
  if (/^Unexpected non-whitespace character after JSON/u.test(message)) return "trailing_content";
  if ((offset !== undefined && offset >= body.length) || /^Unexpected end of JSON input$|^Unterminated string in JSON/u.test(message)) {
    return "truncated";
  }
  if (/^Bad (?:escaped character|Unicode escape|control character) in /u.test(message)) return "invalid_escape";
  if (offset !== undefined && /^Expected ',' or /u.test(message) && /[，、；"{\[]/u.test(body[offset]!)) return "invalid_separator";
  return repair ?? "invalid_syntax";
}

const corrections: Record<SyntaxKind, string> = {
  empty_document: "上次没有给出 JSON。请直接输出所需对象。",
  non_json_prose: "直接从左花括号开始，去掉前言、代码围栏和尾注。",
  truncated: "上一份 JSON 在结尾中断。请适当精简，重新给出完整对象，不要只续写结尾。",
  trailing_content: "上次在完整 JSON 后还有内容。只给一份对象，右花括号后立即停止。",
  unescaped_quote: "字符串内引语请用「……」或『……』，半角双引号必须成对并转义。",
  trailing_comma: "去掉右花括号、右方括号之前的尾逗号，并核对其余字段值。",
  invalid_escape: "检查字符串转义。换行用 \\n，反斜杠用 \\\\，不得直接写控制字符。",
  invalid_separator: "相邻字段或数组元素之间用半角逗号隔开，核对每组括号。",
  invalid_syntax: "只返回一个完整闭合的 JSON 对象，检查引号、括号和字段值。",
};

export function syntaxCorrection(kind: SyntaxKind): string {
  return corrections[kind];
}

export class ModelOutputSyntaxError extends Error {
  readonly kind: SyntaxKind;
  readonly length: number;
  readonly offset?: number;

  constructor(body: string, error: unknown, repair?: RepairKind) {
    // Native parse errors may quote arbitrary output, including private material.
    const message = error instanceof SyntaxError ? error.message : "";
    const position = / at position (\d{1,7})(?: \(line \d+ column \d+\))?$/.exec(message)?.[1];
    const offset = position === undefined ? undefined : Number(position);
    const kind = syntaxKind(body, message, offset, repair);
    super("proposal JSON.parse: syntax error length=" + body.length + " kind=" + kind + (offset === undefined ? "" : " offset=" + offset));
    this.name = "ModelOutputSyntaxError";
    this.kind = kind;
    this.length = body.length;
    this.offset = offset;
  }
}

function unwrapLeadingThinking(body: string): string {
  for (let opening = openingThink.exec(body); opening; opening = openingThink.exec(body)) {
    const content = body.slice(opening[0].length);
    const next = nextThinkTag.exec(content);
    // An incomplete or nested wrapper is ambiguous. Let the normal parser reject it.
    if (!next || !next[0].startsWith("</")) return body;
    body = content.slice(next.index + next[0].length).trimStart();
  }
  return body;
}

function skipWhitespace(body: string, from: number): number {
  while (from < body.length && /[ \t\r\n]/u.test(body[from]!)) from++;
  return from;
}

function repairFormatting(body: string, repairs: Set<ModelOutputRepair>): string {
  let stringStart = -1;
  let textValueStart = -1;
  let textListStart = -1;
  let inTextList = false;
  let literalQuotes = 0;
  let previousToken = "";
  let copiedThrough = 0;
  const parts: string[] = [];
  const replace = (at: number, value: string, kind: ModelOutputRepair) => {
    repairs.add(kind);
    parts.push(body.slice(copiedThrough, at), value);
    copiedThrough = at + 1;
  };
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (stringStart < 0) {
      if (char === '"') {
        stringStart = i;
        literalQuotes = 0;
      } else if (char && !/[ \t\r\n]/u.test(char)) {
        // Only direct strings of a facts/notes list are prose. A nested array,
        // object or other value ends this allowance before we enter it.
        inTextList = i === textListStart || (inTextList && char === ",");
        if (inTextList) textValueStart = skipWhitespace(body, i + 1);
        if (char === "," && /[}\]"\del]/u.test(previousToken) && /[}\]]/u.test(body[skipWhitespace(body, i + 1)] ?? "")) {
          replace(i, "", "trailing_comma");
        }
        previousToken = char;
      }
      continue;
    }
    if (char === "\\") {
      i++;
    } else if (char === '"') {
      const nextIndex = skipWhitespace(body, i + 1);
      const next = body[nextIndex];
      // A full-width separator between two list elements must not turn them
      // into one quoted fact, e.g. ["甲"，"乙"].
      if (inTextList && literalQuotes % 2 === 0 && /[，、；]/u.test(next ?? "") &&
          body[skipWhitespace(body, nextIndex + 1)] === '"') return body;
      // Inside a prose value, a quote followed by Chinese text or punctuation cannot close a JSON string.
      // Do not reinterpret a structural delimiter, field name, or an unmatched prose quote.
      if (stringStart === textValueStart && (/[\p{Script=Han}，。！？；：、…—「」『』]/u.test(next ?? "") ||
          (literalQuotes % 2 === 1 && nextIndex === i + 1 && next === '"'))) {
        literalQuotes++;
        replace(i, '\\"', "unescaped_quote");
        continue;
      }
      if (literalQuotes % 2 === 1) return body;
      if (next === ":" && (previousToken === "{" || previousToken === ",")) {
        const field = body.slice(stringStart + 1, i);
        const start = skipWhitespace(body, nextIndex + 1);
        if (proseLists.has(field) && body[start] === "[") textListStart = start;
        else if (proseFields.has(field) || proseLists.has(field)) textValueStart = start;
      }
      stringStart = -1;
      previousToken = '"';
    } else if (char === "\n" || char === "\r") {
      replace(i, char === "\n" ? "\\n" : "\\r", "raw_line_break");
    }
  }
  if (!parts.length) return body;
  parts.push(body.slice(copiedThrough));
  return parts.join("");
}

export function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

export function normalizePresentation(value: unknown): unknown {
  if (!record(value)) return value;
  if (Object.hasOwn(value, "kind")) return [value];
  if (Object.keys(value).some(key => key !== "expression" && key !== "cg")) return value;
  return [value.expression, value.cg].filter(suggestion => suggestion != null);
}

export function discardUnavailablePresentation(
  fields: Record<string, unknown>,
  context: { allowsOffstageIllustration: boolean; visibility: Visibility },
): void {
  if (!context.allowsOffstageIllustration && context.visibility !== "face_to_face") {
    // Retain well-formed CG requests for the final visibility/stage check and private diagnostics.
    const suggestions = Array.isArray(fields.presentation) ? fields.presentation.flatMap(value => {
      const result = PresentationSuggestionSchema.safeParse(value);
      return result.success && result.data.kind !== "pianpian_expression" ? [result.data] : [];
    }).slice(0, 16) : [];
    if (suggestions.length) fields.presentation = suggestions;
    else delete fields.presentation;
  }
}

function closable(body: string) {
  if (!body.startsWith("{") || !body.endsWith("}")) return false;
  const stack: string[] = [];
  let quoted = false, escaped = false;
  for (const c of body) {
    if (escaped) escaped = false;
    else if (quoted && c === "\\") escaped = true;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "{" || c === "[")) stack.push(c);
    else if (!quoted && (c === "}" || c === "]") && stack.pop() !== (c === "}" ? "{" : "[")) return false;
  }
  if (quoted || escaped || stack.join("") !== "{") return false;
  try {
    const obj = JSON.parse(body + "}");
    return Array.isArray(obj.blocks) && record(obj.ruling);
  } catch { return false; }
}

export function decodeModelOutput(
  text: string, normalizeProposalFields = true, onRepair?: (kind: ModelOutputRepair) => void,
  options: { allowOuterBraceClosure?: boolean } = {},
): unknown {
  // Remove only recognized wrapper text around the whole JSON document. Never select
  // one candidate from several objects, discard extra JSON keys, or infer missing content.
  const wrapped = unwrapLeadingThinking(text.trim()).replace(chinesePreface, "").replace(englishPreface, "").replace(storyPreface, "")
    .replace(closingNote, "").trim();
  const body = (wholeFence.exec(wrapped)?.[1] ?? wrapped).trim();
  let result: unknown;
  try {
    const close = options.allowOuterBraceClosure && closable(body);
    result = JSON.parse(close ? body + "}" : body);
    if (close) onRepair?.("missing_closing_brace");
  } catch (error) {
    const repairs = new Set<ModelOutputRepair>();
    let repaired = repairFormatting(body, repairs);
    // Permit exactly one surplus outer brace on an otherwise complete writer
    // envelope. Never search for, or choose between, multiple JSON documents.
    if (options.allowOuterBraceClosure && repaired.endsWith("}")) {
      const shorter = repaired.slice(0, -1);
      try {
        const envelope = JSON.parse(shorter);
        if (record(envelope) && Array.isArray(envelope.blocks) && record(envelope.ruling)) {
          repaired = shorter;
          repairs.add("extra_closing_brace");
        }
      } catch { /* Keep the original syntax error. */ }
    }
    const kind = repairs.has("unescaped_quote") ? "unescaped_quote" : repairs.has("trailing_comma") ? "trailing_comma" : undefined;
    if (repaired === body) throw new ModelOutputSyntaxError(body, error, kind);
    try {
      result = JSON.parse(repaired);
    } catch (retryError) {
      throw new ModelOutputSyntaxError(repaired, retryError, kind);
    }
    // Successful syntax repairs only. Schema and semantic checks still follow.
    if (onRepair) for (const repair of repairs) onRepair(repair);
  }
  if (record(result)) {
    if (record(result.ruling)) {
      // Some hosts serialize the two unused question slots as null on a
      // non-question. Never discard an answer, a blank string or a foreign key.
      const point = result.ruling.response_point;
      if (record(point) && (point.type === "free_action" || point.type === "continue_allowed") &&
          (point.question === null || point.asker_display_name === null)) {
        if (point.question === null) delete point.question;
        if (point.asker_display_name === null) delete point.asker_display_name;
        onRepair?.("empty_question_slots");
      }
      if (result.ruling.decision === null) delete result.ruling.decision;
      if (result.ruling.presentation === null && !Object.hasOwn(result, "presentation")) delete result.ruling.presentation;
      else if (Object.hasOwn(result.ruling, "presentation")) result.ruling.presentation = normalizePresentation(result.ruling.presentation);
    }
    if (normalizeProposalFields) {
      if (result.decision === null) delete result.decision;
      if (result.presentation === null) delete result.presentation;
      else if (Object.hasOwn(result, "presentation")) result.presentation = normalizePresentation(result.presentation);
    }
    if (Array.isArray(result.blocks)) {
      for (const block of result.blocks) if (record(block) && block.speaker === null) delete block.speaker;
    }
  }
  return result;
}
