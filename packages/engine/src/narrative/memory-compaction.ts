import { z } from "zod";
import { EpisodeRecapSchema, type EpisodeRecap, type HostChange, type StoryContext } from "@xueluo/contracts/internal";
import { outputRule } from "../domain/content-guard.js";
import { isReflectionNote } from "../domain/host.js";
import { phraseMatcher } from "../domain/phrase-match.js";
import { assertNoReservedPhrases } from "../domain/narrative.js";
import { compareStoryDates, describeStoryMoment, traditionalTime } from "../domain/story-clock.js";
import { automaticEvidence, hasSingleUtterance } from "./automatic-evidence.js";
import { movedBeforeParting, placeGuard, precedingSpeech, repeatRequest, restatement, scheduleEvidence } from "./compaction-evidence.js";
import { matter } from "./private-journal.js";
import { adoptedMoments, turnPositions } from "./memory-order.js";
import { decodeModelOutput } from "./model-output.js";
import { isStoryBlock, recentTurnLimit, reviewPrefix } from "./recent-history.js";

type Extract = (system: string, user: string, signal: AbortSignal) => Promise<string>;
type Compaction = { episode_recap: EpisodeRecap; reflection_notes?: string[] };
const instructions = (lastDate?: string, remaining?: number) => [
  "【分日整理】把整个输入数组合写成一张纪要。只返回一个扁平 JSON 对象，不按轮列举，不套外层字段或代码块。",
  '{"shared":"…","anchor_ids":["…"],"pianpian_reflection":"…"}',
  "只依据给出的已采纳片段和已确认事实。不要把比喻、讲述的故事或计划写成两人已经亲历的事。",
  "时日与地点参照每条的 date、location。parted:true 表示互动后已分开，所给时地仅为最后确认共处的参考，不能推断道别的确切时地。若有同行转场，以 shared 明示的地点为准。缺地点则不猜，严禁把比喻、故事、提及的铺子或独行去处写成两人见面地点。",
  "若输入明确写了「知宥请翩翩复述」，在 shared 中保留这句话。没有依据时只记复述内容，不推断谁主动提出。",
  "shared 用简短旁白概括共同经历的转折与最新约定。每换主语都重新写明人名，分清谁问谁答、谁交给谁，区分计划与已做，改约时分清先后，不超过260字。没共同经历填「本段无新增共同见闻」。",
  "逐条按 turn 核对说话者和当时谈的事，不能把相邻轮次的台词嫁接在一起。shared 只写有依据的转折、交接与约定，不引用或拼凑台词；要保存原句只用 anchor_ids。若同轮只有提议或单方发言，不替另一方填上答句。",
  "同轮按 blocks 的 seq 从小到大读。player_action 只含发话者已说出口的原话，dialogue 是对方的发言。后者复述、比较或认可前者的提议，不代表后者先提。shared 是该轮小结，不能当成又发生一次。无法核清谁先提出时，只记最后共同确认的结果。",
  "听人谈到一件事，只能记听到对方说了什么，不能推成亲耳听到事物的声响或亲眼见到。别把曾经待过的地方当作本次交谈地点。",
  "只整理共同见闻，独行记录由程序另存。隔墙时不可假定她看见。不要猜测心思或补写行动。",
  "anchor_ids 只从标有 id 的对白中选一两条，原样复制 id 字符串（turn.seq）。没有 id 的长句只供理解，不得引用。不要自行编号，不抄写对白，不重复编号，无合适项填 []。",
  "心境用第三人称，只写一句她的信任、顾虑或期待，约20至50字。不要复述经过，不用引号，不引用原话，不写我、你、您，不打分。",
  ...(remaining === undefined ? [] : [
    "日程由账本另存，勿复述约见经过。共同经历与日程分句，保留交谈和交接。ledger 轮次仍可摘非日程对白，fixed 旧记录只作背景。心境只据最后一次共同接触，勿把其他轮的言行动机移来。仅概括不涉日程的共同经历，" +
      "最多" + remaining + "字，写成完整短句。无其他内容填「本段无新增共同见闻」。心境只写感受，不写时刻或改约。",
  ]),
  lastDate ? "有共同互动依据时请单列 pianpian_reflection，开头用【" + lastDate + "】她，严禁「明日」「明天」「昨日」「昨天」「今儿」「今日」等相对时日。日期前缀之后只写心境，不写日程。输出前核对没有任何引语。没有依据则省略，不编造心境。" +
    (remaining === undefined ? "可用次日之约。" : "")
    : "末轮互动日期不确定，省略 pianpian_reflection。",
].join("\n");
const summary = z.strictObject({
  shared: z.string().trim().min(1).max(260),
  zhiyou_only: z.string().trim().min(1).max(160).optional(),
  // Legacy extractors supply verbatim quotations. References and free text
  // must never be combined or used to repair one another.
  anchors: z.array(z.string().trim().min(1).max(60)).max(2).optional(),
  anchor_ids: z.array(z.string().regex(/^[1-9]\d*\.(?:0|[1-9]\d*)$/u)).max(2).optional(),
  pianpian_reflection: z.string().trim().refine(isReflectionNote).optional(),
});
const noJoint = "本段无新增共同见闻";
const batchLimit = 2600;
type Speech = { id?: string; seq: number; kind: "dialogue" | "player_action"; speaker: string; text: string };
const relationship = {
  none: "未定援助", offered: "提出帮助", considering: "仍在考虑", agreed: "谈妥意愿", permitted: "得到许可", completed: "已实际实施",
};
function safeLine(text: string) {
  try {
    assertNoReservedPhrases(text);
    return !!text.trim() && !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text) && !outputRule(text);
  } catch { return false; }
}

