import { PublicNpcRoleSchema, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { compareStoryDates, describeTraditionalMoment, getStoryMoment } from "../domain/story-clock.js";
import { automaticEvidence } from "./automatic-evidence.js";
import { recallEvidence, type EvidencePlan } from "./evidence-recall.js";
import { archivedMatters, trackEvents } from "./event-tracking.js";
import type { ManifestSelection } from "./manifest-packs.js";
import { reviewManual } from "./manual-review.js";
import { turnPositions } from "./memory-order.js";
import { reviewMemory } from "./memory-review.js";
import { matchingFacts, progressExcerpts } from "./progress.js";
import { recallCue, semanticMatches } from "./semantic-recall.js";
import { conversationScopes, planRecentHistory, protectedTurns, recentCharacterLimit, recentTurnLimit, type RecentHistoryPlan } from "./recent-history.js";
import { buildWriterPrompt, type WriterPromptMaterial } from "./writer.js";
import { continuityGuide, prosePatterns } from "./continuity-review.js";
import { validityBrief } from "./fact-validity.js";
import { witnessBrief } from "./witness-scope.js";
import { perspective } from "./perspective.js";
import { ProposalRejection } from "./proposal-validator.js";

type Material = WriterPromptMaterial;
type Writer = ReturnType<typeof buildWriterPrompt>;
type Selected = NonNullable<Material["selected"]>;
type Options = {
  limit: number;
  material: Material;
  selection?: ManifestSelection;
  encoder?: RecallEncoder;
  signal?: AbortSignal;
  reminders: boolean;
};
const size = (writer: Writer) => writer.system.length + writer.user.length;

// Keep ids in the local evidence plan. The model can only see the words,
// speaker, time and ordinal in the adopted chain, never internal identifiers.
function evidenceFor(plan: EvidencePlan | undefined, positions: Map<string, number>, recent: RecentHistoryPlan) {
  if (!plan?.groups.length) return [];
  const seen = new Set(recent.candidateIds);
  return plan.groups.flatMap(({ match, blocks, exchange }) => {
    // The actual recent window may have grown past the protected minimum.
    // Never reintroduce an old plan alone once its follow-up is in that window.
    if (exchange && seen.has(blocks.at(-1)!.candidate_id)) return [];
    const missing = blocks.filter(b => !seen.has(b.candidate_id));
    if (!missing.length || missing.every(b => b.revision === "prior")) return [];
    return [{ match, blocks: missing.map(({ candidate_id, kind, text, end, speaker, revision }) =>
      ({ 轮次: positions.get(candidate_id), kind, text, end, speaker, revision })) }];
  });
}

// Distinguish the instruction from any quoted search cue. A general
// request to remember something, or to repeat the player's own question,
// does not require the listener to recite their old reply.
function asksForExactReply(input: string, names: string[]) {
  const quotes = [...input.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』|"([^"]+)"/gu)];
  if (quotes.length > 1) return false;
  const quoted = quotes[0]?.[0];
  const outside = quoted ? input.replace(quoted, "").trim() : input;
  const direct = /(?:问|请教)[^。！？]{0,8}[：:]?$/u.test(outside);
  const request = quoted && direct ? quoted.slice(1, -1) : outside;
  const addressed = (s: string) => names.reduce((part, name) => part.replaceAll(name, "你"), s).trim();
  const verb = /复述|重述|重复|还原|说出|再说/u.exec(request);
  if (!verb) return false;
  const prefix = addressed(request.slice(0, verb.index));
  const target = addressed(request.slice(verb.index + verb[0].length).split(/[。！？?!\n]/u)[0]!);
  if (!/原话|原句|逐字|一字不差|原封不动/u.test(prefix + target)) return false;
  // Require the player to be asking, not reporting, declining, or
  // personally performing a recitation. Unknown subjects stay advisory.
  if (!/^(?:(?:我)?(?:请|问|让|麻烦|想请)|能否?|可否|可以|帮我|你|她|他|对方|再|逐字|一字不差|原封不动|原样|照原话|按原话|完整地?)*$/u.test(prefix)) return false;
  // A named addressee may have been asked to recite somebody else's
  // words. An unresolved noun in the object is not a speaker match.
  return ((direct && names.some(name => outside.includes(name))) || /你|她|他|对方/u.test(prefix + target)) &&
    /^(?:你|她|他|对方|当时|那时|当初|那天|那句|那句话|的|答复|答句|回复|回答|说过|说|原话|原句|一遍|一字不差|逐字|吧|吗)*$/u.test(target);
}

