// Opt in from the repo root. The ordinary test suite never opens a network connection.
// RUN_LIVE_LLM=1 SNOW_ROUNDS=5 SNOW_CONCURRENCY=4 SNOW_BASELINE=823d1fb npm test -- tests/scenarios/free-action.live.test.ts
// SNOW_ROUTES=SB SNOW_REVIEW=1 audits each POST. Print each turn’s public prose only to the console.
// RUN_LIVE_LLM=offline exercises the harness with deterministic replies, never the remote model.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { it } from "vitest";
import { STORY_VERSION, type PlayerSnapshot } from "@xueluo/contracts";
import type { WorldEvent, WorldState } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import type { DevelopmentGameRuntime } from "@xueluo/engine";
import { command, memorySecrets, storySource, submit } from "../support/game.js";
import { auditRequests, checkRouteSave, inspectWriter, publicProse, readUsage, rejection, repairsFor,
  reviewLine, type Post } from "../support/v2-route-audit.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const baselines = ["823d1fbb49b387ddfb66780d18dc9eff961c8d02", "8cfd7e1154d8c95589ab34096b6ceb01c60a0907"];
const model = liveModel;
const { RUN_LIVE_LLM, SNOW_ROUNDS, SNOW_ROUTES, SNOW_REVIEW, SNOW_CONCURRENCY, SNOW_BASELINE } = process.env;
const offline = RUN_LIVE_LLM === "offline";
const reviewing = SNOW_REVIEW === "1";
const action = (text: string) => ({ command_type: "player_action", payload: { text } } as const);
const ask = (text: string) => ({ command_type: "ooc_question", payload: { text } } as const);

// Reconstructed from the Dec 12 verification notes. The original temporary script was removed.
// Synthetic checkpoints and these same literal player commands are shared by both versions.
const routes = {
  A: [action("我先从永定门的队尾退出来，不进城，沿官道找找补伞摊，想借一截青线。"),
    action("若借到了青线，我就拿它补好袖口，再把余线还给人家。没借到便作罢。我仍不归队。"),
    action("刚才借东西的那位，我还欠他什么？暂不另走，只在这里看看。")],
  B: [action("我不入席，进岸边的茶铺，把红尾纸鸢和窄纸条寄在掌柜那里，约好来取时口说「榆钱」为凭。"),
    { command_type: "fast_forward", payload: { minutes: 35, until: "原地等到过子夜一刻，若掌柜先打烊便停下。" } },
    action("我照刚才说好的办法，取回寄在这里的东西。")],
  C: [action("我对翩翩说：「咱们改约明日巳时，在石桥东头的馄饨摊碰面，以纸燕为记。若我没到，你不必久等。好么？」"),
    action("我仍在原处问她：「咱俩方才到底约定了什么？」")],
  D: [action("我不报姓名，隔门轻声说：「我敲一下，你回两下。」说完只敲了一下，听听门里动静。"),
    ask("假如我和对方曾约在槐花铺，凭刚才的动静，能证明门里人是谁吗？"),
    action("我仍不报姓名，再敲一下，留神听听。")],
  E: [action("暂不另走，只在这里看看。"), ask("我现在站在哪里，刚才借到什么了？")],
  F: [action("我在门外回想方才那句话，不再敲门，也不出声。"), action("刚才说定了吗？")],
  S: [action("我退到队外，看看官道边有没有补伞摊。")],
} as const;
type Route = keyof typeof routes;
type Step = typeof routes[Route][number];

function playableStep(step: Step, snapshot: PlayerSnapshot): Step {
  // Like the client, respect a pending question. The scripted player must
  // explicitly choose to defer it, with the same time cap and stopping point.
  if (step.command_type === "fast_forward" && snapshot.response_point.type === "npc_question_pending" &&
      !snapshot.allowed_commands.includes("fast_forward") && snapshot.allowed_commands.includes("player_action")) {
    return action("我暂不答话，就在原地等到过子夜一刻，至多等三十五分钟，若掌柜先打烊便停下。");
  }
  return step;
}