// Preserve complete assertions. A truncated negation or discarded correction
// can reverse the meaning of an old agreement.
function latest(lines: string[], max: number, separator = "；") {
  const kept = [];
  for (const line of new Set([...lines].reverse())) {
    if (!safeLine(line) || line.length > max) break;
    kept.unshift(line);
    max -= line.length + 1;
  }
  return kept.join(separator);
}

type Plan = NonNullable<HostChange["appointments"]>[number];
function compactPlan(turn: number, plan: Plan, previous?: Plan) {
  const who = plan.proposer === "zhiyou" ? "知宥" : plan.proposer === "pianpian" ? "翩翩" : plan.proposer;
  const status = plan.stage === "proposed" ? (who ?? "单方") + "提议（未定）" :
    ({ agreed: "现有约定", met: "已赴约", cancelled: "已取消" })[plan.stage] + (who ? "（" + who + "提议）" : "");
  const date = plan.at && describeStoryMoment(plan.at).lunar_date.replace("顺治六年", "");
  const at = plan.at && date + traditionalTime(plan.at.minute_of_day);
  // Only deduplicate metadata. Never cut conditions or negations out of a note.
  const place = plan.place && !plan.note.includes(plan.place) &&
    !(previous?.id === plan.id && previous.place === plan.place) ? plan.place : undefined;
  return ["第" + turn + "轮" + status, at && !plan.note.includes(at) && at, place, plan.note].filter(Boolean).join(" ");
}

// Never accept a substring that drops a negation or changes the speaker.
function sentences(text: string) {
  return text.split(/(?<=[。！？!?])(?=[^。！？!?」』”])/u).map(s => s.trim()).filter(Boolean);
}

