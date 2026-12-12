import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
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
] satisfies WorldEvent[])("records the host's scene without an old route prerequisite (%j)", event => {
  const ctx = context();
  const { events } = approveNarrative(ctx, proposal(stay, event));
  const state = reduceEvents(ctx.state, events);
  if (event.type === "scene_contact") expect(state.visibility).toBe(event.mode);
  else expect(state.location).toBe(event.location);
  expect(state.host).toBeDefined();
});

it("records a new route, a relationship and separate private and public memories in one replayable turn", () => {
  const ctx = context();
  const ruling = {
    location: "courtyard", location_label: "墙里梨花院", visibility: "face_to_face", identified: true,
    relationship: "agreed", items_received: ["旧扇"], maps: ["map_mansion_perimeter"],
    facts: ["明日还在院门口会面"], notes: ["门房改了换班的时刻"],
    memories: [{ npc: "pianpian", fact: "明日还在院门口会面", shared: true },
      { npc: "老林头", fact: "认得来人字迹" }],
  };
  const approved = approveNarrative(ctx, { ...proposal("林翩翩看见你，点了点头。"), ruling });
  const state = reduceEvents(ctx.state, approved.events);
  expect(state).toMatchObject({ scene: { location_label: ruling.location_label }, gate_queue: false,
    identity_known: true, relationships: "agreed", inventory: ["旧扇"], facts: ruling.facts,
    shared_knowledge: ruling.facts, knowledge: { pianpian: ruling.facts, 老林头: ["认得来人字迹"] },
    host: { maps: ruling.maps, notes: ruling.notes } });
  expect(reduceEvents(ctx.state, JSON.parse(JSON.stringify(approved.events)))).toEqual(state);
  expect(ctx.state.inventory).toEqual([]);
  const next = context(state);
  expect(() => approveNarrative(next, proposal("门房改了换班的时刻。"))).toThrow("Private narrative material");
  expect(() => approveNarrative(next, proposal("认得来人字迹。"))).toThrow("Private narrative material");
  expect(approveNarrative(next, proposal("明日还在院门口会面。")).response.type).toBe("free_action");
});

it("replays successive host changes in order without requiring an approved path", () => {
  const ctx = context();
  for (const [events, location] of [[[queue, ward], "observation_ward"], [[ward, queue], "road"]] as const) {
    const approved = approveNarrative(ctx, proposal(stay, ...events));
    expect(reduceEvents(ctx.state, approved.events)).toMatchObject({ location, gate_queue: false });
  }
});

it("permits consequences of a failed roll without rewriting the locked result or offering a second roll", () => {
  const ctx = context();
  const check = { kind: "ordinary", difficulty_dc: 10, specialty_key: null,
    action_summary: "受查", success_stakes: "过关", failure_stakes: "送去留观" } as const;
  const decision = lockRoll(makeDecision("decision", ctx.turn_id, check, null), 1);
  const locked = { ...ctx, decision };
  const approved = approveNarrative(locked, proposal("官差将你带往后殿。", ward));
  expect(reduceEvents(ctx.state, approved.events).location).toBe("observation_ward");
  expect(decision).toMatchObject({ succeeded: false, raw_roll: 1 });
  expect(() => approveNarrative(locked, { ...proposal(stay), decision: check })).toThrow("Unexpected decision");
  expect(() => approveNarrative(ctx, { ...proposal(stay), decision: check, ruling: { minutes: 1 } })).toThrow("Unexpected decision");
});

it.each([
  { type: "tutorial_used" }, { type: "specialty_selected", specialty: "cunning" },
  { type: "intro_entered" }, { type: "fate_resolved", survived: true },
  { type: "host_recorded", change: { minutes: 50 } },
  { type: "npc_learned", npc: "pianpian", fact: "她知道谁来过", source: "heard_from_player", publicly_known: true },
] satisfies WorldEvent[])("does not let a proposal write a control event %j", event => {
  expect(() => approveNarrative(context(), proposal(stay, event))).toThrow();
});

it.each([
  { notes: ["未送达的消息不能公开"] }, { memories: [{ npc: "constructor", fact: "无" }] },
  { visibility: "unknown_voice", identified: true }, { visibility: "behind_wall" },
  { location_label: "主持记录" }, { raw_roll: 20 }, { player_specialty: "cunning" },
  { location_label: "出稿前核对" }, { location_label: "omit_location" }, { location_label: "【局部修正】" },
  { ending: { phase: "finished" } }, { request_fate: true, ending: { outcome: "HE" } },
])("refuses invalid private or mechanical changes (%j)", ruling => {
  expect(() => approveNarrative(context(), { ...proposal("未送达的消息不能公开。"), ruling })).toThrow();
});

it("admits a nonstandard handoff and departure without a prior wall or permission marker", () => {
  const ctx = context();
  const { events } = approveNarrative(ctx, { ...proposal("你接过香囊，从门口走了出去。"), ruling: {
    items_received: ["香囊"], location_label: "河边小径", relationship: "completed",
  } });
  expect(reduceEvents(ctx.state, events)).toMatchObject({ relationships: "completed", inventory: ["香囊"],
    scene: { location_label: "河边小径" } });
});

it("retains a dated report without moving the current clock or checking the original timetable", () => {
  const ctx = context();
  const occurred_at = storyMoment(2, 10, 13);
  const draft = proposal("回令午后便到了。", { type: "calendar_milestone", milestone: "return_order_received", occurred_at });
  const next = reduceEvents(ctx.state, approveNarrative(ctx, draft).events);
  expect(calendarFor(next).milestones.return_order_received).toEqual(occurred_at);
  expect(calendarFor(next).clock).toEqual(calendarFor(ctx.state).clock);
});

