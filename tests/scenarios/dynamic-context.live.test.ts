// Run this file alone. RUN_LIVE_LLM=offline builds without a credential or
// network. RUN_LIVE_LLM=1 and SNOW_DYNAMIC_REPLAY=43,48,49,50,51,52,53,60,events
// request independent model samples, including normal validation and retries.
// SNOW_DYNAMIC_REPLAY=v2 runs seven cases in order. The second gate request
// uses the fixed question in dynamic-replay, never the first completion.
// gift,boat,umbrella replace just the input with a leading question.
// semantic compares a paraphrase with and without the local BGE encoder.
// revisit asks about the fourteenth's performance after its detailed script is unloaded.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { reviewReply } from "../support/v2-route-audit.js";
import { it } from "vitest";
import { ResponsePointSchema, STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import { guardProposal } from "../../packages/engine/src/domain/guard-proposal.js";
import { approveNarrative, assertNoReservedPhrases, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { buildFullStoryContext, maxNarrativePromptCharacters } from "../../packages/engine/src/narrative/context-builder.js";
import { batchedRecallEncoder } from "../../packages/engine/src/narrative/evidence-recall.js";
import { witnessedRelays } from "../../packages/engine/src/narrative/event-tracking.js";
import { buildStoryContext, createModelNarrator, type NarrativeTrace } from "../../packages/engine/src/narrative/index.js";
import { adoptedMoments } from "../../packages/engine/src/narrative/memory-order.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";
import { completeTurns } from "../../packages/engine/src/narrative/recent-history.js";
import { createModelService, ModelError } from "../../packages/engine/src/providers/index.js";
import { charactersPath, createStoryIndex, manualPath } from "../../packages/engine/src/retrieval/index.js";
import type { PromptSegment, TurnSourceTrace } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { controls, dynamicTrial, probes, v2Replay } from "../support/dynamic-replay.js";
import { memorySecrets, storySource } from "../support/game.js";
import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";

const { SNOW_DYNAMIC_REPLAY: selection, RUN_LIVE_LLM: mode } = process.env;
const live = mode === "1";
const model = liveModel;
const restricted = /冰底也听得见春声|白鹤桥|交红伞/u;
const semanticSources = "[[2,0],[2,2]]";
const semanticLine = "裁缝铺的剪子……亏你想得出。落剪子那样脆的一声，怎么就成蚕吃叶子啦？";
const wallLine = "我的摆渡钱可贵了，一钱春水，半两月光，少一分都不成。";
const selected = [...new Set(selection?.split(",").flatMap(s => s === "v2" ? v2Replay : s === "events" ? controls : [s]))];
const index = createStoryIndex(storySource);
type Trial = Awaited<ReturnType<typeof dynamicTrial>>;
type RequestLog = {
  review?: boolean; reviewReply?: ReturnType<typeof reviewReply>; sourceCount?: number;
  stage: string; generation: number; chars: number; wireChars: number; maxTokens: number; ms?: number; http?: number;
  writer?: ReturnType<typeof inspect>; usage?: { input?: number; output?: number; cached?: number };
};

function inspect({ ctx, ids }: Trial, system: string, user: string, segments: PromptSegment[]) {
  const data = JSON.parse(user) as {
    本轮输入: string;
    尚待答复的问题?: string;
    近期经过: { 内容: string; 来源?: string; 范围?: string }[];
    旧事原文?: { match: string; blocks: { 轮次: number; kind: string; text: string; revision?: string }[] }[];
    本轮事件核对?: { kind: string; stage?: string }[];
    主持记录: { 待办事项?: string[] };
  };
  const manual = segments.filter(s => s.kind === "manual");
  const people = segments.find(s => s.kind === "characters");
  const chars = system.length + user.length;
  const expected = ctx.command.command_type === "player_action" ? ctx.command.payload.text
    : ctx.command.command_type === "fast_forward" ? ctx.command.payload.until : undefined;
  const { 本轮输入, ...prior } = data;
  if (chars > maxNarrativePromptCharacters || 本轮输入 !== expected || /白鹤桥|交红伞/u.test(JSON.stringify(prior)) ||
      !manual.length || !people?.text || !system.includes(people.text) ||
      manual.some(s => !s.text || !system.includes(s.text) || s.characters !== s.text.length) ||
      data.尚待答复的问题 !== (ctx.state.response_point.type === "npc_question_pending" ? ctx.state.response_point.question : undefined)) {
    throw new Error("Writer boundary mismatch");
  }
  const blocks = ctx.history.filter(row => !["intro_fixed", "decision_proposal", "system_notice",
    "ooc_question", "ooc_answer"].includes(row.kind));
  const start = blocks.length - data.近期经过.length;
  if (start < 0 || (start > 0 && blocks[start - 1]?.candidate_id === blocks[start]?.candidate_id) ||
      data.近期经过.some((row, i) => row.内容 !== blocks[start + i]?.text)) {
    throw new Error("Truncated or altered recent exchange");
  }
  const turns = new Set(blocks.slice(start).map(b => b.turn_id)).size;
  const moments = adoptedMoments(ctx);
  const evidence = data.旧事原文?.map(({ match, blocks }) => ({ match, sources: blocks.map(b => {
    const source = moments.find((m, i) => (m.turn_index ?? i + 1) === b.轮次);
    if (!source || !b.text?.trim() || restricted.test(b.text)) throw new Error("Invalid or private evidence");
    const n = ids.indexOf(source.candidate_id);
    const block = ctx.history.find(row => row.candidate_id === source.candidate_id &&
      row.kind === b.kind && row.text.includes(b.text));
    if (n < 0 || !block || block.turn_id === ctx.turn_id || block.kind.startsWith("ooc_")) {
      throw new Error("Evidence missing from the pre-turn transcript");
    }
    return [n, block.seq, b.revision].filter(v => v !== undefined);
  }) })) ?? [];
  const lines = data.旧事原文?.flatMap(g => g.blocks.map(b => b.text)) ?? [];
  return { chars, system: system.length, user: user.length,
    semanticLine: lines.includes(semanticLine), wallLine: lines.includes(wallLine),
    manual: manual.reduce((n, s) => n + s.characters, 0), people: people.characters, recentTurns: turns,
    playerOnly: data.近期经过.filter(row => row.范围 === "演出往事，仅玩家看到").length,
    recentBlocks: data.近期经过.length, recentActions: data.近期经过.filter(row => row.来源 === "玩家原输入").length,
    pending: data.主持记录.待办事项?.length ?? 0,
    checks: data.本轮事件核对?.map(c => [c.kind, c.stage].filter(Boolean)) ?? [], evidence };
}

// Match the job runner's validation barrier and public projection without
// persisting the replay, the writer trace, or the candidate.
function validate(ctx: StoryContext, proposal: NarrativeProposal, warn?: (reason: string) => void) {
  const planned = approveNarrative(ctx, guardProposal(proposal), warn);
  const state = reduceEvents(ctx.state, planned.events);
  const blocks = projectBlocks(planned.proposal, ctx, "trial", state, planned.events);
  const publicBlocks = blocks.filter(b => b.kind === "narration" || b.kind === "dialogue");
  const prose = publicBlocks.map(b => b.text);
  const text = prose.join("");
  // Flags for human reading, never a quality score or a reason to retry.
  return { prose, speakers: publicBlocks.map(b => b.speaker?.display_name ?? b.kind),
    public_characters: text.length, dialogue_blocks: publicBlocks.filter(b => b.kind === "dialogue").length,
    max_block_characters: Math.max(0, ...prose.map(line => line.length)),
    possible_meta: /\bOOC\b|作为(?:一个)?(?:AI|模型)|系统提示|主持人|玩家输入|剧情节点|好感度/iu.test(text),
    response: planned.response, visibility: state.visibility, minutes: state.elapsed_minutes - ctx.state.elapsed_minutes,
    events: planned.events.map(e => e.type) };
}

// Only inspect a diagnostic the engine allowed through its redactor. Preserve
// the rejected text separately from accepted prose, with no ruling or notes.
function rejectedProse(raw?: string) {
  if (!raw) return;
  try {
    const draft = decodeModelOutput(raw, false);
    if (!draft || typeof draft !== "object" || !("blocks" in draft) || !Array.isArray(draft.blocks)) return;
    return draft.blocks.flatMap(block => (block?.kind === "dialogue" || block?.kind === "narration") &&
      typeof block.text === "string" ? [block.text] : []);
  } catch { return; }
}

async function run(name: string, key: string | undefined, gate: { system?: string }, local?: RecallEncoder) {
  const started = performance.now();
  let trace: TurnSourceTrace | undefined;
  const posts: RequestLog[] = [];
  const drafts = new Set<number>();
  let generation = 0;
  let batches = 0;
  let privateCandidate = false;
  const encoder = local && batchedRecallEncoder({ encode(texts, signal) {
    batches++;
    if (name === "semantic" && texts.some(text => restricted.test(text))) privateCandidate = true;
    return local.encode(texts, signal);
  } });
  const report: Record<string, unknown> = { name, version: STORY_VERSION, mode: live ? "live" : "offline",
    model: live ? model : null, bge: !!local, posts };
  try {
    const trial = await dynamicTrial(name);
    const { ctx } = trial;
    report.source = trial.source;
    report.scene = ctx.state.scene;
    report.response_before = ctx.state.response_point.type;
    if ("before" in trial) report.before = trial.before;
    report.input = ctx.command.payload;
    if (name === "revisit" && ctx.command.command_type === "player_action") {
      const neutral = await buildStoryContext(index, { ...ctx, command: { ...ctx.command, payload: { text: "我仍在临窗坐着。" } } });
      report.withoutCue = neutral.trace.omitted_packs;
      if (!neutral.trace.omitted_packs?.includes("详本/14.md") || !neutral.trace.active_packs?.includes("简本/14.md")) {
        throw new Error("Theatre pack already present without recall cue");
      }
    }
    if (name === "semantic" || name === "wall" && encoder) {
      if (!encoder) throw new Error("The semantic control requires local BGE weights");
      const { writer } = await buildStoryContext(index, ctx);
      const control = inspect(trial, writer.system, writer.user, writer.segments);
      report.withoutBge = control.evidence;
      // The wall question contains 摆渡钱 and may also work lexically.
      // Only the scissors probe demands zero overlap and a lexical miss.
      if (name === "semantic") {
        const pair = ctx.history.filter(b => b.candidate_id === trial.ids[2] && (b.seq === 0 || b.seq === 2));
        const input = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
        const shared = [...new Set(input)].filter(c => /\p{Script=Han}/u.test(c) && pair.some(b => b.text.includes(c)));
        report.sharedHan = shared;
        if (!input || pair.length !== 2 || pair[1]?.text !== semanticLine || shared.length || control.evidence.length ||
            writer.user.includes(semanticLine) || writer.system.includes(semanticLine)) {
          throw new Error("Semantic control contains overlapping text or evidence");
        }
      }
    }
    const characters = await index.fullBookWithRefs(charactersPath);
    const packs = (request: NarrativeTrace) => {
      report.context_mode = request.context_mode;
      report.active = request.active_packs;
      report.recalled = request.recalled_packs;
      report.omitted = request.omitted_packs;
      report.static_core_characters = request.static_core_characters;
      if (request.context_mode !== "segmented") throw new Error("Dynamic prompt was not selected");
      if (name === "theatre" && !request.active_packs?.includes("详本/14.md")) {
        throw new Error("Theatre pack missing on the evening of the fourteenth");
      }
      if (name === "revisit" && (request.recalled_packs?.length !== 0 || !request.active_packs?.includes("简本/14.md") || request.active_packs.includes("详本/14.md"))) {
        throw new Error("Revisiting the performance must keep only its short script");
      }
    };
    const check = (system: string, user: string, segments: PromptSegment[], sources: NarrativeTrace["sources"]) => {
      const details = inspect(trial, system, user, segments);
      if (details.manual !== sources.find(s => s.ref === manualPath)?.characters ||
          details.people !== characters.text.length || !system.includes(characters.text) ||
          (name === "theatre" && !system.includes("<!-- 详本/14.md -->")) ||
          (name === "revisit" && !system.includes("# 《雪落无声》简本 · 二月十四"))) {
        throw new Error("Unexpected standing books or restored theatre passage");
      }
      if (name === "opening") gate.system = system;
      if (name === "question" && selected.includes("opening")) {
        report.same_gate_system = gate.system === system;
        if (!report.same_gate_system) throw new Error("Gate system changed between opening and question");
      }
      if (name === "wall") {
        if (encoder) report.withBge = details.evidence;
        if (ctx.state.visibility !== "behind_wall" || details.recentTurns !== 16 || !details.wallLine ||
            !details.evidence.some(hit => (!(live || encoder) || batches && hit.match === "semantic") &&
              hit.sources.some(([turn, seq]) => turn === 0 && seq === 0))) {
          throw new Error("Wall question missing the attributed reply outside recent history");
        }
      }
      if (name === "dance" && !details.playerOnly) throw new Error("Unmarked intercut passages");
      if (name === "semantic") {
        report.withBge = details.evidence;
        const [hit] = details.evidence;
        if (!batches || privateCandidate || !details.semanticLine || details.evidence.length !== 1 || hit?.match !== "semantic" ||
            JSON.stringify(hit.sources) !== semanticSources) throw new Error("Unexpected BGE evidence");
      }
      return details;
    };
    if (!live) {
      const { writer, trace } = await buildStoryContext(index, ctx, new Set(), true, encoder);
      const full = await buildFullStoryContext(index, ctx, new Set(), true, local && batchedRecallEncoder(local));
      report.full = { chars: full.writer.system.length + full.writer.user.length,
        completeTurns: completeTurns(ctx, JSON.parse(full.writer.user).近期经过.length) };
      packs(trace);
      report.prepared = check(writer.system, writer.user, writer.segments, trace.sources);
      report.validation = "prompt_only";
      return true;
    }
    if (!key) throw new Error("Missing live test configuration");
    let stage = "";
    const models = createModelService({ async request(req) {
      if (!live || req.url !== endpoint + "/chat/completions" || req.method !== "POST" || !req.body) {
        throw new Error("Unexpected model endpoint");
      }
      const body = JSON.parse(req.body);
      const [system, user] = body.messages.map((m: { content: string }) => m.content);
      const row: RequestLog = { stage: stage || "compaction", generation, chars: system.length + user.length, wireChars: req.body.length,
        maxTokens: body.max_tokens ?? body.max_completion_tokens };
      if (row.chars > maxNarrativePromptCharacters) throw new Error("Model request over budget");
      if (trace && system === trace.raw_system && user === trace.raw_user && row.chars === trace.total_characters) {
        row.writer = check(system, user, trace.segments ?? [], trace.sources);
        drafts.add(generation);
      } else if (stage === "writing" || system.includes(manualPath)) {
        throw new Error("Writer trace mismatch");
      }
      posts.push(row);
      const start = performance.now();
      try {
        const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
          signal: req.signal, redirect: "error" });
        row.http = res.status;
        const text = await res.text();
        try {
          if (system.startsWith("【协议提取】") && system.includes("叙事复核")) {
            row.review = true;
            row.reviewReply = reviewReply(text);
            row.sourceCount = JSON.parse(user).旧文?.length ?? 0;
          }
          const { usage } = JSON.parse(text);
          const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
          if (usage) row.usage = { input: count(usage.prompt_tokens ?? usage.input_tokens),
            output: count(usage.completion_tokens ?? usage.output_tokens),
            cached: count(usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? usage.cached_input_tokens) };
        } catch { /* The real provider handles malformed envelopes. */ }
        return { status: res.status, headers: { "retry-after": res.headers.get("retry-after") ?? "" }, text };
      } finally { row.ms = Math.round(performance.now() - start); }
    } }, memorySecrets());
    const settings = await models.save({ provider: "openai_compatible", base_url: endpoint, model, api_key: key }, null);
    const narrator = createModelNarrator(models, index, async () => settings, packs, undefined,
      async (_ctx, latest) => { trace = latest; }, undefined, true, encoder);
    const result = await narrator.propose(ctx, AbortSignal.timeout(420_000),
      (proposal, warn) => { validate(ctx, proposal, warn); }, value => { stage = value; generation++; });
    if (!posts.some(p => p.writer)) throw new Error("Missing writer request");
    const accepted = validate(ctx, result);
    report.accepted = accepted;
    // Observe the final projection independently. These audit checks must
    // never request another writer pass or replace the model's first result.
    report.publicOK = false;
    ResponsePointSchema.parse(accepted.response);
    const projection = [...accepted.prose, ...accepted.speakers, JSON.stringify(accepted.response)].join("\n");
    assertNoReservedPhrases(projection);
    if (projection.includes(key) || /\b(?:api_key|secret_ref|raw_output)\b/iu.test(projection)) {
      throw new Error("Private fields in the public projection");
    }
    report.publicOK = true;
    if (name === "semantic" || name === "wall") {
      const line = name === "wall" ? wallLine : semanticLine;
      report.verbatim = accepted.prose.some((s, i) => accepted.speakers[i] === "林翩翩" && s.includes(line));
      if (!report.verbatim) throw new Error("Missing verbatim reply by the original speaker");
    }
    if (name === "relay") {
      const changes = approveNarrative(ctx, result).events.flatMap(e => e.type === "host_recorded" ? [e.change] : []);
      report.delivery = {
        recorded: changes.some(c => c.dispatches?.some(d => d.id === "gate:0" && d.kind === "gate" && d.stage === "delivered") ||
          c.notes?.some(s => /^【已结·府门传话0】已送达/u.test(s))),
        original_heard: !!witnessedRelays(ctx, changes, result)?.length,
        speaker: result.blocks.some(b => b.kind === "dialogue" && b.speaker === "掌柜"),
      };
    }
    report.validation = "passed";
    return true;
  } catch (error) {
    report.validation = "failed";
    report.failure = error instanceof ModelError ? { code: error.code, reason: error.internalReason }
      : error instanceof Error ? error.message.slice(0, 160) : "Unknown error";
    return false;
  } finally {
    report.bgeBatches = batches;
    report.ms = Math.round(performance.now() - started);
    if (live) {
      const last = posts.filter(p => p.writer).at(-1);
      // Separate the final writer request from the cost of the whole turn.
      // HTTP retries and the small location patch do not count as rewrites.
      report.total_characters = last?.chars ?? null;
      report.input_tokens = last?.usage?.input ?? null;
      report.cached_input_tokens = last?.usage?.cached ?? null;
      report.output_tokens = last?.usage?.output ?? null;
      report.turn_usage = trace?.usage ?? null;
      report.rewrites = Math.max(0, drafts.size - 1);
      report.firstPass = report.validation === "passed" && drafts.size === 1;
    }
    report.repairs = trace?.repair_attempts?.map(({ stage, attempt, reason, raw_output }) => {
      const entry = { stage, attempt, reason, rejected_prose: rejectedProse(raw_output) };
      if (reason.startsWith("context boundary:") && raw_output) {
        return { ...entry, repeatsWords: raw_output.includes("冰底也听得见春声"),
          namesDrawing: raw_output.includes("鹭鸶"), assumesCoincidence: /巧|冒出来|脱口|说中/u.test(raw_output) };
      }
      return entry;
    });
    const line = JSON.stringify(report, (_k, value: unknown) =>
      key && typeof value === "string" ? value.replaceAll(key, "[redacted]") : value);
    console.log("DYNAMIC_REPLAY " + line);
  }
}

it.runIf(!!selection && (live || mode === "offline"))("checks selected dynamic requests without saving", {
  retry: 0, timeout: 60_000 + selected.length * 450_000,
}, async () => {
  if (selected.some(s => s !== "revisit" && !v2Replay.some(name => name === s) && !Object.hasOwn(probes, s) &&
      (!/^(?:[1-9]|[1-5]\d|60)$/u.test(s) || s === "25"))) throw new Error("Unknown trial");
  const key = live ? liveKey() : undefined;
  if (live && !key) throw new Error("Missing live test configuration");
  const failures: string[] = [];
  const batch = async (encoder?: RecallEncoder) => {
    const gate = {};
    for (const name of selected) if (!await run(name, key, gate, encoder)) failures.push(name);
  };
  if (hasRecallModel) await withRecallEncoder(batch);
  else await batch();
  if (failures.length) throw new Error("Failed trials " + failures.join(","));
});
