// Opt in with RUN_LIVE_LLM=1 and SNOW_LONG_RUN=<new folder name>.
// Feed .local-data/<name>/actions.jsonl with one {"text":"…"} per turn, adding
// "ooc":true only for out-of-character questions. The player can append lines
// as the scene unfolds. No future input is sent with the current command.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { it } from "vitest";
import { z } from "zod";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { createDevelopmentGameRuntime } from "@xueluo/engine";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { displayBlocks } from "../../packages/engine/src/domain/expression.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { parseWriterDraft, storyHistoryCharacters, trimWriterSignoff } from "../../packages/engine/src/narrative/writer.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import type { TurnRow } from "../../packages/engine/src/runtime/records.js";
import { loadBranch, loadCandidate, loadTurn } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { StoryTransaction } from "../../packages/engine/src/storage/transaction.js";
import { command, memorySecrets, storySource } from "../support/game.js";
import { RealSqliteDriver } from "../support/real-sqlite.js";

const endpoint = "https://open.bigmodel.cn/api/coding/paas/v4";
const stepSchema = z.strictObject({ text: z.string().trim().min(1), ooc: z.boolean().optional() });
const run = process.env.SNOW_LONG_RUN;
const probes = process.env.SNOW_HISTORY_PROBE;
const offline = process.env.RUN_LIVE_LLM === "offline";
const target = 60;
const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message); };

async function readAction(file: string, index: number) {
  for (let n = 0; n < 1800; n++) {
    const line = existsSync(file) && readFileSync(file, "utf8").trim().split(/\r?\n/)[index];
    if (line) return stepSchema.parse(JSON.parse(line));
    await sleep(500);
  }
  throw new Error("Timed out awaiting action " + (index + 1));
}

function meter() {
  return { writer: 0, helper: 0, patch: 0, recovery: 0, dice: 0, status: [] as number[] };
}

