// Run this file alone with SNOW_LONG_RUN=snow-memory-1212-a,
// SNOW_BETA_REPLAY=7,23,31,40,41,42,48,49,52,54,57,58,60 and RUN_LIVE_LLM=offline (or 1).
// Only in offline mode: SNOW_BETA_REPLAY=all checks the 59 story actions.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { isDeepStrictEqual as same } from "node:util";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { createDevelopmentGameRuntime } from "@xueluo/engine";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { displayBlocks } from "../../packages/engine/src/domain/expression.js";
import { approveNarrative, InvalidProposal, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { inventoryReferences } from "../../packages/engine/src/narrative/inventory-references.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/index.js";
import { recordedProgress } from "../../packages/engine/src/narrative/progress.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { parseWriterDraft, storyHistoryCharacters, trimWriterSignoff, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { loadBranch, loadCandidate } from "../../packages/engine/src/runtime/projection.js";
import { customCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import type { TurnRow } from "../../packages/engine/src/runtime/records.js";
import { StoryTransaction } from "../../packages/engine/src/storage/transaction.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit } from "../support/game.js";
import { auditRequests, checkRouteSave, inspectWriter, publicProse, readUsage, rejection, repairsFor,
  reviewLine, type Post } from "../support/v2-route-audit.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const { SNOW_LONG_RUN: run, SNOW_BETA_REPLAY: picks, RUN_LIVE_LLM: mode } = process.env;
const live = mode === "1";
const continuation = picks === "finish" ? [58, 59, 60] : picks === "continue54" ? [53, 54] :
  picks === "gift" ? [41, 42, 43, 44] : picks === "return" ? [57, 58, 59] : undefined;

// In the old route the meeting can legitimately be delayed. Put both people
// on stage for a controlled case with two otherwise identically named boats.
it.runIf((live || mode === "offline") && !run && picks === "handoff")("returns the entrusted boat and purse, keeping a second boat", async () => {
  const key = live ? liveKey() : "offline-only";
  if (!key) throw new Error("Missing test credential");
  const { state } = customCheckpoint({
    month: 2, day: 14, time_of_day: "16:20", location: "theater", location_label: "戏园门外",
    visibility: "face_to_face", identity_known: true, relationships: "none",
    opening_premise: "散戏后，林翩翩已站在你面前，伸手等你把她托你保管的苇灯纸船和戏钱荷包还给她。另有一只画月的船是你自己的。",
  });
  const own = "折纸小船一只（船底画着月亮，知宥自留）";
  const kept = "折纸小船一只（船底写「苇灯」二字，翩翩托知宥代管，出园交还）";
  const purse = "绣面小荷包一只（翩翩的戏钱，托知宥代管，出园交还）";
  state.inventory = [own, kept, purse];
  const expected = inventoryReferences(state.inventory)!;
  const targetIds = [...expected].filter(([, item]) => item === kept || item === purse).map(([id]) => id);
  const action = "我把船底写着「苇灯」的那只小船和她的绣面戏钱荷包一并交还到翩翩手里，请她点清。画着月亮的那只仍留在我袖中。";
  const sandbox = await createSqliteSandbox();
  const posts: Post[] = [];
  const statuses: number[] = [];
  try {
    let sqlite = sandbox.open();
    const secrets = memorySecrets();
    // Seed an isolated game with the three distinct items, then reopen it in
    // development mode to observe the exact writer trace for each attempt.
    const seed = await createFixtureRuntime({ sqlite, secrets, storySource, http: {
      async request() { throw new Error("No model needed to seed the inventory"); },
    } }, state);
    const { campaign_id: cid, branch_id: bid } = await seed.createCampaign({});
    const prior = await seed.getHistory(cid, bid, undefined, 200);
    const readState = (id = cid) => new SqliteRepository(sqlite).transaction(async tx => (await loadBranch(tx, id, bid)).state);
    const before = await readState();
    await sqlite.close();
    sqlite = sandbox.open();
    let offered = true;
    let given: string[] | undefined;
    let drafts = 0;
    const http = { async request(req: HttpRequest) {
      if (req.method !== "POST" || req.url !== endpoint + "/chat/completions" || !req.body) throw new Error("Invalid endpoint");
      const { messages } = JSON.parse(req.body);
      const system: string = messages[0].content, user: string = messages[1].content;
      const role = system.startsWith("【协议提取】") ? "auxiliary" : system.startsWith("【局部修正】") ? "patch" : "writer";
      const post: Post = { role, system: system.length, user: user.length, chars: system.length + user.length,
        status: null, ms: 0, input: null, output: null, cached: null };
      if (role === "writer") {
        post.writer = inspectWriter(system, user, await game.getLastTurnTrace(cid), prior.blocks);
        offered &&= same(JSON.parse(user).主持记录.随身物件, Object.fromEntries(expected));
      }
      posts.push(post);
      const slot = statuses.push(0) - 1;
      const started = performance.now();
      try {
        const response = live ? await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
          signal: req.signal, redirect: "error" }) : new Response(JSON.stringify({ choices: [{ finish_reason: "stop",
            message: { content: JSON.stringify(role === "auxiliary" ? { suggested_actions: [] } : {
              blocks: [{ kind: "narration", text: "她接过纸船和荷包。" }],
              ruling: { minutes: 1, items_given: [...expected.keys()].slice(1) },
            }) } }] }));
        statuses[slot] = post.status = response.status;
        const text = await response.text();
        readUsage(post, text, system, user);
        if (role === "writer" && response.ok) {
          try {
            const choice = JSON.parse(text).choices[0];
            if (choice.finish_reason !== "length") {
              drafts++;
              given = undefined;
              // A later location-only patch can preserve this draft's items
              // even if the full draft initially failed schema validation.
              const wire = decodeModelOutput(choice.message.content, false) as { ruling?: { items_given?: unknown } };
              const ids = wire.ruling?.items_given;
              if (Array.isArray(ids) && ids.every(id => typeof id === "string")) given = ids;
            }
          } catch { /* The runtime handles correction and annotation responses. */ }
        }
        return { status: response.status, headers: { "retry-after": response.headers.get("retry-after") ?? "" }, text };
      } finally { post.ms = Math.round(performance.now() - started); }
    } };
    const open = () => createDevelopmentGameRuntime({ sqlite, http, secrets, storySource });
    let game = await open();
    await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key });
    const start = performance.now();
    const sent = await submit(game, await game.getPlayerState(cid), { command_type: "player_action", payload: { text: action } });
    let turn = await game.getTurn(cid, sent.turn_id!);
    while (["accepted", "generating"].includes(turn.phase) && performance.now() - start < 300_000) {
      await sleep(100);
      turn = await game.getTurn(cid, sent.turn_id!);
    }
    const ms = Math.round(performance.now() - start);
    const committed = turn.phase === "committed";
    const trace = await game.getLastTurnTrace(cid);
    const repairs = repairsFor(trace);
    const rewrites = Math.max(0, drafts - 1);
    const patch = posts.filter(p => p.role === "patch").length;
    const row = { offline: !live, turn: "handoff", command: "player_action", posts, statuses, ms, committed,
      firstPass: committed && drafts === 1 && !patch, replay: false, auditOK: auditRequests(posts, statuses),
      publicOK: false, archive: false, rewrites, patch, repairs, reasons: repairs.map(r => rejection(r.reason)),
      point: committed ? (await game.getPlayerState(cid)).response_point : undefined,
      prose: publicProse(turn), offered, given, exactIds: same([...(given ?? [])].sort(), targetIds.sort()),
      items: [] as string[], returned: [] as string[], exact: false,
      error: committed ? undefined : turn.error?.code ?? turn.phase };
    try {
      const snapshot = await game.getPlayerState(cid);
      const after = await readState();
      await sqlite.close();
      sqlite = sandbox.open();
      game = await open();
      const restored = await readState();
      const chosen = turn.candidates.find(c => c.adopted);
      row.items = restored.inventory;
      if (committed && chosen) {
        row.replay = same(snapshot, await game.getPlayerState(cid)) && same(after, restored) &&
          same(turn, await game.getTurn(cid, turn.turn_id)) && await new SqliteRepository(sqlite).transaction(async tx => {
            const stored = await loadCandidate(tx, cid, chosen.candidate_id);
            const events = (await tx.list<{ candidate_id: string; seq: number; event: WorldEvent }>("events", cid))
              .filter(e => e.candidate_id === chosen.candidate_id).sort((a, b) => a.seq - b.seq).map(e => e.event);
            row.returned = events.flatMap(e => e.type === "host_recorded" ? e.change.items_given ?? [] : []);
            return same(chosen.blocks, snapshot.latest_blocks) && same(stored.blocks, chosen.blocks) &&
              same(events, stored.events) && same(stored.result_state, restored) && same(reduceEvents(before, events), restored);
          });
        row.exact = offered && row.exactIds && same(row.items, [own]) && same([...row.returned].sort(), [kept, purse].sort());
        Object.assign(row, await checkRouteSave(game, snapshot, turn, before, restored, readState, key));
      }
    } finally { console.log("SNOW_REVIEW " + reviewLine(row, key)); }
    if (!committed || !row.replay || !row.auditOK || !row.publicOK || !row.archive || !row.exact) {
      throw new Error("Handoff failed. See sanitized SNOW_REVIEW.");
    }
  } finally { await sandbox.dispose(); }
}, 330_000);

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
  const settings = await model.save({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key }, null);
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
    handoff: { before: ctx.state.inventory.length, given: draft.ruling.items_given, after: state.inventory.length,
      boats: state.inventory.filter(item => item.includes("折纸小船")).length,
      purses: state.inventory.filter(item => item.includes("绣面小荷包")).length },
    bundle: state.inventory.some(s => s.includes("素纸两张")), remainingPaper: state.inventory.some(s => /厚|练字纸/u.test(s)),
    boat: state.inventory.some(s => s.includes("船")) };
}