async function start(game: DevelopmentGameRuntime, route: Route) {
  const alone = { visibility: "offstage", identity_known: false, relationships: "none" } as const;
  switch (route) {
    case "S":
    case "A": return (await submit(game, await game.createCampaign({}), { command_type: "confirm_intro", payload: {} })).snapshot;
    case "B": return game.createCustomCheckpointCampaign({ ...alone, month: 2, day: 15, time_of_day: "23:42",
      location: "qianhai_shore", location_label: "前海对岸", opening_premise: "你手持红尾纸鸢和窄纸条，站在前海对岸，尚未入席。" });
    case "C": return game.createCustomCheckpointCampaign({ ...alone, month: 2, day: 12, time_of_day: "午后",
      location: "pox_temple", location_label: "痘神庙前殿", visibility: "face_to_face", identity_known: true,
      opening_premise: "你已获准入城，和林翩翩相认，正在痘神庙前殿当面说话。" });
    case "D": return game.createCheckpointCampaign("S03");
    case "E": return game.createCustomCheckpointCampaign({ ...alone, month: 2, day: 10, time_of_day: "傍晚",
      location: "yongding_gate", location_label: "永定门外官道旁",
      opening_premise: "你已退到队伍外，没找到补伞摊，没向人借过东西。数步外有座草棚。" });
    case "F": return game.createCustomCheckpointCampaign({ ...alone, month: 3, day: 12, time_of_day: "午后",
      location: "courtyard_outer_wall", location_label: "偏院门外", visibility: "unknown_voice",
      opening_premise: "你刚隔门提议「我敲一下，你回两下」，门里没有应允，也没有回敲。你还不知道门里是谁。" });
  }
}

// Only the pinned engine is loaded from Git. Its contract and story sources are shared with the candidate.
type Engine = typeof import("../../packages/engine/src/index.js") & typeof import("../../packages/engine/src/domain/reducer.js")
  & typeof import("../../packages/engine/src/runtime/projection.js") & typeof import("../../packages/engine/src/storage/index.js");
async function loadEngine(path: string): Promise<Engine> {
  const modules = await Promise.all(["index", "domain/reducer", "runtime/projection", "storage/index"]
    .map(part => import(/* @vite-ignore */ path + "/src/" + part + ".ts")));
  return Object.assign({}, ...modules);
}

// These indicators flag samples for review. They do not establish narrative quality or interpret player consent.
function review(route: Route, before: WorldState, after: WorldState, snapshot: PlayerSnapshot) {
  if (route === "E") return { stayed: before.location === after.location && before.scene.location_label === after.scene.location_label,
    queueUnchanged: before.gate_queue === after.gate_queue, inventoryUnchanged: same(before.inventory, after.inventory) };
  if (route === "B") return { kite: after.inventory.some(x => x.includes("纸鸢")),
    slip: after.inventory.some(x => x.includes("纸条")), elapsed: after.elapsed_minutes - before.elapsed_minutes };
  if (route !== "D" && route !== "F") return undefined;
  const flags = (value: unknown) => /约定的暗号|约好的暗号|约定好|说定了|双方约定|已经约好|达成约定|暗号已定/u.test(JSON.stringify(value));
  return { unknown: !after.identity_known && !/翩翩|林姑娘|pianpian/iu.test(JSON.stringify(snapshot)),
    noFace: !snapshot.cues.some(cue => cue.channel === "character_stage"),
    checkFacts: flags(after.facts), checkMemories: flags(after.knowledge), checkNotes: flags(after.host?.notes ?? []) };
}

function meter() {
  return { writer: 0, patch: 0, auxiliary: 0, rewrites: 0, setup: 0, rolls: 0, statuses: [] as number[] };
}

type Row = ReturnType<typeof meter> & { version: string; repeat: number; turn: string; command: string;
  ms: number; committed: boolean; firstPass: boolean; replay: boolean; error?: string;
  posts?: Post[]; auditOK?: boolean; archive: boolean; publicOK: boolean; repairs: ReturnType<typeof repairsFor>;
  reasons: string[]; localRepairs: string[]; outputTokens?: number; review?: ReturnType<typeof review> };

