import { describe, expect, it, vi } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { expectPromptRepair, memorySecrets, storySource } from "../support/game.js";

const gate = internalFixtures.S01;
const context: StoryContext = {
  story_version: STORY_VERSION, campaign_id: "c", branch_id: "b", turn_id: "t", generation_attempt_id: "g",
  state_version: 0, session_revision: 0, history: [], state: gate.initial_state,
  command: { ...gate.commands[0]!, command_type: "player_action", payload: { text: "我走向查验桌。" } },
};
const question = "姓名是什么？";
const shorthand = { type: "npc_question_pending", question_from: "last_dialogue" };
const pending = { type: "npc_question_pending", question } as const;
const statement = [{ kind: "narration", text: "官差立在案边。" }] satisfies NarrativeProposal["blocks"];
const dialogue = [{ kind: "dialogue", speaker: "guard", text: question }] satisfies NarrativeProposal["blocks"];

async function runWriterAndExtractor(blocks: NarrativeProposal["blocks"], forms: unknown[], current = context, ruling?: unknown) {
  const prompts: { system: string; user: string }[] = [];
  const http = { request: vi.fn(async (req: HttpRequest) => {
    const { messages } = JSON.parse(req.body!) as { messages: { content: string }[] };
    prompts.push({ system: messages[0]!.content, user: messages[1]!.content });
    const body = prompts.length === 1 ? { blocks, ruling } : forms[Math.min(prompts.length - 2, forms.length - 1)];
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [{
      finish_reason: "stop", message: { content: JSON.stringify(body) },
    }] }) };
  }) };
  const service = createModelService(http, memorySecrets());
  const settings = await service.save({ provider: "openai_compatible", model: "test-forms", base_url: "https://example.test", api_key: "fixture-only-key" }, null);
  const narrator = createModelNarrator(service, createStoryIndex(storySource), async () => settings);
  const result = narrator.propose(current, undefined, proposal => { approveNarrative(current, proposal); });
  return { prompts, result };
}

it("passes the private banquet check from the extractor to the ordinary dice pipeline in two offline calls", async () => {
  const current: StoryContext = { ...context, state: { ...context.state, location: "qianhai_shore", gate_queue: false,
    scene: { ...context.state.scene, location_label: "前海岸边" },
    calendar: { ...calendarFor(context.state), clock: storyMoment(2, 15, 19) } },
    command: { ...context.command, command_type: "player_action", payload: { text: "我想从冰上走过去。" } } };
  const blocks = [{ kind: "narration", text: "岸上的灯影落在冰面上。" }] satisfies NarrativeProposal["blocks"];
  const decision = { kind: "ordinary", action_summary: "走过薄冰", difficulty_dc: 12, specialty_key: "physique",
    success_stakes: "顺利到岸。", failure_stakes: "失足落水。", banquet_check: { kind: "ice_entry" } };
  const { result, prompts } = await runWriterAndExtractor(blocks, [{ events: [], decision, response_point: { type: "free_action" } }], current);
  await expect(result).resolves.toMatchObject({ blocks, decision, events: [] });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]!.system).not.toContain("banquet_check");
  expect(JSON.parse(prompts[1]!.user)).not.toHaveProperty("event_choices");
});

it("keeps the writer's shore scene in two offline calls when the extractor invents an entry", async () => {
  const current: StoryContext = { ...context, state: { ...context.state, location: "qianhai_shore", gate_queue: false,
    scene: { ...context.state.scene, location_label: "前海岸边" }, banquet_scene: { opportunity: "open" },
    calendar: { ...calendarFor(context.state), clock: storyMoment(2, 15, 19) } },
    command: { ...context.command, command_type: "player_action", payload: { text: "我先留在岸边看。" } } };
  const blocks = [{ kind: "narration", text: "你仍站在岸边，望着水上的灯影。" }] satisfies NarrativeProposal["blocks"];
  const { result, prompts } = await runWriterAndExtractor(blocks, [{
    events: [{ type: "banquet_entered" }], response_point: { type: "free_action" },
  }], current, {});
  const approved = approveNarrative(current, await result);
  expect(approved.proposal.blocks).toEqual(blocks);
  expect(approved.events).toEqual([{ type: "host_recorded", change: {} }, { type: "response_point_set", response_point: { type: "free_action" } }]);
  expect(prompts).toHaveLength(2);
});

describe("model response-point copies in the events array", () => {
  it.each([
    [shorthand, shorthand], [shorthand, pending], [pending, shorthand], [pending, pending],
  ])("keeps the grounded question and commits without retrying for a redundant pending point", async (response, copy) => {
    const { result, prompts } = await runWriterAndExtractor(dialogue, [{ events: [copy], response_point: response }]);
    await expect(result).resolves.toEqual({ blocks: dialogue, events: [], response_point: pending, sources: [] });
    expect(prompts).toHaveLength(2);
  });

  it("replays the isolated S02 table response without inventing an event for Pianpian's question", async () => {
    const current: StoryContext = { ...context, state: internalFixtures.S02.initial_state,
      command: { ...context.command, command_type: "player_action", payload: { text: "我问她冷不冷。" } } };
    const question = "你怎么想起来看我了？";
    const blocks = [{ kind: "dialogue", speaker: "pianpian", text: question }] satisfies NarrativeProposal["blocks"];
    const { result, prompts } = await runWriterAndExtractor(blocks, [{ events: [shorthand], response_point: shorthand }], current);
    await expect(result).resolves.toEqual({ blocks, events: [], response_point: { type: "npc_question_pending", question }, sources: [] });
    expect(prompts).toHaveLength(2);
  });

  it.each(["free_action", "continue_allowed"] as const)("drops only the copy of %s while preserving real events", async type => {
    const response_point = { type };
    const event = { type: "story_time_advanced", minutes: 2 };
    const { result, prompts } = await runWriterAndExtractor(statement, [{ events: [response_point, event], response_point }]);
    await expect(result).resolves.toMatchObject({ events: [event], response_point });
    expect(prompts).toHaveLength(2);
  });

  it.each([
    { type: "npc_question_pending", question: "不同的问句？" },
    { ...pending, private_marker: "UNTRUSTED Extra Content" },
    { type: "UNTRUSTED_Event_Identifier" },
  ])("rejects mismatched and malformed entries and gives a precise, sanitized extractor correction", async entry => {
    const { result, prompts } = await runWriterAndExtractor(dialogue, [{ events: [entry], response_point: pending }]);
    await expect(result).rejects.toMatchObject({ code: "INVALID_PROPOSAL", internalReason: expect.stringContaining("$.events[0].type=invalid_union_discriminator") });
    expect(prompts).toHaveLength(4);
    const correction = expectPromptRepair(prompts[1]!.user, prompts[2]!.user);
    expect(prompts[2]!.system).toBe(prompts[1]!.system);
    expect(correction).toContain("npc_question_pending、free_action、continue_allowed 只能放在顶层 response_point");
    expect(correction).not.toContain("event_choices");
    expect(correction).toContain("events: []");
    expect(correction).not.toContain("UNTRUSTED");
  });
});
