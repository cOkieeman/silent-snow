import { StoryContextSchema, type StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { compareStoryMoments } from "../domain/story-clock.js";
import { currentScene, describeStoryMoment, getStoryMoment, isTempleRearHall } from "../domain/calendar.js";
import { fastForwardBudget, maxPlayerActionMinutes } from "../domain/fast-forward.js";
import { illustrations } from "../domain/scene-illustrations.js";
import { charactersPath, manualPath, supplementRulesPath, type StoryIndex } from "../retrieval/index.js";
import { illustrationsForRequest } from "../retrieval/scene-chapters.js";
import type { TurnRepairAttempt } from "../runtime/development-checkpoints.js";
import { extractionInstructions } from "./prompt-instructions.js";
import { scopedSupplement } from "./supplement-scope.js";
import { buildWriterPrompt, storyHistoryCharacters } from "./writer.js";
import { historyMarkers } from "./continuity.js";
import { matchingFacts, progressExcerpts } from "./progress.js";
import { adoptedMoments, orderedMemory } from "./memory-order.js";
import { recallCue, semanticMatches } from "./semantic-recall.js";

export interface NarrativeTrace {
  generation_attempt_id: string;
  state_version: number;
  session_revision: number;
  sources: { ref: string; characters: number; truncated: boolean }[];
  history_omitted: number;
}

const maxNarrativePromptCharacters = 180_000;

const maxSupplementCharacters = 16_000;

type Excerpt = { ref: string; text: string; truncated: boolean };

export async function buildStoryContext(index: StoryIndex, input: StoryContext,
  exposed: ReadonlySet<string> = new Set(), progressReminders = true, encoder?: RecallEncoder, signal?: AbortSignal) {
  const ctx = StoryContextSchema.parse(input);
  ctx.state.scene = currentScene(ctx.state);
  // The v22.8 W03 checkpoint used the front-hall anchor for the former temple wall.
  if (ctx.state.location === "pox_temple" && isTempleRearHall(ctx.state.location, ctx.state.scene.location_label)) {
    ctx.state.location = "observation_ward";
  }
  const standing: Excerpt[] = [];
  let chapterRefs: string[] = [];
  const excerpts: Excerpt[] = [];
  const turnExcerpts: Excerpt[] = [];
  const loadedRefs = new Set<string>();
  function addChapter(target: Excerpt[]) {
    return async (path: typeof manualPath | typeof charactersPath, titleOrAnchor: string, max = Infinity) => {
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
  }
  const playerText = "text" in ctx.command.payload ? ctx.command.payload.text
    : ctx.command.command_type === "fast_forward" ? ctx.command.payload.until ?? "" : "";
  if (ooc) {
    // Read only player-facing references needed to answer this question.
    if (/判定|掷骰|骰点|难度|加值/u.test(playerText)) await chapter(manualPath, "2.2 一颗骰子，两种结果", 950);
    if (/选本事|专长|车卡/u.test(playerText)) await chapter(manualPath, "0.3 车卡", 1200);
    if (/开团前|来京|来北京|北上|来路|同行|这四年|早年经历/u.test(playerText)) {
      // The opening of 4.1 is the player character's established identity and travel background.
      await chapter(manualPath, "4.1 方知宥", 250);
    }
  } else {
    const [manual, characters] = await Promise.all([index.fullBookWithRefs(manualPath), index.fullBookWithRefs(charactersPath)]);
    standing.push({ ref: manualPath, text: manual.text, truncated: false },
      { ref: charactersPath, text: characters.text, truncated: false });
    chapterRefs = manual.chapterRefs.concat(characters.chapterRefs);
  }
  const supplement = ooc ? null : scopedSupplement(await index.supplementRules(), ctx.state);
  const cgOptions = illustrationsForRequest(ctx, exposed).map(kind => ({
    kind, observed: illustrations[kind].observed, view: illustrations[kind].view,
  }));
  const worldbookSources: { first: number; last: number }[] = [];
  if (!ooc) {
    const lastDialogue = ctx.history.filter(block => block.kind === "dialogue").at(-1)?.text ?? "";
    let remainingWorldbook = 2400;
    for (const entry of await index.worldbook()) {
      if (!entry.enabled || !entry.keywords.some(word => word && (playerText.includes(word) || lastDialogue.includes(word)))) continue;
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
  // Keep canonical facts in the engine. Older lines can be read back from SQLite on subsequent turns.
  let remaining = ooc ? 4500 : storyHistoryCharacters;
  const marks = historyMarkers(ctx);
  const candidateIds: string[] = [];
  const history: { kind: string; text: string; speaker?: string; end?: string }[] = [];
  for (let i = ctx.history.length - 1; i >= 0 && remaining > 0; i--) {
    const item = ctx.history[i]!;
    if (item.kind === "ooc_answer" || item.kind === "ooc_question") continue;
    if (item.text.length > remaining) break;
    const end = marks.get(item.candidate_id);
    marks.delete(item.candidate_id);
    candidateIds.unshift(item.candidate_id);
    history.unshift({ kind: item.kind, text: item.text, speaker: item.speaker?.display_name, end });
    remaining -= item.text.length;
  }
  const literal = progressReminders ? matchingFacts(ctx, ctx.state, ctx.previously_disclosed) : [];
  // "一起…那个东西" can match an unrelated noun or just one of several
  // equally plausible events. An explicit name still takes the old fast path.
  const cue = encoder && progressReminders && !ctx.decision && !ctx.fate ? recallCue(ctx.command) : undefined;
  let matches = cue?.joint && cue.keys.size === 1 ? [] : literal;
  let related: string[] = [];
  const writerPrompt = (corrections: readonly string[] = []) => {
    const lore = [...turnExcerpts];
    const oocSources = [...excerpts];
    let omitContinuityHints = false;
    let omitItemReferences = ctx.stable_item_refs !== false;
    // Budget only whole, still-open matters before selecting the oldest
    // history to retain. The latest exchange and source text take priority.
    let matterBudget = !ooc && ctx.state.host?.notes.some(note => note.startsWith("【待办·")) ? 1200 : 0;
    const build = (first: number, progress?: string[], recordBudget = 0) => buildWriterPrompt(ctx, {
      history: history.slice(first), standing, omitContinuityHints, omitItemReferences, recordBudget, matterBudget,
      excerpts: oocSources, turnExcerpts: lore, illustrations: cgOptions, supplement, corrections, progress,
      semantic: related.length > 0 });
    const size = (writer: ReturnType<typeof buildWriterPrompt>) => writer.system.length + writer.user.length;
    let first = 0;
    if (matterBudget && size(build(Math.max(0, history.length - 1))) > maxNarrativePromptCharacters) matterBudget = 0;
    let writer = build(first);
    // Prefer the last exchange and the selected source over optional reminders.
    if (!ooc && size(writer) > maxNarrativePromptCharacters &&
        size(build(Math.max(0, history.length - 1))) > maxNarrativePromptCharacters) {
      omitContinuityHints = true;
      writer = build(first);
    }
    if (size(writer) > maxNarrativePromptCharacters) {
      // Find the largest recent suffix that fits before reducing optional sources.
      let lo = 1;
      let hi = history.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (size(build(mid)) > maxNarrativePromptCharacters) lo = mid + 1;
        else hi = mid;
      }
      first = Math.min(lo, history.length);
      writer = build(first);
      while (size(writer) > maxNarrativePromptCharacters && (lore.length || (ooc && oocSources.length))) {
        if (lore.length) lore.pop();
        else oocSources.pop();
        writer = build(first);
      }
    }
    if (!ooc && !omitContinuityHints && omitItemReferences && ctx.state.inventory.length) {
      omitItemReferences = false;
      const referenced = build(first);
      if (size(referenced) <= maxNarrativePromptCharacters) writer = referenced;
      else omitItemReferences = true;
    }
    let selectedProgress: string[] | undefined;
    // Preserve every block and source that fits without recall, even on a
    // repair attempt. Never split a fact or discard a later correction.
    if (matches.length && !omitContinuityHints && size(writer) < maxNarrativePromptCharacters) {
      const lines = progressExcerpts(ctx, matches, new Set(candidateIds.slice(first)), writer.user);
      while (lines.length) {
        const enriched = build(first, lines);
        if (size(enriched) <= maxNarrativePromptCharacters) {
          writer = enriched;
          selectedProgress = lines;
          break;
        }
        lines.shift();
      }
    }
    if (!matterBudget && !ooc && !omitContinuityHints && size(writer) < maxNarrativePromptCharacters &&
        ctx.state.host?.notes.some(note => note.startsWith("【待办·"))) {
      matterBudget = maxNarrativePromptCharacters - size(writer);
      const pending = build(first, selectedProgress);
      if (size(pending) <= maxNarrativePromptCharacters) writer = pending;
      else matterBudget = 0;
    }
    let labelBudget = 0;
    if (!ooc && !omitContinuityHints && size(writer) < maxNarrativePromptCharacters && ctx.history_moments?.length &&
        (ctx.record_times !== false || ctx.witness_sources !== false)) {
      labelBudget = maxNarrativePromptCharacters - size(writer);
      const labeled = build(first, selectedProgress, labelBudget);
      if (size(labeled) <= maxNarrativePromptCharacters) writer = labeled;
      else labelBudget = 0;
    }
    // Semantic suggestions come last. Keep the original history, item refs,
    // witness labels and pending matters. Both alternatives must fit together.
    if (related.length && !omitContinuityHints && size(writer) < maxNarrativePromptCharacters) {
      const lines = progressExcerpts(ctx, related, new Set(candidateIds.slice(first)), writer.user);
      if (lines.length === related.length) {
        const enriched = build(first, lines, labelBudget);
        if (size(enriched) <= maxNarrativePromptCharacters) writer = enriched;
      }
    }
    const sources: Excerpt[] = [...standing, ...oocSources, ...lore,
      ...(supplement === null ? [] : [{ ref: supplementRulesPath, text: supplement.text, truncated: false }])];
    const repair_attempts: TurnRepairAttempt[] = [];
    if (size(writer) > maxNarrativePromptCharacters) repair_attempts.push({
      attempt: 0, stage: "writing", reason: "必载内容已超过 180,000 字符，已保留全文及玩家输入。",
    });
    if (supplement !== null && supplement.text.length > maxSupplementCharacters) repair_attempts.push({
      attempt: 0, stage: "writing", reason: "编剧补充规则超过 16,000 字符，已保留全文。",
    });
    const trace: NarrativeTrace = {
      generation_attempt_id: ctx.generation_attempt_id, state_version: ctx.state_version,
      session_revision: ctx.session_revision,
      sources: [...sources.map(s => ({ ref: s.ref, characters: s.text.length, truncated: s.truncated })),
        ...cgOptions.map(({ kind }) => ({ ref: manualPath + "#" + kind, characters: 0, truncated: false }))],
      history_omitted: ctx.history.length - history.length + first,
    };
    return { writer, trace, repair_attempts };
  };
  let initial = writerPrompt();
  if (encoder && cue && !matches.length &&
      initial.writer.user.length + initial.writer.system.length < maxNarrativePromptCharacters) {
    const first = initial.trace.history_omitted - ctx.history.length + history.length;
    const result = await semanticMatches(ctx, encoder, new Set(candidateIds.slice(first)), initial.writer.user, signal);
    if (result === null) matches = literal;
    else related = result;
    if (related.length || matches.length) initial = writerPrompt();
  }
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
  return { writer, writerPrompt, trace, chapterRefs, repair_attempts: initial.repair_attempts,
    extractor: { system: extractionInstructions, context: extractContext } };
}
