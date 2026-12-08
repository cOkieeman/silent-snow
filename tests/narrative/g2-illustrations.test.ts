import { expect, it, describe } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PlayerSnapshotSchema, STORY_VERSION, type StoryBlock } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { approveCues } from "../../packages/engine/src/domain/presentation.js";
import { illustrations, type IllustrationId } from "../../packages/engine/src/domain/scene-illustrations.js";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { buildStoryContext, createFixedNarrator } from "../../packages/engine/src/narrative/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { createDevelopmentGameRuntime, createGameRuntime } from "@xueluo/engine";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";
import { deferred, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";

const root = resolve(`哀鸿·雪落无声_${STORY_VERSION}`);
const index = createStoryIndex({ readText: path => readFile(resolve(root, path), "utf8") });
function at(location: WorldState["location"], day: number, hour = 14): WorldState {
  const base = openingState();
  const clock = storyMoment(2, day, hour);
  const calendar = { ...calendarFor(base), clock };
  return { ...base, location, scene: { ...base.scene, ...describeStoryMoment(clock) }, calendar,
    visibility:"face_to_face", identity_known:true, intro_pending:false, gate_queue:false };
}
const palace = at("prince_residence", 15, 16.5);
const outside = at("outside_beijing", 27);
const escaped: WorldState = { ...outside, visibility: "offstage", ending: { ...endingFor(outside), left_estate: true, departed_via: "gate",
  together: true, zhiyou_alive: true, health: "risk_resolved", outcome: "HE", phase: "afterword" } };
const samples: Record<IllustrationId, { state: WorldState; text: string; evidence: string; blocked: WorldState }> = {
  cg01: { state: at("pox_temple", 12), text: "她把青布衫叠在臂上。隔着矮砖，她的眼睛正迎上你的。",
    evidence: "她拾衣时和知宥互相看见。", blocked: at("pox_temple", 18) },
  cg02: { state: at("observation_ward", 11), text: "供案前一袭衣裾拖在地上。你在远处，只见那人朝佛俯身时背脊缓缓弯下。",
    evidence: "隔着殿望见她在神像前跪拜的背影。", blocked: at("courtyard", 11) },
  cg03: { state: at("pox_temple_laundry", 13), text: "香烟只隔着一步。两掌拢住了火光，你从她半偏的眉梢看见那道影。",
    evidence: "眼前是女子合掌礼拜的近处侧影。", blocked: at("pox_temple_laundry", 18) },
  cg04: { state: palace, text: "你挂着道士的腰牌跟进去。两领锦袍一错开，她恰在那点空隙里。",
    evidence: "乔装入府后，在人丛中亲眼望见翩翩。", blocked: at("city_street", 15) },
  cg05: { state: palace, text: "她坐在铜镜前，侍女替她挽好一缕发。门外的鼓试了两声，舞衣还摊在膝上。",
    evidence: "知宥亲眼看见她为登场献舞理妆。", blocked: at("prince_residence", 11) },
  cg06: { state: at("courtyard", 25), text: "她坐在你面前，迟迟不提去留。灯芯一晃，双眼像要滴下水来。",
    evidence: "当面看见翩翩含泪默然思量去留。", blocked: { ...at("courtyard", 25), identity_known: false } },
  cg07: { state: escaped, text: "檐下晒着两双鞋。她替你挪了凳儿，你把粥碗端到她面前。",
    evidence: "出京后两人在新住处一起用饭。", blocked: { ...escaped, ending: { ...escaped.ending!, phase: "announced" } } },
};
function context(state:WorldState): StoryContext {
  return { story_version:STORY_VERSION,campaign_id:"c",branch_id:"b",turn_id:"t",generation_attempt_id:"g",state_version:4,session_revision:2,
    command:{campaign_id:"c",branch_id:"b",operation_id:"op",command_type:"player_action",payload:{text:"我留心眼前的情形。"},
      expected_state_version:4,expected_session_revision:2},state,history:[] };
}
function cues(id: IllustrationId, state: WorldState, options: {
  command?: StoryContext["command"];
  before?: WorldState;
  exposed?: ReadonlySet<string>;
} = {}) {
  const draft = samples[id];
  const blocks = draft.text.split("。").filter(Boolean).map((text, seq) => ({
    block_id: "block_" + seq, turn_id: "t", candidate_id: "p", seq, kind: "narration" as const, text: text + "。",
  }));
  const proposal: NarrativeProposal = {
    blocks, response_point: { type: "free_action" }, events: [], sources: [],
    presentation: [{ kind: id, evidence: draft.evidence }],
  };
  const ctx = context(options.before ?? state);
  return approveCues(proposal, { ...ctx, command: options.command ?? ctx.command }, blocks, 5, state, options.exposed);
}

describe("seven formal illustrations", () => {
  it.each(Object.keys(samples) as IllustrationId[])("accepts an AI-selected %s and paraphrased evidence across blocks", async id => {
    const { state, text, evidence, blocked } = samples[id];
    expect(text.includes(evidence)).toBe(false);
    const [cg] = cues(id, state);
    const bytes = await readFile(resolve(root, "CG", id.slice(2) + ".png"));
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    expect(cg).toMatchObject({ asset_id: "cg_" + id.slice(2), timing: "on_turn_end", once_per_campaign: true,
      media_meta: { width, height, orientation: width > height ? "landscape" : "portrait", label_hidden: true } });
    expect(cg).not.toHaveProperty("observed");
    expect(cg).not.toHaveProperty("evidence");
    expect(cues(id, blocked)).toEqual([]);
    const prompt = await buildStoryContext(index, context(state));
    expect(prompt.trace.sources.some(item => item.ref.endsWith("#" + id))).toBe(true);
    expect(prompt.extractor.context.illustration_options).toContainEqual({
      kind: id, observed: illustrations[id].observed, view: illustrations[id].view,
    });
    expect(prompt.writer.user).not.toContain("#" + id);
  });

  it("gives the extractor all early views for an ordinary action and lets it choose the current one", async () => {
    const state = at("pox_temple", 12);
    const { extractor } = await buildStoryContext(index, context(state), new Set(["cg_01"]));
    expect(extractor.context.illustration_options.map(option => option.kind)).toEqual(["cg02", "cg03"]);
    expect(extractor.system).toContain("不限单句");
    expect(extractor.system).toContain("仅在对白提及、回忆、想象、道听途说、只隔墙听声或尚未发生时都不要选");

    const text = samples.cg02.text + samples.cg03.text;
    const block: StoryBlock = { block_id: "one", candidate_id: "p", turn_id: "t", seq: 0, kind: "narration", text };
    const proposal: NarrativeProposal = { blocks: [{ kind: "narration", text }], response_point: { type: "free_action" }, events: [], sources: [] };
    expect(approveCues(proposal, context(state), [block], 5, state)).toEqual([]);
    expect(approveCues({ ...proposal, presentation: [{ kind: "cg03", evidence: "最后在近处目睹礼拜侧影。" }] },
      context(state), [block], 5, state).map(cue => cue.asset_id)).toEqual(["cg_03"]);
  });

  it("blocks already exposed art, unseen figures and OOC or intro turns", async () => {
    const { state } = samples.cg06;
    const seen = new Set(["cg_06"]);
    expect(cues("cg06", state, { exposed: seen })).toEqual([]);
    const command: StoryContext["command"] = { ...context(state).command, command_type: "ooc_question", payload: { text: "她方才在想什么？" } };
    expect(cues("cg06", state, { command })).toEqual([]);
    expect((await buildStoryContext(index, { ...context(state), command })).extractor.context.illustration_options).toEqual([]);
    expect(cues("cg06", { ...state, intro_pending: true })).toEqual([]);
    for (const visibility of ["behind_wall", "unknown_voice", "offstage"] as const) {
      expect(cues("cg06", { ...state, visibility })).toEqual([]);
      expect(cues("cg02", { ...samples.cg02.state, visibility })).toEqual([]);
    }
    for (const visibility of ["behind_wall", "unknown_voice"] as const) {
      expect(cues("cg07", { ...escaped, visibility })).toEqual([]);
    }
  });

  it("restricts CG07 to an actual shared safe afterword, including its final turn", async () => {
    expect(cues("cg07", { ...escaped, ending: { ...escaped.ending!, phase: "finished" } })).toHaveLength(1);
    expect(cues("cg07", escaped, { before: { ...escaped, ending: { ...escaped.ending!, phase: "reconciliation" } } })).toEqual([]);
    for (const change of [{ together: false }, { health: "ill_at_risk" }, { departed_via: null }, { zhiyou_alive: false }] as const) {
      expect(cues("cg07", { ...escaped, ending: { ...escaped.ending!, ...change } })).toEqual([]);
    }
    expect((await buildStoryContext(index, context(samples.cg07.blocked))).extractor.context.illustration_options)
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: "cg07" })]));
  });
  it.each(Object.keys(samples) as IllustrationId[])("commits %s through the runtime and requires actual exposure receipt", async id => {
    const db = await createSqliteSandbox();
    try {
      const {state,text} = samples[id];
      const blocks: NarrativeProposal["blocks"] = [{kind:"narration",text}];
      const narrator = createFixedNarrator(() => ({blocks,events:[],sources:[],response_point:{type:"free_action"},
        presentation:[{kind:id,evidence:samples[id].evidence}]}));
      const runtime = await createFixtureRuntime({sqlite:db.open(),secrets:memorySecrets(),http:offlineHttp,storySource,narrator},state);
      const start = await runtime.createCampaign({});
      const submitted = await submit(runtime,start,id === "cg07" ? {command_type:"continue_narration",payload:{}}
        : {command_type:"player_action",payload:{text:"我留心眼前的情形。"}});
      const turn = await waitTurn(runtime,start.campaign_id,submitted.turn_id!,t => t.phase === "failed" || t.phase === "committed");
      expect(turn).toMatchObject({phase:"committed",error:null});
      const snapshot = await runtime.getPlayerState(start.campaign_id);
      const cg = snapshot.cues.find(cue => cue.channel === "cg");
      expect(cg?.asset_id).toBe("cg_"+id.slice(2));
      expect(snapshot.seen_cg_asset_ids).toEqual([]);
      expect(await runtime.recordCgExposure(start.campaign_id,{cue_id:cg!.cue_id})).toEqual({recorded:true});
      expect(await runtime.recordCgExposure(start.campaign_id,{cue_id:cg!.cue_id})).toEqual({recorded:false});
      expect((await runtime.getPlayerState(start.campaign_id)).seen_cg_asset_ids).toContain(cg!.asset_id);
    } finally { await db.dispose(); }
  });
  it("approves the observed laundry encounter on the arrival turn after real movement and contact events", async () => {
    const db = await createSqliteSandbox();
    try {
      const startState: WorldState = { ...at("observation_ward",11),visibility:"offstage",identity_known:false };
      const text = samples.cg01.text;
      const narrator = createFixedNarrator(() => ({
        blocks:[{kind:"narration",text:"你走到痘神庙的晾衣处。"+text}],events:[{type:"scene_moved",location:"pox_temple_laundry",method:"travel"},
          {type:"scene_contact",mode:"face_to_face"}],sources:[],response_point:{type:"free_action"},
        presentation:[{kind:"cg01",observed:"laundry_mutual_glance",evidence:text}],
      }));
      const runtime = await createFixtureRuntime({sqlite:db.open(),secrets:memorySecrets(),http:offlineHttp,storySource,narrator},startState);
      const start = await runtime.createCampaign({});
      const submitted = await submit(runtime,start,{command_type:"player_action",payload:{text:"我走到晾衣处去看看。"}});
      const turn = await waitTurn(runtime,start.campaign_id,submitted.turn_id!,t => t.phase === "failed" || t.phase === "committed");
      expect(turn).toMatchObject({phase:"committed",error:null});
      expect((await runtime.getPlayerState(start.campaign_id)).cues.map(c => c.asset_id)).toEqual(["cg_01"]);
    } finally { await db.dispose(); }
  });
  it("reaches the first original CG from an ordinary new campaign when the Extractor returns a single suggestion", async () => {
    const db = await createSqliteSandbox();
    try {
      const text = samples.cg01.text;
      const proposals: NarrativeProposal[] = [
        {blocks:[{kind:"narration",text:"守卫点点头。板车将你转送到了痘神庙东偏院。"}],
          events:[{type:"scene_moved",location:"observation_ward",method:"observation_transfer"}],response_point:{type:"free_action"},sources:[]},
        {blocks:[{kind:"narration",text:"你在院里睡了一夜，直到次日早上才醒。"}],events:[{type:"story_time_advanced",minutes:840}],
          response_point:{type:"free_action"},sources:[]},
        {blocks:[{kind:"narration",text:"你走到痘神庙的晾衣处。"+text}],events:[{type:"scene_moved",location:"pox_temple_laundry",method:"travel"},{type:"scene_contact",mode:"face_to_face"}],
          presentation:[{kind:"cg01",observed:"laundry_mutual_glance",evidence:text}],response_point:{type:"free_action"},sources:[]},
      ];
      const replies = proposals.flatMap(({ blocks, presentation, ...proposal }) => [
        { blocks }, { ...proposal, presentation: presentation?.[0] },
      ]);
      const extractorOptions: IllustrationId[][] = [];
      const http = { request: async (request: { body?: string }) => {
        const { messages } = JSON.parse(request.body!);
        if (messages[0].content.startsWith("【协议提取】")) {
          extractorOptions.push(JSON.parse(messages[1].content).illustration_options.map(({ kind }: { kind: IllustrationId }) => kind));
        }
        const reply = replies.shift();
        if (!reply) throw new Error("Unexpected model invocation");
        return { status:200,headers:{},text:JSON.stringify({choices:[{finish_reason:"stop",message:{content:JSON.stringify(reply)}}]}) };
      } };
      const runtime = await createGameRuntime({sqlite:db.open(),secrets:memorySecrets(),http,storySource});
      await runtime.saveModelConfig({provider:"openai_compatible",model:"fixture",base_url:"https://example.test",api_key:"local-test-only"});
      let current = await runtime.createCampaign({});
      current = (await submit(runtime,current,{command_type:"skip_intro",payload:{}})).snapshot;
      for (const action of ["我同意转送，随守卫去东偏院。","我在院里休息一夜，等到次日早上。","我顺着看院人的指引再往里走。"]) {
        const result = await submit(runtime,current,{command_type:"player_action",payload:{text:action}});
        const turn = await waitTurn(runtime,current.campaign_id,result.turn_id!,t => t.phase === "failed" || t.phase === "committed");
        expect(turn).toMatchObject({phase:"committed",error:null});
        current = await runtime.getPlayerState(current.campaign_id);
      }
      expect(replies).toHaveLength(0);
      expect(extractorOptions.at(-1)).toContain("cg01");
      expect(current.scene_meta).toMatchObject({lunar_date:"顺治六年二月十一",location_label:"痘神庙晾衣处"});
      expect(current.cues.map(c => c.asset_id)).toEqual(["cg_01"]);
    } finally { await db.dispose(); }
  });

  it.each([
    { checkpoint: "W03_POX_TEMPLE_DAY12_TALK", visible: true },
    { checkpoint: "S03", visible: false },
  ] as const)("applies ordinary visibility rules to a wrapped presentation at $checkpoint", async ({ checkpoint, visible }) => {
    const db = await createSqliteSandbox();
    try {
      const writer = { blocks: [{ kind: "narration", text: visible ? samples.cg03.text : "隔墙传来一点轻响。" }] };
      const extractor = { events: [], response_point: { type: "free_action" }, presentation: {
        expression: { kind: "pianpian_expression", expression: 3 },
        cg: { kind: "cg03", evidence: samples.cg03.evidence },
      } };
      const replies = [writer, extractor];
      const payloads: Record<string, unknown>[] = [];
      const runtime = await createDevelopmentGameRuntime({ sqlite: db.open(), secrets: memorySecrets(), storySource, http: {
        request: async request => {
          payloads.push(JSON.parse(request.body!));
          const reply = replies.shift();
          if (!reply) throw new Error("Unexpected model invocation");
          return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }) };
        },
      } });
      await runtime.saveModelConfig({ provider: "openai_compatible", model: "glm-5.3-flash", base_url: "https://example.test", api_key: "local-test-only" });
      const start = await runtime.createCheckpointCampaign(checkpoint);
      const submitted = await submit(runtime, start, { command_type: "player_action", payload: { text: "我留心眼前的情形。" } });
      const turn = await waitTurn(runtime, start.campaign_id, submitted.turn_id!, t => t.phase === "failed" || t.phase === "committed");
      expect(turn).toMatchObject({ phase: "committed", error: null });
      expect(replies).toHaveLength(0);
      expect(payloads).toHaveLength(2);
      for (const payload of payloads) {
        expect(payload.thinking).toEqual({ type: "disabled" });
        expect(payload).not.toHaveProperty("response_format");
      }
      const snapshot = await runtime.getPlayerState(start.campaign_id);
      expect(snapshot.cues.map(cue => cue.asset_id)).toEqual(visible ? ["char_pianpian_exp_03", "cg_03"] : []);
      expect((await runtime.getLastTurnTrace(start.campaign_id))?.cg).toMatchObject({
        selected: ["cg03"], approved: visible ? "cg03" : null,
        blocked: visible ? [] : [{ id: "cg03", reason: "visibility" }],
      });
    } finally { await db.dispose(); }
  });

  it("rechecks late exposure at commit and keeps illustration diagnostics private", async () => {
    const db = await createSqliteSandbox();
    const blockedRequest = deferred<void>();
    const release = deferred<void>();
    try {
      const optionsSent: IllustrationId[][] = [];
      const evidence = "这是一条仅供诊断的近处目击概括。";
      const sqlite = db.open();
      const runtime = await createDevelopmentGameRuntime({ sqlite, secrets: memorySecrets(), storySource, http: {
        request: async request => {
          const { messages } = JSON.parse(request.body!);
          let reply: unknown = { blocks: [{ kind: "narration", text: samples.cg06.text }] };
          if (messages[0].content.startsWith("【协议提取】")) {
            optionsSent.push(JSON.parse(messages[1].content).illustration_options.map(({ kind }: { kind: IllustrationId }) => kind));
            if (optionsSent.length === 2) {
              blockedRequest.resolve();
              await release.promise;
            }
            reply = { events: [], response_point: { type: "free_action" }, presentation: [{ kind: "cg06", evidence }] };
          }
          return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }) };
        },
      } });
      await runtime.saveModelConfig({ provider: "openai_compatible", model: "fixture", base_url: "https://example.test", api_key: "local-test-only" });
      const start = await runtime.createCheckpointCampaign("W07_COURTYARD_DAILY");
      const cid = start.campaign_id;
      const next = async (text: string) => submit(runtime, await runtime.getPlayerState(cid), { command_type: "player_action", payload: { text } });
      const first = await next("我在窗边坐了坐。");
      await waitTurn(runtime, cid, first.turn_id!, turn => turn.phase === "committed");
      const initialCue = (await runtime.getPlayerState(cid)).cues.find(cue => cue.asset_id === "cg_06");
      expect(initialCue).toBeDefined();
      expect((await runtime.getLastTurnTrace(cid))?.cg).toMatchObject({ selected: ["cg06"], approved: "cg06", blocked: [] });
      expect(optionsSent[0]).toContain("cg06");

      const second = await next("我仍在旁边等她想好。");
      await blockedRequest.promise;
      expect(optionsSent[1]).toContain("cg06");
      expect(await runtime.recordCgExposure(cid, { cue_id: initialCue!.cue_id })).toEqual({ recorded: true });
      release.resolve();
      const detail = await waitTurn(runtime, cid, second.turn_id!, turn => turn.phase === "committed");
      expect((await runtime.getLastTurnTrace(cid))?.cg).toMatchObject({
        candidates: expect.arrayContaining(["cg06"]), selected: ["cg06"], approved: null,
        blocked: [{ id: "cg06", reason: "already_exposed" }],
      });
      const snapshot = PlayerSnapshotSchema.parse(await runtime.getPlayerState(cid));
      expect(snapshot.cues).toEqual([]);
      expect(snapshot.seen_cg_asset_ids).toEqual(["cg_06"]);
      const archive = await new SqliteRepository(sqlite).exportData(cid);
      const candidate = archive.tables.candidates.map(({ value }) => value as { turn_id: string; cues: unknown[] })
        .find(row => row.turn_id === second.turn_id);
      expect(candidate?.cues).toEqual([]);
      expect(JSON.stringify([detail, snapshot, archive])).not.toMatch(/低落，尚在思量去留|仅供诊断|illustration_options|already_exposed|low_and_thoughtful/u);

      const third = await next("我望向窗纸。");
      await waitTurn(runtime, cid, third.turn_id!, turn => turn.phase === "committed");
      expect(optionsSent[2]).not.toContain("cg06");
      expect((await runtime.getLastTurnTrace(cid))?.cg?.blocked).toEqual([{ id: "cg06", reason: "already_exposed" }]);
      expect((await runtime.getPlayerState(cid)).cues).toEqual([]);
    } finally {
      release.resolve();
      await db.dispose();
    }
  });
});
