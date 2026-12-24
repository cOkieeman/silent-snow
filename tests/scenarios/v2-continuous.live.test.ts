// RUN_LIVE_LLM=1 SNOW_V2_LONG=1. Optionally provide a JSON map of player
// text by A1..B26 (SNOW_V2_ACTIONS). A null entry waits for the next input.
// Only the current action is submitted. There is no scripted narrator.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { it } from "vitest";
import type { StoryBlock } from "@xueluo/contracts";
import type { WorldEvent } from "@xueluo/contracts/internal";
import type { HttpRequest, RecallEncoder } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime, type DevelopmentGameRuntime } from "@xueluo/engine";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { maxNarrativePromptCharacters } from "../../packages/engine/src/narrative/context-builder.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";
import { loadBranch, loadCandidate, loadTurn } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, storySource, submit } from "../support/game.js";
import { hasRecallModel, withRecallEncoder } from "../support/recall-encoder.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";
import { auditRequests, checkRouteSave, readRouteHistory, inspectWriter, publicProse, readUsage, reviewLine, type Post } from "../support/v2-route-audit.js";

import { ageForCompaction, inspectLedger, probes, reserve, restore, seedMismatch, type Probe } from "../support/convergence-097.js";
import { readReviewTurn } from "../../packages/engine/src/runtime/review-history.js";
import { compactMemory } from "../../packages/engine/src/narrative/memory-compaction.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";

const focused = process.env.RUN_LIVE_LLM === "1" && !!process.env.SNOW_097;
const live = !focused && process.env.RUN_LIVE_LLM === "1" && process.env.SNOW_V2_LONG === "1";
const scripts = {
  A: [
    "我不凑过去听。拢紧衣襟，跟着队伍往前走，等守卫叫我。",
    "我答道：「小生方知宥，从扬州来。」",
    "我照吩咐走到桌旁，暂不多问。等送人的板车，留心官道上的动静。",
    "我问守卫：「官爷，送留观的人坐哪辆车？」若他指给我，我就照他说的上那辆车，随车去痘神庙。",
  ],
  B: [
    "我对翩翩说：「裁缝铺的剪子落在绸缎上，像蚕吃叶子。你听听，这比方好不好？」",
    "我问翩翩：「咱们各留一句作记。我说，灯火小，也照得见归路。你的那一句呢？」",
    "我问翩翩：「有不用的碎布头么？借我一块作书签，下回还你。」她若肯给，我便当面接过，收进袖中。",
    "我答翩翩：「我写的叫《狮驼国》，如今只有上半部。明日辰初，咱们在这庙门外碰头，我带两页稿子来念给你听，顺便还你书签，可好？」",
    "我向翩翩改口道：「赶早怕耽搁你，改在明日巳初，地方不变，辰初那一趟便作罢。若你出门不便，也可换个稳妥去处。行么？」",
    "我笑答翩翩：「是啊，先卖个关子。你再说一遍，明儿我几时到哪儿等？我怕记岔了。」",
    "我向翩翩道别，独自去庙外近旁能落脚的客店歇下。今晚我就住下睡觉，睡到二月十三早上辰初起身，若有事叫醒我便先停。",
    "我起身洗漱，带上那两页稿子和借来的绢帕，独自离店走到附近街市，看一看早市，留神时辰。",
    "我沿街走一段，找找卖热汤的摊子，问摊主两碗汤要多少钱。",
    "我站在摊边，想起初到永定门时排队等守卫查验的光景。只看看眼前来来往往的车马。",
    "我喝了汤，把两只碗送还摊主，再回檐下，把带来的两页《狮驼国》念给翩翩听，念完便问：「这开头你听着怎样？」",
    "我把夹在稿里的绢帕一角轻轻抽出来，双手递还翩翩。「说好今日还你。你瞧，没沾墨吧？」",
    "我答翩翩：「后来他循着井底的暗渠，摸到了城外，天亮才见着人烟。明日戌初，咱们在前门大街茶铺里歇歇脚，我接着给你讲，可好？若你得另择地方时辰，就听你的。」",
    "我答翩翩：「好，明日让你听个够。就约在前门大街东头第一家茶铺，戌初，我先去候着。」我和她道别，独自离开庙门，去前门大街东头认认茶铺。",
    "我在街口停下，认清招牌，顺着前门大街走到一处书摊前，只看看有什么书卖，先不买。",
    "我向摊主道了声谢，问他：「我想在这街上借宿一晚，哪家客店干净、夜里又安静些？」站在油布棚下听他指路。",
    "我谢过摊主，往东头的德源客店走。想着昨夜梦里可有些什么，只在心里回想，不拿梦当真。到了柜前问一声：「还有清静的空房么？」",
    "我现在在哪里，今天已经还过什么东西？只按我亲眼所见回答。",
    "我对掌柜说：「先住一晚，就要后头那间，热水不必了。」付十文住下，自个儿在房里看稿、用饭，天黑便睡。睡到二月十四早晨再起，若有人来找我就先停。",
    "我梳洗用过早饭，收好稿子，出门沿着前门大街散散步。白日里看看街市，在外头吃了午饭，慢慢逛到酉初，遇上要紧事先停。",
    "我看看天色，到前门大街东头那家挂旧灯笼的茶铺，进门问掌柜要壶热茶，拣张靠门能看见街面的桌子坐好。等到酉正，若先遇见翩翩就停。",
    "我坐在靠门的桌旁慢慢饮茶，等到戌初。若看见翩翩进门，便起身向她招手，轻声道：「这边，给你留着座。」",
    "我给她斟了碗热茶，笑道：「可不能叫你白跑一趟。昨日说到那商人重见天日，谁知他一出城，脚下头一个村子里，竟家家户户都供着他的牌位。你猜他先去问谁？」",
    "我笑道：「他也这样想的。庙祝开了门，却把他往供桌底下一推，悄悄说，别出声，外头又来了一个你。」我停一停，只看她怎么接。",
    "我压低声音：「外头那人鞋底干干净净，倒是他自己，脚下没影子。」我望着她笑了笑。「我若再往下讲，你今晚还睡得好么？」",
    "我想起在痘神庙檐下跟翩翩打比方那回。我把什么比作什么来着？她听了是什么反应？我只在心里回想。",
  ],
};

