import { afterEach, expect, it } from "vitest";
import { STORY_VERSION, type PlayerSnapshot } from "@xueluo/contracts";
import type { BanquetCheck, DecisionProposal, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { assertBanquetCheck, insideBanquet, reduceBanquetScene } from "../../packages/engine/src/domain/banquet.js";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { buildTurnPreset } from "../../packages/engine/src/narrative/turn-preset.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import type { BranchRow, DecisionRow } from "../../packages/engine/src/runtime/records.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

function shore(): WorldState {
  const seed = openingState();
  const clock = storyMoment(2, 15, 19);
  return { ...seed, intro_pending: false, gate_queue: false, player_specialty: "writing", location: "qianhai_shore",
    scene: { ...describeStoryMoment(clock), location_label: "前海岸边" }, calendar: { ...calendarFor(seed), clock } };
}
function prose(text: string, ...events: WorldEvent[]): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events, response_point: { type: "free_action" }, sources: [] };
}
const check = (beat: BanquetCheck): DecisionProposal => ({
  kind: "ordinary", banquet_check: beat, specialty_key: beat.kind === "confrontation" && beat.approach === "quiet" ? "cunning" : "physique",
  action_summary: "应对此刻的险境", success_stakes: "如愿完成此次行动。", failure_stakes: "当场受挫。", difficulty_dc: 12,
});
let db: Awaited<ReturnType<typeof createSqliteSandbox>> | undefined;
afterEach(async () => { await db?.dispose(); db = undefined; });

it("commits a shore choice, one confrontation and a separate escape against real SQLite", async () => {
  db = await createSqliteSandbox();
  const sqlite = db.open();
  const repo = new SqliteRepository(sqlite);
  let draft: NarrativeProposal;
  let lastContext: StoryContext;
  const runtime = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose: async ctx => { lastContext = ctx; return draft; } } }, shore());
  const first = await runtime.createCampaign({});
  const cid = first.campaign_id;
  const read = (snap: PlayerSnapshot) => repo.transaction(async tx => (await tx.get<BranchRow>("branches", cid, snap.branch_id))!.state);
  async function action(snap: PlayerSnapshot, input: string, proposal: NarrativeProposal) {
    draft = proposal;
    const result = await submit(runtime, snap, { command_type: "player_action", payload: { text: input } });
    const detail = await waitTurn(runtime, cid, result.turn_id!, t => t.phase === "committed" || t.phase === "awaiting_decision_confirmation" || t.phase === "failed");
    expect(detail.error).toBeNull();
    return runtime.getPlayerState(cid);
  }
  async function resolve(snap: PlayerSnapshot, beat: BanquetCheck, roll: number) {
    const input = beat.kind === "street_exit" ? "我选街道离场。" : "我选择正面对抗，要叫多铎当场毙命。";
    const pending = await action(snap, input, { ...prose("四周顿时静了下来。"), decision: check(beat) });
    expect(pending.pending_decision).toBeTruthy();
    expect(JSON.stringify(pending)).not.toContain("banquet_check");
    draft = prose("方才的事已经有了结果。");
    const sent = await submit(runtime, pending, { command_type: "submit_player_roll",
      payload: { decision_id: pending.pending_decision!.decision_id, raw_roll: roll } });
    const detail = await waitTurn(runtime, cid, sent.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(detail.error).toBeNull();
    return runtime.getPlayerState(cid);
  }
  draft = prose("岸边出现了入场的机会。", { type: "banquet_opening_offered" });
  const wait = await submit(runtime, first, { command_type: "fast_forward", payload: { minutes: 10 } });
  const waited = await waitTurn(runtime, cid, wait.turn_id!, t => t.phase === "committed" || t.phase === "failed");
  expect(waited.error).toBeNull();
  const offered = await runtime.getPlayerState(cid);
  expect((await read(offered)).banquet_scene).toEqual({ opportunity: "open" });
  const entered = await action(offered, "我进席。", prose("你到了岸上的席间。", { type: "banquet_entered" }));
  const direct: BanquetCheck = { kind: "confrontation", approach: "direct", intent: "fatal" };
  const confronted = await resolve(entered, direct, 17);
  expect(await read(confronted)).toMatchObject({ location: "qianhai_banquet", ending: { duoduo: "by_zhiyou" },
    banquet_scene: { confrontation: { approach: "direct", succeeded: true } } });
  const overnight = await action(confronted, "我暂不动，等到午夜过去。", prose("岸边灯火渐稀。", { type: "story_time_advanced", minutes: 310 }));
  expect((await read(overnight)).calendar?.clock.date.day).toBe(16);
  const escaped = await action(overnight, "我从湖面离开。", prose("你已踏上对岸，身后才传来落水声。", { type: "banquet_ice_exit" }));
  expect(buildTurnPreset(lastContext!)).toHaveProperty("banquet_scene.confrontation");
  expect(await read(escaped)).toMatchObject({ location: "qianhai_shore", banquet_scene: { exit: { route: "ice", succeeded: true } } });
  const archive = await repo.exportData(cid);
  expect(archive.tables.decisions).toHaveLength(1);
  expect((await runtime.importSaveArchive(await runtime.exportSaveArchive(cid))).ok).toBe(true);
  const forged = structuredClone(archive);
  (forged.tables.decisions[0]!.value as DecisionRow).proposal.banquet_check = { ...direct, intent: "other" };
  await expect(repo.importData(forged, "wrong_banquet_stakes")).rejects.toThrow("locked die");
  const rewind = await submit(runtime, escaped, { command_type: "backtrack_to_turn", payload: { turn_id: overnight.turn_id! } });
  const failed = await resolve(rewind.snapshot, { kind: "street_exit" }, 1);
  expect((await read(failed)).banquet_scene?.exit).toEqual({ route: "street", succeeded: false });
  expect((await repo.exportData(cid)).tables.decisions).toHaveLength(2);
  expect((await read(failed)).mansion?.chase).toBeUndefined();
  const next = await action(failed, "我随来人去街口。", prose("你被带到街口。", {
    type: "scene_moved", method: "travel", location: "city_street", location_label: "街口",
  }));
  expect(next.scene_meta.location_label).toBe("街口");
  expect((await repo.exportData(cid)).tables.decisions).toHaveLength(2);
});

