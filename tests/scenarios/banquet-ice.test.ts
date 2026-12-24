import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { maxStoryBlocks } from "@xueluo/contracts/internal";
import type { StoryContext, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative, InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { illustrationBlockReason, possibleIllustrations } from "../../packages/engine/src/domain/scene-illustrations.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/index.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { parseWriterDraft } from "../../packages/engine/src/narrative/writer.js";
import { createStoryIndex, ruleSources } from "../../packages/engine/src/retrieval/index.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const index = createStoryIndex(storySource);
const base = internalFixtures.S02.initial_state;
const ice: WorldState = {
  ...base, banquet_wine: { joint_deaths: true }, location: "qianhai_shore", visibility: "face_to_face", identity_known: true,
  scene: { ...base.scene, location_label: "什刹海冰面" },
  calendar: { ...calendarFor(base), clock: storyMoment(2, 15, 22), recognized_pianpian: true },
  response_point: { type: "free_action" },
};
const action = { command_type: "player_action", payload: { text: "我和她继续往前走。" } } as const;
const ctx: StoryContext = {
  story_version: STORY_VERSION, campaign_id: "game", branch_id: "b", turn_id: "t", generation_attempt_id: "g",
  state_version: 0, session_revision: 0, state: ice, history: [], command: { ...internalFixtures.S02.commands[0]!, ...action },
};

async function performance(smallMoment: "theatre" | "lake" | "none") {
  const { path, anchor } = ruleSources.banquetIce;
  expect([path, anchor]).toEqual(["详本/15.md", "banquet-ice"]);
  const chapter = (await index.section(path, anchor)).text;
  const [stops, rescue] = chapter.split("#### 冰窟演出例稿");
  expect(stops).toMatch(/你怎么办？[\s\S]*要不要跳过这道冰缝？/u);
  const lines = rescue!.split(/\r?\n/u).filter(line => line.startsWith("> ")).map(line => line.slice(2).replace(/\*\*/gu, ""));
  expect(lines).toHaveLength(66);
  expect(maxStoryBlocks).toBe(96);
  const at = lines.findIndex(line => line.startsWith("她试着托人"));
  expect(at).toBeGreaterThan(0);
  if (smallMoment === "lake") lines.splice(at, 2, "方才她脚下一滑。", "你已经伸手扶住了她。");
  if (smallMoment === "none") {
    lines.splice(at, 3);
    const total = lines.findIndex(line => line.includes("加值合计"));
    lines[total] = lines[total]!.replace("23", "20");
  }
  const secondHost = lines.lastIndexOf("主持人");
  const blocks = lines.map((text, i) => i >= lines.indexOf("「知宥！」") && i < secondHost && text.startsWith("「")
    ? { kind: "dialogue", speaker: "pianpian", text } : { kind: "narration", text });
  const ruling = { ice_rescue: true, minutes: 2, notes: ["【待办·湿衣】冬衣湿透，仍在冰面相拥，尚未上岸"],
    memories: [{ npc: "pianpian", fact: "她把知宥救上冰面。", shared: true }], response_point: { type: "free_action" } };
  return { lines, wire: JSON.stringify({ blocks, ruling }) };
}

it.each(["theatre", "lake", "none"] as const)("plays the rescue in one turn and keeps it through a SQLite export (%s)", async variant => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const repo = new SqliteRepository(sqlite);
    const { lines, wire } = await performance(variant);
    const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), http: offlineHttp, storySource,
      narrator: { async propose(context) {
        const draft = parseWriterDraft(wire);
        return hostProposal(context, draft.blocks, draft.ruling!);
      } },
    }, ice);
    const initial = await runtime.createCampaign({});
    const result = await submit(runtime, initial, action);
    const turn = await waitTurn(runtime, initial.campaign_id, result.turn_id!, t => ["committed", "failed"].includes(t.phase));
    expect(turn).toMatchObject({ phase: "committed", error: null });
    expect((await runtime.getPlayerState(initial.campaign_id)).cues).toContainEqual(expect.objectContaining({ asset_id: "cg_14", timing: "on_turn_end" }));
    const saved = await runtime.importSaveArchive(await runtime.exportSaveArchive(initial.campaign_id));
    if (!saved.ok) throw new Error(saved.error.code);
    const state = await runtime.getPlayerState(saved.campaign_id);
    expect(state.latest_blocks.map(b => b.text)).toEqual([action.payload.text, ...lines]);
    expect(state.latest_blocks.at(-1)?.text).toBe("林翩翩俯下身，紧紧抱住了你。");
    expect(state.latest_blocks.filter(b => b.speaker?.identity_confirmed && b.speaker.speaker_id === "pianpian")).toHaveLength(4);
    expect(state.latest_blocks.filter(b => b.text.includes("加值合计")).map(b => b.text))
      .toEqual([variant === "none" ? "「你的加值合计 20。」" : "「你的加值合计 23。」"]);
    expect(state.pending_decision).toBeNull();
    expect(state.pending_fate).toBeUndefined();
    expect(state.response_point.type).toBe("free_action");
    expect(JSON.stringify(state)).not.toMatch(/ice_rescue|待办·湿衣/u);
    const branch = await repo.transaction(tx => loadBranch(tx, state.campaign_id, state.branch_id));
    expect(branch.state.host).toMatchObject({ ice_rescue: true, notes: [expect.stringContaining("尚未上岸")] });
    expect(branch.state.scene.location_label).toBe("什刹海冰面");
    expect(branch.state.inventory).toEqual(ice.inventory);
    expect(branch.state.player_specialty).toBe(ice.player_specialty);
    expect(JSON.stringify(branch.state)).not.toMatch(/加值合计|[+＋]10|"(?:bonus|fate_requested)"/u);
    const continued = await buildStoryContext(index, { ...ctx, state: branch.state });
    expect(JSON.parse(continued.writer.user).主持记录.ice_rescue).toBe(true);
    expect(JSON.stringify(continued.extractor.context)).not.toContain("ice_rescue");
    const repeat = await submit(runtime, state, action);
    const refused = await waitTurn(runtime, state.campaign_id, repeat.turn_id!, t => ["committed", "failed"].includes(t.phase));
    expect(refused.error?.code).toBe("INVALID_PROPOSAL");
    expect((await runtime.getPlayerState(state.campaign_id)).state_version).toBe(state.state_version);
  } finally { await db.dispose(); }
});

