import type { StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { describeStoryMoment } from "../domain/story-clock.js";
import { recordedTime } from "./continuity.js";
import { adoptedMoments } from "./memory-order.js";
import { recallCue } from "./semantic-recall.js";

type Block = StoryContext["history"][number];

// Metadata grants access only to a block (or a narrower verbatim passage)
// on this branch. A paragraph is never copied out of a search index.
export interface EvidenceSource {
  candidate_id: string;
  block_id: string;
  witnesses: readonly string[];
  keywords?: readonly string[];
  range?: readonly [start: number, end: number];
  // Only confirmed revisions of the same item share a matterId. A mention,
  // guess or question about that item belongs to a dialogue topic instead.
  matterId?: string;
  // Several statements may jointly establish one revision. Never merge
  // adjacent changes on time or similarity alone.
  revisionId?: string;
  topic?: string;
  // A verified continuation can help score the direct answer. It never
  // becomes a result, a lexical anchor, or independent evidence.
  supportFor?: string;
  // Related exchanges can have intervening turns. Unlike an exact matter
  // id, a conversational link never asserts that a change took effect.
  exchange?: string;
  contextTurns?: 3 | 5;
}

export interface EvidenceOptions {
  audience: string;
  sources: readonly EvidenceSource[];
  query?: string;
  matterId?: string;
  recentBlockIds?: ReadonlySet<string>;
  availableCharacters?: number;
  encoder?: RecallEncoder;
  signal?: AbortSignal;
}

type EvidenceBlock = Pick<Block, "turn_id" | "candidate_id" | "block_id" | "kind" | "text"> & {
  end: string;
  speaker?: string;
  // Relative to this witness at this point on the adopted branch.
  revision?: "prior" | "latest";
};
type Group = { match: "matter" | "keyword" | "semantic"; blocks: EvidenceBlock[]; exchange?: true };
export interface EvidencePlan {
  groups: Group[];
  characters: number;
  budgetLimited: boolean;
}
type Row = { source: EvidenceSource; block: EvidenceBlock; turn: number; speakerId?: string; support?: Row };
type Hit = { rows: Row[]; anchor: Row; score: number };

function revision(rows: Row[], anchor: Row) {
  const id = anchor.source.revisionId;
  return id ? rows.filter(r => r.source.revisionId === id) : [anchor];
}

// The runtime supplies only the selected parent chain in ctx.history. Require
// both that chain and a dated adopted moment, even for explicit matter lookups.
function visibleGroups(ctx: StoryContext, options: EvidenceOptions) {
  const labels = new Map<string, EvidenceSource[]>();
  for (const source of options.sources) {
    const prior = labels.get(source.block_id);
    if (!prior) labels.set(source.block_id, [source]);
    // The sole legitimate overlap is two different items handed over in a
    // single paragraph by the same witnesses. Ambiguous labels fail closed.
    else if (prior.length && source.matterId?.startsWith("item/") && source.revisionId === source.candidate_id &&
      prior.every(p => p.candidate_id === source.candidate_id && p.revisionId === source.revisionId &&
        p.matterId?.startsWith("item/") && p.matterId !== source.matterId &&
        p.witnesses.length === source.witnesses.length && p.witnesses.every((w, i) => w === source.witnesses[i]))) {
      prior.push(source);
    } else labels.set(source.block_id, []);
  }
  const positions = new Map(adoptedMoments(ctx).map(({ candidate_id, clock }, turn) =>
    [candidate_id, { clock, turn }]));
  const groups = new Map<string, Row[]>();
  for (const block of ctx.history) {
    if (block.turn_id === ctx.turn_id) break;
    const { candidate_id, block_id, turn_id, kind } = block;
    const position = positions.get(candidate_id);
    if (!position ||
        (kind !== "player_action" && kind !== "dialogue" && kind !== "narration")) continue;
    for (const source of labels.get(block_id) ?? []) {
      if (source.candidate_id !== candidate_id || !source.witnesses.includes(options.audience)) continue;
      if (options.matterId !== undefined && source.matterId !== options.matterId) continue;
      const [start, stop] = source.range ?? [0, block.text.length];
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) ||
          start < 0 || start >= stop || stop > block.text.length) continue;
      const text = block.text.slice(start, stop);
      const key = source.matterId ? "matter:" + source.matterId
        : source.exchange ? "exchange:" + source.exchange
        : source.topic ? "topic:" + source.topic : "block:" + block_id;
      const rows = groups.get(key) ?? [];
      const { clock, turn } = position;
      const end = describeStoryMoment(clock).lunar_date + " " + recordedTime(clock.minute_of_day);
      rows.push({ source, turn, ...(block.speaker?.identity_confirmed && { speakerId: block.speaker.speaker_id }),
        block: { candidate_id, block_id, turn_id, kind, text, end,
        ...(block.speaker && { speaker: block.speaker.display_name }) } });
      groups.set(key, rows);
    }
  }
  return [...groups.values()].map(rows => {
    // Rejoin only after verifying all three ranges on the current branch.
    // An orphaned supporting span must never become an ordinary result.
    const main = rows.filter(row => row.source.supportFor === undefined);
    const extra = rows[2];
    if (rows.length === 3 && extra && spokenPair(main) && extra.source.supportFor === main[1].block.block_id &&
        extra.block.kind === "dialogue" && extra.speakerId && extra.speakerId === main[1].speakerId &&
        rows.every(row => row.block.turn_id === extra.block.turn_id && row.turn === extra.turn &&
          !options.recentBlockIds?.has(row.block.block_id))) {
      main[1].support = extra;
    }
    return main;
  }).filter(rows => {
    if (!rows.length) return false;
    // A visible recent revision already supplies the effective information.
    // Don't bring back an older agreement by itself.
    const needed = rows[0]!.source.matterId ? revision(rows, rows.at(-1)!)
      : rows[0]!.source.exchange ? rows.filter(row => row.turn === rows.at(-1)!.turn) : rows;
    return needed.some(row => !options.recentBlockIds?.has(row.block.block_id));
  });
}

