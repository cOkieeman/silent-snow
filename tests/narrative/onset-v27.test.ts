import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal, StoryContext, StoryMoment, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative, InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { trackEvents } from "../../packages/engine/src/narrative/event-tracking.js";
import { loadManifestPacks } from "../../packages/engine/src/narrative/manifest-packs.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const index = createStoryIndex(storySource);
const manifest = await index.loadManifest();
const d0 = storyMoment(2, 23, 8);
const day = 1440;

function context(clock: StoryMoment = d0): StoryContext {
  const { initial_state, commands } = internalFixtures.S01;
  return {
    campaign_id: "trial", branch_id: "main", turn_id: "now", generation_attempt_id: "a",
    state_version: 0, session_revision: 0, history: [], story_version: STORY_VERSION,
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我低头看稿子。" } },
    state: { ...initial_state, location: "city_street", intro_pending: false, gate_queue: false,
      scene: { ...initial_state.scene, location_label: "客店" },
      host: { notes: [], maps: [], closed_day: 15 }, response_point: { type: "free_action" },
      calendar: { ...calendarFor(initial_state), clock, milestones: {} } },
  };
}

const draft = (ruling: HostChange): NarrativeProposal => ({
  blocks: [{ kind: "narration", text: "你将案上的纸页整好。" }], events: [], sources: [], ruling,
  response_point: { type: "free_action" },
});

function adopt(ctx: StoryContext, ruling: HostChange) {
  return reduceEvents(ctx.state, approveNarrative(ctx, draft(ruling)).events);
}

async function checks(state: WorldState, minutes = 1) {
  const ctx = context();
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes } };
  ctx.state = state;
  const before = structuredClone(state);
  const { packs, characters } = await loadManifestPacks(index, manifest!, state);
  expect(packs.activePacks[0]).toBe("16/15");
  expect(packs.activePacks).toContain("详本/16.md");
  const result = await trackEvents(ctx, packs.kept, characters, packs);
  expect(state).toEqual(before);
  return result.checks.filter(c => c.kind === "illness");
}

it("keeps a planned date private and never schedules follow-ups from it alone", async () => {
  const ctx = context();
  ctx.state = adopt(ctx, { onset_day: 23 });
  expect(ctx.state.host?.onset_day).toBe(23);
  expect(ctx.state.calendar?.milestones.doduo_onset).toBeUndefined();
  expect((await checks(ctx.state, 7 * day)).map(c => c.window)).toEqual([expect.stringContaining("预排")]);
  ctx.state = adopt(ctx, { minutes: day });
  expect(await checks(ctx.state, 7 * day)).toEqual([]);
  expect(ctx.state.calendar?.milestones.doduo_onset).toBeUndefined();
});

it("allows a plan but rejects confirming an onset even one minute beyond this turn", () => {
  const ctx = context();
  const at = storyMoment(2, 24, 8);
  ctx.state = adopt(ctx, { onset_day: 24 });
  expect(() => adopt(ctx, { minutes: day - 1, occurred_at: at, milestones: ["doduo_onset"] }))
    .toThrow("Onset cannot be confirmed in the future");
  expect(adopt(ctx, { minutes: day, occurred_at: at, milestones: ["doduo_onset"] }).calendar!.milestones.doduo_onset)
    .toEqual(at);
});

it("uses an actual later onset when a saved plan differs and ignores a future milestone until it occurs", async () => {
  const { state } = context();
  state.host!.onset_day = 23;
  state.calendar!.milestones.doduo_onset = storyMoment(2, 24, 8);
  expect((await checks(state)).map(c => c.window)).toEqual([expect.stringContaining("预排")]);
  state.calendar!.clock = storyMoment(2, 24, 9);
  expect((await checks(state)).map(c => c.source)).toEqual(["详本/16.md L10"]);
  state.calendar!.clock = storyMoment(3, 1, 15);
  expect((await checks(state)).map(c => c.window)).toEqual([expect.stringContaining("三月初一（实际起病后第7日）")]);
});

// Keep the plan's expected lunar dates independent of the engine's date arithmetic.
it.each([
  [0, 2, 23, "二月廿三", 10, "调医"],
  [1, 2, 24, "二月廿四", 11, "发报"],
  [4, 2, 27, "二月廿七", 12, "得报"],
  [7, 2, 30, "二月三十", 13, "接令"],
  [8, 3, 1, "三月初一", 14, "新门规"],
  [10, 3, 3, "三月初三", 15, "问话"],
  [12, 3, 5, "三月初五", 16, "病亡"],
] as const)("uses the confirmed D+%i in the capped stage and checks the actual date", async (offset, month, date, lunar, line, topic) => {
  const ctx = context();
  ctx.state = adopt(ctx, { onset_day: 23, milestones: ["doduo_onset"] });
  ctx.state.calendar!.clock = storyMoment(month, date, 14);
  const result = await checks(ctx.state);
  expect(result).toHaveLength(1);
  expect(result[0]?.source).toBe("详本/16.md L" + line);
  expect(result[0]?.window).toContain(lunar + "（实际起病后第" + offset + "日）");
  expect(result[0]?.window).toContain(topic);
  expect(ctx.state.calendar!.milestones).toEqual({ doduo_onset: d0 });
});