it.runIf(!!run && !!picks && !continuation && (live || mode === "offline"))("replays selected beta prompts without committing",
  { retry: 0, timeout: 12 * 60_000 }, async () => {
    const key = live ? liveKey() : undefined;
    if (!run || !/^snow-[a-z0-9-]{1,48}$/.test(run) || !picks || (live && !key?.trim())) throw new Error("Invalid replay settings");
    const all = !live && picks === "all";
    const indices = all ? Array.from({ length: 60 }, (_, i) => i + 1).filter(i => i !== 25)
      : [...new Set(picks.split(",").map(Number))];
    if (!all && indices.some(i => ![7, 23, 31, 40, 41, 42, 48, 49, 52, 54, 57, 58, 60].includes(i))) throw new Error("Invalid replay index");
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
            const withoutLabels = await buildStoryContext(index, {
              ...ctx, record_times: false, witness_sources: false, stable_item_refs: false,
            });
            const previous = JSON.parse(withoutLabels.writer.user).近期经过;
            if (user.近期经过.length < previous.length ||
                JSON.stringify(user.近期经过.slice(user.近期经过.length - previous.length)) !== JSON.stringify(previous) ||
                JSON.stringify(trace.sources) !== JSON.stringify(withoutLabels.trace.sources)) {
              throw new Error("Record metadata displaced dialogue or sources");
            }
            if (stats.betaChars > 180000 || stats.betaOmitted > phaseOne.trace.history_omitted ||
                user.本轮输入 !== ("text" in ctx.command.payload && ctx.command.payload.text) ||
                writer.user.includes("白鹤桥") || JSON.parse(phaseOne.writer.user).主持记录摘记 ||
                JSON.stringify(user.主持记录摘记 ?? {}).length > 700) throw new Error("Budget, action or OOC boundary mismatch");
            console.log(JSON.stringify({ ...stats, withoutLabelsOmitted: withoutLabels.trace.history_omitted,
              firstOmitted: phaseOne.trace.history_omitted,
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
  const key = liveKey();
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
    const sqlite = sandbox.open();
    const game = await createDevelopmentGameRuntime({ sqlite, secrets: memorySecrets(), storySource, http });
    await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key });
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
      const handoff = picks === "gift" || picks === "return" ? await new SqliteRepository(sqlite).transaction(async tx => {
        const candidate = await loadCandidate(tx, cid, turn.candidates.find(c => c.adopted)!.candidate_id);
        const inventory = (await loadBranch(tx, cid, snap.branch_id)).state.inventory;
        const given = candidate.events.flatMap(e => e.type === "host_recorded" ? e.change.items_given ?? [] : []);
        return { inventory, given };
      }) : undefined;
      console.log(JSON.stringify({ i: t.parent_history.length, repairs: trace?.repair_attempts?.length, prose, handoff })
        .replaceAll(key, "[redacted]"));
    }
  } finally { await sandbox.dispose(); }
}, 12 * 60_000);