it.runIf(!!run && !probes && !process.env.SNOW_BETA_REPLAY && (offline || process.env.RUN_LIVE_LLM === "1"))("plays a single continuous 60-turn campaign", async () => {
  const key = offline ? "offline-only" : process.env.GLM_API_KEY;
  if (!run || !/^snow-[a-z0-9-]{1,48}$/.test(run) || !key) throw new Error("Invalid run name or key missing");
  const folder = join(".local-data", run);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "story.sqlite");
  check(!existsSync(path), "Use a new directory for each campaign");
  const secrets = memorySecrets();
  let counts = meter();
  const http = { async request(req: HttpRequest) {
    check(req.url === endpoint + "/chat/completions", "Unexpected model endpoint");
    const system: string = JSON.parse(req.body!).messages[0].content;
    const helper = system.startsWith("【协议提取】");
    if (helper) counts.helper++; else counts.writer++;
    if (system.startsWith("【局部修正】")) counts.patch++;
    if (offline) {
      const ooc = system.includes("ooc_answer");
      const content = JSON.stringify(helper ? { suggested_actions: [] } :
        { blocks: [{ kind: ooc ? "ooc_answer" : "narration", text: "门前一阵风。" }], ...(!ooc && { ruling: { minutes: 1 } }) });
      counts.status.push(200);
      return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }) };
    }
    const response = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: req.signal, redirect: "error" });
    counts.status.push(response.status);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => { headers[name] = value; });
    return { status: response.status, headers, text: await response.text() };
  } };
  let sqlite = new RealSqliteDriver(path);
  const open = () => createDevelopmentGameRuntime({ sqlite, secrets, storySource, http });
  try {
    let game = await open();
    await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model: "glm-5.3", api_key: key });
    let snap = await game.createCustomCheckpointCampaign({ title: "纸上留雪", month: 2, day: 12, time_of_day: "10:10",
      location: "pox_temple", location_label: "痘神庙前殿檐下", identity_known: true, visibility: "face_to_face",
      relationships: "none", milestones: { player_first_sleep: true },
      opening_premise: "你昨日已与林翩翩相认，今晨复查看来热退，获准自由出入。眼下你们在痘神庙前殿檐下说话，你还没有约定下一步。" });
    let cid = snap.campaign_id;
    const bid = snap.branch_id;
    const repo = () => new SqliteRepository(sqlite);
    const state = (id = cid) => repo().transaction(async tx => (await loadBranch(tx, id, bid)).state);
    for (let i = 1; i <= target; i++) {
      const action = await readAction(join(folder, "actions.jsonl"), i - 1);
      const before = await state();
      counts = meter();
      const start = performance.now();
      let input = command(snap, { command_type: action.ooc ? "ooc_question" : "player_action", payload: { text: action.text } });
      let tid = "";
      const issues: string[] = [];
      for (;;) {
        const result = await game.submitCommand(cid, input);
        if (!result.ok || !result.turn_id) throw new Error("Turn " + i + " rejected " + (!result.ok ? result.error.code : ""));
        if (tid) check(tid === result.turn_id, "Changed turn during recovery");
        tid = result.turn_id;
        let turn = await game.getTurn(cid, tid);
        while (["accepted", "generating", "decision_locked_pending_narration"].includes(turn.phase)) {
          check(performance.now() - start < 900_000, "Timed out on turn " + i);
          await sleep(100);
          turn = await game.getTurn(cid, tid);
        }
        snap = await game.getPlayerState(cid);
        const trace = await game.getLastTurnTrace(cid);
        if (trace?.turn_id === tid && input.command_type !== "select_specialty") {
          for (const entry of trace.repair_attempts ?? []) {
            if (entry.raw_output === undefined || !entry.correction) continue;
            const kind = / syntax error length=\d+ kind=([a-z_]+)/.exec(entry.reason)?.[1];
            issues.push(kind ? "json." + kind : entry.reason.startsWith("writer schema:") ? entry.reason :
              entry.reason.includes("location repair") ? "location_rejected" : "validation");
          }
        }
        if (turn.phase === "committed") break;
        if (turn.phase === "needs_character_setup") {
          input = command(snap, { command_type: "select_specialty", payload: { specialty_key: "writing" } });
        } else if (turn.phase === "awaiting_decision_confirmation" && turn.decision && !counts.dice) {
          counts.dice++;
          input = command(snap, { command_type: "confirm_decision_gm_roll", payload: { decision_id: turn.decision.decision_id } });
        } else if (turn.phase === "failed" && snap.allowed_commands.includes("regenerate_latest") && !counts.recovery &&
            !counts.status.some(code => code === 401 || code === 403)) {
          check(same(before, await state()), "Failed draft advanced state");
          counts.recovery++;
          input = command(snap, { command_type: "regenerate_latest", payload: { turn_id: tid } });
        } else throw new Error("Turn " + i + " stopped " + turn.phase + " " + turn.error?.code);
      }
      const ms = Math.round(performance.now() - start);
      const trace = await game.getLastTurnTrace(cid);
      const after = await state();
      const saved = await game.getTurn(cid, tid);
      const picked = saved.candidates.find(c => c.adopted);
      if (!picked) throw new Error("Missing adopted candidate");
      await sqlite.close();
      sqlite = new RealSqliteDriver(path);
      game = await open();
      check(same(after, await state()) && same(saved, await game.getTurn(cid, tid)) &&
        same(snap, await game.getPlayerState(cid)), "Restore mismatch " + i);
      await repo().transaction(async tx => {
        const turn = await loadTurn(tx, cid, tid);
        const record = await loadCandidate(tx, cid, picked.candidate_id);
        const events = (await tx.list<{candidate_id: string; seq: number; event: WorldEvent}>("events", cid))
          .filter(e => e.candidate_id === picked.candidate_id).sort((a, b) => a.seq - b.seq).map(e => e.event);
        check(same(record.blocks, snap.latest_blocks) && same(record.blocks, picked.blocks) &&
          same(record.events, events) && same(record.result_state, after) && same(reduceEvents(turn.parent_state, events), after),
          "Event replay mismatch " + i);
      });
      if (action.ooc) check(same(before, after), "OOC mutated state");
      const archive = i === 30 || i === target;
      if (archive) {
        const options = { passphrase: randomUUID() };
        const imported = await game.importSaveArchive(await game.exportSaveArchive(cid, options), options);
        if (!imported.ok || imported.campaign_id === cid) throw new Error("Archive failed " + i);
        check(same(after, await state(imported.campaign_id)) &&
          same(await game.exportNovelMarkdown(cid, bid), await game.exportNovelMarkdown(imported.campaign_id, bid)), "Archive mismatch " + i);
        cid = imported.campaign_id;
        snap = await game.getPlayerState(cid);
      }
      const row = { i, ...action, ...snap.scene_meta, time: after.calendar?.clock, ...counts, ms, issues,
        archive, inventory: after.inventory, visibility: after.visibility, point: snap.response_point.type,
        historyOmitted: trace?.history_omitted, inputChars: trace?.total_characters, usage: trace?.usage,
        prose: picked.blocks.filter(b => ["narration","dialogue","ooc_answer","decision_result"].includes(b.kind)).map(b => b.text) };
      appendFileSync(join(folder, "turns.jsonl"), JSON.stringify(row).replaceAll(key, "[redacted]") + "\n");
      console.log("reopened and replayed", i, ms, counts.writer);
    }
    writeFileSync(join(folder, "novel.md"), (await game.exportNovelMarkdown(cid, bid)).replaceAll(key, "[redacted]"));
  } finally { await sqlite.close(); }
}, 90 * 60_000);

