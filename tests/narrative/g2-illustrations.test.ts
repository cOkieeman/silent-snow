import { expect, it, describe } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PlayerSnapshotSchema, STORY_VERSION, type StoryBlock } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { approveCues } from "../../packages/engine/src/domain/presentation.js";
import { projectStage } from "../../packages/engine/src/domain/stage.js";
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
const escaped: WorldState = { ...outside, visibility: "offstage", response_point: { type: "continue_allowed" },
  ending: { ...endingFor(outside), left_estate: true, departed_via: "gate",
  together: true, zhiyou_alive: true, health: "risk_resolved", outcome: "PE", phase: "afterword" } };
const carriage: WorldState = { ...escaped, ending: { ...escaped.ending!, phase: "announced", outcome: "HE" } };
const beforeHE: WorldState = { ...carriage, ending: { ...carriage.ending!, outcome: null, phase: "playing" } };
const lake: WorldState = { ...at("qianhai_shore", 15, 20), visibility: "offstage" };
const samples: Record<IllustrationId, { state: WorldState; text: string; evidence: string; alternate: WorldState }> = {
  cg01: { state: at("observation_ward", 11), text: "她把青布衫叠在臂上。衣架上的布摆了一下，她的眼睛正迎上你的。",
    evidence: "她拾衣时和知宥互相看见。", alternate: at("pox_temple", 18) },
  cg02: { state: at("observation_ward", 11), text: "供案前一袭衣裾拖在地上。你在远处，只见那人朝佛俯身时背脊缓缓弯下。",
    evidence: "隔着殿望见她在神像前跪拜的背影。", alternate: at("courtyard", 11) },
  cg03: { state: at("pox_temple_laundry", 13), text: "香烟只隔着一步。两掌拢住了火光，你从她半偏的眉梢看见那道影。",
    evidence: "眼前是女子合掌礼拜的近处侧影。", alternate: at("pox_temple_laundry", 18) },
  cg04: { state: palace, text: "你挂着道士的腰牌跟进去。两领锦袍一错开，她恰在那点空隙里。",
    evidence: "乔装入府后，在人丛中亲眼望见翩翩。", alternate: at("city_street", 15) },
  cg05: { state: palace, text: "她坐在铜镜前，侍女替她挽好一缕发。门外的鼓试了两声，舞衣还摊在膝上。",
    evidence: "知宥亲眼看见她为登场献舞理妆。", alternate: at("prince_residence", 11) },
  cg06: { state: at("courtyard", 25), text: "她坐在你面前，迟迟不提去留。灯芯一晃，双眼像要滴下水来。",
    evidence: "当面看见翩翩含泪默然思量去留。", alternate: at("road", 11) },
  cg07: { state: escaped, text: "檐下晒着两双鞋。她替你挪了凳儿，你把粥碗端到她面前。",
    evidence: "出京后两人在新住处一起用饭。", alternate: { ...outside, ending: { ...endingFor(outside), together: true, phase: "finished", outcome: "PE" } } },
  cg08: { state: { ...at("courtyard_outer_wall", 16), visibility: "behind_wall" }, text: "墙里说，昨夜有只蝶落在窗边。",
    evidence: "她首次隔墙讲蝶。", alternate: at("courtyard", 17) },
  cg09: { state: at("prince_residence", 13), text: "她在中庭雪上练着舞步。", evidence: "亲见雪中练舞。", alternate: palace },
  cg10: { state: at("theater", 14), text: "薄纱后，她向你招了招手。", evidence: "亲见隔纱招手。", alternate: at("theater", 14, 16) },
  cg11: { state: lake, text: "隔湖望去，曲终，她走下木台。", evidence: "亲见献舞结束下台。", alternate: at("qianhai_banquet", 15, 20) },
  cg13: { state: palace, text: "窗内落子有声，她尚不知你来了。", evidence: "隔窗听棋。", alternate: at("prince_residence", 13) },
  cg14: { state: { ...lake, visibility: "face_to_face", banquet_wine: { plan_completed: true } },
    text: "她把你拉上冰，俯身紧紧抱住你。", evidence: "冰上相拥。",
    alternate: { ...at("qianhai_banquet", 15, 20), host: { notes: [], maps: [], ice_rescue: true } } },
  cg15: { state: at("courtyard", 16), text: "探病时，你见她卧在病榻上。", evidence: "亲见病中翩翩。", alternate: at("prince_residence", 17) },
  cg12: { state: carriage, text: "你与她同乘一辆马车逃出了北京。", evidence: "两人同车出京。", alternate: { ...carriage, visibility: "face_to_face" } },
};
function context(state:WorldState): StoryContext {
  return { story_version:STORY_VERSION,campaign_id:"c",branch_id:"b",turn_id:"t",generation_attempt_id:"g",state_version:4,session_revision:2,
    command:{campaign_id:"c",branch_id:"b",operation_id:"op",command_type:"player_action",payload:{text:"我留心眼前的情形。"},
      expected_state_version:4,expected_session_revision:2},state,history:[] };
}
function cues(id: IllustrationId, state: WorldState, options: {
  command?: StoryContext["command"];
  before?: WorldState;
  text?: string;
  exposed?: ReadonlySet<string>;
  rescue?: boolean;
} = {}) {
  const draft = samples[id];
  const blocks = (options.text ?? draft.text).split("。").filter(Boolean).map((text, seq) => ({
    block_id: "block_" + seq, turn_id: "t", candidate_id: "p", seq, kind: "narration" as const, text: text + "。",
  }));
  const proposal: NarrativeProposal = {
    blocks, response_point: { type: "free_action" }, events: [], sources: [],
    ...(options.rescue ? { ruling: { ice_rescue: true as const } } : {}),
    presentation: [{ kind: id, evidence: draft.evidence }],
  };
  const ctx = context(options.before ?? (id === "cg12" ? beforeHE : state));
  return approveCues(proposal, { ...ctx, command: options.command ?? ctx.command }, blocks, 5, state, options.exposed);
}

