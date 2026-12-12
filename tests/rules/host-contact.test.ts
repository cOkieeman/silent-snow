import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { calendarFor } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvents } from "../../packages/engine/src/domain/reducer.js";

function run(state: WorldState, ruling: NarrativeProposal["ruling"], text = "已说定了。", narration = false) {
  const context: StoryContext = {
    story_version: STORY_VERSION, campaign_id: "campaign", branch_id: "branch", turn_id: "turn",
    generation_attempt_id: "attempt", state_version: 0, session_revision: 0, state, history: [],
    command: { campaign_id: "campaign", branch_id: "branch", operation_id: "op", expected_state_version: 0,
      expected_session_revision: 0, command_type: "player_action", payload: { text: "方才说好了什么？" } },
  };
  const { proposal, events } = approveNarrative(context, {
    blocks: [narration ? { kind: "narration", text } : { kind: "dialogue", speaker: "pianpian", text }], events: [], sources: [],
    ruling, response_point: { type: "npc_question_pending", question: "还有旁的事么？" },
  });
  const next = reduceEvents(state, JSON.parse(JSON.stringify(events)));
  const blocks = projectBlocks(proposal, context, "candidate", next, events);
  const records = events.flatMap(event => event.type === "host_recorded" ? [event.change] : []);
  return { records, next, speaker: blocks.at(-1)?.speaker };
}

const known: WorldState = { ...openingState(), intro_pending: false, visibility: "face_to_face",
  identity_known: true, active_stage: "char_pianpian_exp_03" };
const unseen: WorldState = { ...openingState(), intro_pending: false, visibility: "unknown_voice" };

it.each([{}, { visibility: "face_to_face", identified: true }] as const)(
  "folds a repeated contact into the same exchange without double counting (%j)", final => {
    const earlier_contact = { visibility: "face_to_face", identified: true } as const;
    const change = { ...final, minutes: 3, facts: ["明早见。"] };
    const { records, next, speaker } = run(known, { ...change, earlier_contact });
    expect(records).toEqual([change]);
    expect(next).toMatchObject({ identity_known: true, active_stage: known.active_stage, elapsed_minutes: 3,
      facts: change.facts, response_point: { asker_display_name: "林翩翩" } });
    expect(speaker?.display_name).toBe("林翩翩");
  });

it("accepts a redundant identity flag on departure without forgetting a previous meeting", () => {
  const { records, next, speaker } = run(known, { visibility: "offstage", identified: true, minutes: 4 });
  expect(records).toEqual([{ visibility: "offstage", minutes: 4 }]);
  expect(next).toMatchObject({ visibility: "offstage", identity_known: false });
  expect(next.active_stage).toBeUndefined();
  expect(calendarFor(next).recognized_pianpian).toBe(true);
  expect(speaker?.display_name).toBe("林翩翩");
});

it("never identifies an anonymous speaker by a departure flag alone", () => {
  const ruling = { visibility: "offstage", identified: true } as const;
  const { next, speaker } = run(unseen, ruling);
  expect(calendarFor(next).recognized_pianpian).toBe(false);
  expect(speaker).toEqual({ display_name: "未知声源", identity_confirmed: false });
  expect(() => run(unseen, ruling, "我是林翩翩。")).toThrow("Private narrative material");
});

it("keeps a last contact before a change of location with no final contact specified", () => {
  const earlier_contact = { visibility: "unknown_voice", identified: false } as const;
  const { records, next, speaker } = run(unseen, { earlier_contact, location_label: "巷口", identified: true });
  expect(records).toEqual([earlier_contact, { location_label: "巷口" }]);
  expect(next).toMatchObject({ visibility: "offstage", identity_known: false });
  expect(speaker).toEqual({ display_name: "未知声源", identity_confirmed: false });
});

it("uses a separate explicit first meeting before departure to establish recognition", () => {
  const earlier_contact = { visibility: "face_to_face", identified: true } as const;
  const { records, next, speaker } = run(unseen, { earlier_contact, visibility: "offstage", identified: true });
  expect(records).toEqual([earlier_contact, { visibility: "offstage" }]);
  expect(calendarFor(next).recognized_pianpian).toBe(true);
  expect(speaker?.display_name).toBe("林翩翩");
});

it("does not invent a meeting or a present speaker from an identity flag", () => {
  const absent = { ...openingState(), intro_pending: false };
  expect(() => run(absent, { identified: true })).toThrow("Absent character speech");
  expect(() => run(absent, { earlier_contact: { visibility: "face_to_face", identified: true } }))
    .toThrow("Ambiguous contact order");
});

it("accepts a repeated known voice behind the wall and removes the onstage portrait", () => {
  const { next, speaker } = run(known, {
    earlier_contact: { visibility: "behind_wall", identified: true }, visibility: "behind_wall",
  });
  expect(next).toMatchObject({ visibility: "behind_wall", identity_known: true });
  expect(next.active_stage).toBeUndefined();
  expect(speaker?.display_name).toBe("林翩翩");
});

it("keeps an explicitly unidentified voice behind the wall anonymous without asking for new prose", () => {
  const ruling = { visibility: "behind_wall", identified: false } as const;
  const { records, next, speaker } = run(unseen, ruling, "外头是谁？");
  expect(records).toEqual([{ visibility: "unknown_voice", identified: false }]);
  expect(next).toMatchObject({ visibility: "unknown_voice", identity_known: false });
  expect(speaker).toEqual({ display_name: "未知声源", identity_confirmed: false });
  expect(() => run(unseen, ruling, "我是林翩翩。")).toThrow("Private narrative material");
  expect(() => run(unseen, ruling, "你看见她垂眼。", true)).toThrow("Face is out of sight");
});

it.each([{}, { visibility: "unknown_voice" }] as const)(
  "keeps the unanswered knock anonymous with a duplicate contact (%j)", final => {
    const earlier_contact = { visibility: "unknown_voice", identified: false } as const;
    const ruling = { ...final, earlier_contact };
    const { records, next, speaker } = run(unseen, ruling);
    expect(records).toEqual([final]);
    expect(next).toMatchObject({ visibility: "unknown_voice", identity_known: false,
      response_point: { asker_display_name: "未知声源" } });
    expect(speaker).toEqual({ display_name: "未知声源", identity_confirmed: false });
    expect(() => run(unseen, ruling, "林翩翩在这儿。")).toThrow("Private narrative material");
  });

it.each([
  { earlier_contact: { visibility: "unknown_voice", identified: true }, visibility: "unknown_voice" },
  { earlier_contact: { visibility: "unknown_voice" }, visibility: "unknown_voice", identified: true },
  { earlier_contact: { visibility: "face_to_face", identified: true }, visibility: "face_to_face", identified: false },
  { earlier_contact: { visibility: "face_to_face", identified: true } },
  { earlier_contact: { visibility: "behind_wall" }, visibility: "behind_wall" },
] as const)("does not discard real conflicts or promote an earlier contact to the current one (%j)", ruling => {
  expect(() => run(unseen, ruling)).toThrow(/Conflicting identity and visibility|Ambiguous contact order/u);
});
