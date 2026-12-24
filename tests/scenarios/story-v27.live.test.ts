// Explicit opt-in only. SNOW_V27_SMOKE=all plays six turns with RUN_LIVE_LLM=1.
// SNOW_V27_SQLITE points to the isolated B24 test snapshot. Never use a player save.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { expect, it } from "vitest";
import { STORY_VERSION, type PlayerSnapshot } from "@xueluo/contracts";
import type { WorldState } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime, type DevelopmentGameRuntime } from "@xueluo/engine";
import { advanceStoryClock, getStoryMoment } from "../../packages/engine/src/domain/calendar.js";
import { openingState, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { loadManifestPacks } from "../../packages/engine/src/narrative/manifest-packs.js";
import { charactersPath, createStoryIndex, supplementRulesPath } from "../../packages/engine/src/retrieval/index.js";
import { loadBranch, loadCandidate, loadTurn } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { dynamicTrial } from "../support/dynamic-replay.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { withRecallEncoder } from "../support/recall-encoder.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";
import { readUsage, reviewLine, type Post } from "../support/v2-route-audit.js";

const enabled = process.env.RUN_LIVE_LLM === "1" && !!process.env.SNOW_V27_SMOKE;
const hash = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

it.runIf(enabled)("audits the v28.2 writer, sleep transition, fork and v26.5 continuation", {
  timeout: 40 * 60_000, retry: 0,
}, async () => {
  const key = liveKey();
  if (!key) throw new Error("Missing live credential");
  const index = createStoryIndex(storySource);
  const manifest = (await index.loadManifest())!;
  const supplement = (await index.supplementRules())!;
  const people = await index.fullBook(charactersPath);
  const core = (await Promise.all(manifest.resident.filter(p => p !== charactersPath && p !== supplementRulesPath)
    .map(p => index.fullBook(p)))).join("");
  const entry = (await index.worldbook()).find(e => e.id === "wb_porridge_grievance")!;
  const log = (value: unknown) => console.log("V28.2 " + reviewLine(value, key));
  const groups = ["gate", "porridge", "night", "legacy"].filter(s =>
    process.env.SNOW_V27_SMOKE === "all" || process.env.SNOW_V27_SMOKE?.split(",").includes(s));
  if (!groups.length) throw new Error("Unknown smoke group");
  let prefix: string | undefined;
  let calls = 0;
  await withRecallEncoder(async recallEncoder => {
    for (const group of groups) {
      const db = await createSqliteSandbox();
      const secrets = memorySecrets();
      try {
        if (group === "legacy") {
          const bytes = readFileSync(process.env.SNOW_V27_SQLITE!);
          if (hash(bytes) !== "c21e704f062eac6f037da3eec2af5c53b980b7f722635d72b53e0357902881ee") {
            throw new Error("Expected the isolated v26.5 B24 checkpoint");
          }
          writeFileSync(db.databasePath, bytes, { flag: "wx" });
        }
        let sqlite = db.open();
        const repo = () => new SqliteRepository(sqlite);
        let game: DevelopmentGameRuntime;
        let cid = "", step = "", expected = "";
        let posts: Post[] = [];
        const http = { async request(req: HttpRequest) {
          if (++calls > 15 || req.url !== endpoint + "/chat/completions" || req.method !== "POST" || !req.body) {
            throw new Error("Unexpected live request");
          }
          const { messages, model } = JSON.parse(req.body);
          const [system, user] = messages.map((m: { content: string }) => m.content) as [string, string];
          const role = system.startsWith("【正文生成】") ? "writer" :
            system.startsWith("【局部修正】") ? "patch" : "auxiliary";
          const post: Post = { role, system: system.length, user: user.length, chars: system.length + user.length,
            status: null, ms: 0, input: null, output: null, cached: null };
          posts.push(post);
          if (model !== liveModel || post.chars > 180000) throw new Error("Invalid wire budget or model");
          if (role === "writer") {
            const trace = await game.getLastTurnTrace(cid);
            const data = JSON.parse(user);
            const split = system.indexOf("\n\n#4a 当前时段台本\n");
            const digest = hash(system.slice(0, split));
            prefix ??= digest;
            const list = trace?.active_packs ?? [];
            const files = manifest.stages[expected]!;
            const active = (await Promise.all(files.map(async p => "<!-- " + p + " -->\n" + await index.fullBook(p)))).join("\n");
            const porridge = (data.原著考据摘录 ?? []).filter((r: { 摘录: string }) => r.摘录 === entry.content).length;
            const valid = trace?.raw_system === system && trace.raw_user === user && trace.static_core_characters === core.length + people.length &&
              trace.context_mode === "segmented" && !trace.recalled_packs?.length && same(list, [expected, ...files]) &&
              system.includes(people) && split > 0 && system.slice(0, split).endsWith(core) && prefix === digest &&
              system.endsWith("#4a 当前时段台本\n" + active) && !system.includes(supplement) &&
              user.split(JSON.stringify(supplement)).length === 2 && (group !== "porridge" || porridge === 1);
            log({ step, list, digest, porridge, valid, recent: data.近期经过?.length });
            if (!valid) throw new Error("Writer preflight failed");
          }
          const started = performance.now();
          try {
            const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
              signal: req.signal, redirect: "error" });
            post.status = res.status;
            const text = await res.text();
            readUsage(post, text, system, user);
            return { status: res.status, headers: { "retry-after": res.headers.get("retry-after") ?? "" }, text };
          } finally {
            post.ms = Math.round(performance.now() - started);
            log({ step, ...post });
          }
        } };
        const open = () => createDevelopmentGameRuntime({ sqlite, http, secrets, storySource, recallEncoder });
        const branch = (bid: string) => repo().transaction(tx => loadBranch(tx, cid, bid));
        const packs = async (state: WorldState) => (await loadManifestPacks(index, manifest, state)).packs.activePacks;
        let start: PlayerSnapshot | undefined;
        if (group === "night") {
          // Offline anchor for backtracking, before the three model-generated turns.
          const state: WorldState = { ...advanceStoryClock(openingState(), 5 * 1440 + 350),
            intro_pending: false, gate_queue: false, location: "city_street",
            host: { maps: [], notes: [], story_flags: ["first_dream_done", "gate_settled", "theatre_done", "dance_done"], closed_day: 14 } };
          state.scene.location_label = "客店客房";
          const anchor = await createFixtureRuntime({ sqlite, secrets, storySource, http: offlineHttp,
            narrator: { async propose() { return { blocks: [{ kind: "narration", text:
              "你已回到客店的单间，门闩已落。你今天没去赴宴，扬州的旧梦也早已经历过了。窗外夜深，还有一刻不到便是子正。" }],
              events: [], sources: [], ruling: { minutes: 0 }, response_point: { type: "free_action" } }; } } }, state);
          const seed = await anchor.createCampaign({});
          const turn = await submit(anchor, seed, { command_type: "player_action", payload: { text: "我在灯下理好稿子。" } });
          await waitTurn(anchor, seed.campaign_id, turn.turn_id!, row => row.phase === "committed");
          start = await anchor.getPlayerState(seed.campaign_id);
        }
        if (group === "legacy") {
          const [row] = await sqlite.query<{ campaign_id: string; payload: string }>("SELECT * FROM xl_branches WHERE rowid=1");
          cid = row!.campaign_id;
          const old = JSON.parse(row!.payload);
          expect(old.history).toHaveLength(24);
          expect(old.state.host.closed_day).toBeUndefined();
          game = await open();
          start = await game.getPlayerState(cid);
          const migrated = await branch(start.branch_id);
          expect(same(old.state, migrated.state) && same(old.history, migrated.history)).toBe(true);
          log({ group, version: start.story_version, history: migrated.history.length, unchanged: true,
            milestone: migrated.state.calendar?.milestones.player_first_sleep });
          expect(start.story_version).toBe(STORY_VERSION);
        } else game = await open();
        await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key });
        if (group === "gate" || group === "porridge") {
          start = (await submit(game, await game.createCampaign({}), { command_type: "confirm_intro", payload: {} })).snapshot;
        }
        if (group === "porridge") {
          const { ctx } = await dynamicTrial("opening");
          ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "白粥" } };
          const { writer } = await buildStoryContext(index, ctx);
          expect(writer.segments.some(s => s.kind === "lore_excerpt" && s.text === entry.content)).toBe(false);
          log({ step: "preview", system: writer.system.length, user: writer.user.length, porridge: 0 });
        }
        cid = start!.campaign_id;
        const bid = start!.branch_id;
        const before = await branch(bid);
        async function play(label: string, at: string, text: string) {
          step = label;
          expected = at;
          posts = [];
          const snapshot = await game.getPlayerState(cid);
          const sent = await submit(game, snapshot, { command_type: "player_action", payload: { text } });
          const id = sent.turn_id!;
          const deadline = performance.now() + 600000;
          let turn = await game.getTurn(cid, id);
          while (["accepted", "generating", "decision_locked_pending_narration"].includes(turn.phase)) {
            if (performance.now() > deadline) throw new Error(step + " timed out");
            await sleep(120);
            turn = await game.getTurn(cid, id);
          }
          const trace = await game.getLastTurnTrace(cid);
          const snap = await game.getPlayerState(cid);
          const saved = await branch(bid);
          const active = await packs(saved.state);
          const clean = !/closed_day|stage\/closed|常驻\/|详本\/|简本\/|后日谈\/|索引\/装载|本轮事件核对/u.test(JSON.stringify([snap, turn]));
          log({ step, phase: turn.phase, code: turn.error?.code, active, clock: getStoryMoment(saved.state),
            closed: saved.state.host?.closed_day, firstPass: posts.filter(p => p.role !== "auxiliary").length === 1 && !trace?.repair_attempts?.length,
            repairs: trace?.repair_attempts?.map(r => [r.stage, r.reason,
              r.reason.includes("closed_day") ? r.raw_output?.slice(0, 750) : undefined]), clean,
            text, point: snap.response_point, prose: snap.latest_blocks.filter(b => b.kind === "narration" || b.kind === "dialogue").map(b => b.text) });
          expect(turn.phase).toBe("committed");
          expect(clean && posts.some(p => p.role === "writer" && p.status === 200)).toBe(true);
          await sqlite.close();
          sqlite = db.open();
          game = await open();
          const replay = await repo().transaction(async tx => {
            const parent = await loadTurn(tx, cid, id);
            const record = await loadCandidate(tx, cid, turn.candidates.find(c => c.adopted)!.candidate_id);
            return same(reduceEvents(parent.parent_state, record.events), saved.state);
          });
          const reopened = same(saved, await branch(bid)) && same(snap, await game.getPlayerState(cid));
          const fk = (await sqlite.query("PRAGMA foreign_key_check")).length;
          log({ step, reopened, replay, fk });
          expect(reopened && replay && !fk).toBe(true);
          return active[0];
        }
        if (group === "gate") await play(group, "10/9", "我不去偷听，拢紧衣襟，随队往前挪，等官差问话。");
        if (group === "porridge") await play(group, "10/9", "我仍在队里等，只在心里想起从前打翻了那碗白粥的事，不开口。");
        if (group === "night") {
          expect(await play("midnight", "15/14", "我不睡，坐在客房灯下校稿，过了子正到二月十六日零点一刻就停笔。")).toBe("16/14");
          expect(await play("sleep", "16/14", "我现在熄灯上床，踏踏实实睡完十五这一夜，一觉睡到二月十六日卯正天亮醒来。先停在醒来的时候。")).toBe("16/15");
          await play("morning", "16/15", "我起身披衣，走到房间窗前，看看外头的晨光。");
          const original = await branch(bid);
          const fork = await submit(game, await game.getPlayerState(cid), { command_type: "backtrack_to_turn",
            payload: { turn_id: before.head_turn_id! } });
          const reset = await branch(fork.snapshot.branch_id);
          const restored = await packs(reset.state);
          const intact = same(original, await branch(bid));
          log({ step: "fork", restored, intact });
          expect(fork.snapshot.branch_id !== bid && same(reset.state, before.state) && intact).toBe(true);
          expect(restored[0]).toBe("15/14");
          expect(restored).toContain("简本/偏院预告.md");
          expect(restored).not.toContain("详本/16.md");
        }
        if (group === "legacy") {
          expect(await play(group, "14/12", "我给翩翩添了些茶，笑问她：「还记得那裁缝铺剪子裁衣裳的声音，我打了个什么比方？」")).toBe("14/12");
        }
      } finally { await db.dispose(); }
    }
  });
});
