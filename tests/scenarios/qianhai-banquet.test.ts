import { afterEach, expect, it } from "vitest";
import { STORY_VERSION, type PlayerSnapshot } from "@xueluo/contracts";
import type { DecisionProposal, HostChange, NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import type { BranchRow, DecisionRow } from "../../packages/engine/src/runtime/records.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

function shore(day = 15): WorldState {
  const seed = openingState();
  const clock = storyMoment(2, day, 19);
  return { ...seed, intro_pending: false, gate_queue: false, player_specialty: "writing", location: "qianhai_shore",
    scene: { ...describeStoryMoment(clock), location_label: "前海岸边" }, calendar: { ...calendarFor(seed), clock } };
}
function prose(text: string, ruling: HostChange = {}): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events: [], ruling, response_point: { type: "free_action" }, sources: [] };
}
const check = (specialty_key: DecisionProposal["specialty_key"]): DecisionProposal => ({
  kind: "ordinary", specialty_key, action_summary: "应对此刻的险境", success_stakes: "如愿完成此次行动。",
  failure_stakes: "当场受挫。", difficulty_dc: 12,
});
const enter: HostChange = { location: "qianhai_banquet", location_label: "灯棚下的席间" };
let db: Awaited<ReturnType<typeof createSqliteSandbox>> | undefined;
afterEach(async () => { await db?.dispose(); db = undefined; });

