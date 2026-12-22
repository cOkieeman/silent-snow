import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlayerSnapshotSchema } from "@xueluo/contracts";
import { WorldStateSchema, type NarrativeProposal } from "@xueluo/contracts/internal";
import type { HttpRequest, StorySourceLoader } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime, createGameRuntime, type DevelopmentCheckpointId, type WriterSandboxSpec } from "@xueluo/engine";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { sleepClosureError } from "../../packages/engine/src/domain/sleep-closure.js";
import { customCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { charactersPath, createStoryIndex, manualPath, originalPath, sourceInventory, supplementRulesPath, worldbookPath } from "../../packages/engine/src/retrieval/index.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { deferred, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const model = {
  provider: "openai_compatible", base_url: "https://model.example.test", model: "fixture-model", api_key: "test-only-writer-workbench-key",
} as const;
const quiet: NarrativeProposal = {
  blocks: [{ kind: "narration", text: "檐下传来一声轻响。" }], events: [], response_point: { type: "free_action" }, sources: [],
};
const answer: NarrativeProposal = { ...quiet, blocks: [{ kind: "ooc_answer", text: "眼下只听得见檐下的响动。" }] };

function offlineModel(...proposals: NarrativeProposal[]) {
  const request = vi.fn(async (req: HttpRequest) => {
    const { messages } = JSON.parse(req.body ?? "") as { messages: { content: string }[] };
    const system = messages[0]!.content;
    const pending = proposals[0];
    if (!pending) throw new Error("Unexpected offline request");
    const { blocks, ...extracted } = pending;
    const extracting = system.startsWith("【协议提取】");
    if (extracting || pending.ruling || blocks[0]?.kind === "ooc_answer") proposals.shift();
    const content = JSON.stringify(pending.ruling ? { blocks, ruling: {
      ...pending.ruling, response_point: pending.response_point, presentation: pending.presentation, suggested_actions: [],
    } } : extracting ? extracted : { blocks });
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }) };
  });
  return { request };
}

async function boot(proposals: NarrativeProposal[], source = storySource) {
  const sqlite = db.open();
  const http = offlineModel(...proposals);
  const runtime = await createDevelopmentGameRuntime({ sqlite, http, secrets: memorySecrets(), storySource: source });
  await runtime.saveModelConfig(model);
  return { runtime, http, repo: new SqliteRepository(sqlite) };
}

async function savedState(repo: SqliteRepository, campaignId: string, branchId: string) {
  const row = await repo.transaction(tx => tx.get<{ state: unknown }>("branches", campaignId, branchId));
  return WorldStateSchema.parse(row?.state);
}

const checkpoints = [
  ["W01_FIRST_NIGHT", 2, 10, 1200, "observation_ward", "offstage", false],
  ["W02_POX_TEMPLE_DAY11", 2, 11, 360, "observation_ward", "offstage", false],
  ["W03_POX_TEMPLE_DAY12_TALK", 2, 12, 840, "observation_ward", "face_to_face", true],
  ["W04_HUODE_OLD_LIN", 2, 13, 540, "huode_temple", "offstage", true],
  ["W05_CITY_SHOP_INVESTIGATION", 2, 14, 840, "clothing_shop", "offstage", true],
  ["W06_DAY15_BANQUET", 2, 15, 1100, "prince_residence_grooming", "face_to_face", true],
  ["W07_COURTYARD_DAILY", 2, 22, 840, "courtyard", "face_to_face", true],
  ["W08_COURTYARD_WALL_SACHET", 2, 23, 1080, "courtyard_outer_wall", "behind_wall", true],
  ["W09_INQUIRY_TIGHTENED", 3, 5, 840, "courtyard_outer_wall", "behind_wall", true],
  ["W10_DEPARTURE_FERRY_FATE", 3, 23, 360, "outside_beijing", "face_to_face", true],
  ["W11_RECONCILIATION", 4, 2, 540, "outside_beijing", "face_to_face", true],
] as const satisfies ReadonlyArray<readonly [DevelopmentCheckpointId, number, number, number, string, string, boolean]>;

const publicBoundary = /Reflection|主持私记|私用索引|turn_preset|cg_conditions|api_key|02_原作文本\.md|history_omitted|generation_attempt_id/iu;

it.each(checkpoints)("creates and plays %s offline", async (id, month, day, minute, location, visibility, identified) => {
  const { runtime, http, repo } = await boot([quiet]);
  const snapshot = PlayerSnapshotSchema.parse(await runtime.createCheckpointCampaign(id));
  const state = await savedState(repo, snapshot.campaign_id, snapshot.branch_id);
  expect(state).toMatchObject({ location, visibility, identity_known: identified, intro_pending: false, gate_queue: false });
  expect(calendarFor(state).clock).toEqual(storyMoment(month, day, minute / 60));
  expect(calendarFor(state).first_entry?.method).toBe("observation_transfer");
  expect(calendarFor(state).recognized_pianpian).toBe(identified);
  expect(Boolean(calendarFor(state).milestones.player_first_sleep)).toBe(id !== "W01_FIRST_NIGHT");
  expect(state.cg06_doorway).toBe(id === "W07_COURTYARD_DAILY");
  expect(snapshot.stage).toMatchObject({ visibility_mode: visibility, character_asset_id: null });
  expect(snapshot.latest_blocks).toMatchObject([{ kind: "narration" }]);
  expect(JSON.stringify(snapshot)).not.toMatch(publicBoundary);
  expect(http.request).not.toHaveBeenCalled();
  const turn = await submit(runtime, snapshot, { command_type: "player_action", payload: { text: "我听听周围的动静。" } });
  expect((await waitTurn(runtime, snapshot.campaign_id, turn.turn_id!, t => t.phase === "committed" || t.phase === "failed")).phase).toBe("committed");
  const trace = await runtime.getLastTurnTrace(snapshot.campaign_id);
  expect(trace).toMatchObject({ turn_id: turn.turn_id, status: "completed", context_mode: "segmented" });
  if (id === "W03_POX_TEMPLE_DAY12_TALK") {
    expect(JSON.parse(trace!.raw_user!).主持记录.历次记载).toMatchObject({
      milestones: { observation_inspected: storyMoment(2, 12, 7) }, inspection_result: "fever_only",
    });
  }
  for (const [kind, path] of [["manual", manualPath], ["characters", charactersPath]] as const) {
    const segment = trace?.segments?.find(item => item.kind === kind);
    expect(segment?.truncated).toBe(false);
    const source = await storySource.readText(path);
    if (kind === "characters") expect(segment?.text === source).toBe(true);
    else {
      const manifest = (await createStoryIndex(storySource).loadManifest())!;
      const paths = manifest.resident.filter(p => p !== charactersPath && p !== supplementRulesPath);
      const core = (await Promise.all(paths.map(p => storySource.readText(p)))).join("");
      expect(segment!.text === core).toBe(true);
      const [key, ...active] = trace!.active_packs!;
      expect(active).toEqual([...manifest.stages[key!]!, ...(id === "W11_RECONCILIATION" ? ["后日谈/来日.md"] : [])]);
      const scripts = trace!.segments!.find(s => s.id === "active")!;
      for (const file of active) expect(scripts.text.includes(await storySource.readText(file))).toBe(true);
    }
    expect(trace!.raw_system!.includes(segment!.text)).toBe(true);
  }
  expect(http.request).toHaveBeenCalledTimes(2);
});

