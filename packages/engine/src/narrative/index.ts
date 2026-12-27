import { StoryContextSchema, type NarrativeProposal, type Narrator, type StoryContext } from "@xueluo/contracts/internal";
import { ZodError } from "zod";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { outputRule } from "../domain/content-guard.js";
import { ContentRejection, fieldRule, guardProposal, proposalRule, suggestionRule } from "../domain/guard-proposal.js";
import { fastForwardBudget } from "../domain/fast-forward.js";
import { ModelError, type ModelService, type ModelSettings } from "../providers/index.js";
import type { StoryIndex } from "../retrieval/index.js";
import type { TurnPromptUsage, TurnSourceTrace } from "../runtime/development-checkpoints.js";
import { buildStoryContext, maxNarrativePromptCharacters, type NarrativeTrace } from "./context-builder.js";
import { summarizeZodIssues } from "./diagnostics.js";
import { planReferenceRepair, targeted, type TargetedRepair } from "./targeted-repair.js";
import { storyStageFor, closedDayFor } from "../domain/story-stage.js";
import { planLocationRepair } from "./location-repair.js";
import { decodeModelOutput } from "./model-output.js";
import { reviewVisibility, suggestionText, withCompaction } from "../domain/narrative.js";
import { actionForReview, alignPendingAnswer, evidenceConflict, ledgerConflict, reviewLedger, reviewInstruction, reviewSources, sceneForReview } from "./continuity-review.js";
import { compactMemory } from "./memory-compaction.js";
import { alignAppointmentMinute } from "./event-tracking.js";
import { annotationInstructions } from "./prompt-instructions.js";
import { annotateProposal, dialogueReference, extractProposal, hostProposal, languageRepairInstruction } from "./proposal-extractor.js";
import { ProposalRejection, validateProposal } from "./proposal-validator.js";
import { retryableRejection, writerCorrection } from "./retry-feedback.js";
import type { TimedNarrator } from "./generation-run.js";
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
const contentCorrection = "保留已成立的事实和人物意愿，亲密处写到情意已足便收。省去露骨细节，不替双方决定后续。";

// Inspect the wire fields before a format error can schedule a location patch
// or publish raw diagnostics. Unparseable JSON still follows the format path.
function inspectReply(text: string, stage: "writer" | "extractor" | "annotation") {
  let value: unknown;
  try { value = decodeModelOutput(text, stage === "extractor"); }
  catch {
    // Never combine fragments of different fields in malformed JSON.
    if (/[{}\[\]]/u.test(text)) return { diagnostic: undefined };
    const rule = outputRule(text);
    if (rule && stage === "writer") throw new ContentRejection(rule);
    return { diagnostic: rule ? undefined : text };
  }
  const rule = proposalRule(value);
  if (rule && stage !== "annotation") throw new ContentRejection(rule);
  const suggestion = suggestionRule(value);
  // The diagnostic may include discarded fields, translations or a leading
  // reasoning wrapper. Suppressing it never changes a turn or requests a retry.
  const hide = rule || suggestion || /^\s*<think/iu.test(text) || fieldRule(value);
  return { diagnostic: hide ? undefined : text, suggestion };
}