function batchFor(ctx: StoryContext, excluded: ReadonlySet<string>) {
  if (ctx.fact_edit || !["player_action", "continue_narration"].includes(ctx.command.command_type)) return;
  const history = reviewPrefix(ctx).filter(isStoryBlock);
  const moments = adoptedMoments({ ...ctx, history });
  if (moments.length < recentTurnLimit + 4) return;
  const positions = turnPositions(moments);
  const archived = ctx.state.host?.episode_recaps?.at(-1)?.to_turn ?? 0;
  const batch = moments.slice(0, -recentTurnLimit)
    .map((moment, index) => ({ moment, index, turn: positions.get(moment.candidate_id)! }))
    .filter(row => row.turn > archived).slice(0, 8);
  if (batch.length < 4) return;
  const first = batch[0]!;
  const last = batch.at(-1)!;
  const next = moments[last.index + 1]!;
  if (batch.length < 8 && compareStoryDates(next.clock.date, first.moment.clock.date) === 0) return;
  const dateOf = (clock: typeof first.moment.clock) => describeStoryMoment(clock).lunar_date.replace(/^顺治六年/u, "");
  const stampOf = (clock: typeof first.moment.clock) => dateOf(clock) + " " + traditionalTime(clock.minute_of_day);
  const date = (row: typeof first) => dateOf(row.moment.clock);
  const present = (visibility: typeof first.moment.visibility) =>
    visibility === "face_to_face" || visibility === "behind_wall";
  const shared: string[] = [];
  const personal: string[] = [];
  const unattributed: string[] = [];
  const jointLocations = new Set<string>();
  const soloEndLocations = new Set<string>();
  const confirmedPartings = new Set<string>();
  const uncertainOrigins = new Set<string>();
  const requests = new Set<string>();
  let lastJointDate: string | undefined;
  const containsSecret = phraseMatcher([
    ...(ctx.state.host?.dispatches ?? []).flatMap(d => d.stage !== "delivered" && d.summary ? [d.summary] : []),
    ...(ctx.state.mansion?.messages ?? []).flatMap(m => m.outcome !== "delivered" ? [m.word] : []),
    ...ctx.state.reflection,
    ...[...ctx.state.host?.notes ?? [], ...batch.flatMap(({ moment }) => moment.records?.flatMap(r => r.notes ?? []) ?? [])]
      .map(note => matter(note)?.text ?? note),
  ].filter(line => line.trim().length >= 2));
  const allowed = (text: string) => safeLine(text) && !containsSecret(text);
  const privateMemory = phraseMatcher(batch.flatMap(({ moment }) => moment.records?.flatMap(r =>
    r.memories?.filter(m => !m.shared).map(m => m.fact) ?? []) ?? []));
  const sources = new Map(batch.map(({ moment }) => [moment.candidate_id, [] as StoryContext["history"]]));
  for (const block of history) sources.get(block.candidate_id)?.push(block);
  const evidence = automaticEvidence(ctx);
  const grants = evidence?.audience === "pianpian" ? evidence.sources : [];
  const openings: { blocks: Speech[]; lines: Speech[] }[] = [];
  // Older saves may lack a clock between two dated turns. Normalizing a
  // zero-based ordinal can conceal a gap, so compare the raw indices too.
  const order = new Map([...new Set(history.map(b => b.candidate_id))].map((id, i) => [id, i]));
  function adjacent({ moment, index }: typeof first) {
    const prior = moments[index - 1];
    if (!prior || order.get(prior.candidate_id)! + 1 !== order.get(moment.candidate_id)) return;
    if (prior.turn_index !== undefined && moment.turn_index !== undefined &&
        prior.turn_index + 1 !== moment.turn_index) return;
    return prior;
  }

  // The extractor never sees the private half of a mixed day. Establish
  // joint contact per turn and send only proven shared facts and speech.
  // When a turn ends offstage after a farewell, the end-of-turn clock and
  // location belong to Zhiyou's solo travel/sleep, never to the meeting.
  // Reserve space for the JSON envelope as well as for the original words.
  const ledger = new Map<number, string[]>();
  let previousPlan: Plan | undefined;
  const exchanges = batch.map(entry => {
    const { moment } = entry;
    const prev = adjacent(entry);
    const source = sources.get(moment.candidate_id)!;
    const redacted = source.some(b => excluded.has(b.block_id));
    const records = redacted ? [] : moment.records ?? [];
    const witnessed = records.flatMap(r => r.memories ?? [])
      .filter(m => m.npc === "pianpian" && m.shared && allowed(m.fact)).map(m => m.fact);
    const hasSharedRecord = witnessed.some(fact => ctx.state.knowledge.pianpian?.includes(fact) &&
      ctx.state.shared_knowledge?.includes(fact));
    const speech = source.filter(b => b.kind === "dialogue" && b.speaker?.identity_confirmed &&
      b.speaker.speaker_id === "pianpian" && !excluded.has(b.block_id) && allowed(b.text));
    // A host-only appointment is not automatically shared. Keep only changes
    // from an adopted, unredacted exchange with this listener. Do not mix in
    // a private errand or another NPC's plans from the same turn.
    const plans = records.flatMap(record => record.appointments ?? []);
    const eligible = plans.length > 0 && present(moment.visibility) &&
      !records.some(r => r.memories?.some(m => m.npc !== "pianpian" || (!m.shared && !hasSharedRecord))) &&
      !source.some(b => b.kind === "dialogue" && (!b.speaker?.identity_confirmed || b.speaker.speaker_id !== "pianpian"));
    return { ...entry, prev, source, redacted, records, witnessed, hasSharedRecord, speech, plans, eligible };
  });
  const assembled = exchanges.map((entry, i) => {
    const { moment, turn, prev, source, redacted, records, witnessed, hasSharedRecord, speech, plans, eligible } = entry;
    const together = witnessed.length > 0 || speech.length > 0;
    if (!redacted && speech.length && present(moment.visibility) &&
        !records.some(r => r.memories?.some(m => m.npc !== "pianpian"))) {
      const request = repeatRequest(source);
      if (request && allowed(request)) {
        requests.add(request);
        witnessed.push(request);
      }
    }
    for (const record of records) {
      // Only player-side milestones establish a fact on their own. An NPC
      // milestone (illness, orders, etc.) needs separate public evidence.
      if (record.milestones?.includes("player_first_sleep")) personal.push("知宥首次入睡");
      if (record.milestones?.includes("observation_inspected")) personal.push("知宥已经晨检");
      if (record.milestones?.includes("residence_admitted_in_disguise")) personal.push("知宥已乔装入府");
      if (record.relationship && together) witnessed.push("援助进展为" + relationship[record.relationship]);
      // Facts and items carry no witness metadata. During a conversation they
      // prove neither shared knowledge nor that she was absent. Keep them out
      // of both summaries, but still guard against the extractor copying them.
      const side = together ? unattributed : personal;
      side.push(...(record.items_received ?? []).filter(allowed).map(item => "收下" + item),
        ...(record.items_given ?? []).filter(allowed).map(item => "交出" + item),
        ...(record.facts ?? []).filter(f => allowed(f) && !witnessed.includes(f)));
    }
    // A silent listener can respond on the next turn. Bind only this
    // proposal to that reply, without granting access to any other action.
    const reply = exchanges[i + 1];
    const plan = plans.length === 1 ? plans[0] : undefined;
    const answered = !together && eligible && plan?.stage === "proposed" &&
      ["zhiyou", "方知宥", "知宥"].includes(plan.proposer ?? "") &&
      prev?.visibility === "face_to_face" && moment.visibility === "face_to_face" &&
      reply?.prev === moment && reply.moment.visibility === "face_to_face" && reply.eligible &&
      reply.speech.length && reply.plans.some(p => p.id === plan.id &&
        (p.stage === "agreed" || (p.stage === "proposed" && ["pianpian", "林翩翩", "翩翩"].includes(p.proposer ?? "")))) &&
      hasSingleUtterance(ctx, source);
    const jointPlan = eligible && (together || answered);
    const versions: string[] = [];
    if (jointPlan) for (const plan of plans) {
      if (plan.proposer && !["zhiyou", "pianpian", "方知宥", "知宥", "林翩翩", "翩翩"].includes(plan.proposer)) continue;
      const line = compactPlan(turn, plan, previousPlan);
      if (!allowed(line) || privateMemory(line)) continue;
      versions.push(line);
      previousPlan = plan;
    }
    if (versions.length) ledger.set(turn, versions);
    // Ledger versions cannot be contradicted by a paraphrase from memories.
    shared.push(...(plans.length ? versions : witnessed));
    const blocks: Speech[] = [];
    const presentAtEnd = present(moment.visibility);
    const prevPresent = !!prev && present(prev.visibility);
    let rowDate = stampOf(moment.clock);
    let location: string | undefined;
    let parted = false;
    if (together) {
      if (presentAtEnd) {
        location = moment.location_label;
        lastJointDate = dateOf(moment.clock);
      } else {
        parted = true;
        if (moment.location_label && (!prevPresent || moment.location_label !== prev.location_label)) {
          soloEndLocations.add(moment.location_label);
        }
        if (prevPresent && !redacted && !movedBeforeParting(source, witnessed, prev.location_label)) {
          rowDate = stampOf(prev.clock);
          location = prev.location_label;
          if (location) confirmedPartings.add(location);
          lastJointDate = dateOf(prev.clock);
        } else {
          const prior = moments[entry.index - 1];
          if (prior?.location_label && present(prior.visibility)) uncertainOrigins.add(prior.location_label);
          const crossesDay = prior && compareStoryDates(prior.clock.date, moment.clock.date) < 0;
          rowDate = crossesDay ? dateOf(prior.clock) + "至" + dateOf(moment.clock) : dateOf(moment.clock);
          lastJointDate = crossesDay ? undefined : rowDate;
        }
      }
    } else if (!presentAtEnd && moment.location_label) {
      soloEndLocations.add(moment.location_label);
    }
    if (location && allowed(location)) jointLocations.add(location);
    const row = { turn, date: rowDate,
      ...(together && location && allowed(location) && { location }),
      ...(parted && { parted: true as const }), together, blocks, ...(versions.length && { ledger: true }), shared: plans.length ? "" : latest(witnessed, 120) };
    const budget = Math.floor(batchLimit / batch.length) - 2;
    if (JSON.stringify(row).length > budget) delete row.location;
    if (JSON.stringify(row).length > budget) row.shared = "";
    let room = budget - JSON.stringify(row).length;
    // Give the extractor handles only for dialogue it may legally quote.
    const phrase = (block: typeof speech[number], text = block.text): Speech => ({
      ...(text.trim().length >= 2 && text.length <= 60 && { id: turn + "." + block.seq }),
      seq: block.seq, kind: "dialogue", speaker: "林翩翩", text,
    });
    const firstReply = speech[0];
    for (const block of [...speech].reverse()) {
      const cost = (text: string) => JSON.stringify(phrase(block, text)).length + 1;
      const line = cost(block.text) <= room ? block.text : sentences(block.text).at(-1);
      if (!line || cost(line) > room) break;
      blocks.unshift(phrase(block, line));
      room -= cost(line);
    }
    if (firstReply && !redacted && hasSharedRecord && moment.visibility === "face_to_face" &&
        !records.some(r => r.memories?.some(m => m.npc !== "pianpian" || !m.shared || !allowed(m.fact))) &&
        source.find(b => b.kind === "dialogue") === firstReply) {
      const opening = precedingSpeech(source, firstReply, grants);
      if (opening && allowed(opening.text)) {
        const firstLine = blocks.find(line => line.seq === firstReply.seq);
        if (!firstLine || firstLine.text === firstReply.text) {
          openings.push({ blocks, lines: firstLine ? [opening] : [opening, phrase(firstReply)] });
        }
      }
    }
    return row;
  });
  // Redistribute spare capacity after every turn's final dialogue and
  // shared facts have been budgeted. Add complete exchanges only.
  let spare = batchLimit - JSON.stringify(assembled).length;
  for (const { blocks, lines } of openings.reverse()) {
    const cost = JSON.stringify([...lines, ...blocks]).length - JSON.stringify(blocks).length;
    if (cost > spare) continue;
    blocks.unshift(...lines);
    spare -= cost;
  }
  const schedule = scheduleEvidence(assembled, ledger, shared);
  const rows = assembled.map(row => !ledger.size && schedule?.turns.has(row.turn)
    ? { ...row, fixed: true, blocks: [] as Speech[] } : row);
  const firstPrev = adjacent(first);
  const firstDate = firstPrev && !present(first.moment.visibility) &&
    compareStoryDates(firstPrev.clock.date, first.moment.clock.date) < 0 && rows[0]?.together
    ? dateOf(firstPrev.clock) : date(first);
  const interval = { from_turn: first.turn, to_turn: last.turn,
    lunar_date: firstDate === date(last) ? firstDate : firstDate + "至" + date(last) };
  const jointDialogue = rows.flatMap(r => r.blocks.filter(b => b.kind === "dialogue").map(b => b.text));
  const quotations = new Set(jointDialogue.flatMap(line => [line, ...sentences(line)]));
  const diary = latest(personal.filter(f => !shared.includes(f)), 160);
  const anchors = [...new Set(jointDialogue.flatMap(line => line.length <= 60 ? [line] : sentences(line))
    .filter(line => line.length >= 2 && line.length <= 60 && allowed(line)))].slice(-2);
  // Reserve room for the complete timeline before filling the rest with
  // witnessed experiences. Preserve order and never truncate a correction.
  const structured = !!schedule?.timeline;
  const retained = new Set(schedule?.timeline);
  if (schedule?.timeline) {
    let room = 260 - schedule.facts.length - 1;
    for (const line of [...shared].reverse()) {
      if (retained.has(line) || line.length > room) continue;
      retained.add(line);
      room -= line.length + 1;
    }
  }
  const fallback: Compaction = { episode_recap: { ...interval,
    shared: (structured ? latest(shared.filter(s => retained.has(s)), 260, "\n") : latest(shared, 260)) ||
      (anchors.length ? "翩翩说过「" + anchors.at(-1) + "」" : noJoint),
    ...(diary && { zhiyou_only: diary }), ...(anchors.length && { anchors }) } };
  for (const place of confirmedPartings) uncertainOrigins.delete(place);
  const unsupportedPlace = placeGuard(jointLocations, soloEndLocations, uncertainOrigins, shared, jointDialogue);
  const containsSolo = phraseMatcher([...personal, ...unattributed].filter(line => line.length >= 3 &&
    !shared.some(s => s.includes(line)) && !jointDialogue.some(s => s.includes(line))));
  // Reflections become private phrases on this turn and all later turns.
  // Check the whole adopted prefix locally, without adding it to the request.
  function repeatsEvidence(note: string, card: EpisodeRecap) {
    const repeats = phraseMatcher([note.replace(/^【[^】]*】\s*/u, "")]);
    const inCard = (entry: EpisodeRecap) => repeats(entry.shared) || entry.anchors?.some(repeats) ||
      (entry.zhiyou_only && repeats(entry.zhiyou_only));
    return inCard(card) || shared.some(repeats) || ctx.state.facts.some(repeats) ||
      ctx.state.shared_knowledge?.some(repeats) || ctx.previously_disclosed?.some(repeats) ||
      ctx.state.host?.episode_recaps?.some(inCard) || history.some(b => repeats(b.text));
  }
  return { rows, schedule, structured, lastDate: lastJointDate, quotations, fallback, allowed, containsSolo, repeatsEvidence,
    unsupportedPlace, requests };
}