it("keeps a hidden speaker anonymous in a free location label and forbids automatic moves during waiting", () => {
  const ctx = context({ ...openingState(), intro_pending: false, location: "courtyard_outer_wall",
    visibility: "unknown_voice", gate_queue: false });
  const ruling = { location: "courtyard", location_label: "偏院里屋" };
  expect(() => approveNarrative({ ...ctx, command: { ...ctx.command, command_type: "fast_forward", payload: { minutes: 30 } } },
    { ...proposal(stay), ruling })).toThrow("Waiting does not authorize");
  expect(() => approveNarrative(ctx, { ...proposal(stay), ruling: { ...ruling, location_label: "林翩翩的房门" } }))
    .toThrow("Private narrative material");
});

it.each([true, false])("preserves the actual speaker through a first meeting followed by a farewell (identified=%s)", identified => {
  const ctx = context();
  const draft: NarrativeProposal = {
    ...proposal(stay),
    blocks: [{ kind: "dialogue", speaker: "pianpian", text: "明日见。" }, { kind: "narration", text: "那人已走远了。" }],
    ruling: { earlier_contact: { visibility: "face_to_face", identified }, visibility: "offstage" },
  };
  const { events, proposal: approved } = approveNarrative(ctx, draft);
  const state = reduceEvents(ctx.state, events);
  expect(state.visibility).toBe("offstage");
  expect(state.active_stage).toBeUndefined();
  expect(calendarFor(state).recognized_pianpian).toBe(identified);
  const dialogue = projectBlocks(approved, ctx, "candidate", state, events).find(block => block.kind === "dialogue");
  expect(dialogue?.speaker).toMatchObject({ identity_confirmed: identified, display_name: identified ? "林翩翩" : "未知声源" });
  if (!identified) expect(JSON.stringify(dialogue)).not.toContain("pianpian");
});

it("carries forward a historical location alias on the first host turn and retains a new custom name", () => {
  const old = { ...openingState(), intro_pending: false, location: "observation_ward" as const, gate_queue: false };
  old.scene.location_label = "痘神庙东偏院观察院";
  const current = reduceEvents(old, approveNarrative(context(old), { ...proposal(stay), ruling: { minutes: 30 } }).events);
  expect(current.scene.location_label).toBe("痘神庙后殿");
  expect(old.scene.location_label).toBe("痘神庙东偏院观察院");
  const moved = reduceEvents(current, approveNarrative(context(current), { ...proposal(stay),
    ruling: { location_label: "后殿西窗下" } }).events);
  expect(moved.scene.location_label).toBe("后殿西窗下");
});

it("keeps a pending legacy message private until communicated and never releases a private reflection as a fact", () => {
  const word = "明早在城外等候";
  const privateThought = "还不知他肯不肯来";
  const old: WorldState = { ...openingState(), intro_pending: false, reflection: [privateThought],
    mansion: { messages: [{ outcome: "entrusted", report_index: 0, word, at: storyMoment(2, 10, 12) }] } };
  const ctx = context(old);
  expect(() => approveNarrative(ctx, proposal(word))).toThrow("Private narrative material");
  const shared = approveNarrative(ctx, { ...proposal("他给你捎了话，" + word + "。"), ruling: { facts: [word] } });
  const next = reduceEvents(old, shared.events);
  expect(next.facts).toContain(word);
  expect(() => approveNarrative(context(next), proposal(word))).not.toThrow();
  expect(() => approveNarrative(ctx, { ...proposal(privateThought), ruling: { facts: [privateThought] } }))
    .toThrow("Private narrative material");
});

it("keeps a private memory out of the draft and location even on the turn it is created", () => {
  const fact = "后院悄悄来过人";
  const memories = [{ npc: "guard", fact }];
  expect(() => approveNarrative(context(), { ...proposal(fact), ruling: { memories } })).toThrow("Private narrative material");
  expect(() => approveNarrative(context(), { ...proposal(stay), ruling: { memories, location_label: fact } })).toThrow("Private narrative material");
  expect(approveNarrative(context(), { ...proposal(fact), ruling: { memories: [{ ...memories[0]!, shared: true }] } })
    .response.type).toBe("free_action");
});

it("can record an inspection while waiting without a transfer, a forced outcome or a missed clock tick", () => {
  const state = { ...openingState(), location: "observation_ward" as const, intro_pending: false, gate_queue: false };
  state.scene.location_label = "痘神庙后殿";
  const previous = { ...state, calendar: { ...calendarFor(state), clock: storyMoment(2, 11, 6) } };
  const ctx = context(previous);
  const wait: StoryContext = { ...ctx, command: { ...ctx.command, command_type: "fast_forward", payload: { minutes: 360 } } };
  const result = approveNarrative(wait, { ...proposal("晨检已过。看院人在册上又记了一笔。"),
    ruling: { minutes: 120, milestones: ["observation_inspected"], inspection_result: "fever_only" } });
  const next = reduceEvents(previous, result.events);
  expect(next.location).toBe("observation_ward");
  expect(calendarFor(next)).toMatchObject({ clock: storyMoment(2, 11, 8), inspection_result: "fever_only",
    milestones: { observation_inspected: storyMoment(2, 11, 8) } });
});
