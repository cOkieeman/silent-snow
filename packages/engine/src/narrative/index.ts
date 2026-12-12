import { StoryContextSchema, type NarrativeProposal, type Narrator, type StoryContext } from "@xueluo/contracts/internal";
import { ZodError } from "zod";
import { fastForwardBudget } from "../domain/fast-forward.js";
import { ModelError, type ModelService, type ModelSettings } from "../providers/index.js";
import type { StoryIndex } from "../retrieval/index.js";
import type { TurnPromptUsage, TurnSourceTrace } from "../runtime/development-checkpoints.js";
import { buildStoryContext, type NarrativeTrace } from "./context-builder.js";
import { summarizeZodIssues } from "./diagnostics.js";
import { planLocationRepair, type LocationRepair } from "./location-repair.js";
import { annotationInstructions } from "./prompt-instructions.js";
import { annotateProposal, dialogueReference, extractProposal, hostProposal, languageRepairInstruction } from "./proposal-extractor.js";
import { validateProposal } from "./proposal-validator.js";
import { retryableRejection, writerCorrection } from "./retry-feedback.js";
import {
  estimatePromptTokens, parseWriterDraft, trimWriterSignoff, WriterOutputError,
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
  progressReminders = true,
): Narrator {
  return {
    async propose(ctx, signal, validate, onStage) {
      const exposed = new Set(await readExposedCg?.(ctx.campaign_id));
      const prompt = await buildStoryContext(index, ctx, exposed, progressReminders).catch((error: unknown) => {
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
      cg.candidates = prompt.extractor.context.illustration_options.map(({ kind }) => kind);
      const corrections = { writer: new Set<string>(), extractor: new Set<string>() };
      let pendingRepair: LocationRepair | undefined;
      let blocks: NarrativeProposal["blocks"] | undefined;
      let waitedMinutes: number | undefined;
      let languageWords: string[] = [];
      const checkCancelled = () => {
        if (signal?.aborted) throw new ModelError("GENERATION_FAILED", "narrator request cancelled");
      };
      for (;;) {
        checkCancelled();
        const repair: LocationRepair | undefined = pendingRepair;
        pendingRepair = undefined;
        const stage = blocks ? "extractor" : "writer";
        const dialogue = blocks ? dialogueReference(blocks, ctx.command.command_type === "fast_forward") : undefined;
        const stageCorrections = corrections[stage];
        const notes = prompt.extractor.context;
        const draftPrompt = blocks || repair ? undefined : stageCorrections.size ? prompt.writerPrompt([...stageCorrections]) : prompt;
        const system = repair?.system ?? draftPrompt?.writer.system ?? (languageWords.length
          ? prompt.extractor.system + "\n" + languageRepairInstruction : prompt.extractor.system);
        const user = repair?.user ?? draftPrompt?.writer.user ?? JSON.stringify({ ...notes, source_refs: viewport.sources.map(source => source.ref), blocks,
          ...(ctx.command.command_type === "fast_forward" ? {
            fast_forward_question_option: dialogue ? { block: blocks?.length, question: dialogue } : null,
            ...(waitedMinutes === undefined ? {} : { waited_minutes: waitedMinutes }),
          } : {}),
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
            if (repair) return; // The workbench's writer output is the draft, never the acknowledgement.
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
            return candidate;
          };
          if (stage === "writer") {
            let draft: ReturnType<typeof parseWriterDraft>;
            try {
              draft = parseWriterDraft(repair ? repair.confirm(text) : text, mode, kind => {
                viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
                  reason: "本地修正 JSON 格式 " + kind });
              });
            } catch (error) {
              // One short retry can use slot two. A rejected repair always
              // leaves slot three for a fresh draft, never a second patch.
              if (attempts.writer === 1) pendingRepair = planLocationRepair(ctx, error, text);
              throw error;
            }
            if (repair) viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
              reason: "主持确认局部修正，保留地名与正文，省略无效背景编号。" });
            waitedMinutes = mode === "wait" ? draft.waited_minutes ?? draft.ruling?.minutes : undefined;
            if (waitedMinutes !== undefined && waitedMinutes > waitLimit) {
              throw new WriterOutputError("writer wait exceeds authorized interval");
            }
            blocks = draft.blocks;
            trimWriterSignoff(blocks);
            if (draft.latin_words?.length) {
              languageWords = draft.latin_words;
              viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
                reason: "正戏发现英文串词，交本轮提取器改写。", correction: "按原意把英文词改成自然清初汉语。",
              });
            }
            viewport.assistant_blocks = blocks;
            await flush();
            checkCancelled();
            if (mode === "ooc") {
              proposal = approve(validateProposal({ blocks, events: [], response_point: { type: "free_action" }, sources: [] }, ctx));
            } else if (draft.ruling) {
              const host = hostProposal(ctx, blocks, draft.ruling, waitedMinutes);
              const suggest = host.suggested_actions === undefined && !host.decision && !host.ruling?.request_fate &&
                !ctx.fate && host.ruling?.ending?.phase !== "finished";
              // Validate before sending any prose to an optional, possibly separate endpoint.
              // It never receives the ruling, private notes, previous turns or source books.
              proposal = approve(suggest ? { ...host, suggested_actions: [] } : host);
              if (suggest || languageWords.length) {
                validating = false;
                onStage?.("extracting");
                try {
                  const auxiliary = await models.generate(settings,
                    annotationInstructions + (languageWords.length ? "\n" + languageRepairInstruction : ""),
                    JSON.stringify({ blocks, ...(languageWords.length ? { latin_words: languageWords } : {}) }),
                    signal, "json", "extractor", onTrace ? { usage: addUsage, answer: text => { viewport.extractor_raw_output = text; } } : undefined);
                  checkCancelled();
                  viewport.extractor_raw_output = auxiliary;
                  const enriched = annotateProposal(auxiliary, host, ctx, languageWords);
                  proposal = approve(validateProposal(enriched, ctx));
                } catch {
                  checkCancelled();
                  warn("可选的建议或译词不可用，保留主持原文与裁定。");
                }
              }
            } else continue;
          } else {
            const refs = [...viewport.sources.map(source => source.ref), ...prompt.chapterRefs];
            const extract = (words: readonly string[]) => extractProposal(text, blocks!, ctx, refs,
              notes.illustration_options.some(({ kind }) => kind === "cg07"), words, waitedMinutes, warn);
            try {
              proposal = await extract(languageWords);
              checkCancelled();
              proposal = approve(proposal);
            } catch (error) {
              checkCancelled();
              if (!languageWords.length ||
                  !retryableRejection(error, ctx) || (proposal && proposal.blocks.every((b, i) => b.text === blocks![i]?.text))) throw error;
              // A doubtful translation cannot force a retry. The untranslated draft still needs full approval.
              try {
                const original = await extract([]);
                checkCancelled();
                proposal = approve(original);
                warn("译词未通过正文复核，使用仍合规的原句。");
              } catch {
                throw error;
              }
            }
          }
          cg.selected = (proposal.presentation ?? []).flatMap(({ kind }) => kind === "pianpian_expression" ? [] : [kind]);
          viewport.assistant_blocks = proposal.blocks;
          await flush();
          checkCancelled();
          return proposal;
        } catch (error) {
          checkCancelled();
          const rejected = retryableRejection(error, ctx);
          if (!rejected) {
            await flush();
            throw error;
          }
          const rewrite = writerCorrection(error, ctx);
          const next = stage === "writer" || rewrite ? "writer" : "extractor";
          const correction = pendingRepair ? "局部修正 ruling.location，仅向原主持核对能否保留地名并省略无效背景编号。"
            : rewrite ?? rejected.correction;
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