it("persists the host's shore choice, a locked roll and independent escape branches against SQLite", async () => {
  db = await createSqliteSandbox();
  const sqlite = db.open();
  const repo = new SqliteRepository(sqlite);
  let draft: NarrativeProposal;
  let lastContext: StoryContext;
  const runtime = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { propose: async ctx => { lastContext = ctx; return draft; } } }, shore());
  const first = await runtime.createCampaign({});
  const cid = first.campaign_id;
  const read = (snap: PlayerSnapshot) => repo.transaction(async tx => (await tx.get<BranchRow>("branches", snap.campaign_id, snap.branch_id))!.state);
  async function action(snap: PlayerSnapshot, input: string, proposal: NarrativeProposal) {
    draft = proposal;
    const result = await submit(runtime, snap, { command_type: "player_action", payload: { text: input } });
    const detail = await waitTurn(runtime, cid, result.turn_id!, t => t.phase === "committed" || t.phase === "awaiting_decision_confirmation" || t.phase === "failed");
    expect(detail.error).toBeNull();
    return runtime.getPlayerState(cid);
  }
  async function resolve(snap: PlayerSnapshot, input: string, skill: DecisionProposal["specialty_key"], roll: number, outcome: string) {
    const pending = await action(snap, input, { ...prose("四周顿时静了下来。"), decision: check(skill) });
    expect(pending.pending_decision).toMatchObject({ specialty_key: skill, difficulty_dc: 12, raw_roll: null });
    expect(JSON.stringify(pending)).not.toContain("banquet_check");
    draft = prose("方才的事已经有了结果。", { notes: [outcome] });
    const sent = await submit(runtime, pending, { command_type: "submit_player_roll",
      payload: { decision_id: pending.pending_decision!.decision_id, raw_roll: roll } });
    const detail = await waitTurn(runtime, cid, sent.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(detail.error).toBeNull();
    const result = await runtime.getPlayerState(cid);
    const die = { raw_roll: roll, succeeded: roll >= 12, specialty_key: skill };
    expect(lastContext!.decision).toMatchObject(die);
    expect(result.latest_blocks.filter(block => block.kind === "decision_result").map(block => block.decision_snapshot))
      .toEqual([expect.objectContaining(die)]);
    expect(result.pending_decision).toBeNull();
    expect(JSON.stringify(result)).not.toContain(outcome);
    return result;
  }

  const opportunity = "街边来客可入场，尚未决定";
  draft = prose("岸边有了入场的机会。", { minutes: 10, notes: [opportunity] });
  const wait = await submit(runtime, first, { command_type: "fast_forward", payload: { minutes: 30 } });
  const waited = await waitTurn(runtime, cid, wait.turn_id!, t => t.phase === "committed" || t.phase === "failed");
  expect(waited.error).toBeNull();
  const offered = await runtime.getPlayerState(cid);
  expect(await read(offered)).toMatchObject({ host: { notes: [opportunity] }, calendar: { clock: { minute_of_day: 19 * 60 + 10 } } });
  const waiting = await action(offered, "我先留在岸边看，不进去。", prose("你看见两个小厮走进宴区。"));
  expect(await read(waiting)).toMatchObject({ location: "qianhai_shore", host: { notes: [opportunity] } });
  const entered = await action(waiting, "我便跟着那些人过去。", prose("你一低头，灯影正落在杯沿上。", enter));
  expect((await read(entered)).location).toBe("qianhai_banquet");
  const confrontation = "席间对峙已经有了分晓";
  const confronted = await resolve(entered, "我正面应对。", "physique", 17, confrontation);
  expect((await read(confronted)).host?.notes).toEqual([opportunity, confrontation]);
  expect((await read(confronted)).banquet_scene).toBeUndefined();
  const overnight = await action(confronted, "我暂不动，等到午夜过去。", prose("岸边灯火渐稀。", { minutes: 310 }));
  expect((await read(overnight)).calendar?.clock.date.day).toBe(16);
  const ice = "从湖面离席成功";
  const escaped = await action(overnight, "我从湖面离开。", prose("你已踏上对岸，身后才传来落水声。", {
    location: "qianhai_shore", location_label: "前海对岸", notes: [ice],
  }));
  expect(lastContext!.state.host?.notes).toEqual([opportunity, confrontation]);
  expect(await read(escaped)).toMatchObject({ location: "qianhai_shore", host: { notes: [opportunity, confrontation, ice] } });
  const archive = await repo.exportData(cid);
  expect(archive.tables.decisions).toHaveLength(1);
  const options = { passphrase: "qianhai-roundtrip" };
  const imported = await runtime.importSaveArchive(await runtime.exportSaveArchive(cid, options), options);
  if (!imported.ok) throw new Error(imported.error.code);
  expect(await read(await runtime.getPlayerState(imported.campaign_id))).toEqual(await read(escaped));

  const forged = structuredClone(archive);
  const die = forged.tables.decisions[0]!.value as DecisionRow;
  die.total = die.raw_roll = 16;
  await expect(repo.importData(forged, "wrong_banquet_die")).rejects.toThrow("locked die");
  const rewind = await submit(runtime, escaped, { command_type: "backtrack_to_turn", payload: { turn_id: overnight.turn_id! } });
  const street = "街上离场失败";
  const failed = await resolve(rewind.snapshot, "我走街道。", "cunning", 1, street);
  expect((await read(failed)).host?.notes).toEqual([opportunity, confrontation, street]);
  expect((await read(escaped)).host?.notes).toEqual([opportunity, confrontation, ice]);
  expect((await read(failed)).mansion?.chase).toBeUndefined();
  const next = await action(failed, "我随来人去街口。", prose("你被带到街口。", {
    location: "city_street", location_label: "街口",
  }));
  expect(next.scene_meta.location_label).toBe("街口");
  expect((await repo.exportData(cid)).tables.decisions).toHaveLength(2);
});

function shoreAction(state: WorldState, text: string): StoryContext {
  return {
    story_version: STORY_VERSION, campaign_id: "test", branch_id: "branch", turn_id: "turn", generation_attempt_id: "attempt",
    state_version: 0, session_revision: 0, state, history: [], command: {
      campaign_id: "test", branch_id: "branch", operation_id: "act", expected_state_version: 0, expected_session_revision: 0,
      command_type: "player_action", payload: { text },
    },
  };
}

it.each(["我进席。", "我便过去罢。", "我先看一看，再随他同去。"])("follows host admission without requiring prior offer, keywords or a specific night (%s)", input => {
  const ctx = shoreAction(shore(13), input);
  const { events } = approveNarrative(ctx, prose("桌上已摆好了三副碗筷。", enter));
  const next = reduceEvents(ctx.state, events);
  expect(next.location).toBe("qianhai_banquet");
  expect(next.scene.location_label).toBe(enter.location_label);
  expect(next.banquet_scene).toBeUndefined();
});

