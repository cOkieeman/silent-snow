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

type RepairKind = "unescaped_quote" | "trailing_comma";
type SyntaxKind = RepairKind | "empty_document" | "non_json_prose" | "truncated" | "trailing_content" | "invalid_syntax";

function syntaxKind(body: string, message: string, offset: string | undefined, repair?: RepairKind): SyntaxKind {
  if (!body) return "empty_document";
  if (!/^(?:[\[{"\d-]|true\b|false\b|null\b)/u.test(body)) return "non_json_prose";
  if (/^Unexpected non-whitespace character after JSON/u.test(message)) return "trailing_content";
  if ((offset !== undefined && Number(offset) >= body.length) || /^Unexpected end of JSON input$|^Unterminated string in JSON/u.test(message)) {
    return "truncated";
  }
  return repair ?? "invalid_syntax";
}

export class ModelOutputSyntaxError extends Error {
  readonly kind: SyntaxKind;

  constructor(body: string, error: unknown, repair?: RepairKind) {
    // Native parse errors may quote arbitrary output, including private material.
    const message = error instanceof SyntaxError ? error.message : "";
    const offset = / at position (\d{1,7})(?: \(line \d+ column \d+\))?$/.exec(message)?.[1];
    const kind = syntaxKind(body, message, offset, repair);
    super("proposal JSON.parse: syntax error length=" + body.length + " kind=" + kind + (offset ? " offset=" + offset : ""));
    this.name = "ModelOutputSyntaxError";
    this.kind = kind;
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

function repairFormatting(body: string): { body: string; kind?: RepairKind } {
  let stringStart = -1;
  let textValueStart = -1;
  let literalQuotes = 0;
  let previousToken = "";
  let kind: RepairKind | undefined;
  let copiedThrough = 0;
  const parts: string[] = [];
  const replace = (at: number, value: string) => {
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
        if (char === "," && /[}\]"\del]/u.test(previousToken) && /[}\]]/u.test(body[skipWhitespace(body, i + 1)] ?? "")) {
          kind ??= "trailing_comma";
          replace(i, "");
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
      // Inside a prose value, a quote followed by Chinese text or punctuation cannot close a JSON string.
      // Do not reinterpret a structural delimiter, field name, or an unmatched prose quote.
      if (stringStart === textValueStart && (/[\p{Script=Han}，。！？；：、…—「」『』]/u.test(next ?? "") ||
          (literalQuotes % 2 === 1 && nextIndex === i + 1 && next === '"'))) {
        kind = "unescaped_quote";
        literalQuotes++;
        replace(i, '\\"');
        continue;
      }
      if (literalQuotes % 2 === 1) return { body, kind: "unescaped_quote" };
      if (next === ":" && (previousToken === "{" || previousToken === ",") && proseFields.has(body.slice(stringStart + 1, i))) {
        textValueStart = skipWhitespace(body, nextIndex + 1);
      }
      stringStart = -1;
      previousToken = '"';
    } else if (char === "\n" || char === "\r") {
      replace(i, char === "\n" ? "\\n" : "\\r");
    }
  }
  if (!parts.length) return { body };
  parts.push(body.slice(copiedThrough));
  return { body: parts.join(""), kind };
}

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function normalizePresentation(value: unknown): unknown {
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

export function decodeModelOutput(text: string, normalizeProposalFields = true): unknown {
  // Remove only recognized wrapper text around the whole JSON document. Never select
  // one candidate from several objects, discard extra JSON keys, or infer missing content.
  const wrapped = unwrapLeadingThinking(text.trim()).replace(chinesePreface, "").replace(englishPreface, "").replace(storyPreface, "")
    .replace(closingNote, "").trim();
  const body = (wholeFence.exec(wrapped)?.[1] ?? wrapped).trim();
  let result: unknown;
  try {
    result = JSON.parse(body);
  } catch (error) {
    const repaired = repairFormatting(body);
    if (repaired.body === body) throw new ModelOutputSyntaxError(body, error, repaired.kind);
    try {
      result = JSON.parse(repaired.body);
    } catch (retryError) {
      throw new ModelOutputSyntaxError(repaired.body, retryError, repaired.kind);
    }
  }
  if (record(result)) {
    if (record(result.ruling)) {
      if (result.ruling.decision === null) delete result.ruling.decision;
      if (result.ruling.presentation === null) delete result.ruling.presentation;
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
