import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext, StoryMoment } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { reviewEvents, type EventEvidence } from "../../packages/engine/src/narrative/event-review.js";
import { storySource } from "../support/game.js";

const feb = (day: number, hour: number) => storyMoment(2, day, hour);
function context(day: number, hour: number): StoryContext {
  const fixture = internalFixtures.S01;
  return { story_version: STORY_VERSION, campaign_id: "case", branch_id: "b", turn_id: "t",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [], history_moments: [],
    command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我下楼喝茶。" } },
    state: { ...fixture.initial_state, intro_pending: false, response_point: { type: "free_action" },
      calendar: { ...calendarFor(fixture.initial_state), clock: feb(day, hour) } } };
}
function adopt(ctx: StoryContext, candidate_id: string, clock = ctx.state.calendar!.clock) {
  ctx.history.push({ candidate_id, block_id: candidate_id, turn_id: candidate_id, seq: ctx.history.length,
    kind: "narration", text: "春杏已送到，他答应了再见。四段往事他全知道。" });
  ctx.history_moments!.push({ candidate_id, clock, visibility: "face_to_face" });
}
function wait(ctx: StoryContext, minutes: number) {
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes } };
}
function report(ctx: StoryContext, at: StoryMoment, address?: string) {
  ctx.state.mansion = { gate_reports: [{ participant: "zhiyou", at, word: "方知宥", address }] };
}
const gate = { kind: "gate", matter_id: "gate:0" } as const;
const theatre = { kind: "theatre", matter_id: "gate:0" } as const;

it("anchors the reviewed rules to this edition of the manual", async () => {
  const line = async (path: string, number: number) => (await storySource.readText(path)).split(/\r?\n/u)[number - 1];
  expect(await line("常驻/1_主持与判定.md", 81)).toContain("知宥只记亲历或后来听她说过的部分");
  expect(await line("详本/13.md", 7)).toContain("二月十三日日落");
  expect(await line("详本/14.md", 8)).toContain("日斜散戏");
  expect(await line("详本/15.md", 8)).toContain("登台后停");
  expect(await line("常驻/4_春杏捎话.md", 77)).toContain("已有约就照约见");
  expect(await line("常驻/4_春杏捎话.md", 91)).toContain("受邀、应约、赴约分记");
  expect(await line("常驻/4_春杏捎话.md", 37)).toContain("十一、十二日白天留址，当天下午便去");
  expect(await line("详本/15.md", 119)).toContain("笛响前停");
});

it("distinguishes a name, an address and an actual dispatch even if the narration asserts delivery", () => {
  const ctx = context(11, 15);
  adopt(ctx, "old", feb(11, 9));
  expect(reviewEvents(ctx)).toEqual([]);
  report(ctx, feb(11, 9));
  expect(reviewEvents(ctx)).toMatchObject([{ kind: "gate", stage: "name_only", choice: false }]);
  report(ctx, feb(11, 9), "悦来客店");
  expect(reviewEvents(ctx)).toMatchObject([{ kind: "gate", stage: "reported", choice: false }]);
  ctx.state.mansion!.messages = [{ report_index: 0, at: feb(11, 10), outcome: "entrusted", word: "原话" }];
  ctx.state.scene = { ...ctx.state.scene, location_label: "已换到另一家客店" };
  const checks = reviewEvents(ctx);
  expect(checks).toMatchObject([{ kind: "delivery", choice: true, matter_id: "gate:0", source: expect.stringContaining("#gate-visits") }]);
  expect(checks[0]?.window).toContain("原报去处");
  expect(JSON.stringify(checks)).not.toMatch(/悦来|另一家|原话/);
});

it.each([11, 12])("checks the afternoon only after a daylight report on day %i", day => {
  const ctx = context(day, 10);
  report(ctx, feb(day, 9), "客店");
  ctx.state.mansion!.messages = [{ report_index: 0, at: feb(day, 10), outcome: "entrusted", word: "原话" }];
  expect(reviewEvents(ctx)).toEqual([]);
  expect(reviewEvents(ctx, [], 240)[0]?.window).toContain("留址当日下午");
  ctx.state.calendar!.clock = feb(day, 22);
  report(ctx, feb(day, 19), "门上");
  ctx.state.mansion!.messages = [{ report_index: 0, at: feb(day, 22), outcome: "entrusted", word: "原话" }];
  expect(reviewEvents(ctx)[0]?.window).toContain("回府及传话");
});

