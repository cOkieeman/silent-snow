import { describe, expect, it } from "vitest";

import type { NarrativeProposal, WorldEvent } from "@xueluo/contracts/internal";
import { advanceStoryClock } from "../../packages/engine/src/domain/calendar.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const playerText = "我强装镇定，支撑自己没有发热的迹象，往官差那里走";
const question = "站住。你叫什么，打哪儿来？";
type TimeEvent = Extract<WorldEvent, { type: "time_elapsed" | "story_time_advanced" }>;

interface TimingCase {
  type: "player_action" | "continue_narration";
  events: TimeEvent[];
  advanceToNearDeadline?: boolean;
  input?: string;
}

async function runTurn({ type, events, advanceToNearDeadline, input = playerText }: TimingCase) {
  const database = await createSqliteSandbox();
  try {
    const sqlite = database.open();
    const initial = {
      ...openingState(), intro_pending: false,
      response_point: type === "continue_narration" ? { type: "continue_allowed" as const } : { type: "free_action" as const },
    };
    // Opening is 18:00. Leave only two minutes before the scheduled 20:00 opportunity.
    const checkpoint = advanceToNearDeadline ? advanceStoryClock(initial, 118) : initial;
    const draft: NarrativeProposal = {
      blocks: [{ kind: "dialogue", speaker: "guard", text: question }],
      events, response_point: { type: "npc_question_pending", question }, sources: [],
    };
    const runtime = await createFixtureRuntime({
      sqlite, storySource, http: offlineHttp, secrets: memorySecrets(),
      narrator: { propose: async () => draft },
    }, checkpoint);
    const before = await runtime.createCampaign({});
    const accepted = await submit(runtime, before, type === "player_action"
      ? { command_type: "player_action", payload: { text: input } }
      : { command_type: "continue_narration", payload: {} });
    if (!accepted.turn_id) throw new Error("Expected the submitted turn to be accepted");
    const settled = await waitTurn(runtime, before.campaign_id, accepted.turn_id,
      ({ phase }) => phase === "committed" || phase === "failed");
    const after = await runtime.getPlayerState(before.campaign_id);
    const rows = await sqlite.query<{ payload: string }>(
      "SELECT payload FROM xl_events WHERE campaign_id=? ORDER BY rowid",
      [before.campaign_id],
    );
    const recorded = rows.map(({ payload }) => (JSON.parse(payload) as { event: WorldEvent }).event);
    return { before, after, settled, recorded };
  } finally { await database.dispose(); }
}

describe("ordinary action time authorization", () => {
  it.each(["time_elapsed", "story_time_advanced"] as const)(
    "commits a short approach to the gate with %s and stops for the guard's question",
    async (type) => {
      const { before, after, settled, recorded } = await runTurn({
        type: "player_action", events: [{ type, minutes: 3 }],
      });
      expect(settled).toMatchObject({ phase: "committed", error: null });
      expect(recorded).toContainEqual({ type: "host_recorded", change: { minutes: 3 } });
      expect(recorded.some((event) => event.type === "time_elapsed")).toBe(false);
      expect(before.scene_meta).toMatchObject({ traditional_time: "酉正", minute_of_day: 1080 });
      expect(after.scene_meta).toEqual({ ...before.scene_meta, minute_of_day: 1083 });
      expect(after.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
      expect(after.latest_blocks.at(-1)?.text).toBe(question);
    },
  );

  it.each([
    { label: "finishing the short approach exactly at the story deadline", advanceToNearDeadline: true,
      events: [{ type: "story_time_advanced", minutes: 2 }] },
    { label: "an explicitly requested two-hour wait", input: "我等了两小时",
      events: [{ type: "story_time_advanced", minutes: 120 }] },
    { label: "duration reported by the extractor without a recognized time phrase", input: "我沿着那条不见人烟的小道往前。",
      events: [{ type: "story_time_advanced", minutes: 120 }] },
    { label: "elapsed action crossing a calendar candidate without recording the event", advanceToNearDeadline: true,
      events: [{ type: "story_time_advanced", minutes: 3 }] },
  ] satisfies (Omit<TimingCase, "type"> & { label: string })[])("allows $label", async (timing) => {
    const { after, settled, recorded } = await runTurn({ ...timing, type: "player_action" });
    expect(settled).toMatchObject({ phase: "committed", error: null });
    expect(recorded.filter(e => e.type === "host_recorded").map(e => e.change.minutes))
      .toEqual(timing.events.map(e => e.minutes));
    expect(after.scene_meta.time_of_day).toBe("夜里");
    expect(after.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
  });
  it("allows the host to advance time during authorized continuation", async () => {
    const { after, settled, recorded } = await runTurn({ type: "continue_narration",
      events: [{ type: "story_time_advanced", minutes: 1500 }] });
    expect(settled.phase).toBe("committed");
    expect(recorded).toContainEqual({ type: "host_recorded", change: { minutes: 1500 } });
    expect(after.scene_meta.lunar_date).toContain("十一");
  });
  it.each([
    {
      label: "a single event above the ordinary action maximum",
      type: "player_action", events: [{ type: "story_time_advanced", minutes: 10081 }],
    },
    {
      label: "two individually valid durations that exceed the maximum together",
      type: "player_action", events: [
        { type: "time_elapsed", minutes: 5040 }, { type: "story_time_advanced", minutes: 5041 },
      ],
    },
    {
      label: "negative elapsed time during continuation",
      type: "continue_narration", events: [{ type: "story_time_advanced", minutes: -1 }],
    },
  ] satisfies (TimingCase & { label: string })[])("rejects $label atomically", async (timing) => {
    const { before, after, settled, recorded } = await runTurn(timing);
    expect(settled).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
    expect(after.state_version).toBe(before.state_version);
    expect(after.scene_meta).toEqual(before.scene_meta);
    expect(after.response_point).toEqual(before.response_point);
    expect(after.latest_blocks).toEqual(before.latest_blocks);
    expect(recorded).toEqual([]);
  });
});
