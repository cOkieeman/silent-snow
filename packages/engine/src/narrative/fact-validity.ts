import type { HostChange, NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { compareStoryMoments, describeTraditionalMoment, getStoryMoment, traditionalTime } from "../domain/story-clock.js";
import { inventoryReferences } from "./inventory-references.js";
import { adoptedMoments, turnPositions } from "./memory-order.js";
import { reviewPrefix } from "./recent-history.js";

type Moment = NonNullable<StoryContext["history_moments"]>[number];
type Appointment = NonNullable<HostChange["appointments"]>[number];
type Custody = "held" | "given";
type Source = { candidate: string; turn: number; record: number; clock: Moment["clock"] };
interface Version<T> {
  value: T;
  // A base snapshot may have no earlier event. Never invent a timestamp
  // for it. A closing event also opens its successor, in adoption order.
  from?: Source;
  until?: Source;
}

function revise<T>(table: Map<string, Version<T>[]>, key: string, value: T, from: Source) {
  const versions = table.get(key) ?? [];
  const previous = versions.at(-1);
  if (previous) previous.until = from;
  versions.push({ value, from });
  table.set(key, versions);
}

function sameAppointment(a: Appointment, b: Appointment) {
  return a.stage === b.stage && a.note === b.note && a.proposer === b.proposer && a.place === b.place &&
    (a.at && b.at ? compareStoryMoments(a.at, b.at) === 0 : a.at === b.at);
}

/** Request-local validity intervals over accepted events. Keys are the
 * reducer's full item string and the host's appointment id respectively.
 * No prose similarity, role memory or speculation can change ownership. */
export function factWindows(ctx: StoryContext) {
  const items = new Map<string, Version<Custody>[]>();
  const appointments = new Map<string, Version<Appointment>[]>();
  const moments = adoptedMoments({ ...ctx, history: reviewPrefix(ctx) });
  const positions = turnPositions(moments);
  const names = new Map<string, Set<string>>();
  for (const { candidate_id, clock, records } of moments) {
    for (const [record, change] of (records ?? []).entries()) {
      const from = { candidate: candidate_id, turn: positions.get(candidate_id)!, record, clock };
      // Match recordHostChange: give before receiving within one record.
      for (const item of change.items_given ?? []) revise(items, item, "given", from);
      for (const item of change.items_received ?? []) revise(items, item, "held", from);
      for (const entry of change.appointments ?? []) revise(appointments, entry.id, entry, from);
      const transfers = [...change.items_given ?? [], ...change.items_received ?? []];
      if (transfers.length === 1) {
        const item = transfers[0]!;
        const terms = names.get(item) ?? new Set<string>();
        const shared = change.memories?.filter(m => m.shared).map(m => m.fact) ?? [];
        for (const alias of attestedAliases(item, shared)) terms.add(alias);
        names.set(item, terms);
      }
    }
  }

  // The current snapshot wins over incomplete legacy event histories.
  // Absence alone (e.g. an inventory cap) does not prove a handoff.
  const held = new Set(ctx.state.inventory);
  for (const [item, versions] of items) {
    if (!held.has(item) && versions.at(-1)?.value === "held") items.delete(item);
  }
  for (const item of held) {
    if (items.get(item)?.at(-1)?.value !== "held") items.set(item, [{ value: "held" }]);
  }
  const now = getStoryMoment(ctx.state);
  const plans = (ctx.state.host?.appointments ?? []).filter(a => compareStoryMoments(a.updated_clock, now) <= 0);
  const retained = new Set(plans.map(a => a.id));
  for (const id of appointments.keys()) if (!retained.has(id)) appointments.delete(id);
  for (const { updated_clock: _, ...plan } of plans) {
    const last = appointments.get(plan.id)?.at(-1);
    if (!last || !sameAppointment(last.value, plan)) appointments.set(plan.id, [{ value: plan }]);
  }
  return { items, appointments, names };
}

function bare(item: string) {
  return item.split(/[（(]/u, 1)[0]!.trim();
}

// A short form must occur in a shared transfer record itself. E.g. a
// quantified noun can lose its numeral in speech. Never index unbounded
// substrings, arbitrary adjectives or every nearby object as other names.
function attestedAliases(item: string, shared: string[]) {
  const name = bare(item);
  if (name.length < 3 || name.length > 28) return [];
  const simple = name.replace(/[一二两三四五六七八九十]/gu, "");
  const candidates = [simple, simple.slice(-2)];
  return candidates.filter(t => t !== name && t.length >= 2 &&
    shared.some(fact => fact.includes(t) && /归还|还给|送给|递还|取回|借给|收下|交还|交给/u.test(fact)));
}

type Book = ReturnType<typeof factWindows>;
function itemNames(book: Book, received: Set<string>) {
  // Resolve only unambiguous names. A common short name cannot distinguish
  // multiple qualified objects on this branch, including a current sibling.
  const entries = new Map<string, string | null>();
  const lengths = new Set<number>();
  for (const [item, versions] of book.items) {
    if (received.has(item) || versions.at(-1)?.value !== "given") continue;
    for (const name of new Set([bare(item), ...book.names.get(item) ?? []])) {
      if (name.length < 2 || name.length > 28) continue;
      entries.set(name, entries.has(name) ? null : item);
      lengths.add(name.length);
    }
  }
  // Remove ambiguous partial matches in linear time for bounded names.
  for (const item of [...book.items.keys(), ...received]) {
    const title = bare(item);
    for (const size of lengths) {
      for (let i = 0; i + size <= title.length; i++) {
        const name = title.slice(i, i + size);
        const owner = entries.get(name);
        if (owner && owner !== item) entries.set(name, null);
      }
    }
  }
  return entries;
}

const stateWords = { held: "现持有", given: "已交出，不在知宥手中", proposed: "单方提议，尚未应允", agreed: "现有约定", met: "已赴约", cancelled: "已取消" };
function source(v: Version<unknown>) {
  return v.from ? "第" + v.from.turn + "轮" : "存档";
}

export function planText(plan: Appointment) {
  const who = plan.proposer === "zhiyou" ? "知宥" : plan.proposer === "pianpian" ? "翩翩" : plan.proposer;
  return [stateWords[plan.stage], who && "提议人：" + who, plan.at && describeTraditionalMoment(plan.at),
    plan.place, plan.note].filter(Boolean).join(" ");
}

/** Reach outside the ordinary recency window only for actual relinquished
 * objects. Keep the writer's private inventory and memory entries out of
 * this optional review pass. Do not join a transfer to its adjacent prose. */
export function transferSources(ctx: StoryContext, excluded: ReadonlySet<string> = new Set()): string[] {
  if (ctx.command.command_type === "ooc_question" || ctx.fact_edit) return [];
  const book = factWindows(ctx);
  const releases = new Map<string, string[]>();
  for (const [name, item] of itemNames(book, new Set())) {
    const source = item && book.items.get(item)?.at(-1)?.from;
    if (!source) continue;
    const names = releases.get(source.candidate) ?? [];
    names.push(name);
    releases.set(source.candidate, names);
  }
  if (!releases.size) return [];
  const inView = new Set(ctx.history_moments?.filter(m => m.visibility === "face_to_face").map(m => m.candidate_id));
  const out: string[] = [];
  for (const { block_id, candidate_id, kind, text } of reviewPrefix(ctx).reverse()) {
    if (kind !== "narration" || !inView.has(candidate_id) || excluded.has(block_id)) continue;
    const names = releases.get(candidate_id);
    if (!names?.some(name => text.includes(name)) || text.length > 240 ||
        /[「」『』“”"<>【】]|心想|心中|心里|默念|思忖|回忆|想起|梦里|梦中|插叙|不曾看见|不知情/u.test(text) ||
        !/(?:你|知宥)[^。！？]{0,36}(?:递|交|送|归还|还给|付|寄存)/u.test(text)) continue;
    out.unshift("交接时旁白·" + text);
    releases.delete(candidate_id);
    if (out.length === 2) break;
  }
  return out;
}

/** A bounded, private writing aid. Leave identifiers, private notes and
 * stale item tokens out. Only show entire rows, newest changes first. */
export function validityBrief(ctx: StoryContext, includeKeys = true): string {
  if (ctx.command.command_type === "ooc_question" || ctx.fact_edit) return "";
  const book = factWindows(ctx);
  const refs = includeKeys && ctx.stable_item_refs !== false ? inventoryReferences(ctx.state.inventory) : undefined;
  const byItem = new Map([...refs ?? []].map(([ref, item]) => [item, ref]));
  const entries: { row: string; turn: number }[] = [];
  for (const [item, versions] of book.items) {
    const latest = versions.at(-1)!;
    if (!latest.from) continue; // The base inventory is already visible to the writer.
    const previous = versions.at(-2);
    const was = previous ? source(previous) + (previous.value === "held" ? "收下" : "交出") + "→" : "";
    const ref = byItem.get(item);
    if (!ref && latest.value === "held" && !previous) continue;
    const terms = latest.value === "given" ? [...book.names.get(item) ?? []] : [];
    entries.push({ row: (ref ?? item) + (terms.length ? "（曾称" + terms.join("、") + "）" : "") +
      "：" + was + source(latest) + stateWords[latest.value], turn: latest.from?.turn ?? 0 });
  }
  for (const versions of book.appointments.values()) {
    const latest = versions.at(-1)!;
    let row = source(latest) + planText(latest.value);
    for (let i = versions.length - 2; i >= 0; i--) {
      const prior = versions[i]!;
      if (sameAppointment(prior.value, versions[i + 1]!.value)) continue;
      const chain = source(prior) + planText(prior.value) + " → " + row;
      if (chain.length > 600) break;
      row = chain;
    }
    entries.push({ row, turn: latest.from?.turn ?? 0 });
  }
  const intro = "按轮次核对交接与约定，末项有效。仅展示不算交付，收回前勿再持有。";
  let result = intro;
  for (const { row } of entries.sort((a, b) => b.turn - a.turn)) {
    if (result.length + row.length + 1 <= 900) result += "\n" + row;
  }
  return result === intro ? "" : result;
}

function changes(proposal: NarrativeProposal): HostChange[] {
  const rows: HostChange[] = proposal.ruling ? [proposal.ruling] : [];
  for (const event of proposal.events) {
    if (event.type === "host_recorded") rows.push(event.change);
    if (event.type === "item_transferred" && event.action === "received") rows.push({ items_received: [event.item] });
  }
  return rows;
}

// Hard refusal is reserved for direct, present-tense assertions by the
// narrator. People can speculate, quote, misremember and deliberately lie.
function assertions(proposal: NarrativeProposal) {
  const out: string[] = [];
  for (const block of proposal.blocks) {
    if (block.kind !== "narration") continue;
    const narration = block.text.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, " ");
    for (const sentence of narration.split(/[。；！\n]/u)) {
      if (/[?？「」“”『』"]|想起|想象|回想|回忆|记得|还记|梦见|如同|仿佛|好像|似乎|倘|如果|若|假使|原本|原先|曾经|当年|当时|那时|从前|从未|昨日|昨天|早先|先前|未必|或许|也许|打算|准备|以为|本想|试图|不曾|没有|没能|不在|不再|已无|并无|再无|另一|另外|又一|别的|不是|并非|早就|早已|只是画/u.test(sentence)) continue;
      out.push(...sentence.split(/[，,]/u).map(s => s.trim()).filter(Boolean));
    }
  }
  return out;
}

function inHand(clause: string, name: string) {
  const i = clause.indexOf(name);
  if (i < 0) return false;
  const prefix = clause.slice(0, i);
  const suffix = clause.slice(i + name.length);
  if (/他|她|别人|没|不|未|无|空|找|寻|怕|盼|想|能否|可否/u.test(prefix) ||
      /^(?:的|(?:大小|形状|一般|一样|那样|般)的|早已|已还|也?不见|也?没了|已经|似的)/u.test(suffix)) return false;
  return /(?:你|知宥)(?:的)?(?:怀[里中]|手[上里中]|袖[里中]|掌心|包[里中]|身上)(?:的|仍有|还有|还放着|还藏着|握着|拿着)(?:那|这)?\p{Script=Han}{0,3}$/u.test(prefix) ||
    /(?:你|知宥)(?:又|仍|仍旧|还|便|随即|伸手|轻轻){0,3}(?:从[^，。]{1,10})?(?:取出|掏出|摸出|抽出|拿出|捧着|拿着|握着|攥着|捏着)(?:了)?(?:那|这)?\p{Script=Han}{0,3}$/u.test(prefix) ||
    /^(?:仍然|仍旧|依旧|还|仍)?(?:在|放在|藏在|收在|夹在|躺在)(?:你|知宥)的?(?:怀[里中]|手[里中]|袖[里中]|掌心|身上|行囊|包袱)/u.test(suffix);
}

// A receipt can itself be the contradiction. Check this before dropping
// newly received items from the list of previously relinquished objects.
// Silence about the handoff is not evidence that it failed.
function unfinishedReceipt(proposal: NarrativeProposal, received: Set<string>) {
  const names = [...received].map(bare).filter(name => name.length >= 2);
  if (!names.length) return false;
  const pending = new Set<string>();
  for (const [i, b] of proposal.blocks.entries()) {
    if (b.kind !== "narration") continue;
    // "Not letting go" may describe the recipient's grip. Count it as
    // withholding only when followed by a condition on the handoff.
    const next = proposal.blocks[i + 1];
    const conditional = next?.kind === "dialogue" &&
      /(?:才|再|便|就)(?:能|可|肯)?(?:交还?|还|递|给|归还)给?[你您]/u.test(next.text);
    const prose = b.text.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, " ");
    for (const sentence of prose.split(/[。；！\n]/u)) {
      if (/[?？]|记得|想起|回忆|梦见|仿佛|似乎|假如|若|倘|昨天|昨日|昨夜|当年|打算|准备/u.test(sentence)) continue;
      let mentioned: string[] = [];
      for (const part of sentence.split(/[，,]/u)) {
        const clause = part.trim();
        const named = names.filter(name => {
          const at = clause.indexOf(name);
          return at >= 0 && !/^(?:旁边?|边上?|后面|前面)?的/u.test(clause.slice(at + name.length));
        });
        if (named.length) mentioned = named;
        // A different, named subject after the comma need not refer to
        // the same item ("甲还了，乙却没交给你").
        const linked = named.length || /^(?:[他她]也?)?(?:却|仍|尚|还|没|未|不|并不|并未)/u.test(clause);
        const denied = /(?:还|尚|仍|并)?(?:未|没(?:有)?)松(?:开)?手|仅展示|只是展示|只给.{0,4}看|婉拒|拒收/u.test(clause) || /(?:没(?:有)?|未|不肯)(?:[把将].{1,18})?(?:交给|递给|还给|交到|递到)你/u.test(clause) ||
          /你(?:也|却|仍|还|并)?(?:没(?:有)?|尚未|未|不肯)(?:接过|接下|收到|收下|拿到|取回)/u.test(clause);
        if (linked && (denied || (conditional && /(?:不肯|不|未|没(?:有)?)松手/u.test(clause)))) {
          for (const name of mentioned) pending.add(name);
        } else if (pending.size && !denied) {
          // A check and the actual handoff may occur in the same turn.
          if (named.length && /你(?:这才|才|便|已|终于)?(?:把.{1,12})?(?:接过|收好|收下|拿到|取回)|(?:交给|递给|还给|交到|递到)你/u.test(clause)) {
            for (const name of named) pending.delete(name);
          } else if (!named.length && /(?:终于|这才|才)松(?:了)?手|你(?:这才|才|便|已|终于)?(?:接过来|收好了|收下了)|(?:这才|终于)(?:交给|递给|还给|交到|递到)你/u.test(clause)) {
            pending.clear();
          }
        }
      }
    }
  }
  return pending.size > 0;
}

function invalidPlan(book: Book, clause: string, revised: Set<string>) {
  if (!/(?:仍|依然|依旧|还是|照旧|仍然|照原来)(?:然|旧)?(?:约|定|相会|见面)|(?:约定|约好|约的|约见|会合)(?:的时辰)?(?:仍|还|依旧|照旧)/u.test(clause)) return false;
  for (const [id, versions] of book.appointments) {
    if (revised.has(id)) continue;
    const last = versions.at(-1)!.value;
    if (last.stage === "agreed" && (!last.at || clause.includes(traditionalTime(last.at.minute_of_day)))) continue;
    for (const { value } of versions) {
      if (value.stage !== "agreed" || !value.at || value.note.length < 3 ||
          !clause.includes(value.note) || !clause.includes(traditionalTime(value.at.minute_of_day))) continue;
      if ([...book.appointments.values()].some(v => v !== versions && v.at(-1)!.value.note.includes(value.note))) continue;
      return true;
    }
  }
  return false;
}

export function validityConflict(ctx: StoryContext, proposal: NarrativeProposal): string | undefined {
  if (ctx.command.command_type === "ooc_question" || ctx.fact_edit) return;
  const book = factWindows(ctx);
  const updates = changes(proposal);
  const received = new Set(updates.flatMap(c => c.items_received ?? []));
  for (const c of updates) {
    if (c.key_items?.sachet?.held_by === "player") received.add("香囊");
    for (const e of c.exchanges ?? []) if (e.stage === "received") received.add(e.item);
  }
  if (received.size && unfinishedReceipt(proposal, received)) {
    return "正文还在核验或明确尚未交接，物品却已记为收到。按实际进展核对每件物品，未交付的保留原持有人，不记 received。若玩家已授权办妥且条件满足，写清实际交接。";
  }
  const revised = new Set(updates.flatMap(c => c.appointments?.map(a => a.id) ?? []));
  const names = itemNames(book, received);
  if (!names.size && !book.appointments.size) return;
  for (const clause of assertions(proposal)) {
    if (invalidPlan(book, clause, revised)) return "正文仍将已变更或结束的旧约写作当前约定。按同一事项的最新进展续写。";
    for (const [name, item] of names) {
      if (!item) continue;
      if (inHand(clause, name)) return "正文把先前已交出的物件写成知宥此刻持有。保留过往回忆，按最新交接重写；不得补造取回。";
    }
  }
}
