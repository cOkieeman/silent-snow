import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { HistoryPageSchema, PlayerSnapshotSchema, TurnDetailSchema, type GameRuntimePort, type PlayerSnapshot,
  type StoryBlock, type TurnDetail } from "@xueluo/contracts";
import type { WorldState } from "@xueluo/contracts/internal";
import type { TurnSourceTrace } from "@xueluo/engine";
import { maxNarrativePromptCharacters } from "../../packages/engine/src/narrative/context-builder.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";
import { matter } from "../../packages/engine/src/narrative/private-journal.js";

export function rejection(reason: string) {
  const kind = /kind=(empty_document|non_json_prose|truncated|trailing_content|invalid_escape|invalid_separator|invalid_syntax|unescaped_quote|trailing_comma)\b/.exec(reason);
  if (kind) return "json." + kind[1];
  if (/JSON\.parse/.test(reason)) return "json.other";
  if (/\.location=/.test(reason)) return "location";
  if (reason === "writer location repair not confirmed") return "patch_rejected";
  if (/unauthorized|player|unconfirmed|agreement|unaccepted|proposal treated/i.test(reason)) return "agency";
  if (/unrecognized_keys/.test(reason)) return "extra_fields";
  if (/schema/.test(reason)) return "schema";
  if (/identity|contact|visible|visibility/i.test(reason)) return "contact";
  return "other";
}

// Compare while the request is in flight. On a retry (or a roll), the last
// stored trace will be replaced. Neither prompt nor trace leaves this check.
export function inspectWriter(system: string, user: string, trace: TurnSourceTrace | null, history: StoryBlock[]) {
  const { 近期经过: recent, 玩家问题: question } = JSON.parse(user) as { 近期经过: { 内容: string }[]; 玩家问题?: string };
  const mode = question !== undefined ? "ooc" : trace?.context_mode ?? "unknown";
  const skipped = ["ooc_question", "ooc_answer"];
  const nonStory = ["intro_fixed", "system_notice", "decision_proposal"];
  const prior = history.filter(b => !skipped.includes(b.kind) && (mode !== "segmented" || !nonStory.includes(b.kind)));
  const first = prior.length - recent.length;
  const sameHistory = first >= 0 && recent.every((b, i) => prior[first + i]?.text === b.内容);
  const turns = new Set(prior.slice(first).filter(b => !nonStory.includes(b.kind)).map(b => b.candidate_id));
  const whole = sameHistory && (first <= 0 || !turns.has(prior[first - 1]!.candidate_id));
  const manual = trace?.segments?.filter(s => s.kind === "manual").reduce((total, segment) => total + segment.characters, 0);
  const traceMatch = trace?.raw_system === system && trace.raw_user === user &&
    trace.total_characters === system.length + user.length;
  return { mode, traceMatch, manual, recentBlocks: recent.length,
    sameHistory, whole, recentTurns: sameHistory ? turns.size : null };
}

export type Post = {
  role: "writer" | "patch" | "auxiliary"; system: number; user: number; chars: number;
  review?: boolean; reviewReply?: "clear" | "reported" | "missing" | "malformed"; sourceCount?: number;
  writer?: ReturnType<typeof inspectWriter>; status: number | null; ms: number;
  input: number | null; output: number | null; cached: number | null;
};

// Report whether the optional reviewer actually answered. A reported
// conflict is not necessarily supported; only the engine can decide that.
export function reviewReply(text: string): Post["reviewReply"] {
  try {
    const obj = decodeModelOutput(JSON.parse(text).choices[0].message.content, false);
    if (!obj || typeof obj !== "object" || !("conflict" in obj)) return "missing";
    if (obj.conflict === null) return "clear";
    return typeof obj.conflict === "object" ? "reported" : "malformed";
  } catch { return "malformed"; }
}

