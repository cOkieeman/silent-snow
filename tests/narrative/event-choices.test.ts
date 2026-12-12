import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { type StoryContext } from "@xueluo/contracts/internal";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { validateProposal } from "../../packages/engine/src/narrative/index.js";

const state = { ...openingState(), intro_pending: false };
const context: StoryContext = {
  story_version: STORY_VERSION, campaign_id: "choices", branch_id: "main", turn_id: "turn",
  generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [], state,
  command: { campaign_id: "choices", branch_id: "main", operation_id: "try", expected_state_version: 0,
    expected_session_revision: 0, command_type: "player_action", payload: { text: "我同意转送，上板车。" } },
};
const draft = { blocks: [{ kind: "narration", text: "你到了梁家院中。" }],
  events: [], response_point: { type: "free_action" }, sources: [] };

describe("explicit host changes replace numbered event choices", () => {
  it("keeps a free location and its time in one record without requiring an official route", () => {
    const ruling = { location: "courtyard", location_label: "梁家院中", minutes: 4, gate_queue: false };
    const turn = approveNarrative(context, { ...draft, ruling });
    expect(turn.events[0]).toEqual({ type: "host_recorded", change: ruling });
    expect(turn.events).toHaveLength(2);
  });

  it("translates a legacy named change and never accepts an engine-owned event ID", () => {
    const turn = approveNarrative(context, { ...draft, events: [{ type: "story_time_advanced", minutes: 4 }] });
    expect(turn.events[0]).toEqual({ type: "host_recorded", change: { minutes: 4 } });
    expect(() => validateProposal({ ...draft, events: turn.events.slice(0, 1) }, context)).toThrow();
  });

  it.each([0, 1, -1, 1.5, "1", null, 99])("rejects an ambiguous numbered reference %s", choice => {
    expect(() => validateProposal({ ...draft, events: [{ choice }] }, context)).toThrow();
  });

  it("rejects unknown event kinds, mixed formats and patching control data", () => {
    for (const data of [{ events: [{ type: "made_up_event" }] }, { events: [{ type: "story_time_advanced", minutes: 5 }], ruling: {} },
      { ruling: { campaign_id: "other" } }, { ruling: { raw_roll: 18 } }, { ruling: { state_version: 42 } }]) {
      expect(() => validateProposal({ ...draft, ...data }, context)).toThrow();
    }
  });
});