// Here the NPC is the reader, but the words originally belonged to the
// player. Never promote a private action or a nearby NPC reply to a quote.
function asksForPlayerWords(input: string) {
  return /请|问|麻烦|念给我|读给我|说给我/u.test(input) &&
    /逐字|一字不(?:改|差|漏)|原封不动|原话|原句/u.test(input) &&
    /我(?:先前|之前|刚才|当时|那时|上次|曾经?)?(?:[念读说讲吟背](?:过|出|给你听)?的|的原[话句])/u.test(input) &&
    /复述|重述|重复|再[念读说讲背]|[念读说讲背]给我/u.test(input) &&
    !/不用|无需|不必|不要|别再|默念|心里|心中|不曾|没[念读说讲背]/u.test(input);
}

// Bind only a complete, attributed line selected by the existing witness
// and branch filters. A partial passage, a revision or several hits cannot
// decide which words the player wants to hear.
function exactReply(ctx: StoryContext, input: string, plan?: EvidencePlan, audience?: string, listener?: string, recallQuestion = false) {
  if (!audience || !listener || plan?.budgetLimited || plan?.groups.length !== 1) return;
  const group = plan.groups[0]!;
  const playerWords = asksForPlayerWords(input);
  const reply = group.blocks.at(-1);
  const source = playerWords ? group.blocks[0] : reply;
  if (group.exchange || group.match === "matter" || !source || source.kind !== (playerWords ? "player_action" : "dialogue") ||
      reply?.kind !== "dialogue" ||
      group.blocks.length > 2 || (group.blocks.length === 2 && group.blocks[0]?.kind !== "player_action") ||
      group.blocks.some(b => b.revision || b.candidate_id !== reply.candidate_id || b.turn_id !== reply.turn_id)) return;
  const original = ctx.history.find(b => b.block_id === reply.block_id && b.candidate_id === reply.candidate_id);
  const speaker = original?.speaker;
  if (original?.kind !== "dialogue" || original.text !== reply.text || !speaker?.identity_confirmed ||
      (speaker.speaker_id ?? speaker.display_name) !== audience || !speaker.display_name) return;
  const names = [speaker.display_name, listener];
  if (playerWords) {
    const action = ctx.history.find(b => b.block_id === source.block_id && b.candidate_id === source.candidate_id);
    if (action?.kind !== "player_action" || !names.some(name => input.includes(name))) return;
    const spoken = [...action.text.matchAll(/[「“『‘"]([^」”』’"\n]+)[」”』’"]/gu)];
    if (spoken.length !== 1 || spoken[0]![1] !== source.text) return;
  } else if (!asksForExactReply(input, names) && !recallQuestion) return;
  if (audience === "pianpian") {
    if (!ctx.state.identity_known || !["face_to_face", "behind_wall"].includes(ctx.state.visibility)) return;
  } else {
    // Non-principal roles have no dedicated visibility field. Require an
    // explicit address and current contact in addition to the old witness.
    if (audience !== "guard" && !PublicNpcRoleSchema.safeParse(audience).success) return;
    if (!names.some(name => input.includes(name)) || !ctx.history.some(b => b.candidate_id === ctx.history.at(-1)?.candidate_id &&
      b.kind === "dialogue" && b.speaker?.identity_confirmed && (b.speaker.speaker_id ?? b.speaker.display_name) === audience)) return;
  }
  return { audience, text: source.text, candidate: source.candidate_id, playerWords };
}

// Plan the branch once. A retry changes the wire budget, never the chosen
// sources, embedding calls or story facts.
export async function prepareDynamicWriter(ctx: StoryContext, options: Options) {
  const { material, limit, reminders, signal, encoder } = options;
  const older = archivedMatters(ctx);
  const { host } = ctx.state;
  if (older.length && host) ctx = { ...ctx, state: { ...ctx.state, host: { ...host, notes: [...older, ...host.notes] } } };
  const [book, people] = material.standing!;
  const { manual, checks, guidance, pastMeetings } = await trackEvents(ctx, book!.text, people!.text, options.selection?.packs);
  const scope = perspective(ctx, options.selection?.danceText ?? book!.text);
  for (const [key, label] of conversationScopes(ctx)) {
    if (!scope.labels.has(key)) scope.labels.set(key, label);
  }
  const positions = turnPositions(ctx.history_moments);
  const byTurn = new Map(ctx.history_moments?.map(m => [positions.get(m.candidate_id)!, m]));
  const input = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
  const relevant = Object.keys(ctx.state.knowledge).filter(k => input.includes(k));
  const memory = reviewMemory(ctx, relevant, false);
  const target = planRecentHistory(ctx, recentCharacterLimit, recentTurnLimit, protectedTurns, scope.labels);
  const reserveIds = new Set(target.candidateIds);
  const includeRecent = asksForPlayerWords(input);
  const candidates = reminders && !ctx.decision && !ctx.fate && (includeRecent || reserveIds.size < positions.size)
    ? automaticEvidence(ctx) : undefined;
  const recentBlockIds = new Set(ctx.history.filter(b => reserveIds.has(b.candidate_id)).map(b => b.block_id));
  const forbidden = candidates?.sources.filter(s => scope.excluded.has(s.block_id)) ?? [];
  const plan = candidates ? await recallEvidence(ctx, { ...candidates, recentBlockIds: includeRecent ? undefined : recentBlockIds,
    sources: candidates.sources.filter(s => !scope.excluded.has(s.block_id) &&
      !forbidden.some(f => (s.matterId && s.matterId === f.matterId) || (s.exchange && s.exchange === f.exchange))),
    encoder, signal }) : undefined;
  const common: Selected = {
    others: memory.others, history: [],
    checks: checks.map(({ candidate_id: _source, ...entry }) => entry),
    guidance: [...guidance, ...scope.instructions],
    continuity: [continuityGuide, witnessBrief(ctx), validityBrief(ctx, !material.omitItemReferences), prosePatterns(ctx)].filter(Boolean),
  };
  const audience = candidates?.audience;
  const listener = audience === "pianpian" ? "翩翩" : audience === "guard" ? "守卫" : audience;
  const softQuestion = scope.asksForReply && !/原句|原话|逐字/u.test(input);
  const required = exactReply(ctx, input, plan, audience, listener, softQuestion);
  const supplied = new WeakSet<Writer>();
  const readBack = "玩家请当事人照念知宥当时说出口的原句。由听到原句的人在自己的对白里逐字引用玩家原输入的引文，保留标点，省去当时的动作。不要照搬听者当时的回答。";
  if (required?.playerWords) common.guidance = [...common.guidance, readBack];
  const now = getStoryMoment(ctx.state);
  const proof = (groups: ReturnType<typeof evidenceFor>) => groups.map(({ match, blocks }) => {
    const turn = blocks[0]?.轮次;
    const origin = turn !== undefined && blocks.every(b => b.轮次 === turn) ? byTurn.get(turn) : undefined;
    const previous = turn === undefined ? undefined : byTurn.get(turn - 1);
    const stationary = origin?.visibility === "face_to_face" && previous?.visibility === origin.visibility &&
      !origin.earlier_visibility?.length && origin.location_label && origin.location_label === previous.location_label;
    const quote = required && origin?.candidate_id === required.candidate
      ? required.playerWords ? "由听者逐字引用知宥的 player_action，保留原有标点。"
        : "由本人逐字复述 dialogue 原句，保留原有标点。"
      : undefined;
    return {
      match, 当时在场: ["知宥", listener],
      谈话发生时间: origin ? describeTraditionalMoment(origin.clock) + "（距今跨" +
        compareStoryDates(now.date, origin.clock.date) + "日）" : "分见各段时间",
      谈话发生地点: stationary ? origin.location_label : "未确认，勿借台词提及地名推定",
      ...(quote && { 引用说明: quote }),
      blocks: blocks.map(block => {
        const moment = block.轮次 && byTurn.get(block.轮次);
        return moment ? { ...block, 距今跨日: compareStoryDates(now.date, moment.clock.date) } : block;
      }),
    };
  });
  let matches: string[] = [];
  let semantic = false;
  function assemble(corrections: readonly string[]) {
    const lore = [...(material.turnExcerpts ?? [])];
    let packs = manual;
    let base = common;
    let omitContinuityHints = false;
    let omitEpisodeRecaps = false;
    let omitJournal = false;
    let matterBudget = 4000;
    let omittedMatter = false;
    const warnings: string[] = [];
    const build = (selected: Selected, recordBudget = 0, progress?: string[]) =>
      buildWriterPrompt(ctx, { ...material, packs, selected, corrections, turnExcerpts: lore,
        matterBudget, omitContinuityHints, omitEpisodeRecaps, omitJournal, recordBudget, progress, semantic,
        onMatterOmitted: () => { omittedMatter = true; } });
    let fixed = build(base);
    const room = () => limit - size(fixed) + 2; // Replace [] with the selected complete turns.
    const short = () => room() < target.requiredCharacters;
    while (short() && lore.length) {
      lore.pop();
      fixed = build(base);
    }
    if (short() && (omittedMatter || host?.notes.some(n => n.startsWith("【待办·")))) {
      for (const spare of [1200, 0]) {
        matterBudget = spare;
        fixed = build(base);
        if (!short()) break;
      }
    }
    if (short()) {
      omitContinuityHints = true;
      fixed = build(base);
    }
    if (short() && common.checks.length) {
      // Old journals can contain hundreds of independently named reminders.
      // Keep every structured item and calendar check, then the earliest
      // remaining obligations. Approval still checks the entire ledger.
      const structured = new Set([...host?.dispatches ?? [], ...host?.appointments ?? []].map(r => r.id));
      let spare = 4000;
      const stale = (row: Selected["checks"][number]) =>
        Number(row.kind === "appointment" && !!row.matter_id && !!pastMeetings?.has(row.matter_id));
      const checks = [...common.checks].sort((a, b) => stale(a) - stale(b)).filter(row => {
        if (!row.matter_id || structured.has(row.matter_id)) return true;
        spare -= JSON.stringify(row).length + 1;
        return spare >= 0;
      });
      if (checks.length < common.checks.length) {
        base = { ...common, checks };
        warnings.push("旧档事项核对过多，已缩减提示，仍逐项校验所有约见和传话。");
        fixed = build(base);
      }
    }
    // At the hard ceiling, shed optional material before treating the
    // manuscript, scene or player input as too large to send.
    if (size(fixed) > limit && packs.recalled) {
      packs = reviewManual(ctx, book!.text, people!.text, false);
      warnings.push("本轮空间不足，已省略临时回挂的往期台本。");
      fixed = build(base);
    }
    if (size(fixed) > limit && host?.episode_recaps?.length) {
      omitEpisodeRecaps = true;
      warnings.push("本轮空间不足，已省略分日情节纪要，存档卡片不变。");
      fixed = build(base);
    }
    if (size(fixed) > limit && host?.notes.length) {
      omitJournal = true;
      warnings.push("本轮空间不足，已省略文字私记，保留结构化活跃事项。");
      fixed = build(base);
    }
    const history = target.characters <= room() ? target :
      planRecentHistory(ctx, room(), recentTurnLimit, 0, scope.labels);
    if (size(fixed) <= limit) {
      // If a giant exchange had to stay out, give back any capacity that
      // is no longer needed for the protected suffix.
      if (!omitJournal && matterBudget < 4000) {
        const previous = matterBudget;
        matterBudget = 4000;
        const restored = build(base);
        if (size(restored) - 2 + history.characters <= limit) fixed = restored;
        else matterBudget = previous;
      }
      if (omitContinuityHints) {
        omitContinuityHints = false;
        const restored = build(base);
        if (size(restored) - 2 + history.characters <= limit) fixed = restored;
        else omitContinuityHints = true;
      }
      if (lore.length < (material.turnExcerpts?.length ?? 0)) {
        // A giant last turn may not fit even on its own. Reuse only genuinely spare space.
        for (const entry of material.turnExcerpts!.slice(lore.length)) {
          lore.push(entry);
          const enriched = build(base);
          if (size(enriched) - 2 + history.characters > limit) { lore.pop(); break; }
          fixed = enriched;
        }
        if (lore.length < material.turnExcerpts!.length) warnings.push("已缩减可选的世界书或原作摘录。");
      }
      if (omittedMatter) warnings.push("旧待办回捞上限 " + matterBudget + " 字符，较早的长条目保留在存档中。");
      if (omitContinuityHints) warnings.push("可用空间不足，已省略可选的接续提示。");
      if (history.characters < target.requiredCharacters) {
        warnings.push("最近四轮超过可用空间，带入最近 " + history.turnIds.length + " 个完整回合。");
      }
    }

    const selected = { ...base, history: history.history };
    const evidence = evidenceFor(plan, positions, history);
    if (evidence.length) {
      const hint = "旧事原文按当时共同见闻限人使用，只引有据的原句。旧约如有变更，以最新明确约定为准。";
      const budget = Math.min(5000, room() - history.characters - JSON.stringify(hint).length - 1);
      const groups: typeof evidence = [];
      for (const group of evidence) {
        const proposed = proof([...groups, group]);
        if (JSON.stringify({ 旧事原文: proposed }).length - 1 <= budget) groups.push(group);
        if (groups.length === 3) break;
      }
      if (groups.length) {
        selected.evidence = proof(groups);
        selected.guidance = [...common.guidance, hint];
      }
    }
    let writer = build(selected);
    let progress: string[] | undefined;
    if (!selected.evidence && matches.length && !omitContinuityHints && size(writer) < limit) {
      const lines = progressExcerpts(ctx, matches, new Set(history.candidateIds), writer.user);
      while (lines.length && (!semantic || lines.length === matches.length)) {
        const enriched = build(selected, 0, lines);
        if (size(enriched) <= limit) { writer = enriched; progress = lines; break; }
        lines.shift();
      }
    }
    // Only timestamp records already present. A timestamp cannot evict a
    // conversation, its last correction, a recap or a selected quotation.
    const labelBudget = Math.min(2400, limit - size(writer));
    if (labelBudget > 0 && ctx.history_moments?.length && (ctx.record_times !== false || ctx.witness_sources !== false)) {
      const labeled = build(selected, labelBudget, progress);
      if (size(labeled) <= limit) writer = labeled;
    }
    if (required && (selected.evidence || history.candidateIds.includes(required.candidate))) supplied.add(writer);
    return { writer, warnings, history, lore, packs, evidence: !!selected.evidence };
  }

  let initial = assemble([]);
  if (reminders && !initial.evidence && ctx.earlier_witnesses?.length && !ctx.decision && !ctx.fate) {
    const literal = matchingFacts(ctx, ctx.state, ctx.previously_disclosed);
    const cue = encoder && recallCue(ctx.command);
    matches = cue?.joint && cue.keys.size === 1 ? [] : literal;
    if (encoder && cue && !matches.length && size(initial.writer) < limit) {
      const related = await semanticMatches(ctx, encoder, new Set(initial.history.candidateIds), initial.writer.user, signal);
      matches = related ?? literal;
      semantic = !!related?.length;
    }
    if (matches.length) initial = assemble([]);
  }
  function review(proposal: NarrativeProposal, writer: Writer = initial.writer) {
    scope.review(proposal);
    if (!required || !supplied.has(writer) || proposal.decision || proposal.ruling?.request_fate) return;
    if (softQuestion && !required.playerWords) {
      // An open recollection may be a paraphrase. If the answer instead
      // reproduces most of a distinctive line from the start or end, keep
      // the complete utterance, including its original punctuation.
      const words = (line: string) => line.replace(/[\p{P}\s]/gu, "");
      const source = words(required.text);
      const spoken = proposal.blocks.filter(b => b.kind === "dialogue" && b.speaker === required.audience);
      const size = Math.max(12, Math.ceil(source.length * 0.6));
      if (source.length >= size && !spoken.some(b => b.text.includes(required.text)) &&
          spoken.some(b => {
            const current = words(b.text);
            return current.includes(source.slice(0, size)) || current.includes(source.slice(-size));
          }))
        throw new ProposalRejection("context boundary: incomplete direct quotation",
          "你已引用了旧答话的一大段。请对照旧事原文的 dialogue.text，从首字至句末完整放在该角色的一段对白中。保留开场白、句尾和原有标点，不要拆开引用。");
      return;
    }
    if (!proposal.blocks.some(b => b.kind === "dialogue" && b.speaker === required.audience && b.text.includes(required.text))) {
      throw new ProposalRejection("context boundary: requested reply not quoted by its speaker", required.playerWords ? readBack :
        "玩家明确要听当事人的原句。核对旧事原文里 dialogue 的说话人及 text，把这句从开头到末尾连标点完整放进此人自己的对白。player_action 是知宥的话，不能代替答句。没有原文时不要猜。");
    }
  }
  return {
    initial, assemble, manual, excluded: scope.excluded,
    review,
  };
}