// Preserve the original validation context even when the model sees less text.
async function validationHistory(db: DatabaseSync, turn: TurnRow) {
  const deny = async (): Promise<never> => { throw new Error("Read-only probe"); };
  const tx = new StoryTransaction({
    exec: deny, run: deny,
    query: async <T>(sql: string, args: unknown[] = []) => db.prepare(sql).all(...args as SQLInputValue[]) as T[],
  });
  const cid = turn.campaign_id;
  const branch = await loadBranch(tx, cid, turn.branch_id);
  const history: StoryContext["history"] = [];
  let remaining = storyHistoryCharacters;
  for (const id of turn.parent_history.slice().reverse()) {
    if (remaining <= 0) break;
    const blocks = displayBlocks(branch, await loadCandidate(tx, cid, id));
    history.unshift(...blocks);
    remaining -= blocks.reduce((n, block) => n + block.text.length, 0);
  }
  const state = turn.parent_state;
  const shared = new Set([...state.facts, ...state.shared_knowledge ?? []]);
  const unknown = [...new Set(Object.values(state.knowledge).flat())].filter(fact => !shared.has(fact));
  const disclosed = await tx.disclosedLegacyKnowledge(cid, turn.parent_history, unknown);
  return { history, previously_disclosed: disclosed.slice(-1000) };
}

// Compare the actual prompt to one without the conversation suffix. Run on an
// isolated local test DB only. No variant can enter a campaign or affect play.
it.runIf(!!run && !!probes && process.env.RUN_LIVE_LLM === "1")("probes selected turns without recent dialogue", async () => {
  const key = process.env.GLM_API_KEY;
  if (!run || !/^snow-[a-z0-9-]{1,48}$/.test(run) || !key || !probes) throw new Error("Invalid probe settings");
  const indices = [...new Set(probes.split(",").map(Number))];
  check(indices.length <= 6 && indices.every(i => Number.isInteger(i) && i > 0 && i <= target), "Invalid probe index");
  const folder = join(".local-data", run);
  const actions = readFileSync(join(folder, "actions.jsonl"), "utf8").trim().split(/\r?\n/);
  const db = new DatabaseSync(join(folder, "story.sqlite"), { readOnly: true });
  const model = createModelService({ async request(req) {
    check(req.url === endpoint + "/chat/completions", "Unexpected probe endpoint");
    const response = await fetch(req.url, { method: req.method, body: req.body, headers: req.headers, signal: req.signal, redirect: "error" });
    return { status: response.status, headers: {}, text: await response.text() };
  } }, memorySecrets());
  try {
    const settings = await model.save({ provider: "openai_compatible", base_url: endpoint, api_key: key, model: "glm-5.3" }, null);
    for (const index of indices) {
      const action = stepSchema.parse(JSON.parse(actions[index - 1]!));
      check(!action.ooc, "Only ordinary action prompts are supported");
      const rows = db.prepare(`SELECT a.id, t.payload, json_extract(a.payload,'$.prompt_trace.raw_system') sys,
          json_extract(a.payload,'$.prompt_trace.raw_user') usr
        FROM xl_attempts a JOIN xl_turns t ON t.campaign_id=a.campaign_id AND t.id=json_extract(a.payload,'$.turn_id')
        WHERE json_extract(a.payload,'$.status')='succeeded' AND json_extract(t.payload,'$.command.payload.text')=?
        AND json_extract(a.payload,'$.prompt_trace.status')='completed'`).all(action.text);
      check(rows.length === 1, "Need one successful trace per unique input");
      const { id, payload, sys, usr } = rows[0] as Record<"id"|"payload"|"sys"|"usr",string>;
      const turn: TurnRow = JSON.parse(payload);
      const input = JSON.parse(usr);
      check(input.本轮输入 === action.text && Array.isArray(input.近期经过) && !turn.decision_id && !turn.fate,
        "Probe input must be a non-decision player action");
      const removed = input.近期经过.length;
      check(removed > 0, "No recent history to remove");
      input.近期经过 = [];
      const context: StoryContext = { campaign_id: turn.campaign_id, branch_id: turn.branch_id, turn_id: turn.turn_id,
        story_version: STORY_VERSION, generation_attempt_id: id, command: turn.command, state: turn.parent_state,
        state_version: turn.command.expected_state_version, session_revision: turn.command.expected_session_revision,
        ...await validationHistory(db, turn) };
      const text = await model.generate(settings, sys, JSON.stringify(input), undefined, "json", "writer");
      const draft = parseWriterDraft(text);
      if (!draft.ruling) throw new Error("Incomplete host response");
      trimWriterSignoff(draft.blocks);
      const accepted = approveNarrative(context, hostProposal(context, draft.blocks, draft.ruling));
      console.log(index, removed, JSON.stringify(accepted.proposal.blocks.map(b => b.text)).replaceAll(key, "[redacted]"));
    }
  } finally { db.close(); }
}, 10 * 60_000);