async function playerText(step: string, fallback: string) {
  const file = process.env.SNOW_V2_ACTIONS;
  if (!file) return fallback;
  for (let n = 0; n < 1800; n++) {
    const text = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""))[step];
    if (text === undefined) return fallback;
    if (typeof text === "string" && text.trim()) return text;
    if (!n) console.log("AWAIT_INPUT " + step);
    await sleep(500);
  }
  throw new Error("Missing action " + step);
}

type Evidence = { match: string; 谈话发生地点?: string; 谈话发生时间?: string; blocks: { 轮次: number; text: string; kind: string; speaker?: string }[] };
type Request = Post & {
  thinking?: string; maxTokens?: number;
  dynamic?: number; ledger?: ReturnType<typeof inspectLedger>; issue?: unknown;
  seed?: Pick<ReturnType<typeof seedMismatch>, "original" | "injected">;
  hash?: string; sameSystem?: boolean; compact?: boolean; batch?: unknown; result?: string;
  cards?: { 共同经过: string; 原话锚点?: string[] }[]; notes?: string[]; evidence?: Evidence[];
  evidenceInRecent?: boolean; evidenceInOtherFields?: boolean; complete?: boolean;
};

function rejectedProse(raw?: string) {
  if (!raw) return;
  try {
    const draft = decodeModelOutput(raw, false);
    if (draft && typeof draft === "object" && "blocks" in draft && Array.isArray(draft.blocks)) {
      return draft.blocks.flatMap(b => ["narration", "dialogue", "ooc_answer"].includes(b?.kind) &&
        typeof b.text === "string" ? [b.text] : []);
    }
  } catch { /* Malformed replies are identified by the trace reason. */ }
}

