import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";

const state = { ...openingState(), intro_pending: false };
const draft: NarrativeProposal = { blocks: [{ kind: "narration", text: "两人的说话声隔在另一层风里。" }],
  events: [], sources: [], response_point: { type: "free_action" } };

function context(text: string): StoryContext {
  return {
    campaign_id: "test", branch_id: "main", turn_id: "turn", generation_attempt_id: "attempt", state_version: 0,
    session_revision: 0, story_version: STORY_VERSION, state, history: [],
    command: { campaign_id: "test", branch_id: "main", operation_id: "operation", expected_state_version: 0,
      expected_session_revision: 0, command_type: "player_action", payload: { text } },
  };
}

it.each(["我侧耳细听前面两个人说什么。", "我想听清他们说话。", "我想偷听。",
  "往官差那里走。", "我上前听他说什么。", "我细听守卫刚才说什么。", "我不想偷听。"])(
  "does not impose a teaching roll or a hidden event from the player's words: %s", text => {
    const result = approveNarrative(context(text), { ...draft, ruling: {} });
    expect(result.proposal.decision).toBeUndefined();
    expect(result.events).toEqual([{ type: "host_recorded", change: {} },
      { type: "response_point_set", response_point: draft.response_point }]);
  });

it("reserves the scripted teaching roll for an eligible queue and never overrides a host's ordinary check", () => {
  const ctx = context("我走得更近些。");
  const decision = { kind: "gate_eavesdropping", action_summary: "细听", difficulty_dc: 10,
    specialty_key: "cunning", success_stakes: "听清", failure_stakes: "没听清" };
  expect(approveNarrative(ctx, { ...draft, ruling: {}, decision }).proposal.decision).toEqual(decision);
  const other = { ...ctx, state: { ...ctx.state, gate_queue: false } };
  expect(() => approveNarrative(other, { ...draft, ruling: {}, decision })).toThrow("Teaching preconditions");
  const ordinary = { ...decision, kind: "ordinary", difficulty_dc: 14 };
  expect(approveNarrative(other, { ...draft, ruling: {}, decision: ordinary }).proposal.decision).toEqual(ordinary);
});