it("opens the three temple checkpoints at the rear hall with their own illness and encounter history", async () => {
  const { runtime, repo } = await boot([]);
  for (const [id, day, detail] of [
    ["W01_FIRST_NIGHT", 10, "靠边的病铺"], ["W02_POX_TEMPLE_DAY11", 11, "病铺上睁开眼。"],
    ["W03_POX_TEMPLE_DAY12_TALK", 12, "团扇落在筐边"],
  ] as const) {
    const snapshot = await runtime.createCheckpointCampaign(id);
    const state = await savedState(repo, snapshot.campaign_id, snapshot.branch_id);
    expect(snapshot.scene_meta.location_label).toBe("痘神庙后殿");
    expect(snapshot.latest_blocks[0]!.text).toContain(detail);
    expect(state.relationships).toBe("none");
    const calendar = calendarFor(state);
    expect(calendar.milestones.observation_inspected).toEqual(day === 12 ? storyMoment(2, day, 7) : undefined);
    expect(calendar.inspection_result).toBe(day === 12 ? "fever_only" : undefined);
    if (day === 11) expect(snapshot.latest_blocks[0]!.text).not.toMatch(/窸窣|响动|竹筐|衣架|晨检/u);
    expect(calendar.recognized_pianpian).toBe(day === 12);
    expect(calendar.sachet.held_by).toBe("pianpian");
  }
});

it("seeds the wall and inquiry at their separate facts and loads their distinct chapters", async () => {
  const { runtime, repo } = await boot([quiet, quiet]);
  const wall = await runtime.createCheckpointCampaign("W08_COURTYARD_WALL_SACHET");
  const inquiry = await runtime.createCheckpointCampaign("W09_INQUIRY_TIGHTENED");
  const wallCalendar = calendarFor(await savedState(repo, wall.campaign_id, wall.branch_id));
  const inquiryCalendar = calendarFor(await savedState(repo, inquiry.campaign_id, inquiry.branch_id));
  expect(wallCalendar.wall).toEqual({ site: "courtyard", discovered_at: storyMoment(2, 23, 18) });
  expect(wallCalendar.milestones.doduo_onset).toBeUndefined();
  expect(inquiryCalendar).toMatchObject({
    wall: { site: "blocked_courtyard" }, inquiry: { basis: { kind: "original" }, original_records: { courtyard_moved: storyMoment(2, 18, 9) } },
    milestones: { doduo_onset: storyMoment(2, 25, 8), inquiry_order_received: storyMoment(3, 2, 18), courtyard_guard_tightened: storyMoment(3, 5, 12) },
  });
  for (const [snapshot, text, ref] of [
    [wall, "我隔墙问香囊还在不在。", "5.11 香囊"],
    [inquiry, "我隔墙听她说起门规。", "R4.4"],
  ] as const) {
    const turn = await submit(runtime, snapshot, { command_type: "player_action", payload: { text } });
    await waitTurn(runtime, snapshot.campaign_id, turn.turn_id!, t => t.phase === "committed");
    expect((await runtime.getLastTurnTrace(snapshot.campaign_id))?.raw_system?.includes(ref)).toBe(true);
  }
});

it("starts before the ferry die and lets the ending checkpoint actually begin reconciliation", async () => {
  const boarding = "你扶她上船，船离了岸，出了京城。";
  const oldStory = "我那时没有说，是怕你再把我推开。";
  const { runtime, repo } = await boot([
    { ...quiet, blocks: [{ kind: "narration", text: boarding }],
      ruling: { location_label: "离岸的船上", visibility: "face_to_face", identified: true, notes: ["船已离岸，尚未安顿"] } },
    { ...quiet, blocks: [{ kind: "dialogue", speaker: "pianpian", text: oldStory }],
      ruling: { notes: ["旧话还没有说完"] } },
  ]);
  const ferry = await runtime.createCheckpointCampaign("W10_DEPARTURE_FERRY_FATE");
  expect(ferry.pending_fate).toBeUndefined();
  const boarded = await submit(runtime, ferry, { command_type: "player_action", payload: { text: "我扶她上船，一同离京。" } });
  await waitTurn(runtime, ferry.campaign_id, boarded.turn_id!, t => t.phase === "committed");
  const departure = await runtime.getPlayerState(ferry.campaign_id);
  expect(departure.pending_fate).toBeUndefined();
  expect(departure.allowed_commands).toContain("player_action");
  expect((await savedState(repo, ferry.campaign_id, ferry.branch_id)).host?.notes).toEqual(["船已离岸，尚未安顿"]);
  expect(JSON.stringify(departure)).not.toContain("尚未安顿");
  const epilogue = await runtime.createCheckpointCampaign("W11_RECONCILIATION");
  expect(epilogue.ending).toEqual({ outcome: "HE", phase: "reconciliation" });
  const talked = await submit(runtime, epilogue, { command_type: "player_action", payload: { text: "你说吧，我听着。" } });
  await waitTurn(runtime, epilogue.campaign_id, talked.turn_id!, t => t.phase === "committed");
  const continued = await savedState(repo, epilogue.campaign_id, epilogue.branch_id);
  expect(endingFor(continued)).toMatchObject({ departed_via: "boat", health: "risk_resolved", phase: "reconciliation" });
  expect(continued.host?.notes).toEqual(["旧话还没有说完"]);
  expect((await runtime.getLastTurnTrace(epilogue.campaign_id))?.raw_system?.includes("融化坚冰与和解")).toBe(true);
});