it("separates admission risk, the approach specialty, and an independent street escape on a legacy venue", () => {
  const start = shore();
  const ice = { kind: "ice_entry" } as const;
  expect(reduceBanquetScene(start, { type: "banquet_check_resolved", check: ice, succeeded: false }))
    .toMatchObject({ scene: { location_label: "前海冰水中" }, banquet_scene: { entry: "fell_in" } });
  expect(reduceBanquetScene(start, { type: "banquet_check_resolved", check: ice, succeeded: true }).location).toBe("qianhai_banquet");
  expect(() => reduceBanquetScene(start, { type: "banquet_entered" })).toThrow();
  const legacy: WorldState = { ...start, location: "city_street", scene: { ...start.scene, location_label: "前海宴席" } };
  expect(insideBanquet(legacy)).toBe(true);
  expect(insideBanquet({ ...legacy, scene: { ...legacy.scene, location_label: "前海宴区外" } })).toBe(false);
  const quiet = { kind: "confrontation", approach: "quiet", intent: "fatal" } as const;
  expect(() => assertBanquetCheck(start, check(quiet))).toThrow();
  expect(() => assertBanquetCheck(legacy, { ...check(quiet), specialty_key: "physique" })).toThrow();
  assertBanquetCheck(legacy, check(quiet));
  const missed = reduceBanquetScene(legacy, { type: "banquet_check_resolved", check: quiet, succeeded: false });
  expect(missed.ending?.duoduo).toBeUndefined();
  expect(() => assertBanquetCheck(missed, check(quiet))).toThrow();
  const left = reduceBanquetScene(missed, { type: "banquet_check_resolved", check: { kind: "street_exit" }, succeeded: true });
  expect(left).toMatchObject({ location: "city_street", banquet_scene: { exit: { route: "street", succeeded: true } } });
});

it("cannot spend an opening in the waiting turn, bypass a check with a move or award its outcome in the prose", () => {
  const state = shore();
  const ctx: StoryContext = {
    story_version: STORY_VERSION, campaign_id: "test", branch_id: "branch", turn_id: "turn", generation_attempt_id: "attempt",
    state_version: 0, session_revision: 0, state, history: [], command: {
      campaign_id: "test", branch_id: "branch", operation_id: "act", expected_state_version: 0, expected_session_revision: 0,
      command_type: "player_action", payload: { text: "我在岸边等。" },
    },
  };
  const approve = (...events: WorldEvent[]) => approveNarrative(ctx, prose("湖面很静。", ...events));
  expect(() => approve({ type: "banquet_opening_offered" }, { type: "banquet_entered" })).toThrow();
  expect(() => approve({ type: "scene_moved", method: "travel", location: "city_street", location_label: "前海宴席" })).toThrow();
  expect(() => approve({ type: "duoduo_outcome_known", outcome: "by_zhiyou", evidence: "席间传来消息。" })).toThrow();
  expect(() => approve({ type: "banquet_check_resolved", check: { kind: "ice_entry" }, succeeded: true })).toThrow();
  expect(() => approve({ type: "mansion_chase_started", kind: "assassination" })).toThrow();
});