describe("fifteen formal illustrations", () => {
  it("waits for the descent and keeps the new scenes separate", () => {
    expect(illustrations.cg04).toMatchObject({ width: 1344, height: 896 });
    expect(illustrations.cg11.view).toContain("曲终");
    for (const text of ["她登台，笛声未起。", "只听见乐声。", "曲未终你便走了。", "你没看见她走下木台。"])
      expect(cues("cg11", lake, { text })).toEqual([]);
    expect(cues("cg13", { ...palace, visibility: "behind_wall" })).toHaveLength(1);
    for (const state of [at("courtyard", 14), at("prince_residence", 12), at("prince_residence", 15, 18)])
      expect(cues("cg13", state)).toEqual([]);
    expect(cues("cg11", lake, {text:"曲子已经奏完。她沿着台阶走了下来。"})).toHaveLength(1);
    expect(cues("cg11", lake, {text:"一曲终了。她从木台边拾级而下。"})).toHaveLength(1);
    expect(cues("cg11", lake, {text:"一曲终了。她没有停留，从木台边拾级而下。"})).toHaveLength(1);
    expect(cues("cg11", lake, {text:"一曲终了，你并未见她从木台边拾级而下。"})).toHaveLength(0);
    for (const text of ["她刚登上木台，停下了脚步。","笛声未起，乐师走了下来。","曲终，你没看见她走了下来。","曲终，她还没走下木台。"])
      expect(cues("cg11",lake,{text})).toEqual([]);
    const joint = samples.cg14.state;
    expect(cues("cg14",joint,{text:"她在湖心崴了脚，伸手抱住你。你怎么办？"})).toEqual([]);
    expect(cues("cg14", at("qianhai_shore", 15, 20))).toEqual([]);
    expect(cues("cg14", joint, { text: "追兵坠湖，她抱住你。" })).toEqual([]);
    expect(cues("cg14", { ...joint, location: "courtyard" })).toEqual([]);
    expect(cues("cg14", { ...at("qianhai_shore", 15, 17), host: samples.cg14.alternate.host! })).toEqual([]);
    expect(cues("cg15", samples.cg15.state, { text: "你只听说她病了，托人问候。" })).toEqual([]);
    expect(cues("cg15", at("courtyard", 15))).toEqual([]);
    for (const id of ["cg13", "cg14", "cg15"] as const) {
      expect(cues(id, { ...samples[id].state, visibility: "offstage" })).toEqual([]);
      if (id !== "cg13") expect(cues(id, { ...samples[id].state, visibility: "behind_wall" })).toEqual([]);
    }
  });
  it.each(Object.keys(samples) as IllustrationId[])("accepts an AI-selected %s and paraphrased evidence across blocks", async id => {
    const { state, text, evidence, alternate } = samples[id];
    expect(text.includes(evidence)).toBe(false);
    const [cg] = cues(id, state, { rescue: id === "cg14" });
    const bytes = await readFile(resolve(root, "CG", id.slice(2) + ".png"));
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    expect(cg).toMatchObject({ asset_id: "cg_" + id.slice(2), timing: "on_turn_end", once_per_campaign: true,
      media_meta: { width, height, orientation: width > height ? "landscape" : "portrait", label_hidden: true } });
    expect(cg).not.toHaveProperty("observed");
    expect(cg).not.toHaveProperty("evidence");
    expect(cues(id, alternate, { rescue: id === "cg14" })).toHaveLength(1);
    expect(cues(id, { ...alternate, visibility: "unknown_voice" })).toHaveLength(id === "cg08" || id === "cg13" ? 1 : 0);
    const prompt = await buildStoryContext(index, context(state));
    expect(prompt.trace.sources.some(item => item.ref.endsWith("#" + id))).toBe(true);
    expect(prompt.extractor.context.illustration_options).toContainEqual({
      kind: id, observed: illustrations[id].observed, view: illustrations[id].view,
    });
    expect(prompt.writer.user).not.toContain("#" + id);
  });

  it("withholds later illustration options before their calendar window", async () => {
    const state = at("pox_temple", 12);
    const { extractor, writer } = await buildStoryContext(index, context(state), new Set(["cg_01"]));
    expect(extractor.context.illustration_options.map(option => option.kind)).toEqual(["cg02", "cg03", "cg04", "cg05", "cg06"]);
    expect(writer.system).toContain("亲眼目睹");
    expect(writer.system).toContain("提及、回忆、想象、隔墙听闻或将来打算不选");
    expect(JSON.parse(writer.user).插图候选.map(({ kind }: { kind: string }) => kind))
      .toEqual(extractor.context.illustration_options.map(option => option.kind));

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
    expect(cues("cg06", { ...state, identity_known: false })).toEqual([]);
    expect(cues("cg06", state, { before: { ...state, visibility: "unknown_voice", identity_known: false } })).toHaveLength(1);
    for (const visibility of ["behind_wall", "unknown_voice", "offstage"] as const) {
      expect(cues("cg06", { ...state, visibility })).toEqual([]);
      expect(cues("cg02", { ...samples.cg02.state, visibility })).toEqual([]);
    }
    for (const visibility of ["behind_wall", "unknown_voice"] as const) {
      expect(cues("cg07", { ...escaped, visibility })).toEqual([]);
    }
  });

  it("accepts every available expression on arrival and hides the full stage on loss of identity or sight", () => {
    const before: WorldState = { ...palace, visibility: "unknown_voice", identity_known: false };
    const block: StoryBlock = { block_id: "b1", candidate_id: "p", turn_id: "t", seq: 0, kind: "narration", text: "你一眼便认出了她。" };
    const select = (expression: number, state: WorldState) => approveCues({
      blocks: [{ kind: "narration", text: block.text }], response_point: { type: "free_action" }, events: [], sources: [],
      presentation: [{ kind: "pianpian_expression", expression }],
    }, context(before), [block], 5, state);
    for (let i = 1; i <= 15; i++) {
      const approved = select(i, palace);
      expect(projectStage(palace, approved).character_asset_id).toBe("char_pianpian_exp_" + String(i).padStart(2, "0"));
    }
    for (const value of [-1, 0, 1.2, 16]) expect(select(value, palace)).toEqual([]);
    for (const state of [before, { ...palace, identity_known: false }, { ...palace, visibility: "behind_wall" as const }]) {
      expect(select(2, state)).toEqual([]);
      expect(projectStage({ ...state, active_stage: "char_pianpian_exp_01" }, select(2, palace)).character_asset_id).toBeNull();
    }
  });

  it("merges host-granted maps with a legacy unlock and keeps private notes outside snapshots on a save round trip", async () => {
    const db = await createSqliteSandbox();
    try {
      const start: WorldState = {
        ...at("road", 11), mansion: { front_courtyard_seen: true },
        host: { notes: ["只供主持确认的入府旧事"], maps: ["map_mansion_perimeter", "map_mansion_courtyard"] },
      };
      const runtime = await createFixtureRuntime({ sqlite: db.open(), secrets: memorySecrets(), http: offlineHttp, storySource }, start);
      const snapshot = await runtime.createCampaign({});
      expect(snapshot.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard", "map_mansion_perimeter"]);
      expect(JSON.stringify(snapshot)).not.toContain(start.host!.notes[0]);
      const restored = await runtime.importSaveArchive(await runtime.exportSaveArchive(snapshot.campaign_id));
      if (!restored.ok) throw new Error(restored.error.code);
      const copy = await runtime.getPlayerState(restored.campaign_id);
      expect(copy.unlocked_map_asset_ids).toEqual(snapshot.unlocked_map_asset_ids);
      expect(JSON.stringify(copy)).not.toContain(start.host!.notes[0]);
    } finally { await db.dispose(); }
  });

  it("prioritizes a first butterfly account and never converts a voice into a stage portrait", () => {
    const state = at("courtyard", 16);
    const block: StoryBlock = { block_id: "one", candidate_id: "p", turn_id: "t", seq: 0, kind: "narration",
      text: samples.cg08.text + samples.cg06.text };
    const proposal: NarrativeProposal = { blocks: [{ kind: "narration", text: block.text }], response_point: { type: "free_action" }, events: [], sources: [],
      presentation: [{ kind: "cg08" }, { kind: "cg06" }, { kind: "pianpian_expression", expression: 2 }] };
    for (const visibility of ["face_to_face", "behind_wall", "unknown_voice"] as const) {
      const final = { ...state, visibility, identity_known: visibility !== "unknown_voice" };
      const approved = approveCues(proposal, context(state), [block], 5, final);
      expect(approved.filter(c => c.channel === "cg").map(c => c.asset_id)).toEqual(["cg_08"]);
      if (visibility !== "face_to_face") expect(approved.some(c => c.channel === "character_stage")).toBe(false);
    }
  });

  it("separates PE travel from an HE carriage and excludes a later reunion", () => {
    expect(cues("cg07", { ...escaped, ending: { ...escaped.ending!, outcome: "HE" } })).toEqual([]);
    for (const outcome of ["PE", "UNNAMED", null] as const)
      expect(cues("cg12", { ...carriage, ending: { ...carriage.ending!, outcome } })).toEqual([]);
    expect(cues("cg12", carriage, { text: "你们分头出城，在十里亭会合。" })).toEqual([]);
    expect(cues("cg12", carriage, { before: carriage })).toEqual([]);
    expect(cues("cg12", { ...carriage, ending: { ...carriage.ending!, together: false } })).toEqual([]);
    expect(cues("cg12", { ...carriage, ending: { ...carriage.ending!, phase: "afterword" } })).toEqual([]);
  });

  it("checks the committed date, place and sight line independently of the opening scene", () => {
    expect(cues("cg08", at("city_street", 15))).toEqual([]);
    expect(cues("cg08", { ...at("courtyard", 16), visibility: "offstage" })).toEqual([]);
    expect(cues("cg08", { ...at("city_street", 17), visibility: "unknown_voice", identity_known: false })).toHaveLength(1);
    for (const [id, wrongPlace, wrongTime] of [
      ["cg09", at("theater", 13), at("prince_residence", 15, 19)],
      ["cg10", at("prince_residence", 14), at("theater", 13)],
      ["cg11", at("theater", 15, 20), at("qianhai_shore", 15, 10)],
    ] as const) {
      expect(cues(id, wrongPlace)).toEqual([]);
      expect(cues(id, wrongTime)).toEqual([]);
      expect(cues(id, { ...samples[id].state, visibility: "behind_wall" })).toEqual([]);
      expect(cues(id, { ...samples[id].state, visibility: "offstage" })).toHaveLength(id === "cg11" ? 1 : 0);
    }
  });

  it("keeps CG07 private until the host opens the afterword, including a transition during this turn", async () => {
    expect(cues("cg07", { ...escaped, ending: { ...escaped.ending!, phase: "finished" } })).toHaveLength(1);
    expect(cues("cg07", { ...escaped, ending: { ...escaped.ending!, together: false } })).toEqual([]);
    expect(cues("cg07", { ...escaped, ending: { ...escaped.ending!, outcome: null } })).toEqual([]);
    for (const phase of ["playing", "announced", "reconciliation"] as const) {
      const before = { ...escaped, ending: { ...escaped.ending!, phase } };
      expect(cues("cg07", before)).toEqual([]);
      expect(cues("cg07", escaped, { before })).toHaveLength(1);
      expect((await buildStoryContext(index, context(before))).extractor.context.illustration_options)
        .not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: "cg07" })]));
    }
  });
  it.each(Object.keys(samples) as IllustrationId[])("commits %s through the runtime and requires actual exposure receipt", async id => {
    const db = await createSqliteSandbox();
    try {
      const {state,text} = samples[id];
      const blocks: NarrativeProposal["blocks"] = [{kind:"narration",text: id === "cg14"
        ? "难度二十。+3。+2。+2。+3。+10。加值合计20。把骰子收起来。你已经成功了。" + text : text}];
      const narrator = createFixedNarrator(() => ({blocks,events:[],sources:[],response_point:{type:"free_action"},
        ...(id === "cg14" ? { ruling: { ice_rescue: true as const } } : {}),
        ...(id === "cg12" ? { ruling: { ending: { outcome: "HE", phase: "announced", together: true } } } : {}),
        presentation:[{kind:id,observed:illustrations[id].observed,evidence:samples[id].evidence}]}));
      const runtime = await createFixtureRuntime({sqlite:db.open(),secrets:memorySecrets(),http:offlineHttp,storySource,narrator},id === "cg12" ? beforeHE : state);
      const start = await runtime.createCampaign({});
      const submitted = await submit(runtime,start,id === "cg07" ? {command_type:"continue_narration",payload:{}}
        : {command_type:"player_action",payload:{text:"我留心眼前的情形。"}});
      const turn = await waitTurn(runtime,start.campaign_id,submitted.turn_id!,t => t.phase === "failed" || t.phase === "committed");
      expect(turn).toMatchObject({phase:"committed",error:null});
      const snapshot = await runtime.getPlayerState(start.campaign_id);
      const cg = snapshot.cues.find(cue => cue.channel === "cg");
      expect(cg?.asset_id).toBe("cg_"+id.slice(2));
      expect(snapshot.seen_cg_asset_ids).toEqual([]);
      for (const value of [illustrations[id].observed, illustrations[id].view, samples[id].evidence])
        expect(JSON.stringify(snapshot)).not.toContain(value);
      expect(await runtime.recordCgExposure(start.campaign_id,{cue_id:cg!.cue_id})).toEqual({recorded:true});
      expect(await runtime.recordCgExposure(start.campaign_id,{cue_id:cg!.cue_id})).toEqual({recorded:false});
      expect((await runtime.getPlayerState(start.campaign_id)).seen_cg_asset_ids).toContain(cg!.asset_id);
    } finally { await db.dispose(); }
  });
  it("approves the rear-hall laundry encounter without a separate scene move", async () => {
    const db = await createSqliteSandbox();
    try {
      const startState: WorldState = { ...at("observation_ward",11),visibility:"offstage",identity_known:false };
      const text = samples.cg01.text;
      const narrator = createFixedNarrator(() => ({
        blocks:[{kind:"narration",text:"你从病铺走到衣架旁。"+text}],events:[{type:"scene_contact",mode:"face_to_face"}],
        sources:[],response_point:{type:"free_action"},
        presentation:[{kind:"cg01",observed:"laundry_mutual_glance",evidence:text}],
      }));
      const runtime = await createFixtureRuntime({sqlite:db.open(),secrets:memorySecrets(),http:offlineHttp,storySource,narrator},startState);
      const start = await runtime.createCampaign({});
      const submitted = await submit(runtime,start,{command_type:"player_action",payload:{text:"我走到衣架旁看看。"}});
      const turn = await waitTurn(runtime,start.campaign_id,submitted.turn_id!,t => t.phase === "failed" || t.phase === "committed");
      expect(turn).toMatchObject({phase:"committed",error:null});
      expect((await runtime.getPlayerState(start.campaign_id)).cues.map(c => c.asset_id)).toEqual(["cg_01"]);
    } finally { await db.dispose(); }
  });
  it("uses the host's final sight line on arrival and departure without leaking the private illustration candidates", async () => {
    const db = await createSqliteSandbox();
    try {
      const calls: string[][] = [];
      const runtime = await createDevelopmentGameRuntime({ sqlite: db.open(), secrets: memorySecrets(), storySource, http: {
        request: async request => {
          const { messages } = JSON.parse(request.body!);
          const options: { kind: string }[] = JSON.parse(messages[1].content).插图候选;
          calls.push(options.map(option => option.kind));
          const arrived = calls.length === 1;
          const reply = {
            blocks: [{ kind: "narration", text: arrived ? samples.cg06.text : "隔墙传来一声轻叹。" }],
            ruling: {
              visibility: arrived ? "face_to_face" : "behind_wall", identified: true,
              location_label: arrived ? "旧戏台边的小屋" : "旧戏台院墙外",
              presentation: [{ kind: "pianpian_expression", expression: 2 }, { kind: "cg06" }],
              suggested_actions: ["我再等一等", "我往外走去"],
            },
          };
          return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }) };
        },
      } });
      await runtime.saveModelConfig({ provider: "openai_compatible", model: "fixture", base_url: "https://example.test", api_key: "local-test-only" });
      let current = await runtime.createCheckpointCampaign("S03");
      for (const [i, input] of ["我进去辨认是谁。", "我走到院墙外。"].entries()) {
        const result = await submit(runtime, current, { command_type: "player_action", payload: { text: input } });
        const turn = await waitTurn(runtime, current.campaign_id, result.turn_id!, t => t.phase === "committed" || t.phase === "failed");
        expect(turn.phase).toBe("committed");
        current = await runtime.getPlayerState(current.campaign_id);
        expect(calls[i]).toEqual(["cg01", "cg02", "cg03", "cg04", "cg05", "cg06", "cg08", "cg15"]);
        expect(current.cues.map(c => c.asset_id)).toEqual(i === 0 ? ["char_pianpian_exp_02", "cg_06"] : []);
        expect(current.stage.character_asset_id).toBe(i === 0 ? "char_pianpian_exp_02" : null);
        expect((await runtime.getLastTurnTrace(current.campaign_id))?.cg).toMatchObject({
          candidates: calls[i], selected: ["cg06"], approved: i === 0 ? "cg06" : null,
          blocked: i === 0 ? [] : [{ id: "cg06", reason: "visibility" }],
        });
        expect(JSON.stringify([turn, current])).not.toContain(illustrations.cg06.view);
      }
      expect(calls).toHaveLength(2);
    } finally { await db.dispose(); }
  });

  it("reaches the first original CG from an ordinary new campaign when the Extractor returns a single suggestion", async () => {
    const db = await createSqliteSandbox();
    try {
      const text = samples.cg01.text;
      const proposals: NarrativeProposal[] = [
        {blocks:[{kind:"narration",text:"守卫点点头。板车将你送到了痘神庙，看院人带你进了后殿。"}],
          events:[{type:"scene_moved",location:"observation_ward",method:"observation_transfer"}],response_point:{type:"free_action"},sources:[]},
        {blocks:[{kind:"narration",text:"你在院里睡了一夜，直到次日早上才醒。"}],events:[{type:"story_time_advanced",minutes:840}],
          response_point:{type:"free_action"},sources:[]},
        {blocks:[{kind:"narration",text:"你走近后殿的衣架。"+text}],events:[{type:"scene_contact",mode:"face_to_face"}],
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
      for (const action of ["我同意转送，随守卫去痘神庙。","我在铺上歇一夜，等到次日早上。","我从病铺走到衣架旁瞧瞧。"]) {
        const result = await submit(runtime,current,{command_type:"player_action",payload:{text:action}});
        const turn = await waitTurn(runtime,current.campaign_id,result.turn_id!,t => t.phase === "failed" || t.phase === "committed");
        expect(turn).toMatchObject({phase:"committed",error:null});
        current = await runtime.getPlayerState(current.campaign_id);
      }
      expect(replies).toHaveLength(0);
      expect(extractorOptions.at(-1)).toContain("cg01");
      expect(current.scene_meta).toMatchObject({lunar_date:"顺治六年二月十一",location_label:"痘神庙后殿"});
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
