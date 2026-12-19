import { describe, expect, it } from "vitest";

import type { CalendarMilestone, NarrativeProposal, StoryMoment, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { STORY_VERSION } from "@xueluo/contracts";
import { createGameRuntime } from "@xueluo/engine";
import { advanceStoryClock, calendarFor, calendarHas, compareStoryMoments, getStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { openingState, reduceEvent, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

function event(milestone: CalendarMilestone, occurred_at?: StoryMoment): WorldEvent {
  return { type: "calendar_milestone", milestone, ...(occurred_at ? { occurred_at } : {}) };
}

function at(state: WorldState, month: number, day: number, hour: number): WorldState {
  const time = storyMoment(month, day, hour);
  const duration = compareStoryMoments(time, getStoryMoment(state));
  return duration === 0 ? state : advanceStoryClock(state, duration);
}

function record(state: WorldState, month: number, day: number, hour: number, ...milestones: CalendarMilestone[]): WorldState {
  return reduceEvents(at(state, month, day, hour), milestones.map((milestone) => event(milestone)));
}

function initialState(): WorldState {
  return { ...openingState(), intro_pending: false };
}

function beforeMove(): WorldState {
  const oldClothes = record(initialState(), 2, 11, 9, "pianpian_old_clothes_obtained");
  const paid = record(oldClothes, 2, 13, 18, "pianpian_cost_taken");
  const feast = record(paid, 2, 15, 18, "flower_festival_feast", "pianpian_danced");
  const summoned = record(feast, 2, 15, 20,
    "pianpian_summons_sent", "pianpian_summons_attended", "pianpian_original_action_completed");
  const reported = record(summoned, 2, 16, 9, "pianpian_illness_reported");
  return record(reported, 2, 16, 12, "pianpian_initial_exam");
}

function onlyOnset(): WorldState {
  return reduceEvent(at(initialState(), 3, 6, 8), {
    type: "calendar_milestone", milestone: "doduo_onset", basis: "independent_onset",
  });
}

function verifiedAndOrdered(state: WorldState, verification: WorldEvent): WorldState {
  const sent = record(reduceEvent(at(state, 3, 7, 18), verification), 3, 7, 18, "report_sent", "supplement_sent");
  const received = record(sent, 3, 10, 9, "report_received", "supplement_received");
  const order = record(received, 3, 10, 10, "return_order_sent", "inquiry_order_sent");
  return record(order, 3, 13, 14, "return_order_received", "inquiry_order_received");
}

function originalAtQuestioning(): WorldState {
  const moved = record(beforeMove(), 2, 18, 10, "pianpian_courtyard_moved");
  const started = record(moved, 3, 6, 8, "doduo_onset");
  const ordered = verifiedAndOrdered(started, { type: "inquiry_verified", basis: { kind: "original" } });
  const handover = record(ordered, 3, 13, 18, "courtyard_notified", "courtyard_handover");
  return record(handover, 3, 14, 9, "courtyard_rules_enforced", "chunxing_questioned");
}

const courtyardClosure = [
  event("chunxing_statement", storyMoment(3, 16, 9)), event("statement_received", storyMoment(3, 16, 10)),
  event("pianpian_questioned", storyMoment(3, 16, 11)), event("courtyard_guard_tightened", storyMoment(3, 16, 12)),
  event("courtyard_crack_blocked", storyMoment(3, 16, 13)),
];

function beforeCourtyardClosure(): WorldState {
  const onSite = at(originalAtQuestioning(), 3, 16, 14);
  return { ...onSite, location: "courtyard_outer_wall", scene: { ...onSite.scene, location_label: "偏院门外" } };
}

describe("R25 legacy investigation records and new host rulings", () => {
  it("replays the old illness report without inventing a supplemental report, witness, or detention", () => {
    const started = onlyOnset();
    const sent = record(started, 3, 7, 18, "report_sent");
    expect(() => reduceEvent(sent, { type: "inquiry_verified", basis: { kind: "original" } })).toThrow();
    expect(() => reduceEvent(sent, event("supplement_sent"))).toThrow();
    const told = record(sent, 3, 10, 10, "report_received", "return_order_sent");
    const ordered = record(told, 3, 13, 14, "return_order_received");
    const late = at(ordered, 3, 16, 14);
    expect(calendarHas(late, "report_received")).toBe(true);
    expect(calendarFor(late).inquiry).toBeUndefined();
    for (const milestone of ["inquiry_order_received", "chunxing_questioned", "chunxing_statement"] as const) {
      expect(calendarHas(late, milestone)).toBe(false);
      expect(() => reduceEvent(late, event(milestone))).toThrow();
    }
  });

  it("keeps historical testimony timestamps from an older extractor without manufacturing an additional wall transition", async () => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const shared = { http: offlineHttp, secrets: memorySecrets(), storySource };
      const seed = beforeCourtyardClosure();
      const proposal: NarrativeProposal = {
        blocks: [{ kind: "narration", text: "你看见门口的当值人比昨日多，还在逐个查问来者。" }],
        events: courtyardClosure,
        sources: [], response_point: { type: "free_action" },
      };
      const runtime = await createFixtureRuntime({ ...shared, sqlite, narrator: { propose: async () => proposal } }, seed);
      const onSite = await runtime.createCampaign({});
      const request = await submit(runtime, onSite, { command_type: "player_action", payload: { text: "我看看偏院门口现在的情形。" } });
      const settled = await waitTurn(runtime, onSite.campaign_id, request.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(settled).toMatchObject({ phase: "committed", error: null });
      const rows = await sqlite.query<{payload: string}>("SELECT payload FROM xl_branches WHERE campaign_id=?", [onSite.campaign_id]);
      const saved = calendarFor((JSON.parse(rows[0]!.payload) as {state: WorldState}).state);
      expect(saved.inquiry).toMatchObject({
        basis: { kind: "original" }, original_records: {
          summons_attended: storyMoment(2, 15, 20), illness_reported: storyMoment(2, 16, 9),
          courtyard_moved: storyMoment(2, 18, 10),
        },
      });
      expect(saved.milestones).toMatchObject({
        chunxing_statement: storyMoment(3, 16, 9), statement_received: storyMoment(3, 16, 10),
        pianpian_questioned: storyMoment(3, 16, 11), courtyard_guard_tightened: storyMoment(3, 16, 12),
        courtyard_crack_blocked: storyMoment(3, 16, 13),
      });
      expect(saved.wall).toEqual(calendarFor(seed).wall);
      expect(calendarFor(reduceEvents(seed, courtyardClosure)).wall.site).toBe("blocked_courtyard");
      const viewed = await runtime.getPlayerState(onSite.campaign_id);
      expect(viewed.latest_blocks.at(-1)?.text).toBe(proposal.blocks[0]!.text);
      expect(JSON.stringify(viewed)).not.toMatch(/春杏|供词|original_records|chunxing_statement|courtyard_crack_blocked/u);
      expect(JSON.stringify(await runtime.getHistory(viewed.campaign_id, viewed.branch_id))).not.toMatch(/chunxing_statement|原始证词/u);
      await sqlite.close();
      const reopened = await createGameRuntime({ ...shared, sqlite: database.open() });
      expect(await reopened.getPlayerState(viewed.campaign_id)).toEqual(viewed);
    } finally { await database.dispose(); }
  });

  it.each([
    { label: "recognizes an old acquaintance", text: "墙内一句旧日称呼，熟悉得不像初见。", known: true, mode: "behind_wall", allowed: true },
    { label: "learns the identity now", text: "林翩翩隔着墙报了自己的姓名。", known: false, mode: "behind_wall", identified: true, allowed: true },
    { label: "has no prior or current identification", text: "墙那边传来轻声低语。", known: false, mode: "behind_wall", allowed: false },
    { label: "hears an unidentified voice", text: "墙后传来轻轻的一声。", known: false, mode: "unknown_voice", allowed: true },
    { label: "would see an unknown name", text: "林翩翩轻声唤你。", known: false, mode: "unknown_voice", allowed: false },
    { label: "would see an unseen face", text: "她垂眼看你。", known: true, mode: "behind_wall", allowed: false },
  ] as const)("respects the host's visibility ruling at a blocked wall when the player $label", async (trial) => {
    const { text, known, mode, allowed } = trial;
    const database = await createSqliteSandbox();
    try {
      const seed = reduceEvents(beforeCourtyardClosure(), courtyardClosure);
      const runtime = await createFixtureRuntime({
        sqlite: database.open(), storySource, http: offlineHttp, secrets: memorySecrets(),
        narrator: { propose: async () => ({
          blocks: [{ kind: "narration", text }], events: [],
          ruling: { visibility: mode, ...("identified" in trial ? { identified: trial.identified } : {}) },
          sources: [], response_point: { type: "free_action" },
        }) },
      }, {
        ...seed, calendar: { ...calendarFor(seed), recognized_pianpian: known },
      });
      const initial = await runtime.createCampaign({});
      const request = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我轻声呼唤，仔细听墙内的回应。" } });
      const settled = await waitTurn(runtime, initial.campaign_id, request.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      const current = await runtime.getPlayerState(initial.campaign_id);
      if (allowed) {
        expect(settled).toMatchObject({ phase: "committed", error: null });
        expect(current.stage).toMatchObject({ visibility_mode: mode, character_asset_id: null });
      } else {
        expect(settled).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
        expect(current.state_version).toBe(initial.state_version);
        expect(JSON.stringify(current)).not.toContain(text);
      }
    } finally {
      await database.dispose();
    }
  });

  it.each([
    { line: "墙重新修过。她将香囊隔着新开的窗递给你。", holder: "pianpian", visible: false, delivered: true },
    { line: "她在门边当面把香囊交到你手里。", holder: "pianpian", visible: true, delivered: true },
    { line: "老林头来到墙外，把香囊交到你手里。", holder: "laolintou", visible: false, delivered: true },
    { line: "春杏没有找到你，香囊暂存老林头处。", holder: "laolintou", visible: false, delivered: false },
    { line: "老林头说改日再把香囊交给你。", holder: "laolintou", visible: false, delivered: false },
    { line: "墙那边轻声说，她把香囊交到你手里的梦又做了一遍。", holder: "pianpian", visible: false, delivered: false },
  ] as const)("takes the latest host inventory ruling over the old courtyard layout ($line)", async ({ line, holder, visible, delivered }) => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      let seed = reduceEvents(beforeCourtyardClosure(), courtyardClosure);
      if (holder === "laolintou") seed = reduceEvent(seed, {
        type: "sachet_transfer", from: "pianpian", to: holder, intent: "deliver_to_player",
      });
      const note = delivered ? "香囊新持有人已变为知宥" : "旧物仍在原持有人处";
      const runtime = await createFixtureRuntime({
        sqlite, storySource, http: offlineHttp, secrets: memorySecrets(),
        narrator: { propose: async () => ({
          blocks: [{ kind: "narration", text: line }], sources: [], events: [],
          ruling: {
            notes: [note], ...(delivered ? { items_received: ["香囊"] } : {}),
            ...(visible ? { location: "courtyard", visibility: "face_to_face", identified: true } : {}),
          },
          response_point: { type: "free_action" },
        }) },
      }, {
        ...seed, visibility: "behind_wall", identity_known: true, calendar: { ...calendarFor(seed), recognized_pianpian: true },
      });
      const initial = await runtime.createCampaign({});
      const request = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我伸手接香囊。" } });
      const settled = await waitTurn(runtime, initial.campaign_id, request.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(settled).toMatchObject({ phase: "committed", error: null });
      const rows = await sqlite.query<{ payload: string }>("SELECT payload FROM xl_branches WHERE campaign_id=?", [initial.campaign_id]);
      const saved: WorldState = JSON.parse(rows[0]!.payload).state;
      expect(saved.host?.notes).toEqual([note]);
      expect(saved.inventory).toEqual(delivered ? ["香囊"] : []);
      expect(saved.visibility).toBe(visible ? "face_to_face" : "behind_wall");
      // Legacy wall conditions do not override a new handoff.
      expect(calendarFor(saved).wall.site).toBe("blocked_courtyard");
      expect(calendarFor(saved).sachet).toEqual(delivered
        ? { held_by: "player", intent: "deliver_to_player", last_handoff: getStoryMoment(saved) }
        : calendarFor(seed).sachet);
      const restored = await runtime.importSaveArchive(await runtime.exportSaveArchive(initial.campaign_id));
      expect(restored.ok).toBe(true);
      const seen = await runtime.getPlayerState(initial.campaign_id);
      expect(JSON.stringify(seen)).not.toContain(note);
      expect(seen.latest_blocks.at(-1)?.text).toBe(line);
    } finally {
      await database.dispose();
    }
  });

  it("replays a corroborated old case without importing missing summons or the original statement", () => {
    const first = "春杏亲见偏院换掉了送药的人。";
    const second = "管事核对了偏院实际交接的新簿。";
    const freshStatement = "春杏当面说明她只经手偏院换药，没有传递私召。";
    const body = (a: string, b: string) => ({
      type: "inquiry_verified", basis: { kind: "corroborated", accounts: [
        { witness: "chunxing", fact: a }, { witness: "steward", fact: b },
      ] },
    } satisfies WorldEvent);
    const baseline = onlyOnset();
    expect(() => reduceEvent(baseline, body(first, second))).toThrow("independent established accounts");
    const substantiated = reduceEvents(baseline, [
      { type: "player_observed", fact: first }, { type: "player_observed", fact: second },
    ]);
    const ordered = verifiedAndOrdered(substantiated, body(first, second));
    expect(calendarHas(ordered, "pianpian_summons_attended")).toBe(false);
    expect(calendarHas(ordered, "pianpian_courtyard_moved")).toBe(false);
    const questioned = record(ordered, 3, 14, 9, "chunxing_questioned");
    const statementDay = at(questioned, 3, 16, 12);
    expect(() => reduceEvent(statementDay, event("chunxing_statement"))).toThrow("actual new statement");
    const heard = reduceEvent(statementDay, { type: "player_observed", fact: freshStatement });
    const recorded = reduceEvent(heard, { type: "calendar_milestone", milestone: "chunxing_statement", statement: freshStatement });
    const responded = record(recorded, 3, 16, 12, "statement_received", "pianpian_questioned");
    expect(calendarFor(responded).inquiry?.statement).toBe(freshStatement);
    expect(() => reduceEvent(responded, event("courtyard_guard_tightened"))).toThrow();
  });

  it("replays an actual departure and an adopted alternative death cause ahead of the default calendar", () => {
    const left = reduceEvent(beforeMove(), { type: "pianpian_left_estate", evidence: "她已经离府。" });
    const allegedMove = at(left, 2, 18, 10);
    expect(calendarHas(allegedMove, "pianpian_courtyard_moved")).toBe(false);
    expect(() => reduceEvent(allegedMove, event("pianpian_courtyard_moved"))).toThrow();

    const atCase = at(originalAtQuestioning(), 3, 16, 14);
    const supply = reduceEvents(atCase, [event("chunxing_statement"), event("statement_received")]);
    const gone = reduceEvent(supply, { type: "pianpian_left_estate", evidence: "她已经离府。" });
    expect(calendarHas(gone, "statement_received")).toBe(true);
    expect(calendarHas(gone, "pianpian_questioned")).toBe(false);
    expect(() => reduceEvent(gone, event("pianpian_questioned"))).toThrow();
    const unrelatedDeath = reduceEvent(gone, { type: "duoduo_outcome_known", outcome: "other_death", evidence: "另有实情证实。" });
    const pastOriginalDeath = at(unrelatedDeath, 3, 18, 18);
    expect(pastOriginalDeath.ending?.duoduo).toBe("other_death");
    expect(calendarHas(pastOriginalDeath, "doduo_illness_death")).toBe(false);
    expect(() => reduceEvent(pastOriginalDeath, event("doduo_illness_death"))).toThrow();
  });
});

it("commits only one keepsake and preserves the first handoff time and historical replay", () => {
  const base = { ...at(openingState(), 2, 18, 9), intro_pending: false, gate_queue: false };
  const receive = (state: WorldState, items_received: string[]) => {
    const { events } = approveNarrative({
      story_version: STORY_VERSION, state, campaign_id: "sachet", branch_id: "main", turn_id: "t", history: [],
      generation_attempt_id: "a", state_version: 0, session_revision: 0,
      command: { command_type: "player_action", payload: { text: "我接过香囊。" }, operation_id: "p",
        campaign_id: "sachet", branch_id: "main", expected_state_version: 0, expected_session_revision: 0 },
    }, { blocks: [{ kind: "narration", text: "你收好旧物。" }], ruling: { minutes: 12, items_received },
      events: [], sources: [], response_point: { type: "free_action" } });
    return reduceEvents(state, events);
  };
  expect(() => receive(base, ["香囊（暂存老林头处）"])).toThrow("Pending sachet");
  const given = receive(base, ["香囊", "翩翩的香囊（老林头交还）", "香囊里的花瓣"]);
  expect(given.inventory).toEqual(["香囊", "香囊里的花瓣"]);
  expect(given.calendar!.sachet.last_handoff).toEqual(getStoryMoment(given));
  const later = receive(given, ["香囊一只"]);
  expect(later.inventory).toEqual(given.inventory);
  expect(later.calendar!.sachet).toEqual(given.calendar!.sachet);
  const legacy = reduceEvent(base, { type: "host_recorded", change: { items_received: ["香囊"] } });
  expect(legacy.inventory).toEqual(["香囊"]);
  expect(legacy.calendar!.sachet).toEqual(base.calendar!.sachet);
});
