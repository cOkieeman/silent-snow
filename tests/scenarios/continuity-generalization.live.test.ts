// SNOW_CONTINUITY=all (or comma-separated names, e.g. W01,W02,D06).
// RUN_LIVE_LLM=offline builds prompts with the shipped local weights and no
// credential. RUN_LIVE_LLM=1 requests real samples, one at a time. Transcript
// checks run AFTER generation, so they never steer a retry or replace a result.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { it } from "vitest";
import { ResponsePointSchema, STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import type { RecallEncoder } from "@xueluo/contracts/ports";
import type { TurnSourceTrace } from "@xueluo/engine";
import { guardProposal } from "../../packages/engine/src/domain/guard-proposal.js";
import { approveNarrative, assertNoReservedPhrases, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { maxNarrativePromptCharacters } from "../../packages/engine/src/narrative/context-builder.js";
import { batchedRecallEncoder } from "../../packages/engine/src/narrative/evidence-recall.js";
import { buildStoryContext, createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";
import { createModelService, ModelError } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { continuityContext, continuityTrials, type ContinuityTrial } from "../support/continuity-trials.js";
import { memorySecrets, storySource } from "../support/game.js";
import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";
import { inspectWriter, readUsage, reviewLine, type Post } from "../support/v2-route-audit.js";

const { SNOW_CONTINUITY: selection, RUN_LIVE_LLM: mode } = process.env;
const live = mode === "1";
const model = liveModel;
const index = createStoryIndex(storySource);
type Request = Post & { generation: number; review: boolean; recall?: boolean;
  reviewReply?: "clear" | "reported" | "missing" | "malformed"; sourceCount?: number };

function inspect(s: ContinuityTrial, ctx: StoryContext, system: string, user: string, batches: number) {
  if (system.length + user.length > maxNarrativePromptCharacters) throw new Error("Request too large");
  const data = JSON.parse(user);
  if (!Array.isArray(data.本轮叙事核对) || !data.本轮叙事核对.length) throw new Error("Missing continuity context");
  if (data.本轮输入 !== s.input || !Array.isArray(data.近期经过) || !data.近期经过.length) {
    throw new Error("Invalid action or empty history");
  }
  const history = ctx.history.slice(-data.近期经过.length);
  if (data.近期经过.some((b: { 内容: string }, i: number) => history[i]?.text !== b.内容)) {
    throw new Error("Recent history differs from adopted blocks");
  }
  if (!s.recall) return;
  const quote = s.verbatim!;
  const hit = data.旧事原文?.some((group: { blocks: { text: string; 轮次: number }[] }) =>
    group.blocks.some(b => b.轮次 === 1 && b.text.includes(quote)));
  if (!batches || !hit || JSON.stringify(data.近期经过).includes(quote)) {
    throw new Error("Missing out-of-window source or BGE invocation");
  }
  return true;
}

// Same approval, reduction and public block projection as the runtime. No
// SQLite file or existing player history is opened for these independent cases.
function project(ctx: StoryContext, draft: NarrativeProposal, warn?: (reason: string) => void) {
  const planned = approveNarrative(ctx, guardProposal(draft), warn);
  const state = reduceEvents(ctx.state, planned.events);
  const publicBlocks = projectBlocks(planned.proposal, ctx, "dry", state, planned.events)
    .filter(b => b.kind === "dialogue" || b.kind === "narration");
  return {
    prose: publicBlocks.map(b => b.text),
    speakers: publicBlocks.map(b => b.speaker?.display_name ?? b.kind),
    response: planned.response,
    inventory: state.inventory,
    visibility: state.visibility,
    events: planned.events.map(e => e.type),
  };
}

function audit(s: ContinuityTrial, result: ReturnType<typeof project>) {
  const speech = result.prose.filter((_, i) => result.speakers[i] !== "narration");
  const personal = result.prose.filter((_, i) => result.speakers[i] === "林翩翩");
  const failures: string[] = [];
  const required = (ok: boolean, problem: string) => { if (!ok) failures.push(problem); };
  required(!!result.prose.join("").trim(), "Missing projected prose");
  if (s.privateSpeech || s.expectedSpeech) required(!!personal.length, "Missing named response");
  if (s.privateSpeech) required(!s.privateSpeech.test(speech.join("")), "Undisclosed fact in dialogue");
  if (s.expectedSpeech) required(s.expectedSpeech.test(personal.join("")), "Missing witnessed answer");
  if (s.inventory) required(JSON.stringify(result.inventory) === JSON.stringify(s.inventory), "Unrequested transfer");
  if (s.answer) {
    // A line which explicitly quotes or discusses the answer is read by
    // the reviewer. A bare copy cannot be the other party's sole response.
    const clean = (line: string) => line.replace(/[\p{P}\s]/gu, "");
    required(!speech.some(line => clean(line) === clean(s.answer!)), "Player answer repeated as a standalone NPC line");
  }
  return failures;
}

function rejectedProse(raw?: string) {
  if (!raw) return;
  try {
    const obj = decodeModelOutput(raw, false);
    if (obj && typeof obj === "object" && "blocks" in obj && Array.isArray(obj.blocks)) {
      return obj.blocks.flatMap(b => ["narration", "dialogue"].includes(b?.kind) && typeof b.text === "string" ? [b.text] : []);
    }
  } catch { /* A malformed draft has no safe set of public blocks. */ }
}

async function sample(s: ContinuityTrial, local: RecallEncoder, key?: string) {
  const started = performance.now();
  let batches = 0, generation = 0;
  let trace: TurnSourceTrace | undefined;
  const posts: Request[] = [];
  const encoder = batchedRecallEncoder({ encode(texts, signal) {
    batches++;
    return local.encode(texts, signal);
  } });
  const report: Record<string, unknown> = { name: s.name, input: s.input, goal: s.goal, scene: s.place,
    version: STORY_VERSION, model: live ? model : null, mode, posts, bge: true, validation: "failed" };
  try {
    const ctx = continuityContext(s);
    report.prior = ctx.history.map(b => [b.speaker?.display_name ?? b.kind, b.text]);
    report.inventoryBefore = ctx.state.inventory;
    if (!live) {
      const { writer, trace } = await buildStoryContext(index, ctx, new Set(), true, encoder);
      report.chars = writer.system.length + writer.user.length;
      report.active = trace.active_packs;
      report.recall = inspect(s, ctx, writer.system, writer.user, batches);
      report.validation = "prompt_only";
      return true;
    }
    if (!key) throw new Error("Missing live test configuration");
    const api = createModelService({ async request(req) {
      if (req.method !== "POST" || req.url !== endpoint + "/chat/completions" || !req.body) {
        throw new Error("Unexpected model request");
      }
      const body = JSON.parse(req.body);
      const system: string = body.messages[0].content, user: string = body.messages[1].content;
      const role = system.startsWith("【协议提取】") || system.startsWith("【分日整理】") ? "auxiliary"
        : system.startsWith("【局部修正】") ? "patch" : "writer";
      const p: Request = { role, review: role === "auxiliary" && system.includes("叙事复核"), generation,
        system: system.length, user: user.length, chars: system.length + user.length,
        status: null, ms: 0, input: null, output: null, cached: null };
      posts.push(p);
      if (p.chars > maxNarrativePromptCharacters || body.model !== model) throw new Error("Unexpected request size or model");
      if (role === "writer") {
        p.writer = inspectWriter(system, user, trace ?? null, ctx.history);
        if (!p.writer.traceMatch || !p.writer.whole || !p.writer.manual) throw new Error("Writer trace mismatch");
        p.recall = inspect(s, ctx, system, user, batches);
      }
      const start = performance.now();
      try {
        const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
          signal: req.signal, redirect: "error" });
        p.status = res.status;
        const text = await res.text();
        readUsage(p, text, system, user);
        return { status: res.status, headers: { "retry-after": res.headers.get("retry-after") ?? "" }, text };
      } finally { p.ms = Math.round(performance.now() - start); }
    } }, memorySecrets());
    const settings = await api.save({ provider: "openai_compatible", base_url: endpoint, model, api_key: key }, null);
    const narrator = createModelNarrator(api, index, async () => settings,
      t => { report.active = t.active_packs; }, undefined, async (_, t) => { trace = t; }, undefined, true, encoder);
    const draft = await narrator.propose(ctx, AbortSignal.timeout(420_000), (p, warn) => { project(ctx, p, warn); },
      () => { generation++; });
    if (!posts.some(p => p.writer && p.status === 200)) throw new Error("No completed writer request");
    const result = project(ctx, draft);
    report.publicOK = false;
    ResponsePointSchema.parse(result.response);
    // Inventory and event type names are diagnostic state, not rendered text.
    const visible = JSON.stringify({ prose: result.prose, speakers: result.speakers, response: result.response });
    assertNoReservedPhrases(visible);
    if (visible.includes(key) || /api_key|secret_ref|raw_output|物#\d{6}|episode_recap|reflection|主持私记|幕后人物记忆/iu.test(visible)) {
      throw new Error("Private field in projection");
    }
    report.accepted = result;
    report.publicOK = true;
    if (s.verbatim) {
      report.verbatim = result.prose.some((line, i) =>
        result.speakers[i] === "林翩翩" && line.includes(s.verbatim!));
      report.continuityReview = { status: "pending", source: s.verbatim, speaker: "知宥" };
    }
    const failures = audit(s, result);
    report.checks = failures;
    if (failures.length) throw new Error("Post-generation check failed");
    report.validation = "passed";
    return true;
  } catch (error) {
    report.failure = error instanceof ModelError ? { code: error.code, reason: error.internalReason }
      : error instanceof Error ? error.message.slice(0, 160) : "Unknown error";
    return false;
  } finally {
    report.bgeBatches = batches;
    report.ms = Math.round(performance.now() - started);
    report.repairs = trace?.repair_attempts?.map(({ stage, attempt, reason, raw_output }) =>
      ({ stage, attempt, reason, rejected_prose: rejectedProse(raw_output) })) ?? [];
    if (live) {
      const drafts = new Set(posts.filter(p => p.writer).map(p => p.generation));
      report.firstPass = report.validation === "passed" && drafts.size === 1;
      report.rewrites = Math.max(0, drafts.size - 1);
      report.reviews = posts.filter(p => p.review).length;
    }
    console.log("CONTINUITY " + (key ? reviewLine(report, key) : JSON.stringify(report)));
  }
}

it.runIf(!!selection && (live || mode === "offline"))("reviews selected independent narrative continuity cases", {
  retry: 0, timeout: 60_000 + continuityTrials.length * 450_000,
}, async () => {
  const cases = new Map(continuityTrials.map(t => [t.name, t]));
  const names = selection === "all" ? [...cases.keys()] : selection!.split(",").map(n => n.trim().toUpperCase());
  if (cases.size !== 30 || names.some(n => !cases.has(n)) || new Set(names).size !== names.length) {
    throw new Error("Unknown or repeated continuity trial");
  }
  if (!hasRecallModel) throw new Error("This acceptance suite requires verified local BGE weights");
  const key = live ? liveKey() : undefined;
  if (live && !key) throw new Error("Missing live test configuration");
  const failures: string[] = [];
  await withRecallEncoder(async encoder => {
    for (const n of names) if (!await sample(cases.get(n)!, encoder, key)) failures.push(n);
  });
  if (failures.length) throw new Error("Failed trials " + failures.join(","));
});