it.each(["湖心，她崴脚了。你怎么办？", "离岸前冰缝骤开。跳不跳？"])("leaves the choice open without a roll: %s", text => {
  const stop = hostProposal(ctx, [{ kind: "narration", text }], { response_point: { type: "free_action" } });
  expect(approveNarrative(ctx, stop).response.type).toBe("free_action");
  expect(() => approveNarrative(ctx, { ...stop, ruling: { request_fate: true } })).toThrow("Joint ice crossing requires no roll");
  expect(() => approveNarrative(ctx, { ...stop, decision: { kind: "ordinary", difficulty_dc: 20, specialty_key: null,
    action_summary: "过湖", success_stakes: "站稳", failure_stakes: "滑倒" } })).toThrow("Joint ice crossing requires no roll");
});

it("allows landing after the breakout without staging Zhiyou's rescue", () => {
  const text = "一名追兵坠湖，其余止步。你们一道上岸。";
  const proposal = hostProposal(ctx, [{ kind: "narration", text }], { response_point: { type: "free_action" } });
  expect(JSON.stringify(approveNarrative(ctx, proposal).events)).not.toContain("ice_rescue");
  expect(() => approveNarrative(ctx, { ...proposal, ruling: { ice_rescue: true } })).toThrow(InvalidProposal);
});

it("normalizes arithmetic and standalone script lines only after the full bonus sequence", async () => {
  const { wire } = await performance("theatre");
  const canonical = parseWriterDraft(wire);
  for (const change of [wire.replace("合计 23","合计 20"), wire.replace("合计 23","总计 二十三"),
      wire.replace("把骰子收起来吧","收起骰子吧").replace("你已经成功了","你已成功了")]) {
    const d = parseWriterDraft(change);
    const result = approveNarrative(ctx,hostProposal(ctx,d.blocks,d.ruling!));
    expect(result.proposal.blocks).toEqual(canonical.blocks);
    expect(result.proposal.ruling?.ice_rescue).toBe(true);
  }
  const noTotal = canonical.blocks.filter(b=>!b.text.includes("加值合计"));
  const result = approveNarrative(ctx,hostProposal(ctx,noTotal,canonical.ruling!));
  expect(result.proposal.blocks.map(b=>b.text).join("\n")).toBe(canonical.blocks.map(b=>b.text).join("\n"));
});

