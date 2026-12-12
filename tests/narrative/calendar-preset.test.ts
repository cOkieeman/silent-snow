import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { CalendarState, StoryContext } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { storySource } from "../support/game.js";

const original = { verified_at: storyMoment(3, 7, 18), basis: { kind: "original" } } as const;
const dispatched: CalendarState["milestones"] = {
  pianpian_courtyard_moved: storyMoment(2, 18, 9), doduo_onset: storyMoment(3, 6, 8),
  return_order_sent: storyMoment(3, 10, 10), inquiry_order_sent: storyMoment(3, 10, 10),
};
const priorInquiry: CalendarState["milestones"] = {
  ...dispatched, return_order_received: storyMoment(3, 13, 14), inquiry_order_received: storyMoment(3, 13, 14),
  courtyard_notified: storyMoment(3, 13, 18), courtyard_handover: storyMoment(3, 13, 18),
  courtyard_rules_enforced: storyMoment(3, 14, 7), chunxing_questioned: storyMoment(3, 14, 9),
};

function context(day: number, hour: number, milestones: CalendarState["milestones"], inquiry?: CalendarState["inquiry"]): StoryContext {
  const state = openingState();
  const calendar = { ...calendarFor(state), clock: storyMoment(3, day, hour), milestones,
    wall: { site: "courtyard" as const, discovered_at: null }, ...(inquiry ? { inquiry } : {}) };
  const command = { campaign_id: "calendar-preset", branch_id: "main", operation_id: "observe",
    expected_state_version: 0, expected_session_revision: 0,
    command_type: "player_action", payload: { text: "我在墙外照看偏院这会儿的变化。" } } as const;
  return { story_version: STORY_VERSION, campaign_id: command.campaign_id, branch_id: command.branch_id, turn_id: "turn",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0, command, history: [],
    state: { ...state, calendar, location: "courtyard_outer_wall", intro_pending: false, gate_queue: false } };
}

const index = createStoryIndex(storySource);

async function promptCalendar(ctx: StoryContext) {
  const before = structuredClone(ctx);
  const { writer, extractor } = await buildStoryContext(index, ctx);
  const fields = JSON.parse(writer.user);
  expect(ctx).toEqual(before);
  expect(Object.keys(extractor.context)).not.toEqual(expect.arrayContaining(["calendar_focus"]));
  expect(JSON.stringify(extractor.context)).not.toMatch(/event_choices|turn_preset|calendar_events|scene_moves|scene_contacts/u);
  expect(fields.行动耗时数值上限分钟).toBe(10_080);
  return fields.主持记录.历次记载;
}

describe("host continuity without a calendar governor", () => {
  it("remembers the actual rite date and keeps a later greeting independent", async () => {
    const ctx = context(1, 10, {});
    ctx.state.location = "prince_residence";
    ctx.state.calendar!.clock = storyMoment(2, 14, 10);
    expect((await promptCalendar(ctx)).milestones).toEqual({});
    ctx.state.calendar!.milestones.huode_rite = ctx.state.calendar!.clock;
    expect((await promptCalendar(ctx)).milestones).toEqual({ huode_rite: storyMoment(2, 14, 10) });
    ctx.state.calendar!.milestones.laolintou_met_pianpian = storyMoment(2, 14, 11);
    expect((await promptCalendar(ctx)).milestones).toEqual(ctx.state.calendar!.milestones);
  });

  it.each([11, 12, 13])("retains a legacy inspection at day %i without inventing transfer or findings", async day => {
    const ctx = context(1, 7, {});
    ctx.state.location = "observation_ward";
    ctx.state.scene.location_label = "痘神庙后殿";
    const calendar = ctx.state.calendar!;
    calendar.clock = storyMoment(2, day, 7);
    calendar.milestones.observation_inspected = calendar.clock;
    expect((await promptCalendar(ctx)).inspection_result ?? null).toBeNull();
    calendar.inspection_result = "rash";
    expect(await promptCalendar(ctx)).toMatchObject({ inspection_result: "rash",
      milestones: { observation_inspected: calendar.clock } });
  });

  it.each([15, 16, 25, 26])("records the host's actual date even outside the previous date window (%i)", async day => {
    const ctx = context(1, 9, { pianpian_original_action_completed: storyMoment(2, 15, 21) });
    ctx.state.calendar!.clock = storyMoment(2, day, 23);
    const ruling = { milestones: ["doduo_onset"] };
    const { events } = approveNarrative(ctx, { blocks: [{kind: "narration", text: "天色已暗。"}], ruling,
      response_point: {type: "free_action"}, events: [], sources: [] });
    expect(events[0]).toEqual({ type: "host_recorded", change: ruling });
    expect((await promptCalendar(ctx)).milestones).not.toHaveProperty("doduo_onset");
  });

  it.each([13, 16])("keeps the D+7/D+10 evidence without preselecting the next order on day %i", async day => {
    const history = day === 13 ? dispatched : priorInquiry;
    const ctx = context(day, 14, history, original);
    expect(await promptCalendar(ctx)).toMatchObject({
      milestones: history, inquiry: original, wall: { site: "courtyard" },
    });
    const uneventful = approveNarrative(ctx, { blocks: [{ kind: "narration", text: "外面暂时没有动静。" }],
      events: [], ruling: {}, response_point: { type: "free_action" }, sources: [] });
    expect(uneventful.events).toEqual([{ type: "host_recorded", change: {} },
      { type: "response_point_set", response_point: { type: "free_action" } }]);
  });

  it("distinguishes modified accounts and an old wall site in the host's record", async () => {
    const ctx = context(16, 14, priorInquiry, { verified_at: original.verified_at, basis: { kind: "corroborated",
      accounts: [{ witness: "chunxing", fact: "旁听先前的一次传话" }, { witness: "steward", fact: "核验另一张门簿" }] } });
    ctx.state.calendar!.wall.site = "main_residence";
    expect(await promptCalendar(ctx)).toMatchObject({ wall: { site: "main_residence" }, inquiry: ctx.state.calendar!.inquiry });
  });
});
