import { StoryContextSchema, type StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { compareStoryMoments } from "../domain/story-clock.js";
import { currentScene, describeStoryMoment, getStoryMoment, isTempleRearHall } from "../domain/calendar.js";
import { fastForwardBudget, maxPlayerActionMinutes } from "../domain/fast-forward.js";
import { illustrations } from "../domain/scene-illustrations.js";
import { charactersPath, manualPath, ruleSources, supplementRulesPath, type StoryIndex } from "../retrieval/index.js";
import { illustrationsForRequest } from "../retrieval/scene-chapters.js";
import type { TurnRepairAttempt } from "../runtime/development-checkpoints.js";
import { extractionInstructions } from "./prompt-instructions.js";
import { scopedSupplement } from "./supplement-scope.js";
import { buildWriterPrompt, storyHistoryCharacters } from "./writer.js";
import { historyMarkers } from "./continuity.js";
import { matchingFacts, progressExcerpts } from "./progress.js";
import { adoptedMoments, orderedMemory } from "./memory-order.js";
import { recallCue, semanticMatches } from "./semantic-recall.js";
import { prepareDynamicWriter } from "./dynamic-context.js";
import { loadManifestPacks, type ManifestSelection } from "./manifest-packs.js";
import { stickyText } from "./manual-review.js";
import { isStoryBlock, recentCharacterLimit, reviewPrefix } from "./recent-history.js";

export interface NarrativeTrace {
  generation_attempt_id: string;
  state_version: number;
  session_revision: number;
  sources: { ref: string; characters: number; truncated: boolean }[];
  history_omitted: number;
  omitted_sections?: string[];
  context_mode?: "full_document" | "segmented";
  active_packs?: string[];
  recalled_packs?: string[];
  omitted_packs?: string[];
  static_core_characters?: number;
}

export const maxNarrativePromptCharacters = 180_000;

const maxSupplementCharacters = 16_000;

type Excerpt = { ref: string; text: string; truncated: boolean };

export async function buildStoryContext(index: StoryIndex, input: StoryContext,
  exposed: ReadonlySet<string> = new Set(), progressReminders = true, encoder?: RecallEncoder, signal?: AbortSignal) {
  return compose(index, input, exposed, progressReminders, true, encoder, signal);
}

// Independent control for regression and historical cost comparisons.
export async function buildFullStoryContext(index: StoryIndex, input: StoryContext,
  exposed: ReadonlySet<string> = new Set(), progressReminders = true, encoder?: RecallEncoder, signal?: AbortSignal) {
  return compose(index, input, exposed, progressReminders, false, encoder, signal);
}

async function compose(index: StoryIndex, input: StoryContext, exposed: ReadonlySet<string>,
  progressReminders: boolean, dynamic: boolean, encoder?: RecallEncoder, signal?: AbortSignal) {
  const ctx = StoryContextSchema.parse(input);
  if (dynamic) ctx.history = reviewPrefix(ctx);
  ctx.state.scene = currentScene(ctx.state);
  // The v22.8 W03 checkpoint used the front-hall anchor for the former temple wall.
  if (ctx.state.location === "pox_temple" && isTempleRearHall(ctx.state.location, ctx.state.scene.location_label)) {
    ctx.state.location = "observation_ward";
  }
  const standing: Excerpt[] = [];
  let chapterRefs: string[] = [];
  let manualHeadings: number[] = [];
  const excerpts: Excerpt[] = [];
  const turnExcerpts: Excerpt[] = [];
  const loadedRefs = new Set<string>();
  function addChapter(target: Excerpt[]) {
    return async (path: string, titleOrAnchor: string, max = Infinity) => {
      const source = await index.section(path, titleOrAnchor);
      const ref = path + "#" + source.title;
      if (loadedRefs.has(ref)) return;
      loadedRefs.add(ref);
      target.push({ ref, text: source.text.slice(0, max), truncated: source.text.length > max });
    };
  }
  const chapter = addChapter(excerpts);
  const ooc = ctx.command.command_type === "ooc_question";
  if (ctx.earlier_witnesses?.length) {
    const now = getStoryMoment(ctx.state);
    ctx.earlier_witnesses = ctx.earlier_witnesses.filter(row => compareStoryMoments(row.clock, now) <= 0);
  }
  if (!ooc && ctx.history_moments?.length) {
    ctx.history_moments = adoptedMoments(ctx);
    ctx.state = orderedMemory(ctx.state, ctx.history_moments.flatMap(m => m.records ?? []));
    // Some checkpoint adapters predate numbered turns and supply only
    // narration plus a witnessed ledger, with no exchange to quote. Promote
    // out-of-window ledger rows to the same legacy witness format.
    if (!ctx.earlier_witnesses && ctx.history_moments.every(m => m.turn_index === undefined) &&
        ctx.history.every(b => b.kind !== "dialogue" && b.kind !== "player_action")) {
      const recent = new Set(shortHistory(ctx, recentCharacterLimit).map(b => b.candidate_id));
      ctx.earlier_witnesses = ctx.history_moments.flatMap(m => recent.has(m.candidate_id) ? [] :
        m.progress?.flatMap(p => p.witnessed.map(fact => ({ fact, clock: m.clock }))) ?? []).slice(-1000);
    }
  }
  const playerText = "text" in ctx.command.payload ? ctx.command.payload.text
    : ctx.command.command_type === "fast_forward" ? ctx.command.payload.until ?? "" : "";
  const manifest = await index.loadManifest();
  let selection: ManifestSelection | undefined;
  if (ooc) {
    const oocChapter = (source: { path: string; title: string }, max: number) =>
      chapter(manifest ? source.path : manualPath, source.title, max);
    // Read only player-facing references needed to answer this question.
    if (/判定|掷骰|骰点|难度|加值/u.test(playerText)) await oocChapter(ruleSources.ordinaryRoll, 950);
    if (/选本事|专长|车卡/u.test(playerText)) await oocChapter(ruleSources.characterSetup, 1200);
    if (/开团前|来京|来北京|北上|来路|同行|这四年|早年经历/u.test(playerText)) {
      // The opening of 4.1 is the player character's established identity and travel background.
      await oocChapter(ruleSources.playerOrigin, 250);
    }
  } else if (manifest) {
    selection = await loadManifestPacks(index, manifest, ctx.state);
    standing.push({ ref: manualPath, text: selection.packs.kept, truncated: false },
      { ref: charactersPath, text: selection.characters, truncated: false });
    chapterRefs = selection.chapterRefs;
  } else {
    const [manual, characters] = await Promise.all([index.fullBookWithRefs(manualPath), index.fullBookWithRefs(charactersPath)]);
    standing.push({ ref: manualPath, text: manual.text, truncated: false },
      { ref: charactersPath, text: characters.text, truncated: false });
    chapterRefs = manual.chapterRefs.concat(characters.chapterRefs);
    manualHeadings = manual.chapterLines;
  }
  const raw = ooc ? null : await index.supplementRules();
  const supplement = manifest && raw ? { text: raw, label: supplementRulesPath + "（全本）" } : scopedSupplement(raw, ctx.state);
  const cgOptions = illustrationsForRequest(ctx, exposed).map(kind => ({
    kind, observed: illustrations[kind].observed, view: illustrations[kind].view,
  }));
  const worldbookSources: { first: number; last: number }[] = [];
  if (!ooc) {
    const cues = stickyText(ctx);
    let remainingWorldbook = 2400;
    for (const entry of await index.worldbook()) {
      if (!entry.enabled || !entry.keywords.some(word => word && cues.includes(word))) continue;
      const ref = "世界书 · " + entry.title;
      if (loadedRefs.has(ref)) continue;
      const text = entry.content.slice(0, remainingWorldbook);
      turnExcerpts.push({ ref, text, truncated: text.length < entry.content.length });
      loadedRefs.add(ref);
      const source = /^02#(\d+)(?:-(\d+))?$/u.exec(entry.source_ref ?? "");
      if (source) worldbookSources.push({ first: Number(source[1]), last: Number(source[2] ?? source[1]) });
      remainingWorldbook -= text.length;
      if (turnExcerpts.length === 3 || remainingWorldbook === 0) break;
    }
  }
  if (/原作|原著|考据|条目/u.test(playerText)) {
    const number = /(?:条目[号 #【\[]*|原作[ #【\[]*)(\d{1,6})(?!\d)/.exec(playerText);
    let id = number ? Number(number[1]) : undefined;
    if (!id) {
      const phrase = /[「“《"‘]([^」”》"’]{2,64})[」”》"’]/.exec(playerText)?.[1]
        ?? /团扇|香囊|泠音阁|苏怜烟|雁儿姐|老林头|林翩翩|方知宥|扬州/.exec(playerText)?.[0];
      if (phrase) id = (await index.searchOriginal(phrase, 1))[0]?.id;
    }
    if (id && id <= 117621) for (const entry of await index.originalEntry(id)) {
      const text = entry.text.slice(0, 650);
      if (worldbookSources.some(({ first, last }) => entry.id >= first && entry.id <= last) ||
          turnExcerpts.some(excerpt => excerpt.text.trim() === text.trim())) continue;
      turnExcerpts.push({ ref: "02#" + entry.id, text, truncated: entry.text.length > 650 });
    }
  }
  const eligible = ctx.history.filter(isStoryBlock);
  const loadedOpening = ctx.history.some(b => b.kind === "narration") ? await index.gateNarration() : undefined;
  const material = { loadedOpening, standing, excerpts, turnExcerpts, illustrations: cgOptions, supplement, history: [] };
  const selected = dynamic && !ooc ? await prepareDynamicWriter(ctx, {
    limit: maxNarrativePromptCharacters, material, selection, reminders: progressReminders, encoder, signal,
  }) : undefined;
  const control = !dynamic ? await fullDocumentControl(ctx, progressReminders, encoder, signal) : undefined;
  const writerPrompt = (corrections: readonly string[] = []) => {
    if (control) return control(corrections);
    const result = corrections.length ? selected?.assemble(corrections) : selected?.initial;
    const recent = ooc ? shortHistory(ctx, 4500) : [];
    const writer = result?.writer ?? buildWriterPrompt(ctx, { ...material, history: recent, corrections });
    const repair_attempts: TurnRepairAttempt[] = [];
    const warn = (reason: string) => repair_attempts.push({ attempt: 0, stage: "writing", reason });
    if (supplement && supplement.text.length > maxSupplementCharacters) warn("编剧补充规则超过 16,000 字符，已保留全文。");
    for (const reason of result?.warnings ?? []) warn(reason);
    if (writer.system.length + writer.user.length > maxNarrativePromptCharacters) {
      warn("必载内容已超过 180,000 字符，已保留全文及玩家输入。");
    }
    const packs = result?.packs;
    const refs = chapterRefs.filter((_, i) => {
      const line = manualHeadings[i];
      return !line || !packs?.removedRanges.some(([from, to]) => from <= line && line <= to);
    });
    const trace: NarrativeTrace = {
      generation_attempt_id: ctx.generation_attempt_id, state_version: ctx.state_version,
      session_revision: ctx.session_revision,
      history_omitted: eligible.length - (result?.history.history.length ?? recent.length),
      ...(packs && {
        context_mode: packs.verified ? "segmented" : "full_document",
        active_packs: packs.activePacks, omitted_packs: packs.omittedPacks, recalled_packs: packs.recalledPacks,
        static_core_characters: selection?.packs.minimum ?? writer.systemParts!.stable.length,
        ...(packs.verified && { omitted_sections: packs.omittedPacks }),
      }),
      sources: [...standing, ...excerpts, ...result?.lore ?? turnExcerpts,
        ...(supplement ? [{ ref: supplementRulesPath, text: supplement.text }] : [])]
        .map(s => ({ ref: s.ref, characters: s.ref === manualPath && packs
            ? packs.core.length + packs.active.length + packs.recalled.length : s.text.length,
          truncated: "truncated" in s && !!s.truncated })).concat(cgOptions.map(({ kind }) =>
            ({ ref: manualPath + "#" + kind, characters: 0, truncated: false }))),
    };
    return { writer, trace, repair_attempts, chapterRefs: refs };
  };
  const initial = writerPrompt();
  const { writer, trace } = initial;
  const state = ctx.state;
  const clock = getStoryMoment(state);
  // Only legacy drafts consisting of blocks alone need a second-stage transcript.
  // Send no private memory, future calendar or conditional candidate menu.
  const extractContext = {
    location: state.location, visibility: state.visibility, identity_known: state.identity_known,
    illustration_options: cgOptions, source_refs: trace.sources.map(source => source.ref),
    scene: !state.calendar && state.elapsed_minutes > 0 ? { ...state.scene, ...describeStoryMoment(clock) } : state.scene,
    response_point: state.response_point, calendar: { clock },
    ...(ctx.command.command_type === "fast_forward" ? { fast_forward_limit_minutes: fastForwardBudget(state, ctx.command.payload.minutes) } : {}),
    ...(ctx.command.command_type === "player_action" ? { action_time_limit_minutes: maxPlayerActionMinutes } : {}),
    decision: ctx.decision,
    command: { type: ctx.command.command_type, payload: ctx.command.payload },
  };
  return { writer, writerPrompt, trace, manifestPacks: selection?.packs, chapterRefs: initial.chapterRefs, repair_attempts: initial.repair_attempts, review: selected?.review,
    excluded: selected?.excluded ?? new Set<string>(), extractor: { system: extractionInstructions, context: extractContext } };

  // The full manuscript comparison is offline only. Its unconstrained turn
  // count intentionally measures the old "fill all remaining space" policy.
  async function fullDocumentControl(context: StoryContext, reminders: boolean, local?: RecallEncoder, abort?: AbortSignal) {
    const history = shortHistory(context, ooc ? 4500 : storyHistoryCharacters);
    const matches = reminders ? matchingFacts(context, context.state, context.previously_disclosed) : [];
    let related: string[] = [];
    function fullWriter(corrections: readonly string[] = []) {
      const lore = [...turnExcerpts];
      const build = (first: number, progress?: string[], recordBudget = 0) => buildWriterPrompt(context, {
        ...material, history: history.slice(first), turnExcerpts: lore, matterBudget: 1200, recordBudget, corrections,
        progress, semantic: !!related.length,
      });
      const size = (w: ReturnType<typeof buildWriterPrompt>) => w.system.length + w.user.length;
      let first = 0;
      let hi = history.length;
      while (first < hi) {
        const mid = Math.floor((first + hi) / 2);
        if (size(build(mid)) > maxNarrativePromptCharacters) first = mid + 1;
        else hi = mid;
      }
      let full = build(first);
      while (size(full) > maxNarrativePromptCharacters && lore.length) {
        lore.pop();
        full = build(first);
      }
      const progress = progressExcerpts(context, related.length ? related : matches,
        new Set(history.slice(first).map(b => b.candidate_id)), full.user);
      if (progress.length) {
        const enriched = build(first, progress);
        if (size(enriched) <= maxNarrativePromptCharacters) full = enriched;
        else progress.length = 0;
      }
      if (size(full) < maxNarrativePromptCharacters) {
        const labeled = build(first, progress, maxNarrativePromptCharacters - size(full));
        if (size(labeled) <= maxNarrativePromptCharacters) full = labeled;
      }
      const trace: NarrativeTrace = {
        generation_attempt_id: context.generation_attempt_id, state_version: context.state_version,
        session_revision: context.session_revision, history_omitted: eligible.length - history.length + first,
        sources: [...standing, ...excerpts, ...lore,
          ...(supplement ? [{ ref: supplementRulesPath, text: supplement.text, truncated: false }] : [])]
          .map(s => ({ ref: s.ref, characters: s.text.length, truncated: s.truncated })),
      };
      return { writer: full, trace, repair_attempts: [] as TurnRepairAttempt[], chapterRefs };
    }
    if (local && reminders && !matches.length && recallCue(context.command)) {
      const initial = fullWriter();
      const retained = new Set(eligible.slice(initial.trace.history_omitted).map(b => b.candidate_id));
      related = await semanticMatches(context, local, retained, initial.writer.user, abort) ?? [];
    }
    return fullWriter;
  }
}

function shortHistory(ctx: StoryContext, remaining: number) {
  const marks = historyMarkers(ctx);
  const history = [];
  for (let i = ctx.history.length - 1; i >= 0 && remaining > 0; i--) {
    const item = ctx.history[i]!;
    if (!isStoryBlock(item)) continue;
    if (item.text.length > remaining) break;
    const end = marks.get(item.candidate_id);
    marks.delete(item.candidate_id);
    history.unshift({ candidate_id: item.candidate_id, kind: item.kind, text: item.text, speaker: item.speaker?.display_name, end });
    remaining -= item.text.length;
  }
  return history;
}
