import { PublicNpcRoleSchema, type StoryContext } from "@xueluo/contracts/internal";
import type { EvidenceOptions, EvidenceSource } from "./evidence-recall.js";
import { adoptedMoments } from "./memory-order.js";
import { matter } from "./private-journal.js";
import { reviewPrefix } from "./recent-history.js";

type Block = StoryContext["history"][number];
type Moment = NonNullable<StoryContext["history_moments"]>[number];
type Passage = { block: Block; text: string; start: number };
type Link = Pick<EvidenceSource, "topic" | "exchange" | "matterId" | "revisionId">;
const privateLanguage = /心想|暗想|心中|默念|腹诽|没说出口|不曾开口|没让.{0,4}听|没给.{0,4}看|没听过|没露|藏着|未展开|还压在|还没见|只有玩家|玩家视角/u;
const privateAction = /心里想|心想|暗想|默想|默念|思忖|我想[：:]|心底|只在脑中/u;
// An inscription isn't a spoken quotation. This restriction applies to the
// historical source only, not a question about writing the listener saw.
const inscription = /[纸泥]上|试写|写下|写道|藏好|没开口|不出声/u;
const undisclosed = /(?:尚未|未曾|未|还没|没有|没|不曾)(?:听|看|见|读|告知|告诉|传到|送达|展示|出示|交给)|只有玩家|玩家视角/u;
const unheard = /(?:未曾|未|没有|没|不曾)(?:能|来得及)?听|听不(?:到|见|清)|听错|听漏|不知情/u;
const reaction = /欠|记[账帐]|再问|再答|记下|记着/u;
const arrangement = /约定|之约|说定|定下|应约|赴约|相见|应允|应下|改约|取消|作废/u;
const whenOrWhere = /门外|门前|门口|桥边|桥头|街口|路口|巷口|树下|渡口|亭[中外前]|时辰|[子丑寅卯辰巳午未申酉戌亥][初正]|[一二三四五六七八九十]刻/u;
const filler = /林?翩翩|方?知宥|记得|记着|一起|咱们|我们|怎么|什么|哪里|哪儿|东西|那日|那天|那时|当时|之前|先前|今日|昨日|明日|后日|再问|一遍|自己|[听看]得见?|[你我他她它的了呢吧么吗着是不也说又请想有在给把只这那]|[^\p{Script=Han}]/gu;

// These are search terms, never evidence for an event or a listener.
function words(text: string, length = 2) {
  const result = new Set<string>();
  for (const part of text.split(filler)) {
    for (let i = 0; i <= part.length - length; i++) result.add(part.slice(i, i + length));
  }
  return [...result];
}

function agrees(line: string, record: string, n = 3) {
  return words(line, n).some(term => record.includes(term));
}

const quotePattern = /「([^」\n]+)」|“([^”\n]+)”|"([^"\n]+)"|『([^』\n]+)』|‘([^’\n]+)’/gu;
const otherListener = /(?:对着?|朝着?|向|跟|问|告诉|冲)(?:他|别人|旁人|另一个人|对方)|避开|背着|不让.{0,6}听/u;
const addressedToPlayer = /(?:对着?|朝着?|向|跟|问|告诉|冲)我(?:说|问|道|喊)?[：:]?\s*$/u;

function listenerNames(ctx: StoryContext) {
  const names = new Map<string, string>(PublicNpcRoleSchema.options.map(name => [name, name]));
  for (const npc of Object.keys(ctx.state.knowledge)) if (/^\p{Script=Han}+$/u.test(npc)) names.set(npc, npc);
  for (const name of ["林翩翩", "翩翩", "林姑娘", "林悔儿", "林氏"]) names.set(name, "pianpian");
  for (const name of ["守卫", "城门守卫", "城门官差"]) names.set(name, "guard");
  for (const { speaker } of ctx.history) {
    if (speaker?.identity_confirmed && !names.has(speaker.display_name)) {
      names.set(speaker.display_name, speaker.speaker_id ?? speaker.display_name);
    }
  }
  return names;
}

