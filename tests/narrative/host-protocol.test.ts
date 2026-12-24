import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { parseWriterDraft, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import type { TurnSourceTrace } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { memorySecrets, offlineHttp, storySource } from "../support/game.js";

const fixture = internalFixtures.S01;
const ctx: StoryContext = {
  campaign_id: "host", branch_id: "main", turn_id: "turn", generation_attempt_id: "attempt",
  story_version: STORY_VERSION, state_version: 0, session_revision: 0,
  state: { ...fixture.initial_state, intro_pending: false, player_specialty: "social",
    host: { notes: ["后台旧账"], maps: ["map_mansion_perimeter"] }, reflection: ["未公开的独白"] },
  command: { ...fixture.commands[0]!, command_type: "player_action", payload: { text: "我去一趟染坊。" } },
  history: [
    { block_id: "old", turn_id: "old", candidate_id: "draft", kind: "narration", text: "巷口有一座染坊。", seq: 0 },
    { block_id: "ask", turn_id: "ooc", candidate_id: "reply", kind: "ooc_question", text: "上轮的场外问题。", seq: 0 },
    { block_id: "answer", turn_id: "ooc", candidate_id: "reply", kind: "ooc_answer", text: "上轮的场外答复。", seq: 1 },
  ],
};
const blocks = [{ kind: "narration", text: "染坊的人给你留了一捆线。" }];
const ruling = { minutes: 17, gate_queue: false, location: "city_street", location_label: "西巷染坊",
  facts: ["有人留了线。"], notes: ["掌柜另有约定。"], items_received: ["丝线"],
  memories: [{ npc: "dyer", fact: "客人来过。" }] };
const index = createStoryIndex(storySource);
const publicFrame = { 玩家角色: "方知宥", 本轮输入: "我去一趟染坊。", 起始场景: expect.any(Object), 轮末地点: "西巷染坊" };

function run(draft: unknown, annotation?: unknown, context = ctx, controller = new AbortController()) {
  const calls: { role: string; user: string }[] = [];
  const traces: TurnSourceTrace[] = [];
  const models = createModelService(offlineHttp, memorySecrets());
  models.generate = async (_settings, _system, user, _signal, _format, role) => {
    calls.push({ role: role!, user });
    if (role === "writer") return JSON.stringify(typeof draft === "function" ? draft() : draft);
    if (annotation instanceof Error) throw annotation;
    if (typeof annotation === "function") return annotation();
    return typeof annotation === "string" ? annotation : JSON.stringify(annotation);
  };
  const narrator = createModelNarrator(models, index, async () => null, undefined, undefined,
    async (_, trace) => { traces.push(trace); });
  const proposal = narrator.propose(context, controller.signal, p => { approveNarrative(context, p); });
  return { calls, traces, proposal };
}

describe("host-owned rulings", () => {
  it("keeps the same prose and transcribes missing rulings without asking for a new story", async () => {
    const text = blocks[0]!.text;
    for (const draft of [blocks, blocks[0], { blocks: { text }, ruling: null },
      { blocks: [text], ruling: [] }, { blocks: [{ type: "narration", text }] }]) {
      const { calls, proposal } = run(draft, { ruling });
      await expect(proposal).resolves.toMatchObject({ blocks, ruling });
      expect(calls.map(c => c.role)).toEqual(["writer", "extractor"]);
      expect(JSON.parse(calls[1]!.user).blocks).toEqual(blocks);
    }
  });

  it("accepts complete unwrapped narration on an ordinary action only, never inventing a ruling", () => {
    const value = "你走到檐下。雨水顺着瓦沟往下流。";
    const parse = (s: string, mode: "story" | "ooc" | "wait" = "story") =>
      parseWriterDraft(s, mode, undefined, "我去檐下避雨。");
    expect(parse(value)).toEqual({ blocks: [{ kind: "narration", text: value }] });
    for (const s of ["你说：「就这么定了。」", "你该输出以下格式。", "你走到檐下，",
      value + '{"ruling":', "你看了眼门外。私记留到下一轮。"]) expect(() => parse(s)).toThrow(WriterOutputError);
    for (const mode of ["wait", "ooc"] as const) expect(() => parse(value, mode)).toThrow(WriterOutputError);
    expect(() => parseWriterDraft(value)).toThrow(WriterOutputError);
  });

  it("keeps a raw paragraph through extraction and approval instead of generating another story", async () => {
    const text = "你走到染坊门前。门口靠着一捆线。";
    const calls: string[] = [];
    const models = createModelService(offlineHttp, memorySecrets());
    models.generate = async (_settings, _system, user, _signal, _format, role) => {
      calls.push(role!);
      if (role === "writer") return text;
      expect(JSON.parse(user).blocks).toEqual([{ kind: "narration", text }]);
      expect(user).not.toMatch(/后台旧账|未公开的独白/u);
      return JSON.stringify({ ruling: { minutes: 2 } });
    };
    const narrator = createModelNarrator(models, index, async () => null);
    const proposal = await narrator.propose(ctx, new AbortController().signal, p => { approveNarrative(ctx, p); });
    expect(proposal).toMatchObject({ blocks: [{ kind: "narration", text }], ruling: { minutes: 2 } });
    expect(calls).toEqual(["writer", "extractor"]);
  });

  it("recovers explicit speaker and flat ruling fields without inventing dialogue or merging conflicting facts", () => {
    const parse = (input: unknown) => parseWriterDraft(JSON.stringify(input));
    const text = "客官要什么？";
    expect(parse({ blocks: { text, speaker: "guard" }, minutes: 3,
      response_point: { type: "npc_question_pending", question_from_block: "1" } }))
      .toMatchObject({ blocks: [{ kind: "dialogue", speaker: "guard", text }],
        ruling: { minutes: 3, response_point: { type: "npc_question_pending", question: text } } });
    for (const input of [{ blocks: [{ text }] }, { blocks: [{ text, speaker: "玩家" }] },
      { blocks: [{ text, speaker: "不明来客" }] }, { blocks, raw_roll: 18 }, { blocks, minutes: 9, ruling: { minutes: 4 } },
      { blocks: [{ type: "dialogue", ...blocks[0] }] }, { blocks: [{ ...blocks[0], private: true }] }])
      expect(() => parse(input)).toThrow(WriterOutputError);
  });

  it.each([true, false])("changes a repeated format correction inside the three writer calls (final valid=%s)", async valid => {
    const models = createModelService(offlineHttp, memorySecrets());
    const requests: { system: string; user: string }[] = [];
    const bad = { blocks, ruling: { ...ruling, "DO-NOT-LOG": "private-value" } };
    const last = { blocks: valid ? blocks : [...blocks, { ...blocks[0], extra: true }],
      ruling: { ...ruling, suggested_actions: [] } };
    const replies = [bad, bad, last];
    models.generate = async (_settings, system, user, _signal, _format, role) => {
      expect(role).toBe("writer");
      requests.push({ system: JSON.stringify(system), user });
      return JSON.stringify(replies.shift());
    };
    const narrator = createModelNarrator(models, index, async () => null);
    const result = narrator.propose(ctx, undefined, p => { approveNarrative(ctx, p); });
    if (valid) await expect(result).resolves.toMatchObject({ blocks, ruling });
    else await expect(result).rejects.toMatchObject({ code: "INVALID_PROPOSAL" });
    expect(requests).toHaveLength(3);
    expect(new Set(requests.map(r => r.system)).size).toBe(1);
    const prompts = requests.map(r => JSON.parse(r.user).上一份回复未通过校验 as string[] | undefined);
    expect(prompts[0]).toBeUndefined();
    expect(prompts[1]?.join("")).toContain("story_flags 数组");
    expect(prompts[2]).not.toEqual(prompts[1]);
    expect(prompts[2]?.join("")).toContain('{"kind":"dialogue","text":');
    expect(JSON.stringify(prompts)).not.toMatch(/DO-NOT-LOG|private-value/u);
  });

  it("counts local syntax fixes without a new request or a copy of the private note in the reason", async () => {
    const models = createModelService(offlineHttp, memorySecrets());
    const traces: TurnSourceTrace[] = [];
    const roles: string[] = [];
    const raw = '{"blocks":[{"kind":"narration","text":"窗下一张纸。",}],"ruling":{"notes":["留意"纸签"。"],"suggested_actions":[]}}';
    models.generate = async (_settings, _system, _user, _signal, _format, role) => {
      roles.push(role!);
      return raw;
    };
    const narrator = createModelNarrator(models, index, async () => null, undefined, undefined,
      async (_, trace) => { traces.push(trace); });
    const result = await narrator.propose(ctx, undefined, p => { approveNarrative(ctx, p); });
    expect(roles).toEqual(["writer"]);
    expect(result.ruling?.notes).toEqual(['留意"纸签"。']);
    expect(traces.at(-1)?.repair_attempts).toEqual(["trailing_comma", "unescaped_quote"].map(kind => ({
      stage: "writing", attempt: 1, reason: "本地修正 JSON 格式 " + kind,
    })));
  });

  it("keeps the short confirmation on the writer endpoint, then validates before any annotation", async () => {
    const models = createModelService(offlineHttp, memorySecrets());
    const roles: string[] = [];
    const errors: string[] = [];
    const requests: string[] = [];
    const traces: TurnSourceTrace[] = [];
    const raw = JSON.stringify({ blocks, ruling: { ...ruling, location: ruling.location_label } });
    const replies = [raw, '{"omit_location":true}', '{"suggested_actions":[]}'];
    models.generate = async (_settings, _system, user, _signal, _format, role) => {
      requests.push(user);
      roles.push(role!);
      return replies.shift()!;
    };
    const narrator = createModelNarrator(models, index, async () => null, undefined,
      async (_, reason) => { errors.push(reason); }, async (_, trace) => { traces.push(trace); });
    const result = await narrator.propose(ctx, undefined, p => {
      roles.push("validate");
      approveNarrative(ctx, p);
    });
    expect(roles).toEqual(["writer", "writer", "validate", "extractor", "validate"]);
    expect(JSON.parse(requests[1]!)).toEqual({ location: ruling.location_label, location_label: ruling.location_label });
    expect(JSON.parse(requests[2]!)).toEqual({ blocks, ...publicFrame });
    expect(errors).toEqual(["writer schema: $.ruling.location=invalid_enum_value"]);
    expect(traces.at(-1)?.writer_raw_output).toBe(raw);
    expect(result.blocks).toEqual(blocks);
    const { location: _anchor, ...expected } = ruling;
    expect(result.ruling).toEqual(expected);
  });

  it("does not send a repair request when the turn has lost its execution token", async () => {
    const models = createModelService(offlineHttp, memorySecrets());
    let calls = 0;
    models.generate = async () => {
      calls++;
      return JSON.stringify({ blocks, ruling: { ...ruling, location: ruling.location_label } });
    };
    const narrator = createModelNarrator(models, index, async () => null, undefined, async () => false);
    await expect(narrator.propose(ctx)).rejects.toMatchObject({ code: "INVALID_PROPOSAL" });
    expect(calls).toBe(1);
  });

  it("normalizes a single note or fact before validating and keeps non-textual records strict", async () => {
    const singleton = { notes: "暂时未定。", facts: "染坊尚未开门。" };
    for (const response of [run({ blocks, ruling: singleton }, {}), run({ blocks }, { ruling: singleton })]) {
      await expect(response.proposal).resolves.toMatchObject({ ruling: { notes: [singleton.notes], facts: [singleton.facts] } });
      expect(response.calls.map(c => c.role)).toEqual(["writer", "extractor"]);
    }
    for (const invalid of [{ notes: { a: "甲" } }, { items_given: "木牌" }, { facts: "" }, { notes: ["甲"], extra: 1 }]) {
      expect(() => parseWriterDraft(JSON.stringify({ blocks, ruling: invalid }))).toThrow(WriterOutputError);
    }
  });

  it("ignores empty bookkeeping arrays beside a check but never settles before a roll", () => {
    const decision = { kind: "ordinary", action_summary: "攀树", difficulty_dc: 11, specialty_key: "physique",
      success_stakes: "攀上树枝", failure_stakes: "没能爬上去" };
    const draft = (items_received: string[]) => parseWriterDraft(JSON.stringify({ blocks, ruling: {
      items_given: [], items_received, facts: [], notes: [], memories: [], decision,
    } }));
    expect(draft([]).ruling).toEqual({ decision });
    expect(draft(["木牌"]).ruling).toEqual({ decision, items_received: ["木牌"] });
    expect(() => approveNarrative(ctx, { blocks, decision, ruling: { items_received: ["木牌"] },
      events: [], response_point: { type: "free_action" }, sources: [] })).toThrow("Unexpected decision");
  });

  it("allows a gate check to repeat its unchanged position, never a change or note", () => {
    const decision = { kind: "gate_eavesdropping", action_summary: "听清前头的对话", difficulty_dc: 10,
      specialty_key: "cunning", success_stakes: "听清原话", failure_stakes: "听不清" } as const;
    const here = { minutes: 0, location: ctx.state.location, gate_queue: ctx.state.gate_queue };
    const check = (change: object) => hostProposal(ctx, [{ kind: "narration", text: "你侧耳听去。" }],
      { decision, ...here, ...change });
    expect(approveNarrative(ctx, check({})).proposal.decision).toEqual(decision);
    for (const change of [{ minutes: 1 }, { location: "city_street" }, { gate_queue: false },
      { notes: ["已听清"] }, { items_received: ["木牌"] }]) {
      expect(() => approveNarrative(ctx, check(change))).toThrow("Unexpected decision");
    }
  });

  it("gives the second endpoint only public prose and ignores attempted rewrites and state changes", async () => {
    const suggested_actions = ["问问是谁留的线", "瞧瞧丝线的成色"];
    const { calls, proposal } = run({ blocks, ruling }, {
      blocks: [{ kind: "narration", text: "你又回到城门。" }], ruling: { location: "yongding_gate" },
      events: [{ type: "tutorial_used" }], response_point: { type: "continue_allowed" },
      decision: fixture.proposals[0]!.decision, presentation: [{ kind: "cg07" }], writer_issue: "player_agency",
      suggested_actions,
    });
    const approved = await proposal;
    expect(approved).toMatchObject({ blocks, ruling, suggested_actions, response_point: { type: "free_action" }, events: [] });
    expect(approved.presentation).toBeUndefined();
    expect(approved.decision).toBeUndefined();
    expect(calls.map(c => c.role)).toEqual(["writer", "extractor"]);
    const writer = JSON.parse(calls[0]!.user);
    expect(writer.近期经过).toEqual([{ 内容: "巷口有一座染坊。" }]);
    expect(writer.主持记录).toMatchObject({ ...ctx.state.host, 专长: "social" });
    expect(JSON.parse(calls[1]!.user)).toEqual({ blocks, ...publicFrame });
    expect(approveNarrative(ctx, approved).events[0]).toEqual({ type: "host_recorded", change: ruling });
  });

  it.each([new Error("unavailable"), "invalid-json", "[]"])("preserves an approved draft when optional metadata fails", async reply => {
    const { calls, traces, proposal } = run({ blocks, ruling }, reply);
    await expect(proposal).resolves.toMatchObject({ blocks, ruling, suggested_actions: [] });
    expect(calls).toHaveLength(2);
    expect(traces.at(-1)?.repair_attempts?.at(-1)?.reason).toContain("保留主持原文与裁定");
  });

  it("never lets an optional endpoint turn cancellation into a successful turn", async () => {
    const controller = new AbortController();
    const { proposal } = run({ blocks, ruling }, () => { controller.abort(); return "{}"; }, ctx, controller);
    await expect(proposal).rejects.toMatchObject({ code: "GENERATION_FAILED" });
  });

  it("limits language repair to the listed words and keeps the host's ordinary elapsed time", async () => {
    const original = [{ kind: "narration", text: "染坊里还有半 morning 的活。" }];
    const { calls, proposal } = run({ blocks: original, ruling }, { language_repairs: { morning: "晌", 活: "命" } });
    expect(await proposal).toMatchObject({ blocks: [{ text: "染坊里还有半晌的活。" }], ruling });
    expect(JSON.parse(calls[1]!.user)).toEqual({ blocks: original, ...publicFrame, latin_words: ["morning"] });
  });

  it("asks for a clean draft if the optional translator omits the word", async () => {
    let attempt = 0;
    const { calls, proposal } = run(() => ++attempt === 1
      ? { blocks: [{ kind: "narration", text: "案上摊开一页 paper。" }], ruling }
      : { blocks, ruling }, {});
    await expect(proposal).resolves.toMatchObject({ blocks, ruling });
    expect(calls.map(c => c.role)).toEqual(["writer", "extractor", "writer", "extractor"]);
  });

  it("can transcribe a legacy blocks-only reply without sending hidden state or a menu of plot choices", async () => {
    const { calls, proposal } = run({ blocks }, { ruling });
    await expect(proposal).resolves.toMatchObject({ blocks, ruling });
    expect(calls[1]!.user).not.toMatch(/event_choices|turn_preset|后台旧账|未公开的独白/u);
  });

  it("repairs a missing legacy transcript without ever resubmitting the prose for review", async () => {
    let incomplete = true;
    const { calls, proposal } = run({ blocks }, () => {
      const reply = incomplete ? { writer_issue: "player_agency" } : { writer_issue: "unresolved_risk", ruling };
      incomplete = false;
      return JSON.stringify(reply);
    });
    await expect(proposal).resolves.toMatchObject({ blocks, ruling });
    expect(calls.map(c => c.role)).toEqual(["writer", "extractor", "extractor"]);
    expect(JSON.parse(calls[2]!.user).blocks).toEqual(blocks);
    expect(calls[2]!.user).not.toContain("player_agency");
  });

  it("keeps prior OOC text, private notes and model annotations out of an OOC answer", async () => {
    const answer = { blocks: [{ kind: "ooc_answer", text: "眼下只能看见巷口。" }] };
    const { calls, proposal } = run(answer, undefined, { ...ctx,
      command: { ...ctx.command, command_type: "ooc_question", payload: { text: "看得清吗？" } } });
    await expect(proposal).resolves.toMatchObject(answer);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.user).not.toMatch(/后台旧账|未公开的独白|上轮的场外|map_mansion|插图候选/u);
    expect(() => parseWriterDraft(JSON.stringify({ ...answer, ruling: {} }), "ooc")).toThrow(WriterOutputError);
  });

  it("accepts nested legacy presentation wrappers but rejects conflicting wait and forged die data", () => {
    const presentation = { expression: { kind: "pianpian_expression", expression: 2 }, cg: { kind: "cg03" } };
    const draft = parseWriterDraft(JSON.stringify({ blocks, ruling: { presentation, decision: null } }));
    expect(draft.ruling?.presentation).toEqual([presentation.expression, presentation.cg]);
    expect(() => parseWriterDraft(JSON.stringify({ blocks, ruling, waited_minutes: 9 }), "wait")).toThrow(WriterOutputError);
    expect(() => parseWriterDraft(JSON.stringify({ blocks, ruling: { raw_roll: 20 } }))).toThrow(WriterOutputError);
  });
});

it.each(["writer", "auxiliary", "none"])("traces suggested actions from %s", async source => {
  const actions = { suggested_actions: source === "none" ? [] : [{ text: "再看看那捆线。" }] };
  const result = run({ blocks, ruling: { ...ruling, ...(source === "writer" && actions) } }, actions);
  const accepted = approveNarrative(ctx, await result.proposal);
  expect(accepted.suggested_actions).toEqual(source === "none" ? [] : ["再看看那捆线。"]);
  expect(result.traces.at(-1)?.suggestions).toEqual({ source, received: actions.suggested_actions.length, unwrapped: actions.suggested_actions.length });
});