const spec: WriterSandboxSpec = {
  title: "沙盒复测", month: 2, day: 12, time_of_day: "午后", location: "courtyard",
  location_label: "偏院门边", visibility: "face_to_face", identity_known: true,
  relationships: "considering", opening_premise: "门边挂着一盏灯。你在檐下等人。",
};

it.each([
  ["observation_ward", "痘神庙东偏院观察院", "痘神庙后殿"],
  ["pox_temple_laundry", "痘神庙晾衣处", "痘神庙后殿"],
  ["observation_ward", "庙后药房", "庙后药房"],
] as const)("resumes %s / %s with the same place in the snapshot and both model prompts", async (location, location_label, current) => {
  const { runtime, http } = await boot([quiet]);
  const initial = await runtime.createCustomCheckpointCampaign({ ...spec, location, location_label, opening_premise: "你在此处稍歇。" });
  expect(initial.scene_meta.location_label).toBe(current);
  const turn = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我听听身边的动静。" } });
  await waitTurn(runtime, initial.campaign_id, turn.turn_id!, item => item.phase === "committed");
  const messages = http.request.mock.calls.map(([request]) => JSON.parse(JSON.parse(request.body!).messages[1].content));
  expect(messages[0].当前场景.地点).toBe(current);
  expect(messages[1].scene.location_label).toBe(current);
});

it("accepts the workbench defaults and distinguishes valid and invalid lunar month ends", async () => {
  const { runtime } = await boot([]);
  const defaults: WriterSandboxSpec = {
    title: "编剧沙盒 · 2月12日 痘神庙大殿",
    month: 2, day: 12, time_of_day: "午后", location: "pox_temple", location_label: "痘神庙大殿",
    visibility: "face_to_face", identity_known: true, relationships: "offered",
    milestones: { player_first_sleep: true, recognized_pianpian: true, wall_discovered: false,
      doduo_onset: false, courtyard_tightened: false, left_estate: false },
    opening_premise: "你与林翩翩在痘神庙墙边重逢，旧忆已回笼，眼下正谈及往后去向。",
  };
  expect((await runtime.createCustomCheckpointCampaign(defaults)).scene_meta).toMatchObject({
    lunar_date: "顺治六年二月十二", time_of_day: "午后",
  });
  expect((await runtime.createCustomCheckpointCampaign({ ...defaults, day: 30 })).scene_meta.lunar_date)
    .toBe("顺治六年二月三十");
  await expect(runtime.createCustomCheckpointCampaign({ ...defaults, month: 3, day: 30 }))
    .rejects.toMatchObject({ detail: { code: "INVALID_INPUT", message: expect.stringContaining("三月只有二十九日") } });
});

it.each(["子时", "天黑"])("gives the workbench a field-specific error for the unsupported time label %s", async time_of_day => {
  const { runtime } = await boot([]);
  await expect(runtime.createCustomCheckpointCampaign({ ...spec, time_of_day }))
    .rejects.toMatchObject({ detail: { code: "INVALID_INPUT", message: expect.stringContaining("时段无法识别") } });
});

it("explains anonymous opening and unseen face errors without echoing protected prose", async () => {
  const { runtime } = await boot([]);
  await expect(runtime.createCustomCheckpointCampaign({
    ...spec, visibility: "unknown_voice", opening_premise: "林翩翩在墙后开口。",
  })).rejects.toMatchObject({ detail: { code: "INVALID_INPUT", message: "身份尚未辨明，请把开场前史中的姓名或可辨身份称谓改成匿名描述。" } });
  await expect(runtime.createCustomCheckpointCampaign({
    ...spec, visibility: "behind_wall", opening_premise: "她垂眼望向窗外。",
  })).rejects.toMatchObject({ detail: { code: "INVALID_INPUT", message: "当前不可见人物面容，请改写开场前史中的面容或神态描写。" } });
});

it("creates independent custom saves with the selected clock and milestones, and supports export and backtracking", async () => {
  const { runtime, repo } = await boot([quiet]);
  const custom = await runtime.createCustomCheckpointCampaign({
    ...spec, time_of_day: "14:20",
    milestones: { player_first_sleep: true, doduo_onset: true, wall_discovered: true, courtyard_tightened: true, left_estate: true },
  });
  const other = await runtime.createCustomCheckpointCampaign(spec);
  expect(other.campaign_id).not.toBe(custom.campaign_id);
  const clock = { date: { year: 1649, month: 2, day: 12 }, minute_of_day: 860 };
  expect(custom.scene_meta).toEqual({ lunar_date: "顺治六年二月十二", time_of_day: "14:20", location_label: "偏院门边",
    traditional_time: "未正一刻", minute_of_day: 860 });
  const state = await savedState(repo, custom.campaign_id, custom.branch_id);
  expect(state).toMatchObject({
    relationships: "considering", ending: { left_estate: true },
    calendar: { clock, recognized_pianpian: true,
      milestones: { player_first_sleep: clock, doduo_onset: clock, courtyard_guard_tightened: clock },
      wall: { site: "blocked_courtyard", discovered_at: clock } },
  });
  const turn = await submit(runtime, custom, { command_type: "player_action", payload: { text: "我听听檐下的动静。" } });
  await waitTurn(runtime, custom.campaign_id, turn.turn_id!, t => t.phase === "committed");
  const exported = await runtime.exportSaveArchive(custom.campaign_id);
  const imported = await runtime.importSaveArchive(exported);
  expect(imported.ok).toBe(true);
  const current = await runtime.getPlayerState(custom.campaign_id);
  const back = await submit(runtime, current, { command_type: "backtrack_to_turn", payload: { turn_id: custom.turn_id! } });
  expect(back.snapshot.scene_meta).toEqual(custom.scene_meta);
  expect(back.snapshot.branch_id).not.toBe(custom.branch_id);
  expect((await runtime.getHistory(other.campaign_id, other.branch_id)).blocks).toHaveLength(1);
});