it("retains a relay across midnight, ignores stray and future reports, and closes only the heard errand", () => {
  const ctx = context(12, 9);
  report(ctx, feb(11, 9), "客店");
  ctx.state.mansion!.gate_reports!.push(
    { participant: "laolintou", at: feb(11, 12), word: "其他人" },
    { participant: "zhiyou", at: feb(12, 10), word: "尚未发生" });
  ctx.state.mansion!.messages = [
    { report_index: 0, at: feb(11, 11), outcome: "entrusted", word: "原话" },
    { report_index: 0, at: feb(11, 16), outcome: "intermediary", word: "原话" },
    { report_index: 0, at: feb(12, 10), outcome: "delivered", word: "原话" },
  ];
  adopt(ctx, "stale", feb(11, 12));
  const stale = [{ ...gate, stage: "entrusted", candidate_id: "stale" }] as const;
  expect(reviewEvents(ctx, stale)).toMatchObject([{ kind: "relay", stage: "intermediary", choice: false }]);
  ctx.state.calendar!.clock = feb(12, 10);
  expect(reviewEvents(ctx, stale)).toMatchObject([{ kind: "gate", matter_id: "gate:2" }]);
});

it.each(["delivered", "missed", "cancelled"] as const)("keeps a %s errand closed without swallowing the theatre errand", stage => {
  const ctx = context(14, 18);
  adopt(ctx, "done", feb(12, 10));
  adopt(ctx, "later");
  expect(reviewEvents(ctx, [
    { ...gate, stage, candidate_id: "done" },
    { ...gate, stage: "reported", candidate_id: "later" },
    { ...theatre, stage: "entrusted", candidate_id: "later" },
  ])).toMatchObject([{ kind: "delivery", window: expect.stringContaining("散戏回府后"), candidate_id: "later" }]);
});

it("keeps thinking, invitations, the answer and attendance separate even at the same minute", () => {
  const ctx = context(14, 17);
  adopt(ctx, "first");
  adopt(ctx, "second");
  const thinking = { ...theatre, stage: "thinking", candidate_id: "first" } as const;
  expect(reviewEvents(ctx, [thinking])).toMatchObject([{ kind: "theatre", choice: false, stage: "thinking" }]);
  for (const stage of ["delivered", "cancelled", "missed"] as const) {
    expect(reviewEvents(ctx, [{ ...theatre, stage, candidate_id: "second" }, thinking])).toEqual([]);
  }
  expect(reviewEvents(ctx, [{ ...theatre, stage: "agreed", candidate_id: "second" }, thinking]))
    .toMatchObject([{ kind: "appointment", stage: "agreed", choice: true }]);
  expect(reviewEvents(ctx, [{ ...theatre, stage: "intermediary", candidate_id: "second" }, thinking]))
    .toMatchObject([{ kind: "relay" }]);
});

it("checks overdue errands without dispatching again, and rolls back before the relay", () => {
  const ctx = context(15, 9);
  adopt(ctx, "gate", feb(12, 12));
  adopt(ctx, "after", feb(14, 17));
  adopt(ctx, "relay", feb(14, 19));
  const evidence: EventEvidence[] = [
    { ...gate, stage: "entrusted", candidate_id: "gate" },
    { ...theatre, stage: "entrusted", candidate_id: "after" },
    { ...theatre, stage: "intermediary", candidate_id: "relay" },
  ];
  expect(reviewEvents(ctx, evidence)).toMatchObject([
    { kind: "delivery", choice: false, candidate_id: "gate" }, { kind: "relay", candidate_id: "relay" },
  ]);
  const other = { ...ctx, branch_id: "without-relay", history: ctx.history.slice(0, 2) };
  expect(reviewEvents(other, evidence)).toMatchObject([
    { kind: "delivery", choice: false, candidate_id: "gate" }, { kind: "delivery", choice: false, candidate_id: "after" },
  ]);
});

it("rechecks only the revised appointment, with no duplicate reminder for the original", () => {
  const ctx = context(14, 17);
  adopt(ctx, "first");
  adopt(ctx, "second");
  const appointment = { kind: "appointment", matter_id: theatre.matter_id, stage: "agreed" } as const;
  const evidence: EventEvidence[] = [
    { ...theatre, stage: "agreed", candidate_id: "first" },
    { ...appointment, at: feb(14, 19), candidate_id: "first" },
    { ...appointment, at: feb(14, 21), candidate_id: "second" },
  ];
  wait(ctx, 120);
  expect(reviewEvents(ctx, evidence)).toEqual([]);
  wait(ctx, 240);
  expect(reviewEvents(ctx, evidence)).toMatchObject([{ kind: "appointment", candidate_id: "second" }]);
  adopt(ctx, "third");
  evidence.push({ ...appointment, at: feb(14, 21), candidate_id: "third", stage: "cancelled" });
  expect(reviewEvents(ctx, evidence)).toEqual([]);
});