function rankGroups(groups: Row[][], score: (row: Row) => number) {
  const hits: Hit[] = [];
  for (const rows of groups) {
    let best: Hit | undefined;
    for (const anchor of rows) {
      const value = score(anchor);
      if (value > 0 && (!best || best.score <= value)) best = { rows, anchor, score: value };
    }
    if (best) hits.push(best);
  }
  return hits.sort((a, b) => b.score - a.score || b.anchor.turn - a.anchor.turn);
}

// Only index terms actually in the question. Require a phrase, an explicit
// alias or two bigrams: a lone common bigram needn't identify an old scene.
const stopWords = /林?翩翩|方?知宥|记得|记不记得|还记着|咱们|我们|一起|什么|怎么|哪里|当时|那天|那时|往日|之前|以前|先前|这件事|那句话|[听看]得见?|[你我他她它的了呢吧么吗着是也说问又请想有在给把只这那]|[^\p{L}\p{N}]/u;
function bm25(rows: Row[], query: string) {
  const terms = new Set<string>();
  for (const part of query.split(stopWords)) {
    for (let i = 0; i < part.length; i++) {
      for (let n = 2; n <= 4 && i + n <= part.length; n++) terms.add(part.slice(i, i + n));
    }
  }
  const frequencies = new Map<string, number>();
  const documents = rows.map(row => {
    const { text } = row.block;
    const counts = new Map<string, number>();
    const indexedItem = row.source.matterId?.startsWith("item/") && row.source.keywords?.length;
    if (!indexedItem) {
      for (let i = 0; i < text.length; i++) {
        for (let n = 2; n <= 4 && i + n <= text.length; n++) {
          const term = text.slice(i, i + n);
          if (terms.has(term)) counts.set(term, (counts.get(term) ?? 0) + 1);
        }
      }
    }
    let explicit = false;
    for (const term of row.source.keywords ?? []) {
      if (term.length < 2 || !query.includes(term)) continue;
      counts.set(term, counts.get(term) ?? 1);
      explicit = true;
    }
    if (!indexedItem && query.length >= 2 && text.includes(query)) {
      counts.set(query, counts.get(query) ?? 1);
      explicit = true;
    }
    if (!explicit && counts.size === 1 && counts.keys().next().value!.length === 2) counts.clear();
    for (const term of counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    // A number or a Latin name counts as one term, regardless of its length.
    return { row, counts, length: text.replace(/[A-Za-z0-9]+/gu, "#").length };
  });
  const average = documents.reduce((sum, doc) => sum + doc.length, 0) / documents.length;
  const scores = new Map<Row, number>();
  for (const { row, counts, length } of documents) {
    const k = 1.2 * (0.25 + 0.75 * length / average);
    let score = 0;
    for (const [word, count] of counts) {
      const df = frequencies.get(word)!;
      score += Math.log(1 + (rows.length - df + 0.5) / (df + 0.5)) * count * 2.2 / (count + k);
    }
    scores.set(row, score);
  }
  return scores;
}

// The shipped desktop and WebView workers reject more than eight inputs per
// message. Adapt the platform port once when the runtime is initialized.
export function batchedRecallEncoder(encoder: RecallEncoder): RecallEncoder {
  return { async encode(texts, signal) {
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 8) {
      signal?.throwIfAborted();
      const batch = texts.slice(i, i + 8);
      const result = await encoder.encode(batch, signal);
      if (result.length !== batch.length) throw new Error("Incomplete recall result");
      vectors.push(...result);
    }
    return vectors;
  } };
}