it("orders D+7 and D+8 across the month boundary without anticipating the midday order", async () => {
  const ctx = context();
  ctx.state = adopt(ctx, { milestones: ["doduo_onset"] });
  ctx.state.calendar!.clock = storyMoment(2, 30, 10);
  expect(await checks(ctx.state, 119)).toEqual([]);
  expect((await checks(ctx.state, 120)).map(c => c.source)).toEqual(["详本/16.md L13"]);
  expect((await checks(ctx.state, 14 * 60)).map(c => c.source)).toEqual(["详本/16.md L13", "详本/16.md L14"]);
});

it.each(["banquet_wine", "story_flags"])("excludes planned and confirmed illness on the joint-deaths route via %s", async route => {
  const ctx = context();
  if (route === "banquet_wine") ctx.state.banquet_wine = { joint_deaths: true };
  else ctx.state.host!.story_flags = ["joint_deaths"];
  expect(() => adopt(ctx, { onset_day: 23 })).toThrow(InvalidProposal);
  expect(() => adopt(ctx, { milestones: ["doduo_onset"] })).toThrow(InvalidProposal);
  // Conflicting old records cannot revive the ordinary timeline on this route.
  ctx.state.host!.onset_day = 23;
  expect(await checks(ctx.state)).toEqual([]);
  ctx.state.calendar!.milestones.doduo_onset = d0;
  expect(await checks(ctx.state, 7 * day)).toEqual([]);
});

it("rejects conflicting re-dates of a confirmed onset while allowing a repeat of the same timestamp", () => {
  const ctx = context();
  expect(() => adopt(ctx, { story_flags: ["joint_deaths"], milestones: ["doduo_onset"] })).toThrow(InvalidProposal);
  ctx.state = adopt(ctx, { milestones: ["doduo_onset"] });
  expect(() => adopt(ctx, { onset_day: 24 })).toThrow(InvalidProposal);
  expect(() => adopt(ctx, { minutes: 1, milestones: ["doduo_onset"] })).toThrow(InvalidProposal);
  expect(() => adopt(ctx, { milestones: ["doduo_onset"], occurred_at: storyMoment(2, 23, 7) })).toThrow(InvalidProposal);
  expect(adopt(ctx, { minutes: day, milestones: ["doduo_onset"], occurred_at: d0 }).calendar?.milestones)
    .toEqual({ doduo_onset: d0 });
});

it("forks a real SQLite branch before selection and retains each branch's own D0 and investigation", async () => {
  const sandbox = await createSqliteSandbox();
  try {
    const sqlite = sandbox.open();
    const repo = new SqliteRepository(sqlite);
    const script = [
      draft({ minutes: 0 }),
      draft({ onset_day: 23 }), draft({ minutes: day, milestones: ["doduo_onset"] }),
      draft({ onset_day: 24 }), draft({ minutes: 2 * day, milestones: ["doduo_onset"] }),
    ];
    const game = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), storySource, http: offlineHttp,
      narrator: { async propose() { return script.shift()!; } } }, context(storyMoment(2, 22, 8)).state);
    const start = await game.createCampaign({});
    const cid = start.campaign_id;
    const read = async (bid: string) => (await repo.transaction(tx => loadBranch(tx, cid, bid))).state;
    async function play() {
      const action = await submit(game, await game.getPlayerState(cid), {
        command_type: "player_action", payload: { text: "我收好稿子。" },
      });
      const turn = await waitTurn(game, cid, action.turn_id!, t => t.phase === "committed");
      expect(JSON.stringify([turn, await game.getPlayerState(cid)])).not.toMatch(/onset_day|doduo_onset|实际起病后/u);
      return action.turn_id!;
    }
    const anchor = await play();
    await play();
    await play();
    const original = await read(start.branch_id);
    expect(original.calendar!.milestones.doduo_onset).toEqual(d0);
    const { snapshot } = await submit(game, await game.getPlayerState(cid), {
      command_type: "backtrack_to_turn", payload: { turn_id: anchor },
    });
    expect(snapshot.branch_id).not.toEqual(start.branch_id);
    const restored = await read(snapshot.branch_id);
    expect(restored.host?.onset_day).toBeUndefined();
    expect(restored.calendar?.milestones.doduo_onset).toBeUndefined();
    await play();
    await play();
    const fork = await read(snapshot.branch_id);
    expect(fork.calendar!.milestones.doduo_onset).toEqual(storyMoment(2, 24, 8));
    expect(fork.host?.onset_day).toBe(24);
    expect(original.host?.onset_day).toBe(23);
    expect(await read(start.branch_id)).toEqual(original);
    // At the same instant the old timeline expects a report, the new one a doctor.
    const atForkTime = { ...original, calendar: { ...original.calendar!, clock: fork.calendar!.clock } };
    expect((await checks(atForkTime)).map(c => c.source)).toEqual(["详本/16.md L11"]);
    expect((await checks(fork)).map(c => c.source)).toEqual(["详本/16.md L10"]);
    expect(await sqlite.query("PRAGMA foreign_key_check")).toEqual([]);
  } finally { await sandbox.dispose(); }
});