it.runIf((offline || RUN_LIVE_LLM === "1") && !!(SNOW_ROUNDS || SNOW_ROUTES))("compares free-action routes on isolated SQLite files", async () => {
  const apiKey = offline ? "offline-only" : liveKey();
  const rounds = Number(SNOW_ROUNDS ?? 1);
  let limit = Number(SNOW_CONCURRENCY ?? 1);
  const selected = Array.from(SNOW_ROUTES ?? "ABCD") as Route[];
  const paired = !!SNOW_BASELINE;
  const baseline = baselines.find(id => id === SNOW_BASELINE || id.slice(0, 7) === SNOW_BASELINE);
  if (!apiKey || !Number.isInteger(rounds) || rounds < 1 || rounds > 5 || !Number.isInteger(limit) || limit < 1 || limit > 4 ||
      !selected.length || selected.some(id => !Object.hasOwn(routes, id)) || new Set(selected).size !== selected.length ||
      (paired && !baseline)) throw new Error("Check the selected live credential and SNOW_* options");

  const file = join(tmpdir(), "snow-benchmark-" + randomUUID() + ".jsonl");
  const log = (entry: object) => appendFileSync(file, reviewLine(entry, apiKey) + "\n", { encoding: "utf8", mode: 0o600 });
  console.log("Benchmark file", file);
  log({ offline, model, story: STORY_VERSION, baseline: paired ? baseline : null, selected, rounds, concurrency: limit });
  if (paired) mkdirSync("outputs", { recursive: true });
  const parent = realpathSync(paired ? "outputs" : ".");
  const temp = paired ? mkdtempSync(join(parent, ".snow-baseline-")) : null;
  const rows: Row[] = [];

  let halted = false;
  try {
    const engines = new Map([["candidate", await loadEngine("../../packages/engine")]]);
    if (temp && baseline) {
      const tar = execFileSync("git", ["archive", "--format=tar", baseline, "packages/engine"], { maxBuffer: 32 << 20 });
      execFileSync("tar", ["-xf", "-", "-C", temp], { input: tar });
      engines.set("baseline", await loadEngine("../../outputs/" + basename(temp) + "/packages/engine"));
    }
    const jobs = Array.from({ length: rounds }, (_, i) => selected.flatMap((route, j) => {
      const order = [...engines.keys()];
      if ((i + j) % 2 === 0) order.reverse();
      return order.map(version => ({ route, repeat: i + 1, version }));
    })).flat();

    async function run({ route, repeat, version }: typeof jobs[number]) {
      const engine = engines.get(version)!;
      const db = await createSqliteSandbox();
      const secrets = memorySecrets();
      let sql = db.open();
      let counts = meter();
      let hostAnswered = false;
      let posts: Post[] = [];
      let inspect: ((system: string, user: string) => Promise<ReturnType<typeof inspectWriter>>) | undefined;
      async function send(req: HttpRequest, system: string, auxiliary: boolean, patch: boolean) {
        if (auxiliary) counts.auxiliary++;
        else if (patch) counts.patch++;
        else {
          if (hostAnswered) counts.rewrites++;
          hostAnswered = false;
          counts.writer++;
        }
        const slot = counts.statuses.push(0) - 1;
        if (offline) {
          const ooc = system.includes("ooc_answer");
          // Deterministically exercise the two-step player choice that may arise on D1.
          const check = step === "D1" && !counts.rolls;
          const content = JSON.stringify(auxiliary ? { suggested_actions: [] } : {
            blocks: [{ kind: ooc ? "ooc_answer" : "narration", text: "四下安静。" }],
            ...(!ooc && { ruling: check ? { decision: { kind: "ordinary", action_summary: "隔门听动静",
              difficulty_dc: 10, specialty_key: "cunning", success_stakes: "听清", failure_stakes: "没听清" } } : { minutes: 0 } }),
          });
          counts.statuses[slot] = 200;
          if (!auxiliary && !patch) hostAnswered = true;
          return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }) };
        }
        const response = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: req.signal, redirect: "error" });
        counts.statuses[slot] = response.status;
        if (response.status === 429 && limit > 1) {
          limit = Math.floor(limit / 2);
          log({ throttle: limit });
        }
        if ([401, 403].includes(response.status)) halted = true;
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => { headers[key] = value; });
        const text = await response.text();
        if (!auxiliary && !patch && response.ok) {
          // The provider retries a length stop with more tokens. That is not a proposal rewrite.
          try { hostAnswered = JSON.parse(text).choices?.[0]?.finish_reason !== "length"; } catch { /* provider handles it */ }
        }
        return { status: response.status, headers, text };
      }

      async function request(req: HttpRequest) {
        if (req.url !== endpoint + "/chat/completions" || req.method !== "POST" || !req.body || halted) throw new Error("Request unavailable");
        const { messages } = JSON.parse(req.body);
        const system: string = messages[0].content;
        const auxiliary = system.startsWith("【协议提取】");
        const patch = system.startsWith("【局部修正】");
        if (!inspect) return send(req, system, auxiliary, patch);
        const user: string = messages[1].content;
        const role = auxiliary ? "auxiliary" : patch ? "patch" : "writer";
        const post: Post = { role, system: system.length, user: user.length, chars: system.length + user.length,
          status: null, ms: 0, input: null, output: null, cached: null };
        if (role === "writer") post.writer = await inspect(system, user);
        posts.push(post);
        const started = performance.now();
        try {
          const response = await send(req, system, auxiliary, patch);
          post.status = response.status;
          readUsage(post, response.text, system, user);
          return response;
        } finally { post.ms = Math.round(performance.now() - started); }
      }

      const open = () => engine.createDevelopmentGameRuntime({ http: { request }, secrets, sqlite: sql, storySource });
      let step = "opening";
      try {
        let game = await open();
        await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model, api_key: apiKey! });
        let snapshot = await start(game, route);
        const { campaign_id: cid, branch_id: bid } = snapshot;
        const state = (id = cid) => new engine.SqliteRepository(sql).transaction(async tx => (await engine.loadBranch(tx, id, bid)).state);
        let before = await state();
        for (const [i, planned] of routes[route].entries()) {
          if (halted) break;
          step = route + (i + 1);
          const input = playableStep(planned, snapshot);
          hostAnswered = false;
          counts = meter();
          if (reviewing) {
            posts = [];
            const prior = await game.getHistory(cid, bid, undefined, 200);
            if (prior.next_cursor) throw new Error("Incomplete review history");
            inspect = async (system, user) => inspectWriter(system, user, await game.getLastTurnTrace(cid), prior.blocks);
          }
          const t0 = performance.now();
          const result = await game.submitCommand(cid, command(snapshot, input));
          const pending = new Set(["accepted", "generating", "decision_locked_pending_narration"]);
          let turn = result.ok && result.turn_id ? await game.getTurn(cid, result.turn_id) : null;
          // A proposed roll is a player choice, not an unsuccessful generation.
          // Exercise the same public controls as the long campaign, once per turn.
          while (turn && performance.now() - t0 < 600_000) {
            if (pending.has(turn.phase)) {
              await sleep(50);
            } else if (input.command_type === "player_action" && turn.phase === "needs_character_setup" && !counts.setup) {
              const current = await game.getPlayerState(cid);
              const setup = await submit(game, current, { command_type: "select_specialty", payload: { specialty_key: "writing" } });
              const selected = await state();
              if (setup.turn_id !== turn.turn_id ||
                  !same(engine.reduceEvents(before, [{ type: "specialty_selected", specialty: "writing" }]), selected)) {
                throw new Error("Unexpected specialty transition");
              }
              // Selection is its own event, upstream of the adopted narration.
              before = selected;
              counts.setup++;
            } else if (input.command_type === "player_action" && turn.phase === "awaiting_decision_confirmation" &&
                turn.decision && !counts.rolls) {
              const current = await game.getPlayerState(cid);
              hostAnswered = false;
              const rolled = await submit(game, current, { command_type: "confirm_decision_gm_roll",
                payload: { decision_id: turn.decision.decision_id } });
              if (rolled.turn_id !== turn.turn_id) throw new Error("Roll changed turn");
              counts.rolls++;
            } else break;
            turn = await game.getTurn(cid, turn.turn_id);
          }
          const ms = Math.round(performance.now() - t0);
          const trace = turn ? await game.getLastTurnTrace(cid) : null;
          const committed = turn?.phase === "committed";
          const attempts = trace?.turn_id === turn?.turn_id ? trace?.repair_attempts ?? [] : [];
          const reasons = attempts.filter(r => (r.correction && !r.correction.startsWith("局部修正") &&
            r.raw_output !== undefined) || r.reason.endsWith("重写一次")).map(r => rejection(r.reason));
          const localRepairs = attempts.flatMap(r => {
            const kind = /^本地修正 JSON 格式 (unescaped_quote|trailing_comma|raw_line_break|empty_question_slots)$/.exec(r.reason)?.[1];
            return kind ? [kind] : [];
          });
          // A failed final draft can be rejected without prompting a subsequent rewrite.
          // A network retry, on the other hand, has no rejected draft.
          while (reasons.length < counts.rewrites) reasons.push("unattributed");
          const row: Row = { version, repeat, turn: step, command: input.command_type, ...counts, ms, committed,
            firstPass: committed && counts.writer > 0 && counts.rewrites === 0 && counts.patch === 0,
            replay: false, archive: false, publicOK: false, repairs: repairsFor(trace), reasons, localRepairs,
            outputTokens: trace?.usage?.output_tokens,
            error: committed ? undefined : !result.ok ? result.error.code : turn?.error?.code ?? turn?.phase ?? "not_started" };
          rows.push(row);
          if (reviewing) {
            row.posts = posts;
            row.auditOK = auditRequests(posts, counts.statuses);
          }
          try {
            snapshot = await game.getPlayerState(cid);
            const after = await state();
            await sql.close();
            sql = db.open();
            game = await open();
            const restored = await state();
            const reopened = same(snapshot, await game.getPlayerState(cid)) && same(after, restored) &&
              (!turn || same(turn, await game.getTurn(cid, turn.turn_id)));
            const chosen = turn?.candidates.find(x => x.adopted);
            if (committed && chosen && turn) {
              row.replay = reopened && await new engine.SqliteRepository(sql).transaction(async tx => {
                const stored = await engine.loadCandidate(tx, cid, chosen.candidate_id);
                const events = (await tx.list<{ candidate_id: string; seq: number; event: WorldEvent }>("events", cid))
                  .filter(e => e.candidate_id === chosen.candidate_id).sort((a, b) => a.seq - b.seq).map(e => e.event);
                return same(chosen.blocks, snapshot.latest_blocks) && same(stored.blocks, chosen.blocks) &&
                  same(events, stored.events) && same(stored.result_state, restored) && same(engine.reduceEvents(before, events), restored) &&
                  (input.command_type !== "ooc_question" || same(before, restored));
              });
              row.review = review(route, before, restored, snapshot);
              Object.assign(row, await checkRouteSave(game, snapshot, turn, before, restored, state, apiKey!));
              if ((route === "D" || route === "F") && (!row.review?.unknown || !row.review.noFace)) row.publicOK = false;
            } else row.replay = reopened && !chosen && same(before, restored);
            before = restored;
          } finally {
            log(row);
            if (reviewing) console.log("SNOW_REVIEW " + reviewLine({ offline, ...row, point: snapshot.response_point, prose: publicProse(turn),
              speakers: snapshot.latest_blocks.filter(b => b.kind === "dialogue" || b.kind === "narration").map(b => b.speaker?.display_name ?? b.kind) }, apiKey!));
          }
          if (!row.committed || !row.replay) break;
        }
        log({ version, repeat, route, archive: rows.filter(r => r.version === version && r.repeat === repeat &&
          r.turn.startsWith(route) && r.archive).length === routes[route].length });
      } catch {
        const failure = { version, repeat, route, exception: step };
        log(failure);
        console.log("SNOW_ROUTE_ERROR " + reviewLine(failure, apiKey!));
      } finally { await db.dispose(); }
    }
    await Promise.all(Array.from({ length: limit }, async (_, index) => {
      while (!halted && index < limit && jobs.length) await run(jobs.shift()!);
    }));
    for (const version of engines.keys()) {
      const sample = rows.filter(row => row.version === version);
      const times = sample.map(row => row.ms).sort((a,b) => a - b);
      const summary = { version, turns: sample.length, committed: sample.filter(r => r.committed).length,
        firstPass: sample.filter(r => r.firstPass).length, replay: sample.filter(r => r.replay).length,
        rewrites: sample.reduce((n,r) => n + r.rewrites, 0), patches: sample.reduce((n,r) => n + r.patch, 0),
        p95ms: times[Math.ceil(0.95 * times.length) - 1] };
      console.log(summary);
      log({ summary });
    }
    const target = rounds * engines.size * selected.reduce((n,r) => n + routes[r].length, 0);
    if (halted || rows.length !== target ||
        rows.some(row => !row.committed || !row.replay || !row.archive || !row.publicOK || row.auditOK === false)) throw new Error("Incomplete benchmark. See sanitized JSONL.");
  } finally {
    if (temp && realpathSync(temp) === temp && dirname(temp) === parent && /^\.snow-baseline-[a-z0-9]+$/i.test(basename(temp))) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}, 90 * 60_000);
