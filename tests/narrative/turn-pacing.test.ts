import { afterEach, expect, it, vi } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { approveNarrative, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { getStoryMoment } from "../../packages/engine/src/domain/story-clock.js";
import { openingState, reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { conversationPace, inSecondDream } from "../../packages/engine/src/narrative/conversation.js";
import { GenerationRun, TurnTimeout } from "../../packages/engine/src/narrative/generation-run.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { memorySecrets, offlineHttp, storySource } from "../support/game.js";

function ward(text: string): StoryContext {
  const state = openingState();
  return {
    campaign_id: "campaign", branch_id: "route", turn_id: "current", generation_attempt_id: "attempt",
    story_version: STORY_VERSION, state_version: 4, session_revision: 8,
    state: { ...state, intro_pending: false, gate_queue: false, location: "observation_ward",
      scene: { ...state.scene, location_label: "痘神庙后殿", time_of_day: "夜里" },
      host: { notes: [], maps: [], story_flags: ["first_dream_done"] } },
    command: { ...internalFixtures.S01.commands[0]!, command_type: "player_action", payload: { text } },
    history: [], history_moments: [],
  };
}

function ask(ctx: StoryContext, name: string, question: string) {
  const n = ctx.history.length + 1;
  const id = "reply_" + n;
  ctx.history.push({ block_id: "block_" + n, turn_id: "turn_" + n, candidate_id: id, seq: 0,
    kind: "dialogue", speaker: { identity_confirmed: true, display_name: name }, text: "「" + question + "」" });
  ctx.history_moments!.push({ candidate_id: id, turn_index: n, question, clock: getStoryMoment(ctx.state),
    visibility: ctx.state.visibility });
  ctx.state.response_point = { type: "npc_question_pending", question };
}

it("nudges only consecutive adopted questions from the same speaker, without forcing a rewrite", async () => {
  const ctx = ward("只写了一半。");
  ask(ctx, "老王", "写的什么书？");
  expect(conversationPace(ctx)).toBeUndefined();
  ask(ctx, "老王", "取名字了吗？");
  expect(conversationPace(ctx)).toContain("老王");
  const models = createModelService(offlineHttp, memorySecrets());
  const calls: string[] = [];
  models.generate = async (_s, _sys, input) => {
    calls.push(input);
    return JSON.stringify({ blocks: [{ kind: "dialogue", speaker: "老王", text: "「你这会儿身上还烫吗？」" }],
      ruling: { response_point: { type: "npc_question_pending", question: "你这会儿身上还烫吗？" } },
      suggested_actions: [] });
  };
  const narrator = createModelNarrator(models, createStoryIndex(storySource), async () => null);
  const answer = await narrator.propose(ctx);
  expect(calls[0]).toContain("勿为交还回合另起一问");
  expect(answer.response_point.type).toBe("npc_question_pending");
  expect(calls).toHaveLength(1);
  ctx.command = ward("您还想问什么？").command;
  expect(conversationPace(ctx)).toBeUndefined();
  ctx.command = ward("是啊。").command;
  ask(ctx, "郎中", "你哪里不适？");
  expect(conversationPace(ctx)).toBeUndefined();
  ask(ctx, "郎中", "可吃得下饭？");
  expect(conversationPace(ctx)).toContain("病情");
  delete ctx.history_moments!.at(-2)!.question;
  expect(conversationPace(ctx)).toBeUndefined();
});

it("leaves room in casual chat but never nudges the reunion memory sequence to stop", () => {
  const ctx = ward("昨夜，我梦见你了。");
  ask(ctx, "林翩翩", "在京里有熟人吗？");
  ask(ctx, "林翩翩", "住在何处？");
  expect(conversationPace(ctx)).toContain("主动开口");
  for (const question of ["那场病几时好起来的？", "你都想起什么了？", "还记得那时你是怎样待我的吗？"]) {
    ask(ctx, "林翩翩", question);
    expect(conversationPace(ctx)).toBeUndefined();
  }
});

it("keeps voluntary dream exchanges out of the waking ledger, including after a long stretch of dialogue", () => {
  let ctx = ward("翩翩…又入梦境");
  const original = ctx.state;
  for (let i = 0; i < 14; i++) {
    expect(inSecondDream(ctx)).toBe(true);
    const question = i % 2 === 0 ? "你肯给我留封信吗？" : "那你要去哪里？";
    const proposal = hostProposal(ctx, [
      { kind: "narration", text: "梦里的二十四桥传来一阵风。" },
      { kind: "dialogue", speaker: "pianpian", text: "「" + question + "」" },
    ], { location_label: "扬州", visibility: "face_to_face", identified: true, items_received: ["香囊"],
      facts: ["已在桥头相会"], minutes: 30, relationship: "agreed", response_point: { type: "npc_question_pending", question } });
    const plan = approveNarrative(ctx, proposal);
    const next = reduceEvents(ctx.state, plan.events);
    const blocks = projectBlocks(plan.proposal, ctx, "reply_" + i, next, plan.events);
    expect(blocks.at(-1)?.speaker).toBeUndefined();
    expect(plan.response).toMatchObject({ type: "npc_question_pending", question });
    expect(next).toMatchObject({ location: original.location, scene: original.scene, inventory: [], facts: [],
      visibility: "offstage", identity_known: false, relationships: "none", elapsed_minutes: 0 });
    ctx = { ...ctx, state: next, turn_id: "after_" + i, command: ward("好啊。").command, history: [...ctx.history, ...blocks] };
  }
  expect(inSecondDream({ ...ctx, command: ward("醒来").command })).toBe(false);
  expect(inSecondDream({ ...ctx, command: ward("（我从梦里醒过来）").command })).toBe(false);
  ctx.history.push({ kind: "narration", text: "你从梦中醒了。", block_id: "wake", turn_id: "wake", candidate_id: "wake", seq: 0 });
  expect(inSecondDream(ctx)).toBe(false);
  const real = hostProposal(ctx, [{ kind: "dialogue", speaker: "pianpian", text: "「给你。」" }], {});
  expect(() => projectBlocks(real, ctx, "real", ctx.state)).toThrow("Absent character speech");
});

it("leaves a failed request to dream in reality, and protects the ledger for injected narrators", () => {
  const ctx = ward("我试着再次入梦。");
  const declined = hostProposal(ctx, [{ kind: "narration", text: "你没能再入梦。门外有人送来一碗粥。" }],
    { minutes: 5 });
  const plan = approveNarrative(ctx, declined);
  const next = reduceEvents(ctx.state, plan.events);
  expect(next.elapsed_minutes).toBe(5);
  const history = projectBlocks(plan.proposal, ctx, "declined", next, plan.events);
  expect(inSecondDream({ ...ctx, turn_id: "later", command: ward("我接过粥。").command, history, state: next })).toBe(false);
  const imagined = approveNarrative(ctx, {
    blocks: [{ kind: "narration", text: "梦里，又是那座桥。" }, { kind: "dialogue", speaker: "pianpian", text: "「给你。」" }],
    events: [], sources: [], response_point: { type: "free_action" }, ruling: { items_received: ["香囊"], minutes: 10 },
  });
  expect(reduceEvents(ctx.state, imagined.events)).toMatchObject({ inventory: [], elapsed_minutes: 0 });
  expect(imagined.proposal.blocks.at(-1)?.speaker).toBeUndefined();
});

it("does not classify first sleep, recollection or a rewind before the dream as re-entry", () => {
  const first = ward("又入梦境");
  delete first.state.host;
  expect(inSecondDream(first)).toBe(false);
  for (const input of ["好啊", "一夜无梦，一夜无眠", "想起梦里的翩翩", "「又入梦境了？」", "不要再入梦"]) {
    expect(inSecondDream(ward(input))).toBe(false);
  }
});

afterEach(() => vi.useRealTimers());

it("closes the retry window at 180s and abandons an uncooperative transport at 240s", async () => {
  vi.useFakeTimers();
  const run = new GenerationRun();
  const controller = new AbortController();
  let finish!: () => void;
  const task = run.bounded(controller, () => new Promise<void>(done => { finish = done; }));
  const rejected = expect(task).rejects.toBeInstanceOf(TurnTimeout);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(() => run.ensureTime(true)).toThrow(TurnTimeout);
  expect(() => run.ensureTime()).not.toThrow();
  expect(controller.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  await rejected;
  expect(controller.signal.aborted).toBe(true);
  finish();
  expect(vi.getTimerCount()).toBe(0);
});
