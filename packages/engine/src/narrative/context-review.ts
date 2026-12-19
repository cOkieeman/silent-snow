import { STORY_VERSION } from "@xueluo/contracts/public";
import { StoryContextSchema, type StoryContext } from "@xueluo/contracts/internal";
import type { StoryIndex } from "../retrieval/index.js";
import { buildFullStoryContext, maxNarrativePromptCharacters } from "./context-builder.js";
import { reviewEvents, type EventEvidence } from "./event-review.js";
import { recallEvidence, type EvidenceOptions, type EvidencePlan } from "./evidence-recall.js";
import { reviewManual } from "./manual-review.js";
import { reviewMemory } from "./memory-review.js";
import { completeTurns, planRecentHistory, reviewPrefix } from "./recent-history.js";
import { buildWriterPrompt } from "./writer.js";

export interface ReviewOptions {
  events?: readonly EventEvidence[];
  elapsedMinutes?: number;
  relatedNpcs?: readonly string[];
  recall?: Omit<EvidenceOptions, "availableCharacters" | "recentBlockIds">;
  exposed?: ReadonlySet<string>;
}

type WriterData = {
  近期经过: unknown[];
  主持记录: { 待办事项?: string[] };
  幕后人物记忆: { 其他人物所知: string[] };
};

/** Private offline comparison only. No provider, proposal, save or public projection. */
export async function reviewStoryContext(index: StoryIndex, input: StoryContext, options: ReviewOptions = {}) {
  if (input.fact_edit || !["player_action", "continue_narration", "fast_forward"].includes(input.command.command_type)) {
    return { status: "skipped" as const };
  }
  if (input.story_version !== STORY_VERSION) return { status: "source-mismatch" as const };
  const ctx = StoryContextSchema.parse(input);
  ctx.history = reviewPrefix(ctx);

  const { writer, manifestPacks } = await buildFullStoryContext(index, ctx, options.exposed);
  const manual = writer.segments.find(s => s.kind === "manual")!;
  const characters = writer.segments.find(s => s.kind === "characters")!;
  const checks = reviewEvents(ctx, options.events, options.elapsedMinutes);
  const review = manifestPacks ?? reviewManual(ctx, manual.text, characters.text);
  // Count both act headings and their separators with the real renderer.
  const { system } = buildWriterPrompt(ctx, {
    standing: [manual, characters].map(({ id, text }) => ({ ref: id, text })),
    history: [], excerpts: [], packs: review,
  });

  // Work on a private copy of the actual serialized fields. This preserves
  // the input, current question, roll, 03, inventory and other dynamic costs.
  const data: WriterData = JSON.parse(writer.user);
  const baseline = {
    characters: writer.system.length + writer.user.length,
    books: manual.text.length + characters.text.length,
    completeTurns: completeTurns(ctx, data.近期经过.length),
    pending: data.主持记录.待办事项?.length ?? 0,
  };
  const memory = reviewMemory(ctx, options.relatedNpcs);
  if (memory.pending.length) data.主持记录.待办事项 = memory.pending;
  data.幕后人物记忆.其他人物所知 = memory.others;
  data.近期经过 = [];
  const fields = checks.length ? { ...data, 本轮事件核对: checks } : data;
  const fixed = system.length + JSON.stringify(fields).length - 2;
  const room = maxNarrativePromptCharacters - fixed;
  // Reserve the complete exchanges already available to the full-book writer
  // before competing for extra space. Never reserve an empty recall quota.
  const maximum = planRecentHistory(ctx, room);
  let recent = maximum;
  let recall: EvidencePlan | undefined;
  // Inserting the optional key into a nonempty object costs a comma, the
  // quoted key and a colon. The plan itself accounts for the array brackets.
  const overhead = JSON.stringify("旧事原文").length + 2;
  const recallCost = () => recall?.groups.length ? overhead + recall.characters : 0;
  if (options.recall && maximum.fits) {
    const reserve = maximum.turnIds.length <= baseline.completeTurns
      ? maximum : planRecentHistory(ctx, room, baseline.completeTurns);
    const selected = new Set(reserve.candidateIds);
    const recentBlockIds = new Set(ctx.history.filter(b => selected.has(b.candidate_id)).map(b => b.block_id));
    recall = await recallEvidence(ctx, { ...options.recall, recentBlockIds,
      availableCharacters: room - reserve.characters - overhead });
    // Try the longest suffix first. If it cannot fit, reserve every hit
    // before deduplicating again: a shorter suffix may lose a revision.
    for (;;) {
      const ids = new Set(recent.candidateIds);
      const groups: EvidencePlan["groups"] = recall.groups.flatMap(group => {
        const blocks = group.blocks.filter(b => !ids.has(b.candidate_id));
        if (!blocks.length || blocks.every(b => b.revision === "prior")) return [];
        return [{ ...group, blocks }];
      });
      const characters = JSON.stringify(groups).length;
      if (recent === maximum && recent.characters + (groups.length ? overhead + characters : 0) > room) {
        recent = planRecentHistory(ctx, room - recallCost());
        continue;
      }
      if (characters === recall.characters) break;
      recall = { ...recall, groups, characters };
      recent = planRecentHistory(ctx, room - recallCost());
    }
  }
  const proposed = fixed + recent.characters + recallCost();
  return {
    status: recent.fits ? "ready" as const : "over-budget" as const,
    baseline, minimum: review.minimum, removed: writer.system.length - system.length,
    activePacks: review.activePacks, recalledPacks: review.recalledPacks, omittedPacks: review.omittedPacks,
    segmented: review.verified,
    checks, memory, recent, recall, proposed, spare: maxNarrativePromptCharacters - proposed,
  };
}
