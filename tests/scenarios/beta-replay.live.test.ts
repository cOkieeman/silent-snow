// Run this file alone with SNOW_LONG_RUN=snow-memory-1212-a,
// SNOW_BETA_REPLAY=31,40,48,49,54,57,60 and RUN_LIVE_LLM=offline (or 1).
// Only in offline mode: SNOW_BETA_REPLAY=all checks the 59 story actions.
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { createDevelopmentGameRuntime } from "@xueluo/engine";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { displayBlocks } from "../../packages/engine/src/domain/expression.js";
import { approveNarrative, InvalidProposal, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/index.js";
import { recordedProgress } from "../../packages/engine/src/narrative/progress.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { parseWriterDraft, storyHistoryCharacters, trimWriterSignoff, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { loadBranch, loadCandidate } from "../../packages/engine/src/runtime/projection.js";
import type { TurnRow } from "../../packages/engine/src/runtime/records.js";
import { StoryTransaction } from "../../packages/engine/src/storage/transaction.js";
import { memorySecrets, storySource, submit } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const { SNOW_LONG_RUN: run, SNOW_BETA_REPLAY: picks, RUN_LIVE_LLM: mode } = process.env;
const endpoint = "https://open.bigmodel.cn/api/coding/paas/v4";
const live = mode === "1";
const continuation = picks === "finish" ? [58, 59, 60] : picks === "continue54" ? [53, 54] : undefined;

async function restore(tx: StoryTransaction, turn: TurnRow, attempt: string): Promise<StoryContext> {
  const { campaign_id, branch_id, turn_id, command, parent_state: state, parent_history: parents } = turn;
  if (command.command_type !== "player_action" || turn.decision_id || turn.fate) throw new Error("Unsupported turn");
  const branch = await loadBranch(tx, campaign_id, branch_id);
  const expression_revisions = branch.expression_revisions?.filter(r => r.session_revision <= command.expected_session_revision);
  const history: StoryContext["history"] = [];
  const history_moments: NonNullable<StoryContext["history_moments"]> = [];
  let remaining = storyHistoryCharacters;
  for (const candidate_id of parents.slice().reverse()) {
    if (remaining <= 0) break;
    const candidate = await loadCandidate(tx, campaign_id, candidate_id);
    const blocks = displayBlocks({ expression_revisions }, candidate);
    const saved = candidate.result_state;
    if (saved?.calendar?.clock && blocks.some(b => b.kind !== "ooc_question" && b.kind !== "ooc_answer")) {
      history_moments.unshift({ candidate_id, clock: saved.calendar.clock, visibility: saved.visibility,
        ...recordedProgress(candidate.events) });
    }
    history.unshift(...blocks);
    remaining -= blocks.reduce((n, b) => n + b.text.length, 0);
  }
  const shared = new Set([...state.facts, ...state.shared_knowledge ?? []]);
  const unknown = [...new Set(Object.values(state.knowledge).flat())].filter(fact => !shared.has(fact));
  const disclosed = await tx.disclosedLegacyKnowledge(campaign_id, parents, unknown);
  return { story_version: STORY_VERSION, campaign_id, branch_id, turn_id, generation_attempt_id: attempt,
    state_version: command.expected_state_version, session_revision: command.expected_session_revision,
    command, state, history, history_moments, previously_disclosed: disclosed.slice(-1000) };
}

async function generateOnce(key: string, system: string, user: string) {
  let sent = false;
  const model = createModelService({ async request(req) {
    // The provider may retry transient errors, truncation or unsupported options.
    if (!live || sent || req.url !== endpoint + "/chat/completions" || req.method !== "POST") throw new Error("Blocked request");
    sent = true;
    const response = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
      signal: req.signal, redirect: "error" });
    if (!response.ok) throw new Error("Request failed");
    return { status: response.status, headers: {}, text: await response.text() };
  } }, memorySecrets());
  const settings = await model.save({ provider: "openai_compatible", base_url: endpoint, model: "glm-5.3", api_key: key }, null);
  return model.generate(settings, system, user, undefined, "json", "writer");
}