it("initializes player maps from the actual place of a custom checkpoint", async () => {
  const { runtime, repo } = await boot([]);
  const entered = await runtime.createCustomCheckpointCampaign({
    ...spec, location: "prince_residence", location_label: "多铎主府前院",
    opening_premise: "你在前院站定。", milestones: {},
  });
  expect(entered.unlocked_map_asset_ids).toEqual(["map_mansion_courtyard"]);
  for (const [label, site, place, maps] of [
    ["豫王府西侧外墙南段", "main_residence", "west_wall_south", ["map_mansion_perimeter"]],
    ["另址独立偏院外墙", "courtyard", "separate_courtyard_wall", []],
  ] as const) {
    const found = await runtime.createCustomCheckpointCampaign({
      ...spec, location: "courtyard_outer_wall", location_label: label,
      opening_premise: "你站在先前发现裂缝的地方。", milestones: { wall_discovered: true },
    });
    expect(found.unlocked_map_asset_ids).toEqual(maps);
    const branch = await savedState(repo, found.campaign_id, found.branch_id);
    expect(branch.calendar?.wall).toMatchObject({ site, discovered_place: place, discovered_at: branch.calendar?.clock });
  }
});

it("rejects invalid custom fields and nonpublic prose before writing any campaign", async () => {
  const { runtime } = await boot([]);
  const invalid = [
    { location: "not-a-location" }, { month: 5 }, { day: 0 }, { month: 3, day: 30 }, { day: 1.5 },
    { time_of_day: "24:00" }, { visibility: "visible" }, { location_label: "   " },
    { extra: true }, { milestones: { private_flag: true } }, { opening_premise: " " },
    { opening_premise: "主持私记在这儿。" },
    { visibility: "unknown_voice", title: "林翩翩在门内" },
    { visibility: "unknown_voice", location_label: "林翩翩门外" },
    { visibility: "unknown_voice", opening_premise: "门后是林翩翩。" },
    { visibility: "offstage", opening_premise: "她露出侧脸。" },
  ];
  for (const changes of invalid) {
    await expect(runtime.createCustomCheckpointCampaign({ ...spec, ...changes } as WriterSandboxSpec))
      .rejects.toMatchObject({ detail: { code: "INVALID_INPUT" } });
  }
  expect(await runtime.listCampaigns()).toEqual([]);
});

it("forces anonymous voice even when both recognition switches are set and keeps offstage unstaged", async () => {
  const disguised: NarrativeProposal = { ...quiet,
    blocks: [{ kind: "dialogue", speaker: "pianpian", text: "谁在外面？" }],
    presentation: [{ kind: "pianpian_expression", expression: 1 }, { kind: "cg06", observed: "low_and_thoughtful" }],
  };
  const { runtime, repo } = await boot([disguised]);
  const hidden = await runtime.createCustomCheckpointCampaign({
    ...spec, visibility: "unknown_voice", milestones: { recognized_pianpian: true },
    opening_premise: "门紧闭。里面传来一声问话。",
  });
  expect(await savedState(repo, hidden.campaign_id, hidden.branch_id)).toMatchObject({
    identity_known: false, cg06_doorway: false, calendar: { recognized_pianpian: false },
  });
  const turn = await submit(runtime, hidden, { command_type: "player_action", payload: { text: "我隔门听。" } });
  await waitTurn(runtime, hidden.campaign_id, turn.turn_id!, t => t.phase === "committed");
  const read = await runtime.getPlayerState(hidden.campaign_id);
  expect(read.latest_blocks.at(-1)?.speaker).toEqual({ display_name: "未知声源", identity_confirmed: false });
  expect(read.stage.character_asset_id).toBeNull();
  expect(read.cues).toEqual([]);
  expect(JSON.stringify(read)).not.toMatch(/林翩翩|pianpian/iu);
  const offstage = await runtime.createCustomCheckpointCampaign({ ...spec, visibility: "offstage" });
  expect(offstage.stage).toMatchObject({ visibility_mode: "offstage", character_asset_id: null });
  expect(await savedState(repo, offstage.campaign_id, offstage.branch_id)).toMatchObject({
    identity_known: true, cg06_doorway: false, calendar: { recognized_pianpian: true },
  });
});

it("skips missing and blank optional rules without adding them to the official fingerprint", async () => {
  const missing = vi.fn(async path => {
    if (path === supplementRulesPath) throw new Error("Optional file missing");
    return storySource.readText(path);
  });
  const absent = createStoryIndex({ ...storySource, readText: missing });
  await expect(absent.supplementRules()).resolves.toBeNull();
  expect(missing).toHaveBeenCalledExactlyOnceWith(supplementRulesPath);
  const blank = createStoryIndex({ ...storySource, readText: p => p === supplementRulesPath ? Promise.resolve(" \n\t ") : storySource.readText(p) });
  await expect(blank.supplementRules()).resolves.toBeNull();
  expect(await blank.verifySourceFiles()).toEqual(sourceInventory.map(({ path }) => ({ path, matches: true })));
});