const cacheByEncoder = new WeakMap<RecallEncoder, Map<string, Float32Array>>();
function cacheKey(id: string, text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return id + "/" + text.length + "/" + hash;
}

function unit(vector: Float32Array) {
  if (!(vector instanceof Float32Array) || vector.length !== 512) throw new Error("Invalid local vector");
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || !norm) throw new Error("Invalid local vector");
  return vector.map(n => n / norm);
}

const semanticMinimum = 0.60;
const semanticMargin = 0.055;

function dot(x: Float32Array, y: Float32Array) {
  return x.reduce((sum, value, i) => sum + value * y[i]!, 0);
}

function spokenPair(rows: Row[]): rows is [Row, Row] {
  const [ask, reply] = rows;
  return rows.length === 2 && !!ask && !!reply && !!ask.source.topic && !ask.source.matterId &&
    !ask.source.exchange && ask.turn === reply.turn && ask.block.kind === "player_action" && reply.block.kind === "dialogue";
}

// Enumerate only this request's freshly authorized ranges, never the cache.
// Text hashes invalidate edits while keeping raw speech out of cache keys.
async function semanticScores(encoder: RecallEncoder, query: string, rows: Row[], pairs: Row[][],
  signal?: AbortSignal, question?: string) {
  const cache = cacheByEncoder.get(encoder) ?? new Map<string, Float32Array>();
  cacheByEncoder.set(encoder, cache);
  function touch(key: string, value = cache.get(key)) {
    if (value) {
      cache.delete(key);
      cache.set(key, value);
      if (cache.size > 2000) cache.delete(cache.keys().next().value!);
    }
    return value;
  }
  const keys = new Map<Row, string>();
  const missing = new Map<string, string>();
  const vectors = new Map<string, Float32Array>();
  // Keep the original shortlist, budget and priority for independent hits.
  const supporting = pairs.filter(spokenPair).flatMap(([, reply]) => reply.support ? [reply.support] : []);
  for (const row of [...rows, ...supporting]) {
    const key = cacheKey(row.block.block_id, row.block.text);
    keys.set(row, key);
    const cached = touch(key);
    if (cached) vectors.set(key, cached);
    else if (missing.size < 24) missing.set(key, row.block.text);
  }
  const queryKey = cacheKey("", query);
  let target = touch(queryKey);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const aborted = new Promise<null>(resolve => controller.signal.addEventListener("abort",
    () => resolve(null), { once: true }));
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, 1800);
  try {
    const texts = [query, ...missing.values()];
    const encoded = await Promise.race([encoder.encode(texts, controller.signal), aborted]);
    if (encoded && encoded.length === texts.length && !controller.signal.aborted) {
      const normalized = encoded.map(unit);
      target = touch(queryKey, normalized[0]!);
      let i = 1;
      for (const key of missing.keys()) {
        const vector = normalized[i++]!;
        touch(key, vector);
        vectors.set(key, vector);
      }
    }
  } catch {
    // A previously encoded identical query can still score known ranges.
  }
  function scoreQuery(vectorQuery?: Float32Array) {
    const scores = new Map<Row, number>();
    if (!vectorQuery || signal?.aborted) return scores;
    for (const row of rows) {
      const vector = vectors.get(keys.get(row)!);
      if (vector) scores.set(row, dot(vector, vectorQuery));
    }
    // A paraphrase may describe both halves of a single exchange. Only
    // consider its centroid when no individual passage qualified. Never
    // combine revisions, adjacent topics, or a cached but ineligible range.
    if (pairs.length && ![...scores.values()].some(score => score >= semanticMinimum)) {
      for (const pair of pairs) {
        if (!spokenPair(pair)) continue;
        const [ask, reply] = pair;
        const a = scores.get(ask), b = scores.get(reply);
        if (a === undefined || b === undefined || Math.min(a, b) < semanticMinimum - semanticMargin) continue;
        const x = vectors.get(keys.get(ask)!)!, y = vectors.get(keys.get(reply)!)!;
        const agreement = dot(x, y);
        if (agreement < semanticMinimum) continue;
        // cos(q, x + y) for unit vectors. Keep the existing cutoff and
        // compare competing topics in the same ranking as single passages.
        let joint = (a + b) / Math.sqrt(2 + 2 * agreement);
        const z = reply.support && vectors.get(keys.get(reply.support)!);
        if (joint < semanticMinimum && z) {
          const c = dot(z, vectorQuery), xz = dot(x, z), yz = dot(y, z);
          // cos(q, x + y + z). All three must corroborate each other
          // and independently meet the same component floor.
          if (c >= semanticMinimum - semanticMargin && Math.min(xz, yz) >= semanticMinimum) {
            joint = Math.max(joint, (a + b + c) / Math.sqrt(3 + 2 * (agreement + xz + yz)));
          }
        }
        if (joint > Math.max(a, b)) scores.set(reply, joint);
      }
    }
    return scores;
  }
  // Normalization drops the conversational frame. The original interrogative
  // ending can still matter when retrieving an actual question and answer.
  // Recheck only an unambiguous, complete pair, using the very same vectors,
  // deadline and competitors. The second reading cannot switch topics.
  const primary = scoreQuery(target);
  try {
    if (!question || !pairs.length || !primary.size || controller.signal.aborted) return primary;
    const [best, second] = rankGroups(pairs, row => primary.get(row) ?? 0);
    if (!best || best.score >= semanticMinimum || (second && best.score - second.score <= semanticMargin) ||
        !spokenPair(best.rows) || !best.rows.every(row => primary.has(row))) return primary;
    const key = cacheKey("", question);
    let alternate = touch(key);
    if (!alternate) {
      const encoded = await Promise.race([encoder.encode([question], controller.signal), aborted]);
      if (!encoded || encoded.length !== 1 || controller.signal.aborted) return primary;
      alternate = touch(key, unit(encoded[0]!));
    }
    const revised = scoreQuery(alternate);
    return rankGroups(pairs, row => revised.get(row) ?? 0)[0]?.rows === best.rows ? revised : primary;
  } catch {
    return primary;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

// Only an explicit request for a verbatim answer can accompany one public
// question. Don't embed arbitrary instructions, stage directions or thoughts
// from the rest of a player action. The stripped cue remains the first pass.
const quoteRequest = /^(?:请|能否|帮我|麻烦|再|逐字|原样|完整地?|准确地?)*(?:复述|重述|重复|重念|读出|说出|还原)(?:[你我他她的]|对方|当时|那句|开口|回答|答复|回复|原文|原话|原句|一遍)*[。？！：，,:?!]?$/u;
function questionReading(action: string, query: string, cue: string) {
  const quoted = /^([^「」“”『』"'\n]*)[「“『"]([^「」“”『』"\n]+)[」”』"]$/u.exec(action.trim());
  if (quoted && quoted[2] === query && quoteRequest.test(quoted[1]!.trim())) return action.trim();
  const ending = query.match(/[呢吗么呀啊]*[？?]$/u)?.[0];
  return ending && query.endsWith(cue + ending) ? cue + ending : undefined;
}

type Ranked = Hit & { match: Group["match"] };
async function hybridHits(ctx: StoryContext, options: EvidenceOptions, groups: Row[][], query: string): Promise<Ranked[]> {
  const rows = groups.flat().filter(row => !options.recentBlockIds?.has(row.block.block_id));
  if (!rows.length) return [];
  const lexical = bm25(rows, query);
  const anchors = ctx.state.host?.episode_recaps?.flatMap(card => card.anchors ?? []) ?? [];
  const appointments = ctx.state.host?.appointments ?? [];
  const important = new Set(rows.filter(({ source, block }) =>
    source.exchange || source.topic?.startsWith("question/") || /^(?:item|appointments?)\//u.test(source.matterId ?? "") ||
    anchors.some(anchor => block.text.includes(anchor)) || appointments.some(a => block.text.includes(a.note))));
  const ranked = new Map<Row[], Ranked>();
  function add(hit: Hit, index: number, match: Group["match"]) {
    const prior = ranked.get(hit.rows);
    const score = (prior?.score ?? 0) + 1 / (60 + index + 1);
    ranked.set(hit.rows, { ...(prior ?? hit), match, score });
  }
  rankGroups(groups, row => lexical.get(row) ?? 0).forEach((hit, index) => add(hit, index, "keyword"));
  const { command } = ctx;
  const cue = command.command_type === "player_action" && recallCue({ ...command, payload: { text: query } });
  if (options.encoder && cue && command.command_type === "player_action") {
    rows.sort((a, b) => lexical.get(b)! - lexical.get(a)! ||
      Number(important.has(b)) - Number(important.has(a)) || b.turn - a.turn);
    const question = questionReading(command.payload.text, query, cue.text);
    const scores = await semanticScores(options.encoder, cue.text, rows, ranked.size ? [] : groups, options.signal, question);
    const semantic = rankGroups(groups, row => scores.get(row) ?? 0);
    // Semantic similarity alone cannot settle a tie between two memories.
    // Other strong matches may corroborate lexical evidence, not invent it.
    const ambiguous = semantic[1] && semantic[0]!.score - semantic[1].score <= semanticMargin;
    for (const [index, hit] of semantic.entries()) {
      if (hit.score < semanticMinimum) break;
      if (ranked.has(hit.rows) || (index === 0 && !ambiguous)) add(hit, index, "semantic");
    }
  }
  for (const hit of ranked.values()) if (important.has(hit.anchor)) hit.score *= 1.15;
  return [...ranked.values()].sort((a, b) => b.score - a.score || b.anchor.turn - a.anchor.turn);
}

function expand({ anchor, rows }: Hit) {
  if (anchor.source.exchange) {
    if (new Set(rows.map(r => r.turn)).size > 5) return [];
    return rows.map(r => r.block);
  }
  if (anchor.source.matterId) {
    const latest = new Set(revision(rows, rows.at(-1)!));
    const prior = new Set([...revision(rows, rows[0]!), ...revision(rows, anchor)]);
    const selected = rows.filter(r => prior.has(r) || latest.has(r));
    // A revision is indivisible. Abstain on an oversized group.
    if (new Set(selected.map(r => r.turn)).size > 5) return [];
    return selected.map((r): EvidenceBlock =>
      ({ ...r.block, revision: latest.has(r) ? "latest" : "prior" }));
  }
  // Follow only contiguous turns explicitly linked to this conversation.
  // At a topic boundary use the remaining room on the other side of the hit.
  const turns = new Set(rows.map(r => r.turn));
  const limit = anchor.source.contextTurns === 5 ? 5 : 3;
  let start = anchor.turn, end = start;
  while (end - start + 1 < limit) {
    if (turns.has(start - 1) && (anchor.turn - start <= end - anchor.turn || !turns.has(end + 1))) start--;
    else if (turns.has(end + 1)) end++;
    else break;
  }
  return rows.filter(r => r.turn >= start && r.turn <= end).map(r => r.block);
}

/** Only original adopted text may leave the index. No model-generated facts. */
export async function recallEvidence(ctx: StoryContext, options: EvidenceOptions): Promise<EvidencePlan> {
  const plan: EvidencePlan = { groups: [], characters: 2, budgetLimited: false };
  if (ctx.command.command_type === "ooc_question" || options.signal?.aborted || !options.audience.trim()) return plan;
  const input = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
  // Prefer speech over private thoughts and stage directions in a mixed action.
  const spoken = [...input.matchAll(/[「“"]([^」”"\n]+)[」”"]/gu)].map(match => match[1]).join(" ");
  const query = (options.query ?? (spoken || input)).trim();
  if (!options.matterId && !query) return plan;
  const groups = visibleGroups(ctx, options);
  const hits: Ranked[] = options.matterId
    ? rankGroups(groups, () => 1).map(hit => ({ ...hit, match: "matter" }))
    : await hybridHits(ctx, options, groups, query);
  if (options.signal?.aborted) return plan;
  const budget = Math.min(5000, options.availableCharacters ?? 5000);
  const included = new Set<string>();
  const key = (block: EvidenceBlock) => block.block_id + "/" + block.revision + "/" + block.text;
  for (const hit of hits) {
    const blocks = expand(hit).filter(block => !options.recentBlockIds?.has(block.block_id) && !included.has(key(block)));
    if (!blocks.length) continue;
    const group: Group = { match: hit.match, blocks };
    if (hit.anchor.source.exchange) group.exchange = true;
    const cost = JSON.stringify(group).length + (plan.groups.length ? 1 : 0);
    if (!Number.isFinite(budget) || plan.characters + cost > budget) {
      plan.budgetLimited = true;
      continue;
    }
    plan.groups.push(group);
    for (const block of blocks) included.add(key(block));
    plan.characters += cost;
    if (plan.groups.length === 3) break;
  }
  return plan;
}