function visibleProse(ctx: StoryContext, text: string) {
  const draft = parseWriterDraft(text);
  if (!draft.ruling) throw new Error("Missing ruling");
  trimWriterSignoff(draft.blocks);
  const { proposal, events } = approveNarrative(ctx, hostProposal(ctx, draft.blocks, draft.ruling));
  const state = reduceEvents(ctx.state, events);
  const prose = projectBlocks(proposal, ctx, "replay", state, events)
    .filter(b => b.kind === "narration" || b.kind === "dialogue").map(b => b.text);
  return { prose, visibility: state.visibility, minutes: state.elapsed_minutes - ctx.state.elapsed_minutes,
    bundle: state.inventory.some(s => s.includes("素纸两张")), remainingPaper: state.inventory.some(s => /厚|练字纸/u.test(s)),
    boat: state.inventory.some(s => s.includes("船")) };
}

it.runIf(!!run && !!picks && !continuation && (live || mode === "offline"))("replays selected beta prompts without committing",
  { retry: 0, timeout: 12 * 60_000 }, async () => {
    const key = live ? process.env.GLM_API_KEY : undefined;
    if (!run || !/^snow-[a-z0-9-]{1,48}$/.test(run) || !picks || (live && !key?.trim())) throw new Error("Invalid replay settings");
    const all = !live && picks === "all";
    const indices = all ? Array.from({ length: 60 }, (_, i) => i + 1).filter(i => i !== 25)
      : [...new Set(picks.split(",").map(Number))];
    if (!all && indices.some(i => ![31, 40, 48, 49, 54, 57, 60].includes(i))) throw new Error("Invalid replay index");
    const index = createStoryIndex(storySource);
    const db = new DatabaseSync(join(".local-data", run, "story.sqlite"), { readOnly: true });
    const deny = async (): Promise<never> => { throw new Error("Read-only replay"); };
    const tx = new StoryTransaction({ exec: deny, run: deny,
      query: async <T>(sql: string, args: unknown[] = []) => db.prepare(sql).all(...args as SQLInputValue[]) as T[] });
    const rejected: number[] = [];
    try {
      // One opening candidate precedes the first player action in this continuous run.
      const lookup = db.prepare(`SELECT a.id, t.payload, json_extract(a.payload,'$.prompt_trace.total_characters') chars,
          json_extract(a.payload,'$.prompt_trace.history_omitted') omitted
        FROM xl_attempts a JOIN xl_turns t ON t.campaign_id=a.campaign_id AND t.id=json_extract(a.payload,'$.turn_id')
        WHERE json_extract(a.payload,'$.status')='succeeded' AND json_extract(a.payload,'$.prompt_trace.status')='completed'
        AND json_extract(a.payload,'$.prompt_trace.model_label')='glm-5.3' AND json_array_length(t.payload,'$.parent_history')=?`);
      for (const i of indices) {
        try {
          const rows = lookup.all(i);
          const row = rows[0];
          if (rows.length !== 1 || !row || !Number.isSafeInteger(row.chars) || !Number.isSafeInteger(row.omitted)) {
            throw new Error("Missing or ambiguous baseline");
          }
          const ctx = await restore(tx, JSON.parse(String(row.payload)), String(row.id));
          const { writer, trace } = await buildStoryContext(index, ctx);
          const stats = { i, originalChars: row.chars, originalOmitted: row.omitted,
            betaChars: writer.system.length + writer.user.length, betaOmitted: trace.history_omitted };
          if (!key) {
            const user = JSON.parse(writer.user);
            const phaseOne = await buildStoryContext(index, ctx, new Set(), false);
            if (stats.betaChars > 180000 || user.本轮输入 !== ("text" in ctx.command.payload && ctx.command.payload.text) ||
                writer.user.includes("白鹤桥") || JSON.parse(phaseOne.writer.user).主持记录摘记 ||
                JSON.stringify(user.主持记录摘记 ?? {}).length > 700) throw new Error("Budget, action or OOC boundary mismatch");
            console.log(JSON.stringify({ ...stats, firstOmitted: phaseOne.trace.history_omitted,
              excerpts: user.主持记录摘记?.经过.length ?? 0 }));
            continue;
          }
          const text = await generateOnce(key, writer.system, writer.user);
          try {
            const result = visibleProse(ctx, text);
            console.log(JSON.stringify({ ...stats, ...result }).replaceAll(key, "[redacted]"));
          } catch (error) {
            rejected.push(i);
            const rejectedBy = error instanceof WriterOutputError ? error.message.startsWith("writer schema: ")
              ? error.message : error.syntaxKind ?? "writer" :
              error instanceof InvalidProposal ? "proposal" : "other";
            console.log(JSON.stringify({ ...stats, rejectedBy }));
          }
        } catch { throw new Error("Replay failed at turn " + i); }
      }
    } finally { db.close(); }
    if (rejected.length) throw new Error("Rejected turns: " + rejected.join(","));
  });