it("rejects a conflicting die, missing scene beat or wrong bonus for a declared performance", async () => {
  const { wire } = await performance("theatre");
  const draft = parseWriterDraft(wire);
  const p = hostProposal(ctx, draft.blocks, draft.ruling!);
  expect(p.decision).toBeUndefined();
  expect(() => approveNarrative(ctx, { ...p, decision: { kind: "ordinary", difficulty_dc: 20, specialty_key: null,
    action_summary: "爬出冰窟", success_stakes: "爬上冰面。", failure_stakes: "没能爬上来。" } })).toThrow(InvalidProposal);
  expect(() => approveNarrative(ctx, { ...p, ruling: { ...p.ruling, request_fate: true } })).toThrow(InvalidProposal);
  expect(() => approveNarrative(ctx, { ...p, ruling: {} })).toThrow(InvalidProposal);
  // A misplaced dialogue block cannot bypass the missing-ruling guard.
  const split = p.blocks.map(b => b.text.includes("+10") ? { ...b, kind: "dialogue" as const, speaker: "pianpian" as const } : b);
  expect(() => approveNarrative(ctx, { ...p, blocks: split, ruling: {} })).toThrow("Ice rescue performance missing ruling");
  for (const changed of [wire.replace("紧紧抱住了你", "望着你"), wire.replace("把骰子收起来吧", "再掷一次"),
    wire.replace("合计 23", "合计 23。加值合计 20"), wire.replace("+10。", "+11。").replace("合计 23", "合计 24"),
    wire.replace("+2。", "……").replace("合计 23", "合计 21")]) {
    const bad = parseWriterDraft(changed);
    expect(() => approveNarrative(ctx, hostProposal(ctx, bad.blocks, bad.ruling!))).toThrow(InvalidProposal);
  }
  const ordinary = approveNarrative(ctx, { ...p, blocks: [{ kind: "narration", text: "你想起那年冬天的冰窟。" }], ruling: {} });
  expect(JSON.stringify(ordinary.events)).not.toContain("ice_rescue");
});

it.each(["qianhai_shore", "qianhai_banquet"] as const)("keeps the temple glance separate from %s", location => {
  const state = { ...ice, location };
  expect(possibleIllustrations(state)).not.toContain("cg01");
  expect(illustrationBlockReason("cg01", state, new Set())).toBe("story_phase");
});

it("guides and accepts the third ice rescue before the deaths are confirmed", async () => {
  const draft = parseWriterDraft((await performance("none")).wire);
  const states: WorldState[] = [{ ...ice, banquet_wine: { plan_completed: true } }];
  for (const status of ["partial", "depleted"] as const) {
    states.push({ ...ice, banquet_wine: {}, host: { notes: [], maps: [], key_items: { arsenic: { status } } } });
  }
  for (const state of states) {
    const crossing = { ...ctx, state };
    expect((await buildStoryContext(index, crossing)).writer.user).toContain("落水前固定停两次：湖心翩翩崴脚，停给知宥想办法；离岸前冰缝骤开，问跳不跳，再停");
    expect(() => approveNarrative(crossing, hostProposal(crossing, draft.blocks, draft.ruling!))).not.toThrow();
  }
});

it("limits the rescue instructions and mandatory landing check to a joint crossing", async () => {
  const landing = hostProposal(ctx, [{ kind: "narration", text: "你们一道上岸。" }], { response_point: { type: "free_action" } });
  expect(() => approveNarrative(ctx, landing)).toThrow("Ice rescue skipped before landing");
  expect((await buildStoryContext(index, ctx)).writer.user).toContain("六笔合计 23");
  const ordinary = { ...ice, banquet_wine: {} };
  const daytime = { ...ordinary, calendar: { ...calendarFor(ice), clock: storyMoment(2, 15, 12) } };
  const breakout: WorldState = { ...ice, banquet_scene: { confrontation: { approach: "direct", succeeded: false } } };
  const draft = parseWriterDraft((await performance("none")).wire);
  for (const state of [ordinary, daytime, breakout]) {
    const other = { ...ctx, state };
    expect((await buildStoryContext(index, other)).writer.user).not.toContain("六笔合计 23");
    expect(() => approveNarrative(other, landing)).not.toThrow();
    expect(() => approveNarrative(other, hostProposal(other, draft.blocks, draft.ruling!))).toThrow("Ice rescue requires");
  }
});

it.each([
  ["常驻/4_春杏捎话.md", "medicine-visit"], ["常驻/4_春杏捎话.md", "next-meeting"],
  ["详本/15.md", "banquet-breakout"], ["详本/16.md", "butterfly-night"], ["01_人物.md", "ref-butterfly"],
])("indexes %s#%s", async (path, anchor) => {
  expect((await index.section(path, anchor)).anchor).toBe(anchor);
});