/** A single optional extraction for this parent prefix. Nothing is written
 * until a validated, non-preview candidate carries the change to SQLite. */
export async function compactMemory(ctx: StoryContext, excluded: ReadonlySet<string>,
  extract?: Extract, signal?: AbortSignal, onOmission?: (reason: string) => void): Promise<Compaction | undefined> {
  const batch = batchFor(ctx, excluded);
  if (!batch || signal?.aborted) return;
  const { rows, quotations, fallback, allowed, containsSolo, repeatsEvidence } = batch;
  const omit = (reason: string) => {
    onOmission?.(reason);
    return fallback;
  };
  if (!extract || !rows.some(row => row.blocks.length || row.shared)) return fallback;
  const remaining = batch.schedule ? 260 - batch.schedule.facts.length - 1 : undefined;
  if ((remaining !== undefined && remaining < 1) || JSON.stringify(rows).length > batchLimit) return omit("超出整理预算");
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, 12_000);
  try {
    const cancelled = new Promise<undefined>(resolve =>
      controller.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
    const response = await Promise.race([extract(instructions(batch.lastDate, remaining), JSON.stringify(rows), controller.signal), cancelled]);
    if (!response || signal?.aborted) return omit("整理未返回");
    const parsed = summary.safeParse(decodeModelOutput(response));
    if (!parsed.success) {
      onOmission?.(parsed.error.issues.some(e => e.path[0] === "pianpian_reflection") ? "心境格式不合规" : "纪要格式不合规");
      return fallback;
    }
    const { pianpian_reflection: note, anchor_ids, ...card } = parsed.data;
    // Only canonicalize brackets around an already correct date. Never supply
    // a date, guess a feeling, or rewrite an anchor from another turn.
    const pianpian_reflection = batch.lastDate && note?.startsWith("[" + batch.lastDate + "]")
      ? "【" + batch.lastDate + "】" + note.slice(batch.lastDate.length + 2) : note;
    if (anchor_ids) {
      if (card.anchors || new Set(anchor_ids).size !== anchor_ids.length) return omit("原话引用重复");
      // Resolve only against what the extractor actually saw, never the full
      // history. seq is local to each turn and may repeat across the batch.
      card.anchors = [];
      for (const id of anchor_ids) {
        const matches = rows.flatMap(row => row.blocks.filter(b => b.id === id));
        const line = matches[0]?.text;
        if (matches.length !== 1 || !line || line.trim().length < 2 || line.length > 60) return omit("引用不存在或长度不符");
        card.anchors.push(line);
      }
    }
    const fields = [card.shared, ...card.anchors ?? [], pianpian_reflection];
    if (fields.some(line => line !== undefined && (!allowed(line) || containsSolo(line))) ||
        (card.zhiyou_only && card.zhiyou_only !== fallback.episode_recap.zhiyou_only)) return omit("纪要见闻范围不符");
    if (card.anchors?.some(line => line.length < 2 || !quotations.has(line))) return omit("原话与对白不符");
    const evidence = rows.map(row => restatement(row.shared));
    const unsupported = (text: string) => {
      const attribution = restatement(text);
      return batch.unsupportedPlace(text) ||
        (attribution.requested && !batch.requests.size && !evidence.some(e => e.requested)) ||
        (attribution.reversed && !evidence.some(e => e.reversed)) ||
        (attribution.volunteered && !evidence.some(e => e.volunteered));
    };
    if (unsupported(card.shared)) return omit("纪要地点或归属缺乏依据");
    if (batch.schedule) {
      const { facts, restatesPlan } = batch.schedule;
      const summary = card.shared === noJoint ? "" : card.shared;
      // Keep the independent prose even when the model also retells the
      // negotiation. Use the adopted wording for dated or disputed facts.
      const other = batch.structured ? sentences(summary).filter(s => !restatesPlan(s)).join("") : summary;
      const combined = other ? other + "\n" + facts : facts;
      card.shared = (batch.structured ? !other : restatesPlan(other)) || combined.length > 260
        ? fallback.episode_recap.shared : combined;
      if (!allowed(card.shared) || containsSolo(card.shared)) return omit("合并后见闻范围不符");
    }
    if (batch.requests.size && !restatement(card.shared).requested) {
      const withRequest = [card.shared, ...batch.requests].join("；");
      if (withRequest.length > 260 || !allowed(withRequest)) return omit("合并请求后越界");
      card.shared = withRequest;
    }
    const episode_recap = EpisodeRecapSchema.parse({ ...fallback.episode_recap, ...card });
    if (!pianpian_reflection || repeatsEvidence(pianpian_reflection, episode_recap)) {
      onOmission?.(pianpian_reflection ? "心境重复已知内容" : "整理结果未提供心境");
      return { episode_recap };
    }
    if (phraseMatcher([...quotations].filter(q => q.length >= 5))(pianpian_reflection)) return omit("心境包含原话");
    // Temporal mistakes in a private reflection need not discard a sound
    // public recap. Never normalize relative time inside verbatim anchors.
    if (!batch.lastDate || !pianpian_reflection.startsWith("【" + batch.lastDate + "】") ||
        /明日|明天|明儿|昨日|昨天|今儿|今日|今天|后天|前天|(?:上|下|次|本|当|前|后)个?月/u.test(pianpian_reflection) ||
        batch.schedule?.mentionsTime(pianpian_reflection) || unsupported(pianpian_reflection)) {
      onOmission?.("心境时日或依据不符");
      return { episode_recap };
    }
    return { episode_recap, reflection_notes: [pianpian_reflection] };
  } catch {
    return omit("整理请求或解码失败");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