it("refreshes the entire supplement at the user tail without changing the static prefix", async () => {
  let supplement = "补充约定。" + "灯".repeat(16_015) + "此行也保留。";
  const source: StorySourceLoader = {
    ...storySource, readText: vi.fn(async path => path === supplementRulesPath ? supplement : storySource.readText(path)),
  };
  const { runtime, http } = await boot([quiet, quiet, answer], source);
  expect(await createStoryIndex(source).verifySourceFiles()).toEqual(sourceInventory.map(({ path }) => ({ path, matches: true })));
  const live = await runtime.createCheckpointCampaign("W04_HUODE_OLD_LIN");
  const other = await runtime.createCheckpointCampaign("W04_HUODE_OLD_LIN");
  expect(await runtime.getLastTurnTrace(live.campaign_id)).toBeNull();
  const turn = await submit(runtime, live, { command_type: "player_action", payload: { text: "我找找老林头在不在。" } });
  await waitTurn(runtime, live.campaign_id, turn.turn_id!, t => t.phase === "committed");
  const { messages } = JSON.parse(http.request.mock.calls[0]![0].body!) as { messages: { content: string }[] };
  const writerUser = JSON.parse(messages[1]!.content);
  expect(messages[0]!.content.includes(supplement)).toBe(false);
  expect(Object.keys(writerUser).slice(-2)).toEqual(["编剧补充规则", "本轮输入"]);
  expect(writerUser.编剧补充规则 === supplement).toBe(true);
  const trace = await runtime.getLastTurnTrace(live.campaign_id);
  expect(trace).toMatchObject({ turn_id: turn.turn_id, status: "completed", history_omitted: 0 });
  expect(trace?.sources).toContainEqual({ ref: supplementRulesPath, characters: supplement.length, truncated: false });
  expect(trace?.raw_system === messages[0]!.content && trace?.raw_user === messages[1]!.content).toBe(true);
  expect(trace?.segments?.slice(-2).map(item => item.kind)).toEqual(["supplement", "player_input"]);
  expect(http.request.mock.calls[1]![0].body!.includes(supplement)).toBe(false);
  expect(await runtime.getLastTurnTrace(other.campaign_id)).toBeNull();
  trace!.sources.length = 0;
  expect((await runtime.getLastTurnTrace(live.campaign_id))?.sources.length).toBeGreaterThan(0);
  const displayed = await runtime.getPlayerState(live.campaign_id);
  const history = await runtime.getHistory(live.campaign_id, live.branch_id);
  expect(JSON.stringify([displayed, history])).not.toMatch(/编剧补充规则|补充约定|history_omitted|sources/u);

  supplement = "重载后的约定。";
  const reread = await submit(runtime, displayed, { command_type: "player_action", payload: { text: "我继续听着。" } });
  await waitTurn(runtime, live.campaign_id, reread.turn_id!, t => t.phase === "committed");
  expect(await runtime.getLastTurnTrace(live.campaign_id)).toMatchObject({
    turn_id: reread.turn_id, sources: expect.arrayContaining([{ ref: supplementRulesPath, characters: supplement.length, truncated: false }]),
  });
  expect((await runtime.getLastTurnTrace(live.campaign_id))?.raw_system === trace?.raw_system).toBe(true);
  const ooc = await submit(runtime, other, { command_type: "ooc_question", payload: { text: "附近有什么响动？" } });
  await waitTurn(runtime, other.campaign_id, ooc.turn_id!, t => t.phase === "committed");
  const oocTrace = await runtime.getLastTurnTrace(other.campaign_id);
  expect(oocTrace).toMatchObject({ turn_id: ooc.turn_id, history_omitted: 0, sources: [] });
  expect(oocTrace?.raw_system?.length).toBeLessThan(2048);
  expect(vi.mocked(source.readText).mock.calls.filter(([path]) => path === supplementRulesPath)).toHaveLength(2);
  await runtime.deleteCampaign(live.campaign_id);
  expect(await runtime.getLastTurnTrace(live.campaign_id)).toBeNull();

  const regular = await createGameRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource });
  expect(regular).not.toHaveProperty("getLastTurnTrace");
  expect(regular).not.toHaveProperty("createCustomCheckpointCampaign");
});

it("keeps an in-flight turn, its trace and its live subscription when the same driver reloads", async () => {
  const modelScript = offlineModel(quiet, quiet);
  const entered = deferred<void>();
  const release = deferred<void>();
  const request = vi.fn(async (input: HttpRequest) => {
    if (request.mock.calls.length === 1) {
      entered.resolve();
      await release.promise;
    }
    return modelScript.request(input);
  });
  const options = { sqlite: db.open(), http: { request }, secrets: memorySecrets(), storySource };
  const original = await createDevelopmentGameRuntime(options);
  const active = await original.createCheckpointCampaign("W04_HUODE_OLD_LIN");
  await original.saveModelConfig(model);
  const seen = vi.fn();
  const unsubscribe = original.subscribeEvents(active.campaign_id, active.event_cursor, seen);
  try {
    const { turn_id } = await submit(original, active, { command_type: "player_action", payload: { text: "我静听片刻。" } });
    await entered.promise;
    const supplement = "热重载后的约定。";
    const reloaded = await createDevelopmentGameRuntime({ ...options, storySource: {
      ...storySource, readText: path => path === supplementRulesPath ? Promise.resolve(supplement) : storySource.readText(path),
    } });
    expect(await reloaded.getLastTurnTrace(active.campaign_id)).toMatchObject({
      turn_id, status: "generating", raw_system: expect.any(String), raw_user: expect.any(String),
    });
    expect((await reloaded.getTurn(active.campaign_id, turn_id!)).phase).toBe("generating");
    release.resolve();
    await waitTurn(reloaded, active.campaign_id, turn_id!, t => t.phase === "committed");
    expect(request).toHaveBeenCalledTimes(2);

    const next = await submit(reloaded, await reloaded.getPlayerState(active.campaign_id), {
      command_type: "player_action", payload: { text: "我再听一阵。" },
    });
    await waitTurn(reloaded, active.campaign_id, next.turn_id!, t => t.phase === "committed");
    await vi.waitFor(() => {
      const received = seen.mock.calls.map(([event]) => event);
      expect(received.filter(event => event.type === "turn_committed").map(event => event.turn_id)).toEqual([turn_id, next.turn_id]);
      expect(received.some(event => event.turn_id === next.turn_id && event.stage === "writing")).toBe(true);
    });
    expect(await reloaded.getLastTurnTrace(active.campaign_id)).toMatchObject({
      turn_id: next.turn_id, sources: expect.arrayContaining([{ ref: supplementRulesPath, characters: supplement.length, truncated: false }]),
    });
  } finally {
    release.resolve();
    unsubscribe();
  }
});

it("cancels the original worker through the reloaded runtime on the same driver", async () => {
  const entered = deferred<void>();
  const stopped = deferred<void>();
  const request = vi.fn((input: HttpRequest) => new Promise<never>((_, reject) => {
    input.signal!.addEventListener("abort", () => {
      stopped.resolve();
      reject(new Error("offline request aborted"));
    }, { once: true });
    entered.resolve();
  }));
  const options = { sqlite: db.open(), http: { request }, secrets: memorySecrets(), storySource };
  const original = await createDevelopmentGameRuntime(options);
  await original.saveModelConfig(model);
  const opening = await original.createCheckpointCampaign("W04_HUODE_OLD_LIN");
  const { turn_id } = await submit(original, opening, { command_type: "player_action", payload: { text: "我静听片刻。" } });
  await entered.promise;
  const reloaded = await createDevelopmentGameRuntime(options);
  const live = await reloaded.getPlayerState(opening.campaign_id);
  await submit(reloaded, live, { command_type: "stop_generation", payload: { turn_id: turn_id! } });
  await stopped.promise;
  expect((await waitTurn(reloaded, opening.campaign_id, turn_id!, t => t.phase === "stopped")).candidates).toHaveLength(0);
  expect(request).toHaveBeenCalledTimes(1);
});


