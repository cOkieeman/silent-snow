import { StoryContextSchema, type NarrativeProposal, type Narrator, type StoryContext } from "@xueluo/contracts/internal";
import { ZodError } from "zod";
import { fastForwardBudget } from "../domain/fast-forward.js";
import { canRecordNpcKnowledge, trackedKnowledgeNpcs, UnavailableNpcKnowledge } from "../domain/narrative.js";
import { ModelError, type ModelService, type ModelSettings } from "../providers/index.js";
import type { StoryIndex } from "../retrieval/index.js";
import type { TurnPromptUsage, TurnSourceTrace } from "../runtime/development-checkpoints.js";
import { buildStoryContext, type NarrativeTrace } from "./context-builder.js";
import { summarizeZodIssues } from "./diagnostics.js";
import { buildEventChoices } from "./event-choices.js";
import { missingGateRiskDecision, missingTeachingDecision, missingWallDiscovery } from "./extraction-check.js";
import { dialogueReference, extractProposal, languageRepairInstruction } from "./proposal-extractor.js";
import { ProposalRejection, validateProposal, WriterReviewRejection } from "./proposal-validator.js";
import { retryableRejection, writerCorrection } from "./retry-feedback.js";
import {
  estimatePromptTokens, parseWriterDraft, trimWriterSignoff, writerLatinWords, WriterOutputError,
} from "./writer.js";

export { buildStoryContext, type NarrativeTrace } from "./context-builder.js";
export { validateProposal } from "./proposal-validator.js";

const sourceErrorCodes = new Set(["STORY_SECTION_NOT_FOUND", "STORY_SOURCE_UNAVAILABLE", "INVALID_STORY_SOURCE",
  "INVALID_STORY_ENTRY", "INVALID_STORY_QUERY", "STORY_BYTES_UNAVAILABLE"]);

export type FixedScript = (ctx: StoryContext) => NarrativeProposal | Promise<NarrativeProposal>;

export function createFixedNarrator(script: FixedScript): Narrator {
  return {
    async propose(ctx, signal, validate, onStage) {
      if (signal?.aborted) throw new ModelError("GENERATION_FAILED", "narrator request cancelled");
      const proposal = validateProposal(await script(StoryContextSchema.parse(ctx)), ctx);
      validate?.(proposal);
      return proposal;
    },
  };
}

const stageLimits = { writer: 3, extractor: 3 };