// Exercise the normal retry policy on a disposable branch. "finish" also
// keeps any original mistake in turn 59 out of turn 60's context.
it.runIf(live && !!run && !!continuation)("continues selected turns on a disposable SQLite copy", async () => {
  const key = process.env.GLM_API_KEY;
  if (!run || !/^snow-[a-z0-9-]{1,48}$/.test(run) || !key || !continuation) throw new Error("Invalid replay settings");
  const sandbox = await createSqliteSandbox();
  try {
    const src = new DatabaseSync(join(".local-data", run, "story.sqlite"), { readOnly: true });
    const turns: TurnRow[] = [];
    try {
      const lookup = src.prepare(`SELECT t.payload FROM xl_turns t JOIN xl_attempts a ON t.campaign_id=a.campaign_id
        AND t.id=json_extract(a.payload,'$.turn_id') WHERE json_extract(a.payload,'$.status')='succeeded'
        AND json_extract(a.payload,'$.prompt_trace.status')='completed' AND json_array_length(t.payload,'$.parent_history')=?`);
      for (const i of continuation) {
        const rows = lookup.all(i);
        if (rows.length !== 1) throw new Error("Missing turn in recorded run");
        turns.push(JSON.parse(String(rows[0]!.payload)));
      }
      src.prepare("VACUUM INTO ?").run(sandbox.databasePath);
    } finally { src.close(); }
    const http = { async request(req: HttpRequest) {
      if (req.method !== "POST" || req.url !== endpoint + "/chat/completions") throw new Error("Invalid endpoint");
      const response = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
        signal: req.signal, redirect: "error" });
      return { status: response.status, headers: {}, text: await response.text() };
    } };
    const game = await createDevelopmentGameRuntime({ sqlite: sandbox.open(), secrets: memorySecrets(), storySource, http });
    await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model: "glm-5.3", api_key: key });
    const base = turns[0]!;
    const cid = base.campaign_id;
    const initial = await game.getPlayerState(cid);
    await submit(game, initial, { command_type: "backtrack_to_turn", payload: { turn_id: base.turn_id } });
    for (const t of turns.slice(1)) {
      const snap = await game.getPlayerState(cid);
      if (t.campaign_id !== cid || t.command.command_type !== "player_action" || snap.branch_id === initial.branch_id) {
        throw new Error("Expected a fresh branch");
      }
      const sent = await submit(game, snap, t.command);
      const start = performance.now();
      let turn = await game.getTurn(cid, sent.turn_id!);
      while (turn.phase === "accepted" || turn.phase === "generating") {
        if (performance.now() - start > 300_000) throw new Error("Turn timed out");
        await sleep(100);
        turn = await game.getTurn(cid, sent.turn_id!);
      }
      if (turn.phase !== "committed") throw new Error("Continuation failed " + turn.phase);
      const prose = (await game.getPlayerState(cid)).latest_blocks
        .filter(b => b.kind === "dialogue" || b.kind === "narration").map(b => b.text);
      const trace = await game.getLastTurnTrace(cid);
      console.log(JSON.stringify({ i: t.parent_history.length, repairs: trace?.repair_attempts?.length, prose })
        .replaceAll(key, "[redacted]"));
    }
  } finally { await sandbox.dispose(); }
}, 12 * 60_000);