it("commits a free wall crossing and an explicit milestone without route prerequisites, then reopens with the same stage", async () => {
  const location_label = "王府偏院·里屋";
  const contact: NarrativeProposal = {
    ...quiet,
    blocks: [
      { kind: "narration", text: "墙根叠着几块松砖。你踏上去翻进院中，进了里屋，眼前正是林翩翩。" },
      { kind: "dialogue", speaker: "pianpian", text: "小声些。这里倒没有旁人。" },
    ],
    ruling: {
      location: "courtyard", location_label, visibility: "face_to_face", identified: true,
      milestones: ["return_order_received"], minutes: 5, facts: ["里屋没有旁人。"],
      notes: ["他冒险从墙外进来，她并不想惊动外头。"],
    },
    presentation: [{ kind: "pianpian_expression", expression: 10 }],
  };
  const woodshed: NarrativeProposal = {
    ...quiet, blocks: [{ kind: "narration", text: "你从夹道转进多铎主府后院的柴房。枯木堆遮住了里屋。" }],
    events: [{ type: "scene_moved", method: "travel", location: "courtyard", location_label: "多铎主府后院柴房" }],
  };
  const { runtime, repo, http } = await boot([contact, quiet, woodshed]);
  const start = await runtime.createCheckpointCampaign("W08_COURTYARD_WALL_SACHET");
  const first = await submit(runtime, start, { command_type: "player_action", payload: { text: "我从松砖那里翻进院里，进里屋见她。" } });
  await waitTurn(runtime, start.campaign_id, first.turn_id!, t => t.phase === "committed");
  const trace = await runtime.getLastTurnTrace(start.campaign_id);
  expect(trace?.repair_attempts).toEqual([]);
  expect(http.request).toHaveBeenCalledTimes(1);
  const result = await savedState(repo, start.campaign_id, start.branch_id);
  expect(result).toMatchObject({ location: "courtyard", visibility: "face_to_face", scene: { location_label }, elapsed_minutes: 5,
    facts: expect.arrayContaining(["里屋没有旁人。"]), host: { notes: ["他冒险从墙外进来，她并不想惊动外头。"] },
  });
  expect(result.calendar?.milestones.return_order_received).toEqual(calendarFor(result).clock);

  const follow = await submit(runtime, await runtime.getPlayerState(start.campaign_id), {
    command_type: "player_action", payload: { text: "我听听里屋的动静。" },
  });
  await waitTurn(runtime, start.campaign_id, follow.turn_id!, t => t.phase === "committed");
  const followUser = (await runtime.getLastTurnTrace(start.campaign_id))?.raw_user;
  expect(JSON.parse(followUser!).当前场景).toMatchObject({ 地点: location_label, 视野: expect.stringContaining("当面可见") });
  const reopened = await createGameRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource });
  const snapshot = await reopened.getPlayerState(start.campaign_id);
  expect(snapshot).toMatchObject({ scene_meta: { location_label }, stage: {
    visibility_mode: "face_to_face", background_asset_id: "bg_courtyard_interior_quiet", character_asset_id: "char_pianpian_exp_10",
  } });

  const archive = await repo.exportData(start.campaign_id);
  await repo.importData(archive, "reopened-writer-sandbox");
  expect((await reopened.getPlayerState("reopened-writer-sandbox")).stage).toEqual(snapshot.stage);

  const third = await submit(runtime, snapshot, { command_type: "player_action", payload: { text: "我从夹道去主府后院的柴房看看。" } });
  await waitTurn(runtime, start.campaign_id, third.turn_id!, t => t.phase === "committed");
  expect(await reopened.getPlayerState(start.campaign_id)).toMatchObject({
    scene_meta: { location_label: "多铎主府后院柴房" },
    stage: { visibility_mode: "offstage", character_asset_id: null },
  });
});

it("caches the stable books separately from the active phase and rereads amended character text", async () => {
  const cacheMarker = "独立查验补充规则";
  let supplement = cacheMarker + "·初版";
  let characters = await storySource.readText(charactersPath);
  const source: StorySourceLoader = {
    ...storySource, readText: path => path === supplementRulesPath ? Promise.resolve(supplement)
      : path === charactersPath ? Promise.resolve(characters) : storySource.readText(path),
  };
  const request = vi.fn(async (req: HttpRequest) => {
    const body = JSON.parse(req.body!);
    const writer = Array.isArray(body.system);
    const { blocks, ...fields } = quiet;
    const content = JSON.stringify(writer ? { blocks } : fields);
    return { status: 200, headers: {}, text: JSON.stringify({
      content: [{ type: "text", text: content }],
      usage: writer ? { input_tokens: 100, cache_read_input_tokens: 70_000, output_tokens: 35 }
        : { input_tokens: 90, output_tokens: 10 },
    }) };
  });
  const runtime = await createDevelopmentGameRuntime({ sqlite: db.open(), http: { request }, secrets: memorySecrets(), storySource: source });
  await runtime.saveModelConfig({ ...model, provider: "anthropic" });
  const start = await runtime.createCheckpointCampaign("W07_COURTYARD_DAILY");
  async function play(text: string) {
    const current = await runtime.getPlayerState(start.campaign_id);
    const turn = await submit(runtime, current, { command_type: "player_action", payload: { text } });
    await waitTurn(runtime, start.campaign_id, turn.turn_id!, t => t.phase === "committed");
    return (await runtime.getLastTurnTrace(start.campaign_id))!;
  }
  const first = await play("我沿着檐走了几步。");
  supplement = cacheMarker + "·再版";
  const next = await play("我停在窗前。");
  expect(next.raw_system === first.raw_system).toBe(true);
  expect(JSON.parse(next.raw_user!).编剧补充规则).toBe(supplement);
  expect(next.usage).toEqual({ input_tokens: 70_190, cached_input_tokens: 70_000, output_tokens: 45 });
  const writer = JSON.parse(request.mock.calls[2]![0].body!);
  expect(writer.system).toHaveLength(2);
  for (const part of writer.system) expect(part.cache_control).toEqual({ type: "ephemeral" });
  const core = next.segments!.filter(s => s.kind === "characters" || s.id === manualPath);
  expect(core).toHaveLength(2);
  for (const part of core) expect(writer.system[0].text.includes(part.text)).toBe(true);
  expect(core[0]!.characters + core[1]!.characters).toBe(next.static_core_characters);
  expect(writer.system.map((p: { text: string }) => p.text).join("\n\n") === next.raw_system).toBe(true);
  expect(next.raw_system!.includes(cacheMarker)).toBe(false);
  const extractor = JSON.parse(request.mock.calls[3]![0].body!);
  expect(typeof extractor.system).toBe("string");
  expect(request.mock.calls[3]![0].body!.length).toBeLessThan(20_000);

  characters += "\n热改角色线。";
  const updated = await play("我望了望树头。");
  expect(updated.context_mode).toBe("segmented");
  expect(updated.raw_system === first.raw_system).toBe(false);
  expect(updated.segments?.find(segment => segment.kind === "characters")?.text === characters).toBe(true);
});