export function readUsage(row: Post, text: string, system = "", user = "") {
  if (system.startsWith("【协议提取】") && system.includes("叙事复核")) {
    row.review = true;
    row.reviewReply = reviewReply(text);
    row.sourceCount = JSON.parse(user).旧文?.length ?? 0;
  }
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
  try {
    const { usage } = JSON.parse(text);
    row.input = count(usage?.input_tokens ?? usage?.prompt_tokens);
    row.output = count(usage?.output_tokens ?? usage?.completion_tokens);
    row.cached = count(usage?.cache_read_input_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached_input_tokens);
  } catch { /* The provider owns envelope validation. No raw errors in the audit. */ }
}

export function auditRequests(posts: Post[], statuses: number[]) {
  return posts.length === statuses.length && posts.some(p => p.writer) &&
    posts.every((p, i) => (p.status ?? 0) === statuses[i] && p.chars <= maxNarrativePromptCharacters &&
      (p.role !== "writer" || (p.writer?.traceMatch && p.writer.sameHistory &&
        (p.writer.mode !== "segmented" || p.writer.whole))));
}

export function repairsFor(trace: TurnSourceTrace | null) {
  return trace?.repair_attempts?.map(({ stage, attempt, reason }) => ({ stage, attempt, reason })) ?? [];
}

export function reviewLine(value: unknown, key: string) {
  return JSON.stringify(value, (_field, field: unknown) => typeof field === "string" ?
    field.replaceAll(key, "[redacted]") : field);
}

export function publicProse(turn: TurnDetail | null) {
  return turn?.candidates.find(c => c.adopted)?.blocks
    .filter(b => ["narration", "dialogue", "ooc_answer", "decision_result", "ending", "scene_break"].includes(b.kind))
    .map(b => b.text) ?? [];
}

// The public history limit is a page size, not a limit on a campaign.
// Validate every page and fail on a non-advancing or duplicated cursor.
export async function readRouteHistory(game: Pick<GameRuntimePort, "getHistory">, cid: string, bid: string) {
  const blocks: StoryBlock[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = HistoryPageSchema.parse(await game.getHistory(cid, bid, cursor, 200));
    for (const block of page.blocks) {
      if (seen.has(block.block_id)) throw new Error("Repeated history block");
      seen.add(block.block_id);
      blocks.push(block);
    }
    if (page.next_cursor === null) return { blocks, next_cursor: null };
    if (page.next_cursor !== page.blocks.at(-1)?.block_id) throw new Error("Invalid history cursor");
    cursor = page.next_cursor;
  } while (true);
}

// Compare the public views as well as the private reducer state. Import
// allocates a new campaign id, but does not change the story or branch ids.
export async function checkRouteSave(game: GameRuntimePort, snapshot: PlayerSnapshot, turn: TurnDetail,
  before: WorldState, after: WorldState, readState: (id: string) => Promise<WorldState>, key: string) {
  const { campaign_id: cid, branch_id: bid } = snapshot;
  const history = await readRouteHistory(game, cid, bid);
  const novel = await game.exportNovelMarkdown(cid, bid);
  const visible = JSON.stringify({ snapshot, turn, history, novel });
  const privatePhrases = [...before.reflection, ...after.reflection,
    ...[...before.host?.notes ?? [], ...after.host?.notes ?? []].map(n => matter(n)?.text ?? n)];
  const publicOK = PlayerSnapshotSchema.safeParse(snapshot).success && TurnDetailSchema.safeParse(turn).success &&
    HistoryPageSchema.safeParse(history).success && !history.next_cursor && !visible.includes(key) &&
    !/物#\d{6}|episode_recap|reflection|story_flags|active_packs|omitted_packs|raw_system|prompt_trace|主持私记|分日情节纪要|她的心境|主持记录|幕后人物记忆|【待办·|【已结·|02_原作文本\.md/iu.test(visible) &&
    !privatePhrases.some(phrase => phrase.length >= 5 && visible.includes(phrase));
  const options = { passphrase: randomUUID() };
  const bundle = await game.exportSaveArchive(cid, options);
  const copy = await game.importSaveArchive(bundle, options);
  const archive = copy.ok && copy.campaign_id !== cid && same(await readState(copy.campaign_id), after) &&
    same(await readRouteHistory(game, copy.campaign_id, bid), history) &&
    same(await game.exportNovelMarkdown(copy.campaign_id, bid), novel);
  return { archive, publicOK };
}