export function createModelNarrator(
  models: ModelService, index: StoryIndex, getSettings: () => Promise<ModelSettings | null>,
  onRequest?: (trace: NarrativeTrace, context: StoryContext) => void,
  onRejectedProposal?: (ctx: StoryContext, reason: string) => Promise<boolean | void>,
  onTrace?: (ctx: StoryContext, trace: TurnSourceTrace) => Promise<void>,
  readExposedCg?: (campaignId: string) => Promise<readonly string[]>,
): Narrator {
  return {
    async propose(ctx, signal, validate, onStage) {
      const exposed = new Set(await readExposedCg?.(ctx.campaign_id));
      const prompt = await buildStoryContext(index, ctx, exposed).catch((error: unknown) => {
        if (error instanceof ZodError) throw new ModelError("GENERATION_FAILED", "story context schema: " + summarizeZodIssues(error.issues));
        if (error instanceof Error && sourceErrorCodes.has(error.message)) {
          throw new ModelError("GENERATION_FAILED", "story context source: " + error.message);
        }
        throw error;
      });
      if (!signal?.aborted) onRequest?.(prompt.trace, ctx);
      const settings = await getSettings();
      const redact = onTrace ? await models.diagnosticRedactor(settings) : undefined;
      const cg: NonNullable<TurnSourceTrace["cg"]> = { candidates: [], selected: [], approved: null, blocked: [] };
      const viewport: TurnSourceTrace = {
        turn_id: ctx.turn_id, branch_id: ctx.branch_id, status: "generating",
        ...(ctx.command.command_type !== "ooc_question" ? { context_mode: "full_document" } : {}),
        model_label: settings?.model, sources: prompt.trace.sources, history_omitted: prompt.trace.history_omitted,
        usage: null, writer_raw_output: null, extractor_raw_output: null, assistant_blocks: [],
        repair_attempts: [...prompt.repair_attempts], error_message: null, cg,
      };
      const flush = async () => {
        if (!redact || !onTrace || signal?.aborted) return;
        await onTrace(ctx, JSON.parse(JSON.stringify(viewport, (_key, value: unknown) =>
          typeof value === "string" ? redact(value) : value)) as TurnSourceTrace);
      };
      function addUsage(usage: TurnPromptUsage | null) {
        if (!usage) return;
        viewport.usage ??= {};
        for (const field of ["input_tokens", "cached_input_tokens", "output_tokens"] as const) {
          if (usage[field] !== undefined) viewport.usage[field] = (viewport.usage[field] ?? 0) + usage[field];
        }
      }
      const command = ctx.command;
      const mode = command.command_type === "ooc_question" ? "ooc" : command.command_type === "fast_forward" ? "wait" : "story";
      const waitLimit = command.command_type === "fast_forward" ? fastForwardBudget(ctx.state, command.payload.minutes) : 0;
      const attempts = { writer: 0, extractor: 0 };
      const corrections = { writer: new Set<string>(), extractor: new Set<string>() };
      let blocks: NarrativeProposal["blocks"] | undefined;
      let waitedMinutes: number | undefined;
      let languageWords: string[] = [];
      const checkCancelled = () => {
        if (signal?.aborted) throw new ModelError("GENERATION_FAILED", "narrator request cancelled");
      };
      for (;;) {
        checkCancelled();
        const stage = blocks ? "extractor" : "writer";
        const dialogue = blocks ? dialogueReference(blocks, ctx.command.command_type === "fast_forward") : undefined;
        const stageCorrections = corrections[stage];
        const notes = prompt.extractor.context;
        if (stage === "extractor") cg.candidates = notes.illustration_options.map(({ kind }) => kind);
        const choices = blocks ? buildEventChoices(notes.turn_preset, notes.calendar.scene_locations) : [];
        const draftPrompt = blocks ? undefined : stageCorrections.size ? prompt.writerPrompt([...stageCorrections]) : prompt;
        const system = draftPrompt?.writer.system ?? (languageWords.length
          ? prompt.extractor.system + "\n" + languageRepairInstruction : prompt.extractor.system);
        const user = draftPrompt?.writer.user ?? JSON.stringify({ ...notes, source_refs: viewport.sources.map(source => source.ref), blocks,
          ...(ctx.command.command_type === "fast_forward" ? {
            fast_forward_question_option: dialogue ? { block: blocks?.length, question: dialogue } : null,
            ...(waitedMinutes === undefined ? {} : { waited_minutes: waitedMinutes }),
          } : {}),
          event_choices: choices.map(({ choice, meaning }) => ({ choice, meaning })),
          npc_knowledge_options: trackedKnowledgeNpcs.filter(npc => canRecordNpcKnowledge(ctx.state, npc) ||
            npc === "pianpian" && blocks?.some(block => block.speaker === "pianpian")),
          ...(languageWords.length ? { latin_words: languageWords } : {}),
          ...(stageCorrections.size ? { 上一份回复未通过校验: [...stageCorrections] } : {}) });
        if (draftPrompt) {
          const chars = system.length + user.length;
          Object.assign(viewport, {
            raw_system: system, raw_user: user, segments: draftPrompt.writer.segments,
            total_characters: chars, est_total_tokens: estimatePromptTokens(system + user),
            sources: draftPrompt.trace.sources, history_omitted: draftPrompt.trace.history_omitted,
          });
          for (const warning of draftPrompt.repair_attempts) {
            if (!viewport.repair_attempts!.some(entry => entry.reason === warning.reason)) viewport.repair_attempts!.push(warning);
          }
        }
        attempts[stage]++;
        await flush();
        checkCancelled();
        let rawOutput: string | undefined;
        let validating = false;
        let proposal: NarrativeProposal | undefined;
        try {
          onStage?.(stageCorrections.size > 0 ? "repairing" : stage === "writer" ? "writing" : "extracting");
          const captureAnswer = (text: string) => {
            rawOutput = text;
            if (stage === "writer") viewport.writer_raw_output = text;
            else viewport.extractor_raw_output = text;
          };
          const text = await models.generate(settings, system, user, signal, "json", stage,
            onTrace ? { usage: addUsage, answer: captureAnswer } : undefined);
          if (rawOutput === undefined) captureAnswer(text);
          checkCancelled();
          const warn = (reason: string) => {
            const step = validating ? "validating" : "extracting";
            const entry = { attempt: attempts[stage], stage: step, reason } as const;
            if (!viewport.repair_attempts!.some(item =>
              item.attempt === entry.attempt && item.stage === entry.stage && item.reason === reason)) {
              viewport.repair_attempts!.push(entry);
            }
          };
          const approve = (candidate: NarrativeProposal) => {
            validating = true;
            validate?.(candidate, warn);
            if (mode !== "ooc") {
              const missing = missingTeachingDecision(candidate, ctx, notes.turn_preset) ?? missingGateRiskDecision(candidate, notes.turn_preset) ??
                missingWallDiscovery(candidate, ctx);
              if (missing) throw new ProposalRejection(missing.reason, missing.correction);
            }
          };
          const approveExtracted = (candidate: NarrativeProposal) => {
            for (;;) {
              try {
                approve(candidate);
                return candidate;
              } catch (error) {
                if (ctx.command.command_type !== "player_action" || !(error instanceof UnavailableNpcKnowledge) ||
                    candidate.events[error.eventIndex]?.type !== "npc_learned") throw error;
                candidate = { ...candidate, events: candidate.events.filter((_, index) => index !== error.eventIndex) };
                warn("省略在场或地点条件未成立的知悉事件，保留正文。");
              }
            }
          };
          if (stage === "writer") {
            const draft = parseWriterDraft(text, mode);
            waitedMinutes = draft.waited_minutes;
            if (waitedMinutes !== undefined && waitedMinutes > waitLimit) {
              throw new WriterOutputError("writer wait exceeds authorized interval");
            }
            blocks = draft.blocks;
            if (!ctx.fact_edit) trimWriterSignoff(blocks);
            if (draft.latin_words?.length) {
              languageWords = writerLatinWords(blocks, ctx.fact_edit?.replacement);
              viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
                reason: languageWords.length ? "正戏发现英文串词，交本轮提取器改写。" : "保留玩家指定改写原句中的英文。",
                ...(languageWords.length ? { correction: "按原意把英文词改成自然清初汉语。" } : {}),
              });
            }
            viewport.assistant_blocks = blocks;
            await flush();
            if (mode !== "ooc") continue;
            proposal = validateProposal({ blocks, events: [], response_point: { type: "free_action" }, sources: [] }, ctx);
            checkCancelled();
            approve(proposal);
          } else {
            const refs = [...viewport.sources.map(source => source.ref), ...prompt.chapterRefs];
            const extract = (words: readonly string[]) => extractProposal(text, blocks!, ctx, refs,
              choices, notes.illustration_options.some(({ kind }) => kind === "cg07"), words, waitedMinutes, warn);
            try {
              proposal = await extract(languageWords);
              cg.selected = (proposal.presentation ?? []).flatMap(({ kind }) => kind === "pianpian_expression" ? [] : [kind]);
              checkCancelled();
              proposal = approveExtracted(proposal);
            } catch (error) {
              checkCancelled();
              if (!languageWords.length || error instanceof WriterReviewRejection ||
                  !retryableRejection(error, ctx) || (proposal && proposal.blocks.every((b, i) => b.text === blocks![i]?.text))) throw error;
              // A doubtful translation cannot force a retry. The untranslated draft still needs full approval.
              try {
                const original = await extract([]);
                checkCancelled();
                proposal = approveExtracted(original);
                warn("译词未通过正文复核，使用仍合规的原句。");
              } catch {
                throw error;
              }
            }
            viewport.assistant_blocks = proposal.blocks;
          }
          await flush();
          return proposal;
        } catch (error) {
          checkCancelled();
          const rejected = retryableRejection(error, ctx);
          if (!rejected) {
            await flush();
            throw error;
          }
          const rewrite = writerCorrection(error, proposal, ctx);
          const next = stage === "writer" || rewrite ? "writer" : "extractor";
          const correction = rewrite ?? rejected.correction;
          viewport.repair_attempts!.push({
            attempt: attempts[stage], stage: validating ? "validating" : stage === "writer" ? "writing" : "extracting",
            reason: rejected.reason, correction, ...(rawOutput === undefined ? {} : { raw_output: rawOutput }),
          });
          await flush();
          if (attempts[next] >= stageLimits[next]) {
            throw new ModelError("INVALID_PROPOSAL", "proposal retries exhausted: " + rejected.reason);
          }
          let current: boolean | void = true;
          try { current = await onRejectedProposal?.(ctx, rejected.reason); }
          catch { /* Failure to record diagnostics cannot consume a repair attempt. */ }
          checkCancelled();
          if (current === false) throw new ModelError("INVALID_PROPOSAL", rejected.reason);
          if (next === "writer") {
            blocks = undefined;
            waitedMinutes = undefined;
            languageWords = [];
            // Both stages are capped; a replacement draft gets its own extraction budget.
            attempts.extractor = 0;
            corrections.extractor.clear();
          }
          corrections[next].add(rewrite ?? rejected.correction);
        }
      }
    },
  };
}