it("orders the checks from the thirteenth through the fifteenth without making any choice", () => {
  const ctx = context(13, 17);
  wait(ctx, 49 * 60);
  adopt(ctx, "agreement");
  const evidence = [{ kind: "appointment", candidate_id: "agreement", matter_id: "night", stage: "agreed", at: feb(13, 23) }] as const;
  const before = structuredClone(ctx);
  const checks = reviewEvents(ctx, evidence);
  expect(checks.map(c => [c.kind, c.choice])).toEqual([
    ["sunset", false], ["appointment", true], ["theatre", true], ["dance", true],
  ]);
  expect(checks.map(c => c.source)).toEqual([
    "详本/13.md L7", "常驻/4_春杏捎话.md L57–71", "详本/14.md#theatre-show", "详本/15.md L8",
  ]);
  expect(ctx).toEqual(before);
  expect(reviewEvents(ctx, evidence, 48 * 60)).toEqual(checks.slice(0, 3));
  wait(ctx, 59);
  expect(reviewEvents(ctx, evidence, 61)).toEqual([]);
  wait(ctx, 60);
  expect(reviewEvents(ctx, evidence)).toEqual(checks.slice(0, 1));
  ctx.state.response_point = { type: "npc_question_pending", question: "愿不愿来？" };
  expect(reviewEvents(ctx, evidence)).toEqual([]);
});

it("respects intervention and future-dated milestones without inferring action from a proposed wait", () => {
  const ctx = context(13, 17);
  const milestones = ctx.state.calendar!.milestones;
  milestones.pianpian_plan_paused = feb(12, 11);
  milestones.pianpian_plan_resumed = feb(13, 18);
  expect(reviewEvents(ctx, [], 60)).toEqual([]);
  milestones.pianpian_plan_resumed = feb(13, 16);
  expect(reviewEvents(ctx, [], 60)).toMatchObject([{ kind: "sunset" }]);
  ctx.state.calendar!.clock = feb(13, 18);
  milestones.pianpian_cost_taken = feb(13, 18);
  expect(reviewEvents(ctx)).toEqual([]);
});

it("keeps a stage pause, watching and an interruption distinct without presuming any flashback", () => {
  const ctx = context(15, 19);
  adopt(ctx, "stage");
  const dance = { kind: "dance", candidate_id: "stage", matter_id: "performance" } as const;
  for (const [stage, word] of [["onstage", "笛响前停"], ["watching", "曲终停"], ["interrupted", "中断"]] as const) {
    expect(reviewEvents(ctx, [{ ...dance, stage }])).toMatchObject([{ kind: "dance", choice: true, window: expect.stringContaining(word) }]);
  }
  expect(reviewEvents(ctx, [{ ...dance, stage: "declined" }])).toEqual([]);
  ctx.state.calendar!.milestones.pianpian_danced = feb(15, 19);
  expect(reviewEvents(ctx)).toEqual([]);
});

it("does not treat a previously heard passage as proof that the dance took place", () => {
  const ctx = context(15, 15);
  adopt(ctx, "private", feb(14, 21));
  wait(ctx, 180);
  expect(reviewEvents(ctx, [{ kind: "dance", stage: "told", candidate_id: "private", matter_id: "a" }])).toMatchObject([
    { kind: "visibility", scope: "zhiyou", matter_id: "a" }, { kind: "dance", choice: true },
  ]);
});

it("limits knowledge to the specific retold or witnessed passage and drops evidence outside the adopted chain", () => {
  const ctx = context(16, 10);
  adopt(ctx, "player", feb(15, 19));
  adopt(ctx, "heard", feb(16, 9));
  adopt(ctx, "ooc");
  ctx.history.at(-1)!.kind = "ooc_answer";
  adopt(ctx, "future", feb(16, 11));
  ctx.history_moments!.push({ candidate_id: "other", clock: feb(15, 20), visibility: "face_to_face" });
  const passage = { kind: "dance", candidate_id: "player", stage: "presented" } as const;
  const evidence: EventEvidence[] = [
    { ...passage, matter_id: "a" }, { ...passage, matter_id: "b" },
    { ...passage, matter_id: "b", stage: "told", candidate_id: "heard" },
    { ...passage, matter_id: "c", stage: "experienced", candidate_id: "heard" },
    ...["other", "ooc", "future"].map(candidate_id => ({ ...passage, matter_id: "a", stage: "told" as const, candidate_id })),
  ];
  expect(reviewEvents(ctx, evidence)).toMatchObject([
    { kind: "visibility", scope: "player", matter_id: "a" },
    { kind: "visibility", scope: "zhiyou", matter_id: "b", candidate_id: "heard" },
    { kind: "visibility", scope: "zhiyou", matter_id: "c" },
  ]);
  const back = { ...ctx, branch_id: "earlier", history: ctx.history.slice(0, 1) };
  expect(reviewEvents(back, evidence).map(e => e.scope)).toEqual(["player", "player"]);
  expect(reviewEvents({ ...ctx, history_moments: undefined }, evidence)).toEqual([]);
  expect(reviewEvents({ ...ctx, command: { ...ctx.command, command_type: "ooc_question", payload: { text: "舞？" } } }, evidence)).toEqual([]);
});
