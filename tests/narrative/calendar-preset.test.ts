import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { CalendarEvent, CalendarMilestone, CalendarState, StoryContext } from "@xueluo/contracts/internal";
import { calendarFor, reduceCalendarEvent, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { buildTurnPreset } from "../../packages/engine/src/narrative/turn-preset.js";
import { buildEventChoices } from "../../packages/engine/src/narrative/event-choices.js";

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

function event(milestone: CalendarMilestone): CalendarEvent {
  return { type: "calendar_milestone", milestone };
}

describe("late calendar prompt focus", () => {
  it("offers the rite and the father's greeting as separate observed beats when the rite moves to the fourteenth", () => {
    const ctx = context(1, 10, {});
    ctx.state.location = "prince_residence";
    ctx.state.calendar!.clock = storyMoment(2, 14, 10);
    const offered = () => buildEventChoices(buildTurnPreset(ctx), {}).map(c => c.event);
    expect(offered()).toContainEqual(event("huode_rite"));
    expect(offered()).not.toContainEqual(event("laolintou_met_pianpian"));
    ctx.state = reduceCalendarEvent(ctx.state, event("huode_rite"));
    expect(offered()).toContainEqual(event("laolintou_met_pianpian"));
    ctx.state = reduceCalendarEvent(ctx.state, event("laolintou_met_pianpian"));
    expect(offered()).not.toContainEqual(event("laolintou_met_pianpian"));
  });
  it("offers only feasible inspection findings, including a result missing from a legacy morning record", () => {
    const ctx = context(1, 7, {});
    const state = ctx.state;
    state.location = "observation_ward";
    state.scene.location_label = "痘神庙后殿";
    state.calendar!.clock = storyMoment(2, 11, 7);
    const options = () => (buildTurnPreset(ctx).calendar_events ?? [])
      .filter(event => event.milestone === "observation_inspected").map(event => event.inspection_result);
    expect(options()).toEqual(["fever_only"]);
    state.calendar!.clock = storyMoment(2, 12, 14);
    expect(options()).toEqual([]);
    state.calendar!.milestones.observation_inspected = storyMoment(2, 12, 7);
    expect(options()).toEqual(["fever_only", "rash", "recovered"]);
    state.calendar!.inspection_result = "rash";
    expect(options()).toEqual([]);
    expect(buildTurnPreset(ctx).scene_moves).toContainEqual({ type: "scene_moved", method: "shelter_transfer", location: "reception_shelter" });
  });

  it.each([15, 16, 25, 26])("offers the actual-onset event before its default date only within the new window (%i)", day => {
    const candidate = context(1, 9, { pianpian_original_action_completed: storyMoment(2, 15, 21) });
    candidate.state.calendar!.clock = storyMoment(2, day, 23);
    const preset = buildTurnPreset(candidate);
    expect("calendar_events" in preset && preset.calendar_events?.some(({ milestone }) => milestone === "doduo_onset"))
      .toBe(day === 16 || day === 25);
  });

  it("focuses on actual D+7 delivery before the evening handover or new guard rota", () => {
    const afternoon = context(13, 14, dispatched, original);
    afternoon.state.location = "prince_residence_doorway";
    expect(buildTurnPreset(afternoon)).toMatchObject({ calendar_focus: {
      event: event("return_order_received"), following: [event("inquiry_order_received")],
    } });
    expect(buildTurnPreset(context(13, 13, dispatched, original))).not.toHaveProperty("calendar_focus");

    const evening = context(13, 18, { ...dispatched, return_order_received: storyMoment(3, 13, 14),
      inquiry_order_received: storyMoment(3, 13, 14) }, original);
    expect(buildTurnPreset(evening)).toMatchObject({ calendar_focus: {
      event: event("courtyard_notified"), following: [event("courtyard_handover")],
    } });
  });

  it("enumerates D+10 dependent proposals in order without changing the actual crack or disclosing a hidden fact", () => {
    const midday = context(16, 14, priorInquiry, original);
    const preset = buildTurnPreset(midday);
    if (!("calendar_focus" in preset) || !preset.calendar_focus) throw new Error("Expected D+10 focus");
    const { event: focus, following = [] } = preset.calendar_focus;
    expect([focus, ...following]).toEqual([
      event("chunxing_statement"), event("statement_received"), event("pianpian_questioned"),
      event("courtyard_guard_tightened"), event("courtyard_crack_blocked"),
    ]);
    expect(midday.state.calendar?.wall.site).toBe("courtyard");
    expect(midday.state.calendar?.milestones.chunxing_statement).toBeUndefined();
    expect([focus, ...following].reduce(reduceCalendarEvent, midday.state).calendar?.wall.site).toBe("blocked_courtyard");

    const uneventful = approveNarrative(midday, { blocks: [{ kind: "narration", text: "外面暂时没有动静。" }],
      events: [], response_point: { type: "free_action" }, sources: [] });
    expect(uneventful.events).toEqual([{ type: "response_point_set", response_point: { type: "free_action" } }]);
  });

  it("withholds the original sequence after a changed case, an old crack location or an unrelated scene", () => {
    const changed = context(16, 14, priorInquiry, { verified_at: original.verified_at, basis: { kind: "corroborated",
      accounts: [{ witness: "chunxing", fact: "旁听先前的一次传话" }, { witness: "steward", fact: "核验另一张门簿" }] } });
    expect(buildTurnPreset(changed)).not.toHaveProperty("calendar_focus");

    const oldSite = context(16, 14, priorInquiry, original);
    oldSite.state.calendar!.wall.site = "main_residence";
    expect(JSON.stringify(buildTurnPreset(oldSite))).not.toContain("courtyard_crack_blocked");

    const elsewhere = context(16, 14, priorInquiry, original);
    elsewhere.state.location = "city_street";
    expect(buildTurnPreset(elsewhere)).not.toHaveProperty("calendar_focus");
  });
});