it.each(["你看见两个小厮走进宴区。", "岸边有了入场的机会。", "你走进宴席的那一幕又浮现在眼前。"])("does not infer venue transitions or decisions from prose alone (%s)", text => {
  const ctx = shoreAction(shore(), "我仍留在岸边。");
  const approval = approveNarrative(ctx, prose(text));
  const next = reduceEvents(ctx.state, approval.events);
  expect(next.location).toBe(ctx.state.location);
  expect(next.host?.notes).toEqual([]);
  expect(next.banquet_scene).toBeUndefined();
  expect(approval.proposal.decision).toBeUndefined();
});

it.each(["cunning", "physique", "writing"] as const)("accepts the host's ordinary %s check but not a fabricated roll or a result in the preview", skill => {
  const ctx = shoreAction(shore(), "我想试一试。");
  const draft = { ...prose("水面上传来响声。"), decision: check(skill) };
  expect(approveNarrative(ctx, draft)).toMatchObject({ events: [], proposal: { decision: { specialty_key: skill } } });
  expect(() => approveNarrative(ctx, { ...draft, decision: { ...draft.decision, raw_roll: 20 } })).toThrow();
  expect(() => approveNarrative(ctx, { ...draft, ruling: enter })).toThrow("Unexpected decision");
  expect(() => approveNarrative(ctx, { ...prose("你到了岸上。"), ruling: undefined,
    events: [{ type: "banquet_check_resolved", check: { kind: "ice_entry" }, succeeded: true }] })).toThrow("engine-owned");
});

it("limits fast-forward to the authorized duration and forbids moving the player into the venue", () => {
  const ctx = shoreAction(shore(), "我在岸边等。");
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes: 20 } };
  const text = "有人邀你入席。";
  const approved = approveNarrative(ctx, prose(text, { minutes: 10, notes: ["席间有人相邀"] }));
  expect(reduceEvents(ctx.state, approved.events).calendar?.clock.minute_of_day).toBe(19 * 60 + 10);
  expect(() => approveNarrative(ctx, prose(text, { minutes: 21 }))).toThrow("authorized interval");
  expect(() => approveNarrative(ctx, prose(text, enter))).toThrow("Waiting does not authorize");
});

it.each([true, false])("replays legacy ice entry and keeps the established result after the first host turn (%s)", succeeded => {
  const old = reduceEvents(shore(), [{ type: "banquet_check_resolved", check: { kind: "ice_entry" }, succeeded }]);
  expect(old.banquet_scene?.entry).toBe(succeeded ? "ice" : "fell_in");
  expect(old.location).toBe(succeeded ? "qianhai_banquet" : "qianhai_shore");
  const ctx = shoreAction(old, "我看看周围。");
  const next = reduceEvents(old, approveNarrative(ctx, prose("灯火照在水面上。", { notes: ["沿用旧档的入场结果"] })).events);
  expect(next.banquet_scene).toEqual(old.banquet_scene);
  expect(next.scene.location_label).toBe(succeeded ? "前海岸上宴区" : "前海冰水中");
  expect(next.host?.notes).toEqual(["沿用旧档的入场结果"]);
});

it("replays old admission, confrontation and exit records, including the legacy city backdrop", () => {
  const entered = reduceEvents(shore(), [{ type: "banquet_opening_offered" }, { type: "banquet_entered" }]);
  const left = reduceEvents(entered, [
    { type: "banquet_check_resolved", check: { kind: "confrontation", approach: "direct", intent: "fatal" }, succeeded: true },
    { type: "story_time_advanced", minutes: 310 }, { type: "banquet_ice_exit" },
  ]);
  expect(left).toMatchObject({ location: "qianhai_shore", ending: { duoduo: "by_zhiyou" }, banquet_scene: {
    entry: "street", confrontation: { approach: "direct", succeeded: true }, exit: { route: "ice", succeeded: true },
  } });
  const city: WorldState = { ...shore(), location: "city_street", scene: { ...shore().scene, location_label: "前海宴席" } };
  const legacy = reduceEvents(city, [
    { type: "banquet_check_resolved", check: { kind: "confrontation", approach: "quiet", intent: "fatal" }, succeeded: false },
    { type: "banquet_check_resolved", check: { kind: "street_exit" }, succeeded: true },
  ]);
  expect(legacy.ending?.duoduo).toBeUndefined();
  expect(legacy.banquet_scene).toMatchObject({ confrontation: { approach: "quiet", succeeded: false }, exit: { route: "street", succeeded: true } });
});