it("keeps failed raw responses and repairs after reopening and excludes them from the archive and public reads", async () => {
  const failedDraft = "试写一段后未被采用。";
  const invalidPayload = "这不是 JSON";
  const { runtime, http, repo } = await boot([]);
  http.request.mockImplementation(async req => {
    const writer = JSON.parse(req.body!).messages[0].content.startsWith("【正文生成】");
    const content = writer ? JSON.stringify({ blocks: [{ kind: "narration", text: failedDraft }] }) : invalidPayload;
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content } }] }) };
  });
  const snapshot = await runtime.createCheckpointCampaign("W01_FIRST_NIGHT");
  const turn = await submit(runtime, snapshot, { command_type: "player_action", payload: { text: "我看看窗纸。" } });
  const detail = await waitTurn(runtime, snapshot.campaign_id, turn.turn_id!, t => t.phase === "failed");
  expect(detail.error?.code).toBe("INVALID_PROPOSAL");
  const reopened = await createDevelopmentGameRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource });
  const trace = await reopened.getLastTurnTrace(snapshot.campaign_id);
  expect(trace).toMatchObject({ status: "failed", turn_id: turn.turn_id, extractor_raw_output: invalidPayload,
    writer_raw_output: expect.stringContaining(failedDraft), error_message: expect.stringContaining("retries exhausted") });
  expect(trace?.repair_attempts).toHaveLength(3);
  expect(trace?.repair_attempts?.every(entry => entry.raw_output === invalidPayload)).toBe(true);
  const publicData = JSON.stringify([detail, await reopened.getPlayerState(snapshot.campaign_id),
    await repo.exportData(snapshot.campaign_id)]);
  expect(publicData).not.toMatch(/raw_system|raw_user|prompt_trace|internal_reason|repair_attempts|试写一段|这不是 JSON/u);
});


it("fixes English with the existing extractor request and keeps English terminology in OOC", async () => {
  const mixed = "我跪在这儿求了半 morning 的神。";
  const corrected = "我跪在这儿求了半个早晨的神。";
  const advice = ["问她方才向神明求了什么", "先听听殿外的动静"];
  const proposal = { ...quiet, blocks: [{ kind: "dialogue", speaker: "pianpian", text: mixed }] as NarrativeProposal["blocks"],
    language_repairs: { morning: "个早晨" }, suggested_actions: advice };
  const { runtime, http } = await boot([proposal, {
    ...answer, blocks: [{ kind: "ooc_answer", text: "CG 是场外插图的简称。" }],
  }]);
  const initial = await runtime.createCheckpointCampaign("S02");
  const narrated = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我问她今天做了什么。" } });
  await waitTurn(runtime, initial.campaign_id, narrated.turn_id!, t => t.phase === "committed");
  const scene = await runtime.getPlayerState(initial.campaign_id);
  expect(scene.latest_blocks.at(-1)?.text).toBe(corrected);
  expect(scene.suggested_actions).toEqual(advice);
  expect(http.request).toHaveBeenCalledTimes(2);
  const extractor = JSON.parse(http.request.mock.calls[1]![0].body!);
  expect(JSON.parse(extractor.messages[1].content).latin_words).toEqual(["morning"]);
  const trace = await runtime.getLastTurnTrace(initial.campaign_id);
  expect(trace?.repair_attempts).toEqual(expect.arrayContaining([expect.objectContaining({
    stage: "writing", correction: expect.stringContaining("清初汉语"),
  })]));

  const ooc = await submit(runtime, scene, { command_type: "ooc_question", payload: { text: "CG 是什么意思？" } });
  await waitTurn(runtime, initial.campaign_id, ooc.turn_id!, t => t.phase === "committed");
  const afterOoc = await runtime.getPlayerState(initial.campaign_id);
  expect(afterOoc.latest_blocks.at(-1)?.text).toBe("CG 是场外插图的简称。");
  expect(afterOoc.suggested_actions ?? []).toEqual([]);
  expect(http.request).toHaveBeenCalledTimes(3);
});

it.each([
  [{}, "未能可靠改写"],
  [{ secret: "主持私记" }, "译词未通过正文复核"],
])("commits safe prose when a residual English word cannot be fixed (%j)", async (language_repairs, reason) => {
  const text = "她只说了一句 secret，便放下杯盏。";
  const proposal = { ...quiet, blocks: [{ kind: "narration", text }] as NarrativeProposal["blocks"], language_repairs,
    suggested_actions: { wrong: true } };
  const { runtime, http } = await boot([proposal]);
  const initial = await runtime.createCheckpointCampaign("S02");
  const narrated = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我听她说。" } });
  await waitTurn(runtime, initial.campaign_id, narrated.turn_id!, t => t.phase === "committed");
  const state = await runtime.getPlayerState(initial.campaign_id);
  expect(state.latest_blocks.at(-1)?.text).toBe(text);
  expect(state.suggested_actions).toEqual([]);
  expect(http.request).toHaveBeenCalledTimes(2);
  const trace = await runtime.getLastTurnTrace(initial.campaign_id);
  expect(trace?.repair_attempts?.map(attempt => attempt.reason).join("\n")).toContain(reason);
});

