import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { lockRoll, makeDecision } from "../../packages/engine/src/domain/rules.js";

function context(state: WorldState = { ...openingState(), intro_pending: false }): StoryContext {
  return { story_version: STORY_VERSION, campaign_id: "campaign", branch_id: "branch", turn_id: "turn",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0, state, history: [],
    command: { campaign_id: "campaign", branch_id: "branch", operation_id: "op", expected_state_version: 0,
      expected_session_revision: 0, command_type: "player_action", payload: { text: "有劳，我照你的意思来。" } },
  };
}

function proposal(text: string, ...events: WorldEvent[]): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events, sources: [], response_point: { type: "free_action" } };
}

const ward = { type: "scene_moved", method: "observation_transfer", location: "observation_ward" } as const;
const queue = { type: "left_gate_queue" } as const;
const stay = "木轴一声轻叩，檐下有人搁下手中册子。";

it("admits an authorized observation transfer from Yongding Gate without stock phrases", () => {
  const ctx = context();
  const draft = proposal(stay, ward);
  const approved = approveNarrative(ctx, draft);
  expect(approved.proposal.blocks).toEqual(draft.blocks);
  expect(reduceEvents(ctx.state, approved.events).location).toBe("observation_ward");
});

it.each([
  { ...ward, location: "city_street" },
  { type: "scene_moved", location: "prince_residence", method: "residence_authorized" },
  { type: "scene_contact", mode: "face_to_face" },
] satisfies WorldEvent[])("rejects unsupported transitions from Yongding Gate (%j)", event => {
  expect(() => approveNarrative(context(), proposal(stay, event))).toThrow("Invalid calendar or scene transition");
});

it("does not allow ordinary continuation to transfer or leave the queue", () => {
  const ctx = context();
  const continuation: StoryContext = { ...ctx,
    command: { ...ctx.command, command_type: "continue_narration", payload: {} } };
  expect(() => approveNarrative(continuation, proposal(stay, ward))).toThrow("Scene change lacks an authorized action and result");
  expect(() => approveNarrative(continuation, proposal(stay, queue))).toThrow("Leaving queue not authorized");
});

it("reduces successive events against the updated state", () => {
  const ctx = context();
  expect(() => approveNarrative(ctx, proposal(stay, ward, queue))).toThrow("Leaving queue not authorized");
  expect(() => approveNarrative(ctx, proposal(stay, queue, ward))).toThrow("Invalid calendar or scene transition");
  expect(reduceEvents(ctx.state, approveNarrative(ctx, proposal("我让开了一行人。", queue)).events).location).toBe("road");
});

it("denies movement and discovery rewards after a failed locked roll", () => {
  const ctx = context();
  const decision = lockRoll(makeDecision("decision", ctx.turn_id, {
    kind: "ordinary", difficulty_dc: 10, specialty_key: null, action_summary: "受查", success_stakes: "过关", failure_stakes: "留下",
  }, null), 1);
  expect(() => approveNarrative({ ...ctx, decision }, proposal(stay, ward))).toThrow("Scene change lacks an authorized action and result");
  expect(() => approveNarrative({ ...ctx, decision }, proposal(stay, { type: "player_observed", fact: "看院人拿着册子" })))
    .toThrow("Observation not earned");
});

it("advances the help relationship in order without testing the vocabulary of either participant", () => {
  const ctx = context({ ...openingState(), intro_pending: false, location: "courtyard", visibility: "face_to_face", identity_known: true });
  const offer = { type: "help_offered" } as const;
  const consider = { type: "help_considered" } as const;
  const agree = { type: "plan_agreed" } as const;
  expect(() => approveNarrative(ctx, proposal("她把袖笼拢紧。", agree))).toThrow("Agreement needs both participants");
  const considered = reduceEvents(ctx.state, approveNarrative(ctx, proposal("她把你的意思在心里过了一遍。", offer, consider)).events);
  expect(considered.relationships).toBe("considering");
  const agreed = reduceEvents(considered, approveNarrative({ ...ctx, state: considered }, proposal("她用指尖在桌上慢慢画了条弧。", agree)).events);
  expect(agreed.relationships).toBe("agreed");
  expect(() => approveNarrative({ ...ctx, state: agreed }, proposal("她听完了。", offer))).toThrow("Player did not offer help");
});

it("records a paraphrased observation and learned fact with the NPC present", () => {
  const ctx = context({ ...openingState(), intro_pending: false, location: "courtyard", visibility: "face_to_face", identity_known: true });
  const draft = proposal("她手边搁着一只缺口粗瓷碗。",
    { type: "player_observed", fact: "碗沿破损" },
    { type: "npc_learned", npc: "pianpian", source: "heard_from_player", fact: "知宥愿照安排做" });
  const updated = reduceEvents(ctx.state, approveNarrative(ctx, draft).events);
  expect(updated.facts).toContain("碗沿破损");
  expect(updated.knowledge.pianpian).toContain("知宥愿照安排做");
  expect(() => approveNarrative(context(), draft)).toThrow("Knowledge lacks a source");
});