// A person mentioned in the question need not be the person being asked.
function addresses(names: Map<string, string>, action: string, lines: string[]) {
  const found = new Set<string>();
  for (const [name, npc] of names) {
    const direct = action.split(name).slice(0, -1).some(prefix =>
      /(?:对着?|朝着?|向|问问?|告诉|转向|望着|看着|请教|跟|冲|叫住|唤住|叮嘱|嘱咐|和|与|、)(?:那[位名个])?\s*$/u.test(prefix));
    if (direct || lines.some(text => text.startsWith(name) && /^[，,、！!：:？?\s]/u.test(text.slice(name.length)))) found.add(npc);
  }
  return found;
}

function quotedSpeech(line: string, player: boolean) {
  const parts: (Omit<Passage, "block"> & { action: string })[] = [];
  const quotes = [...line.matchAll(quotePattern)];
  let end = 0;
  for (const hit of quotes) {
    const text = hit[1] ?? hit[2] ?? hit[3] ?? hit[4] ?? hit[5]!;
    const start = hit.index! + 1;
    // A postposed attribution after the previous quote ("…", I told X.)
    // cannot supply the listener for the next sentence.
    const action = line.slice(end, start - 1).split(/[。！？\n]/u).at(-1)!;
    end = start + text.length + 1;
    const before = action.slice(-80);
    if (player && before && !/(说|问|答|开口|唤|告诉|道|喊|[:：])[^。！？]{0,12}$/u.test(before)) continue;
    if (!privateLanguage.test(before) && !privateAction.test(before) && !inscription.test(before)) parts.push({ text, start, action });
  }
  if (!player && !/^[「“"『‘]/u.test(line.trimStart())) {
    // Keep a short quoted term inside the complete attributed dialogue so
    // it still has to pass the exact-quote check. Never detach a reported
    // sentence from its speaker or turn a long inscription into testimony.
    if (quotes.length !== parts.length || parts.some(p => p.text.length > 8 || /[。，！？]/u.test(p.text))) return [];
    return [{ text: line, start: 0, action: "" }];
  }
  return parts;
}

// A veto for an otherwise corroborated proposal, never a witness grant.
export function hasSingleUtterance(ctx: StoryContext, blocks: Block[]) {
  const actions = blocks.filter(b => b.kind === "player_action");
  const action = actions[0];
  if (!action || actions.length !== 1 || [...action.text.matchAll(quotePattern)].length !== 1 ||
      blocks.some(b => b.kind === "dialogue" || (b.kind === "narration" && unheard.test(b.text)))) return false;
  return speech(action, listenerNames(ctx), "pianpian", false).length === 1;
}

function speech(block: Block, names: Map<string, string>, audience: string, multiple: boolean): Passage[] {
  const player = block.kind === "player_action";
  const parts = quotedSpeech(block.text, player);
  const outside = block.text.replace(quotePattern, " ");
  const ambiguous = player && (multiple || otherListener.test(outside) ||
    [...names].some(([name, npc]) => npc !== audience && outside.includes(name)));
  return parts
    .filter(({ text, action }) => {
      if (addressedToPlayer.test(action)) return false;
      if (!player) return true;
      if (otherListener.test(action)) return false;
      // A shared fact only establishes the subject. Attribute each quotation
      // separately, never carrying a listener across intervening speech.
      const targets = addresses(names, action, [text.trimStart()]);
      if (targets.size) return targets.size === 1 && targets.has(audience);
      return !ambiguous && parts.length === 1 && ![...names.keys()].some(name => action.includes(name));
    })
    .filter(p => !privateLanguage.test(p.text) && p.text.length <= 320)
    .map(({ text, start }) => ({ text, start, block }));
}

// Transfer ids come from the actual inventory change. A similar noun, a
// question or an offer can never make one. A later untraceable change blocks
// retrieval of the old state as though it were still the current one.
function transfers(moment: Moment) {
  return (moment.records ?? []).flatMap(row => [...row.items_given ?? [], ...row.items_received ?? []]);
}

// Index the name and its shorter cores independently of the description in
// parentheses. Size and shape are often omitted in everyday references.
function itemTerms(name: string) {
  const terms = new Set<string>();
  for (const form of [name, name.replace(/[大小长短圆扁方粗细宽窄薄厚]/gu, "")]) {
    for (let n = 2; n <= 4; n++) for (const term of words(form, n)) terms.add(term);
  }
  return [...terms];
}

const handover = /取下|取出|借|递|交给|交还|交到|送给|放回|放在|放到|搁进|还给|归还|收下|接过|寄放|寄存|收存|保管/u;
function visibleAction(text: string) {
  return !privateLanguage.test(text) && !privateAction.test(text) && !otherListener.test(text) &&
    !undisclosed.test(text) && !inscription.test(text) &&
    !/没|并未|不曾|尚未|打算|倘若|假如|回忆|想起|[？?]/u.test(text);
}

// A pronoun or omitted object can continue a single attested transfer.
// If another noun is present, require an actual short form of this item.
function placement(text: string, name: string) {
  const hit = /^(?:你|她|他)?(?:又|便|随即|随后|接着|轻轻)*(?:(?:把|将)(\p{Script=Han}{1,12}?))?(?:递给|递到|交给|交到|放回|放在|放到|搁进|还给)(?:了)?(?:你|他|她|知宥|翩翩|掌心|手中|手里)/u.exec(text);
  if (!hit) return false;
  const object = hit[1];
  if (!object || object === "它") return true;
  const short = object.replace(/子$/u, "");
  return object.length >= 2 && (name.endsWith(object) || (short.length > 0 && name.endsWith(short)));
}

// A shared custody event attests only to the handover, never to the
// neighbouring action. Preserve the original offsets even across a comma.
function transferSpan(block: Block, name: string, canRefer: boolean): Passage | undefined {
  for (const sentence of block.text.matchAll(/[^。！？；\n]+[。！？；]?/gu)) {
    if (/[「」“”『』‘’"]/u.test(sentence[0])) continue;
    const clauses = [...sentence[0].matchAll(/[^，,]+/gu)];
    for (const [i, clause] of clauses.entries()) {
      const text = clause[0];
      if (!visibleAction(text)) continue;
      const start = sentence.index! + clause.index!;
      if (!text.includes(name)) {
        if (canRefer && !sentence.index && !i && placement(text, name)) return { block, text, start };
        continue;
      }
      const next = clauses[i + 1];
      if (next && visibleAction(next[0]) && placement(next[0], name) &&
          (/取下|取出/u.test(text) || text.endsWith(name) && /把|将/u.test(text))) {
        return { block, text: block.text.slice(start, sentence.index! + next.index! + next[0].length), start };
      }
      if (handover.test(text)) return { block, text, start };
    }
  }
}

function transferPassages(blocks: Block[], dialogue: Passage[], item: string, facts: string[], multiple: boolean) {
  const name = item.split(/[（(]/u)[0]!.trim();
  if (name.length < 2 || !facts.some(f => f.includes(name) && /给|取|借|还|交|收|接|送|寄|存|保管/u.test(f))) return [];
  const passages: Passage[] = [];
  let canRefer = false;
  for (const block of blocks) {
    if (block.kind !== "narration") {
      if (canRefer && !dialogue.some(p => p.block.block_id === block.block_id)) canRefer = false;
      continue;
    }
    const span = transferSpan(block, name, canRefer);
    if (span) passages.push(span);
    canRefer = !multiple && !!span?.text.includes(name);
  }
  for (const part of dialogue) {
    if (part.text.includes(name) || (!multiple && passages.length && /用完.{0,8}还|还我|算清|两清|收下了/u.test(part.text) &&
        facts.some(f => f.includes(name) && /还|清|收下/u.test(f)))) passages.push(part);
  }
  return passages;
}

// In unnumbered older logs, similar plans are related dialogue only. Do
// not mark a revision authoritative from its date, place, or wording.
function meeting(facts: string[], parts: Passage[]) {
  const agreement = facts.find(f => arrangement.test(f) && !/再定|未定|没定|未应|未答应|没答应/u.test(f));
  if (!agreement) return [];
  return parts.filter(({ text }) => whenOrWhere.test(text) &&
    (/依我说的|就依你|我记下了/u.test(text) || words(text).some(w => agreement.includes(w))));
}

function chooseAudience(ctx: StoryContext, input: string, names: Map<string, string>) {
  const action = input.replace(quotePattern, " ");
  const utterances = [...input.matchAll(quotePattern)].map(hit => hit[0].slice(1, -1).trimStart());
  const present = addresses(names, action, [input.trimStart(), ...utterances]);
  if (present.size > 1 || otherListener.test(action)) return;
  const [addressee] = present;
  let otherMention = [...names].some(([name, npc]) => npc !== "pianpian" && action.includes(name));
  const id = ctx.history.at(-1)?.candidate_id;
  for (const block of ctx.history) {
    const speaker = block.speaker;
    if (block.candidate_id !== id || block.kind !== "dialogue" ||
        !speaker?.display_name) continue;
    if (!speaker.identity_confirmed) {
      if (input.includes(speaker.display_name)) return;
      continue;
    }
    const npc = speaker.speaker_id ?? speaker.display_name;
    if (npc !== "pianpian" && (input.includes(speaker.display_name) ||
        /(?:对着?|朝着?|向|跟|问|告诉|冲)她/u.test(action))) otherMention = true;
  }
  if (!addressee && otherMention) return;
  if (addressee && addressee !== "pianpian") {
    return Object.hasOwn(ctx.state.knowledge, addressee) ? addressee : undefined;
  }
  if (ctx.state.identity_known && (ctx.state.visibility === "face_to_face" || ctx.state.visibility === "behind_wall")) {
    return "pianpian";
  }
}

// Some saves retain outer quotation marks in attributed dialogue. Only a
// single matched wrapper around the entire authorized span may be restored.
function wrappedDialogue({ block, text, start }: Passage) {
  if (block.kind !== "dialogue" || start !== 1 || text !== block.text.slice(1, -1) ||
      /[「」“”『』‘’"]/u.test(text)) return false;
  return block.text.match(quotePattern)?.[0] === block.text;
}

// With no witness entry, a direct address and the addressee's own reply
// can establish a spoken exchange, never an inventory change or agreement.
// Visibility describes contact with Pianpian only. Other listeners and
// wall conversations still require their normal shared witness record.
function witnessedExchange(blocks: Block[], moment: Moment, audience: string, names: Map<string, string>,
  witnessed: readonly string[] = []): Passage[] {
  if (audience !== "pianpian" || moment.visibility !== "face_to_face") return [];
  // A host may record only a journal entry or an unchanged relationship.
  // Neither supplies witness evidence. Explicit records (including private,
  // evicted and third-party memories) and denials still take precedence.
  if (moment.records?.some(r => r.memories?.some(m => m.npc !== audience || !m.shared ||
      !witnessed.includes(m.fact) || unheard.test(m.fact)) || r.items_given?.length || r.items_received?.length ||
      r.appointments?.length || r.milestones?.length || (r.relationship && r.relationship !== "none") ||
      [...r.facts ?? [], ...r.notes ?? []].some(text => matter(text) || undisclosed.test(text) ||
        privateLanguage.test(text) || unheard.test(text)))) return [];
  const actions = blocks.filter(b => b.kind === "player_action");
  const replies = blocks.filter(b => b.kind === "dialogue");
  const [action] = actions, [first] = replies;
  if (!action || actions.length !== 1 || !first || action.seq >= first.seq ||
      replies.some(b => b.turn_id !== action.turn_id || !b.speaker?.identity_confirmed ||
        b.speaker.speaker_id !== audience)) return [];
  // Overlap can be accidental. A narrated failure to hear before the reply
  // or its immediate postposed attribution outweighs a repeated phrase.
  const until = replies[1]?.seq ?? Infinity;
  if (unheard.test(first.text) || blocks.some(b => b.kind === "narration" && b.seq > action.seq &&
      b.seq < until && unheard.test(b.text.replace(quotePattern, "")))) return [];

  // Require one explicit utterance. A thought, postposed attribution, or
  // an ambiguous pronoun cannot prove who heard another quoted sentence.
  const [ask] = speech(action, names, audience, false);
  const [reply] = speech(first, names, audience, false);
  if (!ask || !reply || [...action.text.matchAll(quotePattern)].length !== 1) return [];
  const prefix = action.text.slice(0, ask.start - 1).trim();
  const name = /^我(?:对着?|朝着?|向|问问?|跟|告诉|请教)(\p{Script=Han}{1,8}?)(?:说|问|道|问道|答道)?[：:，,]?$/u.exec(prefix)?.[1];
  if (!name || names.get(name) !== audience || !/^[。！？\s]*$/u.test(action.text.slice(ask.start + ask.text.length + 1))) return [];
  if (reply.text !== first.text && !wrappedDialogue(reply)) return [];
  if (!agrees(ask.text, reply.text)) return [];
  if ([ask.text, reply.text].some(text => /[「」“”『』‘’"]/u.test(text) || privateAction.test(text) ||
      inscription.test(text) || undisclosed.test(text) || arrangement.test(text) || whenOrWhere.test(text))) return [];
  return [ask, reply];
}

// Only an immediately adjoining continuation of the very same recorded
// answer can help score it. A different question, quoted aside, or a gap
// in the permitted dialogue ends the answer, even under one memory entry.
function continuesReply(ask: Passage, reply: Passage, extra: Passage, blocks: Block[]) {
  const { block, text } = extra;
  if (block.turn_id !== reply.block.turn_id || !block.speaker?.identity_confirmed ||
      !reply.block.speaker?.identity_confirmed || block.speaker.speaker_id !== reply.block.speaker.speaker_id ||
      (text !== block.text && !wrappedDialogue(extra)) ||
      /[？?「」“”『』‘’"]/u.test(text) || /[？?]/u.test(reply.text) ||
      /^(?:对了|换个话|说起来|说到别|另外|不说这个|话说回来|先不提|我倒要问|不对|我说错了)/u.test(text) ||
      [privateAction, privateLanguage, inscription, undisclosed, unheard, arrangement, whenOrWhere].some(p => p.test(text))) return false;
  const between = blocks.filter(b => b.seq > reply.block.seq && b.seq < block.seq);
  if (block.seq <= reply.block.seq || between.some(b => b.kind !== "narration" ||
      [...b.text.matchAll(quotePattern)].some(q => !reply.text.includes(q[0].slice(1, -1))) ||
      /离开|走开|走远|转向|换了话|另起|插话|转身离去/u.test(b.text) || unheard.test(b.text))) return false;
  const topic = words(ask.text).filter(term => text.includes(term));
  const common = topic.filter(term => reply.text.includes(term));
  // Two overlapping bigrams can be just one noun. Require distinct,
  // non-overlapping cues in both the question and its continuation.
  const distinct = (terms: string[]) => common.some(a => terms.some(b => a !== b &&
    Math.abs(ask.text.indexOf(a) - ask.text.indexOf(b)) >= 2 && Math.abs(text.indexOf(a) - text.indexOf(b)) >= 2));
  if (distinct(common)) return true;
  // A broken-off sentence and a linking clause supply independent structural
  // evidence. Still require another part of the original question to recur.
  return distinct(topic) && /[—…，：]$/u.test(reply.text.trimEnd()) &&
    /^(?:不过|但|可|只是|倒是|因为|还有|所以|再说|而且|要说)/u.test(text);
}

/** Build a request-local index over the adopted prefix. The host's private
 * notes only link an existing matter. They cannot authorize a quotation. */
export function automaticEvidence(input: StoryContext): EvidenceOptions | undefined {
  if (input.command.command_type !== "player_action" || input.fact_edit || input.decision || input.fate) return;
  const line = input.command.payload.text;
  const speechQuery = quotedSpeech(line, true).map(p => p.text).join(" ");
  if (!speechQuery && privateAction.test(line) && !/问|说|告诉|记得/u.test(line.replace(quotePattern, ""))) return;
  const ctx = { ...input, history: reviewPrefix(input) };
  const names = listenerNames(ctx);
  const audience = chooseAudience(ctx, line, names);
  if (!audience) return;
  const known = new Set(ctx.state.knowledge[audience]);
  const shared = new Set(ctx.state.shared_knowledge);
  if (audience !== "pianpian" && (!known.size || !shared.size)) return;
  const byTurn = new Map<string, Block[]>();
  for (const block of ctx.history) {
    if (!["player_action", "dialogue", "narration"].includes(block.kind)) continue;
    const entries = byTurn.get(block.candidate_id) ?? [];
    entries.push(block);
    byTurn.set(block.candidate_id, entries);
  }

  const sources: EvidenceSource[] = [];
  const assigned = new Set<string>();
  const latest = new Map<string, string>();
  const knownQuotes = new Set<string>();
  let pending: { topic: string; text: string } | undefined;
  let plan: { exchange: string; turn: number; text: string } | undefined;
  for (const [turn, moment] of adoptedMoments(ctx).entries()) {
    const { candidate_id, records } = moment;
    const blocks = byTurn.get(candidate_id) ?? [];
    const changed = new Set(transfers(moment));
    const notes = records?.flatMap(r => r.notes ?? []).map(matter).filter(n => !!n) ?? [];
    for (const item of changed) latest.set("item/" + item, candidate_id);
    for (const note of notes) latest.set("note/" + note.name, candidate_id);
    const facts = records?.flatMap(r => r.memories ?? [])
      .filter(m => m.npc === audience && m.shared && known.has(m.fact) && shared.has(m.fact) && !undisclosed.test(m.fact))
      .map(m => m.fact) ?? [];

    // A term quoted inside an otherwise grounded line can itself be a
    // different, concealed piece of writing. Never inherit its permission.
    const quotes = /[「“『‘"]([^」”』’"\n]{2,})[」”』’"]/gu;
    const save = (part: Passage, link: Link, extra: string[] = []) => {
      const { start, text, block: { block_id } } = part;
      // Two distinct transfers may be recorded in the same paragraph.
      // Never also emit it as free-standing, potentially outdated speech.
      if (assigned.has(block_id) && !link.matterId?.startsWith("item/")) return;
      assigned.add(block_id);
      // Isolated two-character overlaps are frequent in unrelated actions
      // (quantifiers, times, conversational fillers). Require a longer
      // phrase, a quoted name, or an explicit cue for an outstanding reply.
      const titles = [...text.matchAll(quotes)].map(m => m[1]!);
      const address = link.topic?.startsWith("question/") ? text.match(/欠你|欠我|还欠|记[账帐]/gu) ?? [] : [];
      const keywords = link.matterId && extra.length ? extra : [...words(text, 3), ...titles, ...address, ...extra];
      sources.push({ block_id, candidate_id, range: wrappedDialogue(part) ? [0, part.block.text.length] : [start, start + text.length],
        witnesses: [audience, "zhiyou"], keywords, ...link });
    };

    if (!facts.length) {
      pending = undefined;
      for (const part of witnessedExchange(blocks, moment, audience, names)) save(part, { topic: "speech/" + candidate_id });
      continue;
    }

    for (const fact of facts) for (const m of fact.matchAll(quotes)) knownQuotes.add(m[1]!);
    const supported = ({ text }: Passage) => [...text.matchAll(quotes)]
      .every(m => knownQuotes.has(m[1]!) || facts.some(f => f.includes(m[1]!)));
    const multiple = records?.some(r => r.memories?.some(m => m.npc !== audience)) ||
      blocks.some(b => b.kind === "dialogue" && (!b.speaker?.identity_confirmed ||
        (b.speaker.speaker_id ?? b.speaker.display_name) !== audience));
    const extract = (b: Block) => speech(b, names, audience, multiple);
    const dialogue = blocks.filter(b => b.kind === "dialogue" && b.speaker?.identity_confirmed &&
      (b.speaker.speaker_id ?? b.speaker.display_name) === audience).flatMap(extract).filter(supported);
    const spoken = blocks.filter(b => b.kind === "player_action").flatMap(extract).filter(supported);

    for (const item of changed) {
      const name = item.split(/[（(]/u)[0]!;
      const keys = itemTerms(name);
      for (const part of transferPassages(blocks, dialogue, item, facts, changed.size > 1)) {
        save(part, { matterId: "item/" + item, revisionId: candidate_id }, keys);
      }
    }

    const wordsSpoken = [...spoken, ...dialogue];
    for (const part of wordsSpoken) {
      const anchors = words(part.text, 3).filter(term => facts.some(f => f.includes(term)));
      const matches = notes.filter(note => anchors.some(term => note.text.includes(term)));
      if (matches.length === 1) {
        save(part, { matterId: "note/" + matches[0]!.name, revisionId: candidate_id });
      }
    }

    const appointments = meeting(facts, wordsSpoken);
    if (appointments.length) {
      const text = appointments.map(p => p.text).join(" ");
      const prior = plan;
      const exchange: string = prior && turn - prior.turn <= 5 &&
        (agrees(text, prior.text, 4) || (/改|提早|换|依你/u.test(text) && words(text).some(w => prior.text.includes(w))))
        ? prior.exchange : candidate_id;
      plan = { exchange, turn, text };
      for (const part of appointments) save(part, { exchange });
    }

    // A displayed, attributed question is evidence of what was asked.
    // Retrieve only its exact span, never a surrounding private aside.
    const question = moment.question?.replace(/^(?:方?知宥|你)[，、]\s*/u, "");
    const asked = question && dialogue.find(p => p.text.includes(question));
    const previous = pending;
    pending = undefined;
    if (question && asked) {
      const topic: string = previous && agrees(question, previous.text) ? previous.topic : "question/" + candidate_id;
      pending = { topic, text: question };
      const prefix = asked.text.slice(0, asked.text.indexOf(question));
      const followUp = previous && /^(?:方?知宥，)?我问.{0,10}没答.{0,3}$/u.test(prefix) && !/[「“"]/u.test(prefix);
      save(followUp || /^方?知宥，$/u.test(prefix)
        ? { ...asked, text: prefix + question }
        : { ...asked, start: asked.start + prefix.length, text: question }, { topic });
    }
    const plainStart = sources.length;
    for (const part of wordsSpoken) {
      const { text } = part;
      const terms = words(text);
      const fact = facts.find(f => terms.filter(term => f.includes(term)).length >= 2 ||
        terms.some(term => f.includes(term) && (text.split(/[，。！？…\s]/u).includes(term) || reaction.test(term))));
      if (!fact) continue;
      // A general dialogue match on the original plan must not bring it
      // back separately after the linked exchange has been updated.
      if (appointments.length && arrangement.test(fact)) continue;
      const answer = previous && reaction.test(text) && reaction.test(fact);
      save(part, { topic: answer ? previous.topic : candidate_id + "/" + facts.indexOf(fact) });
    }
    // A single ledger sentence can also summarize the listener's next
    // question. Split only the already authorized, directly addressed pair.
    // Leave transfers, named revisions and linked follow-ups untouched.
    if (sources.length - plainStart > 2 && spoken.length === 1 && dialogue.length > 1) {
      const [ask, reply] = witnessedExchange(blocks, moment, audience, names, facts);
      if (!ask || !reply || !/[？?]/u.test(ask.text)) continue;
      const [a, b] = sources.slice(plainStart, plainStart + 2);
      if (a?.block_id === ask.block.block_id && b?.block_id === reply.block.block_id &&
          a.topic?.startsWith(candidate_id + "/") && a.topic === b.topic) {
        // When asked for the direct answer, don't let a later elaboration
        // win on a keyword alone. Only coalesce a continuation of this
        // very same fact, never follow-up questions or another topic.
        // Ordinary recall still indexes every authorized line separately.
        const request = line.replace(quotePattern, "").trim();
        if (/^(?:请|能否|麻烦|帮我|再|逐字|原样|完整地?)*(?:复述|重复|重述|还原)(?:你|她|他|对方|的|当时|那句|原本|最初)*(?:答复|回答|答句|回复)(?:的|一遍|原话|原句|逐字|吧|吗|[。！？?!，：:])*$/u.test(request)) {
          const next = sources[plainStart + 2];
          const extra = dialogue[1];
          if (next && extra && next.block_id === extra.block.block_id && next.topic === a.topic &&
              continuesReply(ask, reply, extra, blocks)) {
            // Keep the range in sources so the same per-block permission
            // and exclusion checks run before any vector can be requested.
            next.supportFor = b.block_id;
            next.topic = "speech/" + candidate_id;
          }
        }
        a.topic = b.topic = "speech/" + candidate_id;
      }
    }
  }
  const covered = new Set(sources.filter(s => s.matterId &&
    latest.get(s.matterId) === s.revisionId).map(s => s.matterId));
  const eligible = sources.filter(s => !s.matterId || covered.has(s.matterId));
  if (eligible.length) return { audience, sources: eligible, query: speechQuery || line };
}