it("filters advice at an anonymous wall and restores each branch's approved advice", async () => {
  const firstActions = ["问门后的人今日可好", "贴近墙边再听一听"];
  const secondActions = ["轻声问那人是否受了寒", "退开半步看门外积雪", "报上自己的姓名"];
  const { runtime, repo, http } = await boot([
    { ...quiet, blocks: [{ kind: "dialogue", speaker: "unknown", text: "外头有人么？墙砖里都透着风。" }],
      suggested_actions: [...firstActions.map(text => ({ text })), { text: "问林翩翩为何不出门" }, "试着 say 你好", "问问何时解锁插图",
        "想知道".repeat(12)] },
    { ...quiet, blocks: [{ kind: "dialogue", speaker: "unknown", text: "不妨轻些说，莫叫旁人听见。" }],
      suggested_actions: secondActions },
  ]);
  const initial = await runtime.createCheckpointCampaign("S03");
  const cid = initial.campaign_id;
  const first = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我立在墙外听声音。" } });
  await waitTurn(runtime, cid, first.turn_id!, t => t.phase === "committed");
  const afterFirst = await runtime.getPlayerState(cid);
  expect(afterFirst.suggested_actions).toEqual(firstActions);
  expect(afterFirst).not.toHaveProperty("suggestions");
  expect((await runtime.getLastTurnTrace(cid))?.suggestions).toEqual({
    source: "auxiliary", received: 6, unwrapped: 3, filtered: 4,
  });
  expect(afterFirst.stage.visibility_mode).toBe("unknown_voice");
  expect(JSON.stringify(afterFirst)).not.toContain("林翩翩");
  const trace = await runtime.getLastTurnTrace(cid);
  expect(trace?.repair_attempts?.some(item => item.reason.includes("过滤"))).toBe(true);

  const second = await submit(runtime, afterFirst, { command_type: "player_action", payload: { text: "我叩了叩墙砖。" } });
  await waitTurn(runtime, cid, second.turn_id!, t => t.phase === "committed");
  const later = await runtime.getPlayerState(cid);
  expect(later.suggested_actions).toEqual(secondActions);
  const rewound = await submit(runtime, later, { command_type: "backtrack_to_turn", payload: { turn_id: first.turn_id! } });
  expect(rewound.snapshot.suggested_actions).toEqual(firstActions);
  const switched = await submit(runtime, rewound.snapshot, { command_type: "activate_branch", payload: { branch_id: later.branch_id } });
  expect(switched.snapshot.suggested_actions).toEqual(secondActions);

  const reopened = await createGameRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource });
  expect((await reopened.getPlayerState(cid)).suggested_actions).toEqual(secondActions);
  await repo.importData(await repo.exportData(cid), "suggestions-import");
  expect((await reopened.getPlayerState("suggestions-import")).suggested_actions).toEqual(secondActions);
  expect(http.request).toHaveBeenCalledTimes(4);
});

it("injects three keyword-matched worldbook excerpts under the same Writer cache prefix", async () => {
  const title = "挑花与赠香囊";
  const entry = (id: string, title: string, content: string, source_ref?: string) => ({
    id, title, enabled: true, keywords: ["香囊"], content, source_ref,
  });
  let entries = [
    entry("sachet", title, "她挑出针线，托他看香囊上的花。", "02#112918-112919"),
    entry("thread", "针线", "针脚".repeat(500)),
    entry("gift", "旧礼", "旧礼".repeat(1000)),
    entry("later", "另记", "这一条排在预算之后。"),
  ];
  const readText = vi.fn(async path => path === worldbookPath ? JSON.stringify({ version: 1, entries }) : storySource.readText(path));
  const { runtime } = await boot([quiet, { ...quiet, blocks: [
    { kind: "dialogue", speaker: "pianpian", text: "你还留着那只香囊么？" },
  ] }, quiet], { ...storySource, readText });
  const start = await runtime.createCheckpointCampaign("S02");
  async function play(text: string) {
    const current = await runtime.getPlayerState(start.campaign_id);
    const turn = await submit(runtime, current, { command_type: "player_action", payload: { text } });
    await waitTurn(runtime, start.campaign_id, turn.turn_id!, t => t.phase === "committed");
    return (await runtime.getLastTurnTrace(start.campaign_id))!;
  }

  const first = await play("我看看檐下的雪。");
  expect(first.segments?.some(segment => segment.kind === "lore_excerpt")).toBe(false);
  const matched = await play("我端详这只香囊。");
  const lore = matched.segments!.filter(segment => segment.kind === "lore_excerpt");
  expect(lore.map(segment => segment.id)).toEqual(["世界书 · 挑花与赠香囊", "世界书 · 针线", "世界书 · 旧礼"]);
  expect(lore[0]).toMatchObject({ role: "user", text: entries[0]!.content });
  expect(lore[2]?.truncated).toBe(true);
  expect(lore.reduce((sum, segment) => sum + segment.characters, 0)).toBe(2400);
  expect(matched.raw_system === first.raw_system).toBe(true);
  expect(readText).not.toHaveBeenCalledWith(originalPath);

  entries = [entry("sachet", title, "热编辑之后的香囊考据。", "02#112918-112919")];
  const combined = await play("请查原作条目 #112919。");
  expect(combined.segments!.filter(segment => segment.kind === "lore_excerpt").map(({ id }) => id))
    .toEqual(["世界书 · 挑花与赠香囊", "02#112920"]);
  expect(combined.raw_user).toContain(entries[0]!.content);
  expect(combined.raw_system === first.raw_system).toBe(true);
});

it("shows no stale diagnostics on a fresh fork and restores the appropriate trace when switching", async () => {
  const { runtime } = await boot([quiet, quiet, quiet]);
  const start = await runtime.createCheckpointCampaign("S03");
  const cid = start.campaign_id;
  async function play() {
    const next = await submit(runtime, await runtime.getPlayerState(cid), {
      command_type: "player_action", payload: { text: "我听檐下的声音。" },
    });
    await waitTurn(runtime, cid, next.turn_id!, turn => turn.phase === "committed");
    return next.turn_id!;
  }
  const first = await play(), second = await play();
  const fork = await submit(runtime, await runtime.getPlayerState(cid), {
    command_type: "backtrack_to_turn", payload: { turn_id: first },
  });
  expect((await runtime.getLastTurnTrace(cid))?.turn_id ?? null).toBeNull();
  const third = await play();
  expect((await runtime.getLastTurnTrace(cid))?.turn_id).toBe(third);
  await submit(runtime, await runtime.getPlayerState(cid), {
    command_type: "activate_branch", payload: { branch_id: start.branch_id },
  });
  const restored = await runtime.getLastTurnTrace(cid);
  expect(restored?.turn_id).toBe(second);
  expect(restored?.branch_id).toBe(start.branch_id);
  expect(restored?.branch_id).not.toBe(fork.snapshot.branch_id);
});

it("treats the workbench's restored memories as a completed first dream before the next night", () => {
  for (const complete of [true, false]) {
    const { state } = customCheckpoint({ ...spec, month: 2, day: 12, time_of_day: "16:30",
      milestones: { player_first_sleep: complete } });
    const ctx = { state, command: {command_type: "player_action", payload: {text: "睡到明早。"}} } as Parameters<typeof sleepClosureError>[0];
    const error = sleepClosureError(ctx, { ...quiet, blocks: [{kind: "narration", text: "你吃过晚饭，睡着了。你醒来时已是翌日清晨。"}],
      ruling: {minutes: 870, closed_day: 12} });
    expect(error).toBe(complete ? undefined : "First dream blocks closed_day");
  }
});
