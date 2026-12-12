import type { StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { compareStoryMoments, getStoryMoment } from "../domain/story-clock.js";
import { distantFacts } from "./progress.js";

// Only the search copy is normalized. The model never receives a rewritten
// input, a guessed event, a vector, or a similarity score.
const reference = /记不记得|还记得|可记得|记得吗|记得么|记不清|还记着|想不想得起|想得起来|先前|之前|以前|早先|上回|上次|当时|那回|那次|那夜|那晚|那天|那日|当初|来着/u;
const filler = /林?翩翩|方?知宥|记得|咱们|咱俩|我们|两人|一块儿?|一起|一道|什么|怎么|哪里|哪儿|地方|东西|玩意儿?|事情|那件事|那回事|那个|那只|那件|那样|[你我她他这那还曾可过了的地得吗呢呀啊吧么嘛很是否有在不说问把给一两只个件做弄]|[^\p{L}\p{N}]/gu;
const together = /一起|一块儿?|一道|一同|共同|合力|咱俩|咱们|我们/u;
const jointAction = /两人|二人|两口子|同[去来行听看游做]|一人一|教[你我他她]|手把手|翩翩.{0,6}知宥|知宥.{0,6}翩翩/u;
// State changes require the ordered record, never a nearest neighbour.
const arrangement = /约|改去|改在|改到|改了?主意|说好|碰头|会合|见面|定在|反悔|作废|取消|不去了/u;
function clues(text: string) {
  return new Set(text.replace(/折[回返腾扇损断腰扣]|折[了过]?(?:一[支枝朵])?[花枝梅柳]/gu, "")
    .replace(/[叠摺]/gu, "折").replace(filler, ""));
}

export function recallCue(command: StoryContext["command"]) {
  if (command.command_type !== "player_action") return;
  const raw = command.payload.text;
  // Prefer the spoken part to surrounding movements and private thoughts.
  const quotes = Array.from(raw.matchAll(/[「“『"]([^」”』"\n]{2,180})[」”』"]/gu), m => m[1]!);
  const line = (quotes.length ? quotes.find(part => reference.test(part)) : raw)?.trim();
  if (!line || line.length > 180 || !reference.test(line) || arrangement.test(line)) return;
  // Otherwise two unrelated "还记得咱们之前……吗" questions score highly
  // just because they share a conversational frame.
  const text = line.replace(new RegExp(reference, "gu"), "").replace(/^(?:林?翩翩|你|我问|咱们|咱俩|我们|[，、,\s])+/u, "")
    .replace(/那个/gu, "").replace(/一块儿?|一道|一同/gu, "一起").replace(/玩意儿?/gu, "东西")
    .replace(/(^|[^折])叠(?=的|过|了)/gu, "$1折叠").replace(/[呢吗么呀啊？?。，！\s]+$/u, "");
  const keys = clues(text);
  if (!keys.size) return;
  return { text, keys, joint: together.test(line) };
}

// The cache is an accelerator, never a source of memories. Search always
// enumerates fresh, proven evidence for the adopted branch first.
const cacheByEncoder = new WeakMap<RecallEncoder, Map<string, Float32Array>>();
function unit(row: Float32Array) {
  if (!(row instanceof Float32Array) || row.length !== 512) throw new Error("Invalid recall vector");
  let norm = 0;
  for (const value of row) norm += value * value;
  if (!Number.isFinite(norm) || !norm) throw new Error("Invalid recall norm");
  const length = Math.sqrt(norm);
  return row.map(x => x / length);
}

async function rank(encoder: RecallEncoder, cue: NonNullable<ReturnType<typeof recallCue>>,
  facts: string[], signal: AbortSignal) {
  let cache = cacheByEncoder.get(encoder);
  if (!cache) cacheByEncoder.set(encoder, cache = new Map());
  // Limit cold-start work, most relevant character overlap first, breaking
  // ties in favour of newer evidence. Choose the same shortlist on cold and
  // warm runs, even when another save has populated the cache.
  const rows = facts.map((fact, order) => {
    const keys = clues(fact);
    const overlap = [...cue.keys].filter(k => keys.has(k)).length / cue.keys.size;
    return { fact, order, overlap };
  }).filter(({ fact, overlap }) => {
    if (cue.keys.size !== 1) return true;
    return overlap > 0 && (!cue.joint || together.test(fact) || jointAction.test(fact));
  }).sort((a, b) => b.overlap - a.overlap || b.order - a.order).slice(0, 15);
  if (!rows.length) return [];
  const missing = rows.filter(r => !cache!.has(r.fact));
  const vectors = new Map(rows.map(r => [r.fact, cache!.get(r.fact)]));
  const input = [cue.text, ...missing.map(r => r.fact)];
  let query: Float32Array | undefined;
  for (let i = 0; i < input.length; i += 8) {
    const part = input.slice(i, i + 8);
    const encoded = await encoder.encode(part, signal);
    if (signal.aborted || encoded.length !== part.length) throw new Error("Incomplete recall result");
    for (let j = 0; j < part.length; j++) {
      const value = unit(encoded[j]!);
      if (!i && !j) query = value;
      else {
        vectors.set(part[j]!, value);
        cache.set(part[j]!, value);
        if (cache.size > 1000) cache.delete(cache.keys().next().value!);
      }
    }
  }
  if (!query) return [];
  const scored: { fact: string; score: number; order: number }[] = [];
  for (const { fact, order, overlap } of rows) {
    const vector = vectors.get(fact);
    if (!vector) continue;
    let similarity = 0;
    for (let i = 0; i < vector.length; i++) similarity += query[i]! * vector[i]!;
    // A single generic verb is weak evidence. Require support from the
    // event itself; without a text anchor demand a much stronger match.
    if (similarity < 0.44 || (overlap < 0.45 && similarity < (overlap ? 0.61 : 0.67))) continue;
    scored.push({ fact, score: similarity + 0.12 * overlap, order });
  }
  scored.sort((a, b) => b.score - a.score || b.order - a.order);
  const best = scored[0];
  if (!best || best.score < 0.565) return [];
  // If too many events fit, don't resolve an ambiguous pronoun by accident.
  // A lone shared verb cannot resolve "which one". Short descriptions
  // routinely outrank longer ones even when both name the same action.
  const close = scored.filter(row => cue.keys.size === 1 ? row.score >= 0.565 : best.score - row.score <= 0.055);
  return close.length > 2 ? [] : close.map(row => row.fact);
}

// [] means abstain, null means local inference was unavailable and the
// caller should use exactly the same prompt as a build without an encoder.
export async function semanticMatches(ctx: StoryContext, encoder: RecallEncoder, retained: ReadonlySet<string>,
  user: string, signal?: AbortSignal) {
  if (signal?.aborted || ctx.decision || ctx.fate || !ctx.state.identity_known || ctx.state.visibility !== "face_to_face") return [];
  const cue = recallCue(ctx.command);
  if (!cue) return [];
  const { candidates, visible } = distantFacts(ctx.state, ctx.previously_disclosed);
  if (!candidates.length) return [];
  const now = getStoryMoment(ctx.state);
  const sources = new Set<string>();
  for (const row of ctx.earlier_witnesses ?? []) {
    if (compareStoryMoments(row.clock, now) <= 0) sources.add(row.fact);
  }
  // Context-builder already removed unchosen, OOC and future turns.
  for (const moment of ctx.history_moments ?? []) {
    for (const group of moment.progress ?? []) for (const fact of group.witnessed) {
      if (retained.has(moment.candidate_id)) visible.add(fact);
      else sources.add(fact);
    }
  }
  // Never give an old agreement extra weight over a visible correction.
  for (const line of visible) {
    const known = clues(line);
    if ([...cue.keys].every(key => known.has(key))) return [];
  }
  const eligible = candidates.filter(f => sources.has(f) && !visible.has(f) && !arrangement.test(f) &&
    !user.includes(JSON.stringify(f).slice(1, -1)));
  if (!eligible.length) return [];
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, 1800);
  try {
    return await Promise.race([
      rank(encoder, cue, eligible, controller.signal),
      new Promise<null>(resolve => controller.signal.addEventListener("abort", () => resolve(null), { once: true })),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