it("requires a discovered, open crack at the current location for a handoff across it", () => {
  const opening = { ...openingState(), intro_pending: false };
  const calendar = calendarFor(opening);
  const wallSide = { ...opening, location: "courtyard_outer_wall" as const, visibility: "behind_wall" as const,
    identity_known: true, calendar: { ...calendar, wall: { site: "courtyard" as const, discovered_at: calendar.clock } } };
  const exchange = proposal("隔着那道窄窄的空隙，一团布落进你掌中。",
    { type: "sachet_transfer", from: "pianpian", to: "player", intent: "deliver_to_player", via: "wall_crack" });
  expect(calendarFor(reduceEvents(wallSide, approveNarrative(context(wallSide), exchange).events)).sachet.held_by).toBe("player");
  expect(() => approveNarrative(context({ ...wallSide, location: "yongding_gate" }), exchange))
    .toThrow("Invalid calendar or scene transition");
  const unsearched = { ...wallSide, calendar: { ...wallSide.calendar, wall: { ...wallSide.calendar.wall, discovered_at: null } } };
  expect(() => approveNarrative(context(unsearched), exchange)).toThrow("Invalid calendar or scene transition");
});

it("requires an established escape route in addition to agreement for an unpermitted estate exit", () => {
  const ctx = context({ ...openingState(), intro_pending: false, location: "courtyard", visibility: "face_to_face",
    identity_known: true, relationships: "agreed" });
  const passage = "后巷的角门已经由接应的人卸了门闩";
  const exit = { type: "pianpian_left_estate", together: true, evidence: "二人到达府外", passage_fact: passage } as const;
  const text = "你陪她走到巷口，夜风吹散了衣裳上残余的暖意。";
  expect(() => approveNarrative(ctx, proposal(text, exit))).toThrow("Unestablished story outcome");
  const unlocked = approveNarrative(ctx, proposal(text, { type: "player_observed", fact: passage }, exit));
  expect(reduceEvents(ctx.state, unlocked.events).location).toBe("city_street");
});

it("requires a paused plan before resumption without accepting a phrase as proof of state", () => {
  const opening = openingState();
  const calendar = { ...calendarFor(opening), clock: storyMoment(2, 13, 16) };
  const ctx = context({ ...opening, intro_pending: false, location: "pox_temple_laundry", calendar });
  const resume = proposal("她把收好的衣裳又抱在臂弯里。", { type: "calendar_milestone", milestone: "pianpian_plan_resumed" });
  expect(() => approveNarrative(ctx, resume)).toThrow("Invalid calendar or scene transition");
  const paused = reduceEvents(ctx.state, approveNarrative(ctx, proposal("她一时把衣裳搁下了。",
    { type: "calendar_milestone", milestone: "pianpian_plan_paused" })).events);
  expect(calendarFor(reduceEvents(paused, approveNarrative({ ...ctx, state: paused }, resume).events))
    .milestones.pianpian_plan_resumed).toEqual(calendar.clock);
});

it("guards free moves against failed dice, narration-only commands and hidden location labels", () => {
  const ctx = context({ ...openingState(), intro_pending: false, location: "courtyard_outer_wall",
    visibility: "unknown_voice", gate_queue: false });
  const move = { type: "scene_moved", method: "travel", location: "courtyard", location_label: "偏院里屋" } as const;
  const proposalWithMove = proposal("你推门进了里屋。", move);
  const rolled = lockRoll(makeDecision("decision", ctx.turn_id, {
    kind: "ordinary", difficulty_dc: 10, specialty_key: null, action_summary: "翻过院墙",
    success_stakes: "抵达屋外", failure_stakes: "仍留在墙外",
  }, null), 1);
  expect(() => approveNarrative({ ...ctx, decision: rolled }, proposalWithMove)).toThrow("Scene change lacks");
  expect(() => approveNarrative({ ...ctx, command: { ...ctx.command, command_type: "continue_narration", payload: {} } },
    proposalWithMove)).toThrow("Scene change lacks");
  expect(() => approveNarrative({ ...ctx, command: { ...ctx.command, command_type: "fast_forward", payload: { minutes: 30 } } },
    proposalWithMove)).toThrow("Waiting does not authorize");
  expect(() => approveNarrative(ctx, proposal("你绕到另一侧，隔门仍能听到响动。",
    { ...move, location_label: "林翩翩的房门" }, { type: "scene_contact", mode: "unknown_voice" })))
    .toThrow("Private narrative material");
});

it("does not waive a legacy milestone's timing or let its date roll the world clock", () => {
  const ctx = context();
  const warnings: string[] = [];
  const draft = proposal("你在墙外停下。",
    { type: "calendar_milestone", milestone: "return_order_received", occurred_at: storyMoment(3, 15, 14) });
  expect(() => approveNarrative(ctx, draft, reason => warnings.push(reason)))
    .toThrow("Invalid calendar or scene transition");
  expect(warnings).toEqual([]);
});