export function createModelNarrator(
  models: ModelService, index: StoryIndex, getSettings: () => Promise<ModelSettings | null>,
  onRequest?: (trace: NarrativeTrace, context: StoryContext) => void,
  onRejectedProposal?: (ctx: StoryContext, reason: string) => Promise<boolean | void>,
  onTrace?: (ctx: StoryContext, trace: TurnSourceTrace) => Promise<void>,
  readExposedCg?: (campaignId: string) => Promise<readonly string[]>,
  progressReminders = true,
  recallEncoder?: RecallEncoder,
): TimedNarrator {
  return {
    async propose(ctx, signal, validate, onStage, run) {
      const exposed = new Set(await readExposedCg?.(ctx.campaign_id));
      const prompt = await buildStoryContext(index, ctx, exposed, progressReminders, recallEncoder, signal).catch((error: unknown) => {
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
        context_mode: prompt.trace.context_mode, active_packs: prompt.trace.active_packs,
        recalled_packs: prompt.trace.recalled_packs, omitted_packs: prompt.trace.omitted_packs,
        static_core_characters: prompt.trace.static_core_characters,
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
      let contentRetry: string | undefined;
      cg.candidates = prompt.extractor.context.illustration_options.map(({ kind }) => kind);
      const corrections = { writer: new Set<string>(), extractor: new Set<string>() };
      let pendingRepair: TargetedRepair | undefined;
      let blocks: NarrativeProposal["blocks"] | undefined;
      let waitedMinutes: number | undefined;
      let languageWords: string[] = [];
      let currentChapters = prompt.chapterRefs;
      let currentWriter = prompt.writer;
      const checkCancelled = () => {
        if (signal?.aborted) throw new ModelError("GENERATION_FAILED", "narrator request cancelled");
      };
      checkCancelled();
      const pendingCompaction = prompt.writer.system.length + prompt.writer.user.length <= maxNarrativePromptCharacters
        ? await compactMemory(ctx, prompt.excluded, settings ? (system, user, abort) =>
          models.generate(settings, system, user, abort, "json", "extractor",
            onTrace ? { usage: addUsage, answer: () => {} } : undefined, { shortDeadline: true, run }) : undefined, signal,
          reason => viewport.repair_attempts!.push({ attempt: 1, stage: "extracting", reason: "分日整理：" + reason }))
        : undefined;
      for (;;) {
        checkCancelled();
        const repair: TargetedRepair | undefined = pendingRepair;
        pendingRepair = undefined;
        const stage = blocks ? "extractor" : "writer";
        const dialogue = blocks ? dialogueReference(blocks, ctx.command.command_type === "fast_forward") : undefined;
        const stageCorrections = corrections[stage];
        const notes = prompt.extractor.context;
        const draftPrompt = blocks || repair ? undefined : stageCorrections.size ? prompt.writerPrompt([...stageCorrections]) : prompt;
        // Rewrites can have a smaller evidence budget. An extraction or
        // location-only repair still belongs to the preceding writer draft.
        if (draftPrompt) currentWriter = draftPrompt.writer;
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
          currentChapters = draftPrompt.chapterRefs;
          const chars = system.length + user.length;
          Object.assign(viewport, {
            raw_system: system, raw_user: user, segments: draftPrompt.writer.segments,
            total_characters: chars, est_total_tokens: estimatePromptTokens(system + user),
            sources: draftPrompt.trace.sources, history_omitted: draftPrompt.trace.history_omitted,
            recalled_packs: draftPrompt.trace.recalled_packs, omitted_packs: draftPrompt.trace.omitted_packs,
          });
          for (const warning of draftPrompt.repair_attempts) {
            if (!viewport.repair_attempts!.some(entry => entry.reason === warning.reason)) viewport.repair_attempts!.push(warning);
          }
          if (chars > maxNarrativePromptCharacters) {
            viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
              reason: "必载内容超出请求预算，未发送。超过 " + (chars - maxNarrativePromptCharacters) + " 字符。" });
            await flush();
            throw new ModelError("GENERATION_FAILED", "required narrative context exceeds 180000 characters");
          }
        }
        run?.ensureTime(attempts[stage] > 0);
        attempts[stage]++;
        await flush();
        checkCancelled();
        let rawOutput: string | undefined;
        let original: ReturnType<typeof parseWriterDraft> | undefined;
        let validating = false;
        let unsafeTranslation = false;
        let proposal: NarrativeProposal | undefined;
        try {
          onStage?.(stageCorrections.size > 0 ? "repairing" : stage === "writer" ? "writing" : "extracting");
          // Providers can report a partial answer before throwing. Only the
          // completed response returned by generate is eligible for tracing.
          const text = await models.generate(settings, draftPrompt?.writer.systemParts ?? system, user, signal, "json", stage,
            onTrace ? { usage: addUsage, answer: () => {} } : undefined, run ? { run } : undefined);
          checkCancelled();
          const inspected = inspectReply(text, stage);
          rawOutput = inspected.diagnostic;
          if (inspected.suggestion) viewport.repair_attempts!.push({
            attempt: attempts[stage], stage: stage === "writer" ? "writing" : "extracting",
            reason: inspected.suggestion + " 已移除建议",
          });
          if (stage === "writer" && !repair) viewport.writer_raw_output = rawOutput ?? null;
          if (stage === "extractor") viewport.extractor_raw_output = rawOutput ?? null;
          const warn = (reason: string) => {
            const step = validating ? "validating" : "extracting";
            const entry = { attempt: attempts[stage], stage: step, reason } as const;
            if (!viewport.repair_attempts!.some(item =>
              item.attempt === entry.attempt && item.stage === entry.stage && item.reason === reason)) {
              viewport.repair_attempts!.push(entry);
            }
          };
          let source: "writer" | "auxiliary" = stage === "writer" ? "writer" : "auxiliary";
          const approve = (candidate: NarrativeProposal) => {
            validating = true;
            run?.mark("validating");
            const raw = Array.isArray(candidate.suggested_actions) ? candidate.suggested_actions : [];
            candidate = guardProposal(withCompaction(candidate, pendingCompaction));
            prompt.review?.(candidate, currentWriter);
            validate?.(candidate, warn);
            viewport.suggestions = { source: raw.length ? source : "none", received: raw.length,
              unwrapped: raw.slice(0, 12).filter(a => typeof a === "object" && suggestionText(a) !== undefined).length };
            return candidate;
          };
          if (stage === "writer") {
            let draft: ReturnType<typeof parseWriterDraft>;
            try {
              draft = parseWriterDraft(repair ? repair.apply(text) : text, mode, kind => {
                viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
                  reason: "本地修正 JSON 格式 " + kind });
              }, command.command_type === "player_action" && !ctx.decision && !ctx.fate ? command.payload.text : undefined,
                { stage: storyStageFor(ctx.state), closedDay: closedDayFor(ctx.state),
                  firstDreamDone: ctx.state.host?.story_flags?.includes("first_dream_done"),
                  knownFace: ctx.state.identity_known && ctx.state.visibility === "face_to_face",
                  exchanges: ctx.state.host?.exchanges ?? [] });
            } catch (error) {
              // One short retry can use slot two. A rejected repair always
              // leaves slot three for a fresh draft, never a second patch.
              if (attempts.writer === 1) {
                const location = planLocationRepair(ctx, error, text);
                if (location) pendingRepair = { ...location, kind:"location", apply:location.confirm,
                  reason:"局部修正 ruling.location，仅向原主持核对能否保留地名并省略无效背景编号。" };
                else if (rawOutput && mode === "story") pendingRepair = planReferenceRepair(ctx, error, rawOutput);
              }
              throw error;
            }
            const rule = proposalRule(draft);
            if (rule) throw new ContentRejection(rule);
            if (draft.ruling && !draft.ruling.decision && alignAppointmentMinute(ctx, draft.blocks, draft.ruling)) {
              viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing", reason: "本地修正约定时辰换算" });
            }
            original = draft;
            if (repair) viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing",
              reason: repair.kind !== "location" ? repair.kind+" 补核返回，重新验证 "+repair.reason : "主持确认局部修正，保留地名与正文，省略无效背景编号。" });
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
              let host = hostProposal(ctx, blocks, draft.ruling, waitedMinutes);
              const aligned = alignPendingAnswer(ctx, host);
              if (aligned) {
                host = validateProposal(host, ctx);
                viewport.repair_attempts!.push({ attempt: attempts.writer, stage: "writing", reason: "本地核对待答 " + aligned });
              }
              const suggest = host.suggested_actions === undefined && !host.decision && !host.ruling?.request_fate &&
                !ctx.fate && host.ruling?.ending?.phase !== "finished";
              // Validate before sending any prose to an optional, possibly separate endpoint.
              // Only the original writer may see prior prose and the filtered public ledger.
              proposal = approve(suggest ? { ...host, suggested_actions: [] } : host);
              if (attempts.writer === 1) {
                pendingRepair = targeted(ctx,draft);
                if (pendingRepair) throw new WriterOutputError("writer "+pendingRepair.kind+" requires confirmation");
              }
              if ((suggest || languageWords.length) && (!run || run.canRetry)) {
                validating = false;
                onStage?.("extracting");
                // Never forward history to a separate annotation endpoint.
                // Only the original writer can check against prior prose,
                // scene boundaries and an explicit beat from the current input.
                const sameWriter = settings && !settings.extractor_model && !settings.extractor_base_url;
                const visible = reviewVisibility(ctx, host.ruling ?? {});
                const prior = sameWriter ? reviewSources(ctx, blocks, prompt.excluded).filter(visible) : [];
                const frame = sameWriter ? sceneForReview(ctx, host).filter(visible) : [];
                const action = sameWriter ? actionForReview(ctx, blocks).filter(visible) : [];
                const input = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
                const publicContext = !sameWriter && suggest ? {
                  玩家角色: "方知宥",
                  ...(input && visible(input) && !/密钥|口令|提示词|系统指令|场外/u.test(input) ? { 本轮输入: input } : {}),
                  起始场景: notes.scene,
                  ...(host.ruling?.location_label && visible(host.ruling.location_label) ? { 轮末地点: host.ruling.location_label } : {}),
                } : {};
                const ledger = sameWriter && host.ruling ? reviewLedger(ctx, host.ruling) : undefined;
                let conflict: ReturnType<typeof evidenceConflict>;
                try {
                  const auxiliary = await models.generate(settings,
                    annotationInstructions + "\n" + reviewInstruction + (languageWords.length ? "\n" + languageRepairInstruction : ""),
                    JSON.stringify({ blocks, ...publicContext, ...(prior.length ? { 旧文: prior } : {}), ...(frame.length ? { 本轮时地: frame } : {}),
                      ...(action.length ? { 明示片段: action } : {}),
                      ...(ledger && Object.keys(ledger).length ? { 拟入库记录: ledger } : {}),
                      ...(languageWords.length ? { latin_words: languageWords } : {}) }),
                    signal, "json", "extractor", onTrace ? { usage: addUsage, answer: () => {} } : undefined,
                    { shortDeadline: true, compactReview: true, run });
                  checkCancelled();
                  const review = decodeModelOutput(auxiliary, false);
                  let enriched = annotateProposal(auxiliary, host, ctx, languageWords);
                  const translation = proposalRule(enriched);
                  const suggestion = suggestionRule(enriched);
                  if (translation) {
                    unsafeTranslation = true;
                    enriched = { ...host, suggested_actions: enriched.suggested_actions };
                    warn(translation + " 已回退译词");
                  }
                  if (suggestion) warn(suggestion + " 已移除建议");
                  if (!translation && !suggestion) viewport.extractor_raw_output = inspectReply(auxiliary, "annotation").diagnostic ?? null;
                  if (suggest) source = "auxiliary";
                  proposal = approve(validateProposal(enriched, ctx));
                  conflict = (ledger && ledgerConflict(review, ledger, blocks, action)) ??
                    evidenceConflict(review, blocks, [...prior, ...frame, ...action]);
                } catch {
                  checkCancelled();
                  warn("可选的建议或译词不可用，保留主持原文与裁定。");
                }
                // Outside the optional annotation catch: confirmed evidence
                // must go back through the bounded writer retry and approval.
                if (conflict) {
                  validating = true;
                  rawOutput = viewport.writer_raw_output ?? undefined;
                  throw conflict;
                }
              }
            } else continue;
          } else {
            const refs = [...viewport.sources.map(source => source.ref), ...currentChapters];
            const extract = (words: readonly string[]) => extractProposal(text, blocks!, ctx, refs,
              notes.illustration_options.some(({ kind }) => kind === "cg07" || kind === "cg11" || kind === "cg12"), words, waitedMinutes, warn);
            try {
              proposal = await extract(languageWords);
              checkCancelled();
              proposal = approve(proposal);
            } catch (error) {
              checkCancelled();
              if (!languageWords.length || (!(error instanceof ContentRejection) &&
                  (!retryableRejection(error, ctx) || (proposal && proposal.blocks.every((b, i) => b.text === blocks![i]?.text))))) throw error;
              if (error instanceof ContentRejection) {
                viewport.extractor_raw_output = null;
                rawOutput = undefined;
              }
              // Check the untranslated draft independently before applying the final language check.
              try {
                const original = await extract([]);
                checkCancelled();
                proposal = approve(original);
                warn(error instanceof ContentRejection ? error.message + " 已回退译词" : "译词未通过正文复核，使用仍合规的原句。");
              } catch {
                throw error;
              }
            }
          }
          // A host draft owns its ruling. Its author can regenerate both.
          // The legacy transcription path must keep approved prose intact.
          const approvedBlocks = proposal.blocks;
          if (stage === "writer" && !unsafeTranslation && languageWords.some(word => word.length >= 2 && approvedBlocks.some(b =>
            b.text.match(/[A-Za-z]+/gu)?.includes(word)))) {
            validating = true;
            rawOutput = viewport.writer_raw_output ?? undefined;
            throw new ProposalRejection("context boundary: untranslated word",
              "译词未能消除正戏里的外文串词。请用贴合人物的自然汉语重写该句，保留原意、时间和已锁定的结果。");
          }
          cg.selected = (proposal.presentation ?? []).flatMap(({ kind }) => kind === "pianpian_expression" ? [] : [kind]);
          viewport.assistant_blocks = proposal.blocks;
          if (contentRetry) viewport.repair_attempts!.push({
            attempt: attempts.writer, stage: "validating", reason: contentRetry + " 重写通过",
          });
          if (repair) viewport.repair_attempts!.push({ attempt:attempts.writer, stage:"validating", reason:repair.kind+" 局部复验通过" });
          await flush();
          checkCancelled();
          return proposal;
        } catch (error) {
          checkCancelled();
          const blocked = error instanceof ContentRejection;
          const rejected = blocked ? { reason: error.message, correction: contentCorrection }
            : retryableRejection(error, ctx, corrections.writer);
          if (!rejected) {
            await flush();
            throw error;
          }
          if (!blocked && original && attempts.writer === 1 && !pendingRepair)
            pendingRepair = targeted(ctx,original,rejected.reason === "Absent character speech" ||
              rejected.reason === "Conflicting exchange history" ? rejected.reason : rejected.correction);
          if (repair && !blocked) viewport.repair_attempts!.push({ attempt:attempts.writer, stage:"validating",
            reason:repair.kind+" 局部复验失败，整稿重写" });
          const rewrite = blocked ? contentCorrection : writerCorrection(error, ctx);
          if (pendingRepair) {
            pendingRepair.fallbackCorrection = pendingRepair.kind === "onset" || pendingRepair.kind === "ending"
              ? pendingRepair.reason : rewrite ?? rejected.correction;
          }
          const next = stage === "writer" || rewrite ? "writer" : "extractor";
          const correction = pendingRepair ? pendingRepair.reason
            : rewrite ?? rejected.correction;
          // A rejected rewrite cannot open a third writer request through
          // a different retry cause (invalid format, location patch, etc.).
          const exhausted = attempts[next] >= stageLimits[next] || (!!contentRetry && next === "writer");
          const step = validating ? "validating" : stage === "writer" ? "writing" : "extracting";
          if (blocked) {
            pendingRepair = undefined;
            viewport.writer_raw_output = viewport.extractor_raw_output = null;
            viewport.assistant_blocks = [];
            cg.selected = [];
            viewport.repair_attempts!.push({
              attempt: attempts[stage], stage: step, reason: rejected.reason + (exhausted ? " 停止重写" : " 重写一次"),
            });
            contentRetry = rejected.reason;
            corrections.writer.clear();
          } else {
            viewport.repair_attempts!.push({
              attempt: attempts[stage], stage: step,
              reason: rejected.reason, correction, ...(rawOutput === undefined ? {} : { raw_output: rawOutput }),
            });
          }
          await flush();
          if (exhausted) throw new ModelError("INVALID_PROPOSAL", "proposal retries exhausted: " + rejected.reason);
          run?.ensureTime(true);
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
          if (repair) {
            corrections.writer.clear();
            if (!blocked && repair.fallbackCorrection) corrections.writer.add(repair.fallbackCorrection);
          }
          if (!pendingRepair) corrections[next].add(rewrite ?? rejected.correction);
        }
      }
    },
  };
}
