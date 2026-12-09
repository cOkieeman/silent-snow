import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { WorldEventSchema, type StoryContext } from "@xueluo/contracts/internal";
import { calendarNarrativeContext } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { buildEventChoices, EventChoiceError, resolveEventChoices } from "../../packages/engine/src/narrative/event-choices.js";
import { buildTurnPreset } from "../../packages/engine/src/narrative/turn-preset.js";

const state = { ...openingState(), intro_pending: false };
const context: StoryContext = {
  story_version: STORY_VERSION, campaign_id: "choices", branch_id: "main", turn_id: "turn",
  generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [], state,
  command: { campaign_id: "choices", branch_id: "main", operation_id: "try", expected_state_version: 0,
    expected_session_revision: 0, command_type: "player_action", payload: { text: "我同意转送，上板车。" } },
};
const labels = calendarNarrativeContext(state).scene_locations;
const choices = buildEventChoices(buildTurnPreset(context), labels);
const ward = choices.find(choice => choice.event.type === "scene_moved" && choice.event.method === "observation_transfer")!;

describe("event choices on the extractor wire", () => {
  it("offers exact meaning and IDs, and keeps authored metadata and domain approval intact", () => {
    expect(ward.meaning).toContain("抵达并与看院人交接");
    expect(choices.map(({ choice }) => choice)).toEqual(choices.map((_, index) => index + 1));
    const supplied = { type: "story_time_advanced", minutes: 4 };
    const fields = { blocks: [{ kind: "narration", text: "板车送到痘神庙后殿，车夫把你交给看院人。" }],
      events: [{ choice: ward.choice }, supplied], response_point: { type: "free_action" }, sources: [] };
    resolveEventChoices(fields, choices);
    expect(fields.events).toEqual([ward.event, supplied]);
    expect(fields.events[0]).not.toBe(ward.event);
    expect(approveNarrative(context, fields).events[0]).toEqual({ ...ward.event, location_label: "痘神庙后殿" });

    const wrongLocation = { ...context, state: { ...state, location: "courtyard" as const } };
    expect(() => approveNarrative(wrongLocation, fields)).toThrow();
  });

  it("orders focused calendar steps before scene and contact choices", () => {
    const delivery = { type: "calendar_milestone", milestone: "return_order_received" } as const;
    const inquiry = { type: "calendar_milestone", milestone: "inquiry_order_received" } as const;
    const scene = { type: "scene_contact", mode: "behind_wall" } as const;
    const offered = buildEventChoices({
      guidance: [], calendar_focus: { event: delivery, following: [delivery, inquiry], guidance: "" },
      scene_moves: [], scene_contacts: [scene],
    }, labels);
    expect(offered.map(({ event }) => event)).toEqual([delivery, inquiry, scene]);
    expect(offered.map(({ meaning }) => meaning)).toEqual(expect.arrayContaining(["回令实际送达并被接收", "调查令实际送达并被接收"]));
  });

  it.each([0, -1, 1.5, "1", null, 99])("rejects an invalid numbered choice %s", choice => {
    expect(() => resolveEventChoices({ events: [{ choice }] }, choices)).toThrow(EventChoiceError);
  });

  it("rejects extra fields in a reference and never silently drops invented event types", () => {
    expect(() => resolveEventChoices({ events: [{ choice: ward.choice, location: "road" }] }, choices)).toThrow(EventChoiceError);
    const fields = { events: [{ type: "made_up_event" }] };
    resolveEventChoices(fields, choices);
    expect(fields.events).toEqual([{ type: "made_up_event" }]);
    expect(WorldEventSchema.safeParse(fields.events[0]).success).toBe(false);
  });

  it("leaves ordinary rounds without events unchanged", () => {
    const fields = { events: [] };
    resolveEventChoices(fields, choices);
    expect(fields.events).toEqual([]);
  });
});