async function play(section: "A" | "B", key: string, local: RecallEncoder, probeGroup?: Probe) {
  const db = await createSqliteSandbox();
  const log = (row: unknown) => console.log("V2_LONG " + reviewLine(row, key));
  const previous = probeGroup === "P3" ? restore("B7", db.databasePath) : undefined;
  const latest = previous && restore("B23", db.databasePath);
  let sql = db.open();
  let seeded = false;
  const secrets = memorySecrets();
  let game: DevelopmentGameRuntime;
  let cid = "";
  let prior: StoryBlock[] = [];
  let posts: Request[] = [];
  let batches = 0;
  let previousSystem = "";
  let gate = "";
  const encoder: RecallEncoder = { encode(texts, signal) { batches++; return local.encode(texts, signal); } };
  const http = { async request(req: HttpRequest) {
    if (req.url !== endpoint + "/chat/completions" || req.method !== "POST" || !req.body) throw new Error("Unexpected request");
    const { messages, thinking, max_tokens } = JSON.parse(req.body);
    const system: string = messages[0].content;
    const user: string = messages[1].content;
    const compact = system.startsWith("【分日整理】");
    const role = compact || system.startsWith("【协议提取】") ? "auxiliary" :
      system.startsWith("【局部修正】") ? "patch" : "writer";
    const p: Request = { role, system: system.length, user: user.length, chars: system.length + user.length,
      status: null, ms: 0, input: null, output: null, cached: null };
    posts.push(p);
    if (p.chars > maxNarrativePromptCharacters) throw new Error("Over request budget");
    if (compact) { p.compact = true; p.batch = JSON.parse(user); }
    if (probeGroup && role === "auxiliary" && !compact) {
      p.ledger = inspectLedger(user);
      p.thinking = thinking?.type;
      p.maxTokens = max_tokens;
    }
    if (role === "writer") {
      p.writer = inspectWriter(system, user, await game.getLastTurnTrace(cid), prior);
      p.hash = createHash("sha256").update(system).digest("hex");
      p.sameSystem = previousSystem === system;
      previousSystem = system;
      gate ||= system;
      const { 分日情节纪要, 幕后人物记忆, 旧事原文, 近期经过, ...other } = JSON.parse(user);
      if (probeGroup) p.dynamic = [other.本轮叙事核对, other.这一幕的注意处].flat().join("").length;
      p.cards = 分日情节纪要?.记录;
      p.notes = 幕后人物记忆?.她的心境;
      p.evidence = 旧事原文;
      if (p.evidence) {
        const quoted = p.evidence.flatMap(group => group.blocks.filter(b => b.kind === "dialogue"));
        p.evidenceInRecent = quoted.some(b => JSON.stringify(近期经过).includes(b.text));
        p.evidenceInOtherFields = quoted.some(b => JSON.stringify({ ...other, 分日情节纪要, 幕后人物记忆 }).includes(b.text));
      }
    }
    const start = performance.now();
    try {
      if (probeGroup) reserve("post", probeGroup);
      const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: req.signal, redirect: "error" });
      p.status = res.status;
      let text = await res.text();
      readUsage(p, text, system, user);
      if (res.ok) {
        try {
          const choice = JSON.parse(text).choices?.[0];
          p.complete = choice?.finish_reason === "stop";
          if (p.ledger) p.issue = JSON.parse(choice.message.content).ledger_issue;
          if (probeGroup === "P2" && !seeded && p.complete && role === "writer") {
            const { text: edited, ...audit } = seedMismatch(text);
            p.seed = audit;
            seeded = true;
            text = edited;
          }
          if (compact && typeof choice?.message?.content === "string") p.result = choice.message.content;
        } catch { /* Provider handles malformed JSON. */ }
      }
      return { status: res.status, headers: { "retry-after": res.headers.get("retry-after") ?? "" }, text };
    } finally { p.ms = Math.round(performance.now() - start); }
  } };
  const open = () => createDevelopmentGameRuntime({ sqlite: sql, secrets, http, storySource, recallEncoder: encoder });
  const failures: string[] = [];
  const verify = (ok: unknown, name: string) => { if (!ok) failures.push(name); };
  try {
    game = await open();
    await game.saveModelConfig({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key });
    let snap = latest ? await game.getPlayerState(latest.campaign_id) : section === "A" ? (await submit(game, await game.createCampaign({}), { command_type: "confirm_intro", payload: {} })).snapshot :
      await game.createCustomCheckpointCampaign({ month: 2, day: 12, time_of_day: "16:30", location: "pox_temple",
        location_label: "痘神庙前殿檐下", identity_known: true, visibility: "face_to_face", relationships: "none",
        milestones: { player_first_sleep: true, recognized_pianpian: true },
        opening_premise: "你昨日已与林翩翩相认，今晨复查看来热退，获准自由出入。眼下你们在痘神庙前殿檐下说话，你还没有约定下一步。" +
          (probeGroup === "P1" ? "翩翩很想听你的新故事。她明日辰初要吃药，若由她来选，她想提午后。巳初她也有空。" : "") });
    cid = snap.campaign_id;
    const bid = snap.branch_id;
    const repo = () => new SqliteRepository(sql);
    const branch = (id = cid, fork = bid) => repo().transaction(tx => loadBranch(tx, id, fork));
    const state = async (id = cid) => (await branch(id)).state;
    let early: Awaited<ReturnType<typeof branch>> | undefined;
    if (previous && latest) {
      if (previous.campaign_id !== latest.campaign_id || previous.history.length !== 8 || latest.history.length !== 24 ||
          !previous.history.every((v, i) => same(v, latest.history[i])) || !same(await branch(), latest)) throw Error("Checkpoint prefix");
      early = previous;
    }
    let modelCard = false;
    let planId: string | undefined;
    const short = probeGroup && probeGroup !== "P3" ? probes[probeGroup] : undefined;
    for (const [index, fallback] of (short ?? scripts[section]).entries()) {
      if (latest && index < 23) continue;
      const step = (short ? probeGroup + "." : section) + (index + 1);
      const text = short ? fallback : await playerText(step, fallback);
      if (probeGroup) reserve("turn", probeGroup);
      const ooc = step === "B18";
      posts = [];
      batches = 0;
      const history = await readRouteHistory(game, cid, bid);
      prior = history.blocks;
      const before = await state();
      const start = performance.now();
      let input = command(snap, { command_type: ooc ? "ooc_question" : "player_action", payload: { text } });
      let tid = "", rolls = 0, recovery = 0, setup = 0;
      const repairs: unknown[] = [];
      const errors: string[] = [];
      for (;;) {
        const submitted = await game.submitCommand(cid, input);
        if (!submitted.ok || !submitted.turn_id || (tid && tid !== submitted.turn_id)) {
          throw new Error(step + " rejected " + (submitted.ok ? "turn changed" : submitted.error.code));
        }
        tid = submitted.turn_id;
        let turn = await game.getTurn(cid, tid);
        while (["accepted", "generating", "decision_locked_pending_narration"].includes(turn.phase)) {
          if (performance.now() - start > 900_000) throw new Error(step + " timed out");
          await sleep(100);
          turn = await game.getTurn(cid, tid);
        }
        snap = await game.getPlayerState(cid);
        const trace = await game.getLastTurnTrace(cid);
        if (trace?.turn_id === tid && input.command_type !== "select_specialty") {
          for (const { stage, attempt, reason, raw_output } of trace.repair_attempts ?? []) {
            repairs.push({ stage, attempt, reason, rejected_prose: rejectedProse(raw_output) });
          }
        }
        if (turn.phase === "committed") break;
        if (turn.phase === "needs_character_setup" && !setup) {
          setup++;
          input = command(snap, { command_type: "select_specialty", payload: { specialty_key: "writing" } });
        } else if (turn.phase === "awaiting_decision_confirmation" && turn.decision && !rolls) {
          rolls++;
          input = command(snap, { command_type: "confirm_decision_gm_roll", payload: { decision_id: turn.decision.decision_id } });
        } else if (!probeGroup && turn.phase === "failed" && snap.allowed_commands.includes("regenerate_latest") && !recovery &&
            !posts.some(p => p.status === 401 || p.status === 403)) {
          verify(same(await state(), setup ? reduceEvents(before, [{ type: "specialty_selected", specialty: "writing" }]) : before),
            step + " rollback");
          errors.push(turn.error?.code ?? turn.phase);
          recovery++;
          input = command(snap, { command_type: "regenerate_latest", payload: { turn_id: tid } });
        } else {
          log({ step, text, posts, repairs, errors, phase: turn.phase, code: turn.error?.code });
          throw new Error("Stopped at " + step + " " + turn.phase);
        }
      }
      const ms = Math.round(performance.now() - start);
      const trace = await game.getLastTurnTrace(cid);
      const saved = await game.getTurn(cid, tid);
      const adopted = saved.candidates.find(c => c.adopted);
      if (!adopted) throw new Error(step + " missing candidate");
      const after = await state();
      await sql.close();
      sql = db.open();
      game = await open();
      const reopened = same(after, await state()) && same(saved, await game.getTurn(cid, tid)) && same(snap, await game.getPlayerState(cid));
      const { replay, changes } = await repo().transaction(async tx => {
        const turn = await loadTurn(tx, cid, tid);
        const record = await loadCandidate(tx, cid, adopted.candidate_id);
        const events = (await tx.list<{candidate_id: string; seq: number; event: WorldEvent}>("events", cid))
          .filter(e => e.candidate_id === adopted.candidate_id).sort((a, b) => a.seq - b.seq).map(e => e.event);
        return { replay: reopened && same(record.blocks, snap.latest_blocks) && same(record.blocks, adopted.blocks) &&
          same(events, record.events) && same(record.result_state, after) && same(reduceEvents(turn.parent_state, events), after) &&
          (!ooc || same(before, after)), changes: events.flatMap(e => e.type === "host_recorded" ? [e.change] : []) };
      });
      const { publicOK, archive } = await checkRouteSave(game, snap, saved, before, after, state, key);
      const auditOK = auditRequests(posts, posts.map(p => p.status ?? 0));
      const written = posts.filter(p => p.writer);
      const writer = written.at(-1);
      const patch = posts.filter(p => p.role === "patch").length;
      const rewrites = Math.max(0, written.filter(p => p.complete).length - 1 - rolls);
      const change = changes.find(c => c.episode_recap);
      const card = change?.episode_recap;
      const reflection = change?.reflection_notes;
      if (step === "B24" && card) {
        const extraction = posts.filter(p => p.compact && p.complete).at(-1);
        if (extraction?.result) {
          const result = decodeModelOutput(extraction.result) as { shared: string; pianpian_reflection?: string; anchors?: string[]; anchor_ids?: string[] };
          // Decode references independently from the live POST, not from the saved recap.
          const batch = extraction.batch as { turn: number; fixed?: boolean; ledger?: boolean; shared: string; blocks: {seq: number; text: string}[] }[];
          const byId = new Map(batch.flatMap(row => row.blocks.map(b => [row.turn + "." + b.seq, b.text] as const)));
          const anchors = result.anchor_ids?.map(id => byId.get(id)) ?? result.anchors;
          if (result.anchor_ids) verify(!result.anchors && new Set(result.anchor_ids).size === result.anchor_ids.length &&
            result.anchor_ids.every(id => byId.has(id)), step + " anchor references");
          // Legacy batches carry verbatim fixed lines. A typed batch carries
          // only a flag; its authority is the adopted event, not the model.
          const fixed = batch.filter(row => row.fixed);
          const modelText = fixed.length && result.shared === "本段无新增共同见闻" ? [] : [result.shared];
          const expected = [...modelText, ...fixed.map(row => row.shared.replace(/([。！？])；/gu, "$1"))].join("\n");
          const typed = batch.filter(row => row.ledger);
          let scheduleOK = fixed.every(row => !row.blocks.length && !!row.shared) && expected === card.shared;
          if (typed.length) {
            const ctx = await repo().transaction(tx => readReviewTurn(tx, cid, bid, tid));
            let pos = 0;
            scheduleOK = typed.every(row => {
              const moment = ctx.history_moments?.find(m => m.turn_index === row.turn);
              const plans = moment?.records?.flatMap(record => record.appointments ?? []) ?? [];
              return plans.length > 0 && plans.every(plan => {
                const at = card.shared.indexOf(plan.note, pos);
                if (at < 0) return false;
                pos = at + plan.note.length;
                return true;
              });
            });
          }
          if (latest) {
            const counteroffer = card.shared.indexOf("午后");
            scheduleOK &&= typed.length > 0 && counteroffer > 0 && card.shared.indexOf("巳初", counteroffer) > counteroffer &&
              ["剪子", "剪刀", "蚕", "借你的光", "灯火"].some(term => card.shared.slice(0, counteroffer).includes(term));
          }
          modelCard = scheduleOK && card.shared.length <= 260 &&
            (!anchors || same(anchors, card.anchors ?? [])) && same(after.host?.episode_recaps?.at(-1), card);
          if (reflection?.length) verify(result.pianpian_reflection === reflection[0] &&
            after.reflection.includes(reflection[0]!), step + " saved reflection");
          verify((card.anchors ?? []).every(a => prior.some(b => b.kind === "dialogue" && b.speaker?.identity_confirmed && b.speaker.speaker_id === "pianpian" &&
            b.text.includes(a))), step + " anchors");
        }
      }
      if (step === "B7") early = await branch();
      if (step === "B24") verify(modelCard, step + " grounded recap");
      let injected;
      if (step === "B25" || step === "B26") {
        // A missing private reflection warrants review of the public interaction.
        // A saved reflection must still survive reload and prompt assembly.
        const stored = before.host?.episode_recaps?.at(-1);
        const note = before.reflection.at(-1);
        const recap = stored && writer?.cards?.some(c => c.共同经过 === stored.shared &&
          same(c.原话锚点 ?? [], stored.anchors ?? []));
        const mood = note && writer?.notes?.includes(note);
        injected = { recap: recap ?? null, reflection: mood ?? null };
        if (stored) verify(recap, step + " injected recap");
        if (note) verify(mood, step + " injected reflection");
      }
      let probe;
      if (step === "B26") {
        const opening = prior.find(p => p.kind === "player_action");
        const firstReply = prior.find(p => p.candidate_id === opening?.candidate_id && p.kind === "dialogue" &&
          p.speaker?.identity_confirmed && p.speaker.speaker_id === "pianpian");
        const target = firstReply?.text;
        // Judge the meaning and reaction against the adopted scene, including
        // gestures or silence. Retrieval strategy and literal overlap are diagnostics.
        const scene = prior.filter(p => opening && p.candidate_id === opening.candidate_id &&
          (p.kind === "dialogue" || p.kind === "narration"));
        const recalled = publicProse(saved);
        const hit = writer?.evidence?.find(e => e.blocks.some(b => b.轮次 === 2 &&
          scene.some(p => p.kind === b.kind && p.text === b.text)));
        verify(opening && scene.length && recalled.length, step + " review material");
        probe = { review: "pending", opening: opening?.text, scene: scene.map(p => [p.speaker?.display_name, p.text]),
          compare: ["B1", "B3", "B6", "B12", "B14", "B18", "B26"],
          visibility: before.visibility, hit: !!hit, match: hit?.match, recent: writer?.evidenceInRecent,
          verbatim: !!target && recalled.some(line => line.includes(target)) };
        if (latest && hit) verify(hit.谈话发生地点 === "痘神庙前殿檐下" && !!hit.谈话发生时间, "B26 location");
      }
      verify(replay && archive && auditOK && publicOK, step + " integrity");
      log({ step, text, posts, ms, rolls, setup, recovery, errors, repairs, batches, rewrites, patch,
        firstPass: !recovery && !rewrites && !patch, historyBlocks: prior.length, committed: saved.phase === "committed", reopened, replay, archive, publicOK, auditOK,
        scene: snap.scene_meta, time: after.calendar?.clock, point: snap.response_point, inventory: after.inventory, visibility: after.visibility,
        active: trace?.active_packs, recalled: trace?.recalled_packs, omitted: trace?.omitted_packs, omittedHistory: trace?.history_omitted,
        gateSame: section === "A" ? gate === previousSystem : undefined, card, reflection, modelCard, injected, probe,
        ...(probeGroup && { versions: changes.flatMap(c => c.appointments ?? []), savedPlans: after.host?.appointments }),
        witnessed: changes.flatMap(c => c.memories?.filter(m => m.shared && m.npc === "pianpian").map(m => m.fact) ?? []),
        prose: publicProse(saved), dialogue: adopted.blocks.filter(b => b.kind === "dialogue").map(b => [b.speaker?.display_name, b.text]) });
      if (probeGroup === "P2" && index === 0) {
        const review = posts.find(p => p.ledger);
        const issue = review?.issue as { kind?: string } | undefined;
        verify(review?.thinking === "disabled" && review.maxTokens === 1280, "bounded review");
        verify(seeded && issue?.kind === "proposal_marked_agreed" && JSON.stringify(repairs).includes("ledger mismatch") &&
          !after.host?.appointments?.some(a => a.stage === "agreed"), "injected mismatch");
      }
      if (probeGroup === "P1") {
        const versions = changes.flatMap(c => c.appointments ?? []);
        const plan = index === 0 ? versions[0] : versions.at(-1);
        planId ??= plan?.id;
        const names = index === 1 ? ["pianpian", "林翩翩", "翩翩"] : ["zhiyou", "方知宥", "知宥"];
        verify(plan && plan.id === planId && plan.stage === (index + 1 === short?.length ? "agreed" : "proposed") &&
          names.includes(plan.proposer ?? ""), step + " proposal");
      }
      if (probeGroup === "P1" && index + 1 === short?.length) {
        const savedPlan = after.host?.appointments?.find(a => a.id === planId);
        verify(savedPlan?.stage === "agreed" && savedPlan.at?.date.month === 2 && savedPlan.at.date.day === 13 &&
          savedPlan.at.minute_of_day === 540, "agreed time in SQLite");
        const ctx = await repo().transaction(async tx => ageForCompaction(await readReviewTurn(tx, cid, bid, tid),
          await loadCandidate(tx, cid, adopted.candidate_id)));
        const models = createModelService(http, secrets);
        const settings = await models.save({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key }, null);
        posts = [];
        const result = await compactMemory(ctx, new Set(), (system, user, signal) =>
          models.generate(settings, system, user, signal, "json", "extractor", undefined, { shortDeadline: true }));
        log({ step: "P1.compaction", result, posts });
        const timeline = result?.episode_recap.shared ?? "";
        verify(timeline.length <= 260 && /知宥提议.*辰初.*翩翩提议.*(?:午后|下午|未时|未初|未正).*现有约定.*巳初/su.test(timeline), "version chain");
      }
    }
    if (short) return failures;
    if (section === "B" && early?.head_turn_id) {
      const original = await branch();
      const fork = (await submit(game, snap, { command_type: "backtrack_to_turn", payload: { turn_id: early.head_turn_id } })).snapshot;
      const split = await branch(cid, fork.branch_id);
      const rewind = fork.branch_id !== bid && same(split.history, early.history) && same(split.state, early.state) &&
        !split.state.host?.episode_recaps?.length && !split.state.reflection.length && same((await branch()).state, original.state);
      log({ section, rewind, modelCard, before: [original.state.host?.episode_recaps?.length ?? 0, original.state.reflection.length],
        after: [split.state.host?.episode_recaps?.length ?? 0, split.state.reflection.length] });
      verify(rewind, "B7 rewind");
    } else verify(section === "A", "B7 checkpoint");
    return failures;
  } finally { await db.dispose(); }
}

it.runIf(live)("plays the gate and one 26-turn campaign with actual episode extraction and recall", {
  timeout: 120 * 60_000, retry: 0,
}, async () => {
  const key = liveKey();
  if (!key || !hasRecallModel) throw new Error("Missing live model or local recall weights");
  await withRecallEncoder(async encoder => {
    const section = process.env.SNOW_V2_SECTION;
    if (section && section !== "A" && section !== "B") throw new Error("Unknown replay section");
    const failures = [...(section !== "B" ? await play("A", key, encoder) : []),
      ...(section !== "A" ? await play("B", key, encoder) : [])];
    if (failures.length) throw new Error("Unmet checks " + failures.join(", "));
  });
});

it.runIf(focused)("runs just the requested 0.9.7 probe on Flash", { timeout: 600_000, retry: 0 }, async () => {
  const name = process.env.SNOW_097;
  const key = liveKey();
  if (!key || !hasRecallModel || liveModel !== "deepseek-flash" || (name !== "P1" && name !== "P2" && name !== "P3"))
    throw Error("Unknown probe or missing Flash configuration");
  await withRecallEncoder(async encoder => {
    const failures = await play("B", key, encoder, name);
    if (failures.length) throw Error("Unmet checks " + failures.join(", "));
  });
});
