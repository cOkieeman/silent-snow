import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { fastForwardQuestion } from "../../packages/engine/src/domain/fast-forward-boundary.js";
import { approveNarrative, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";

const question = "你叫什么？";
const stop = { type: "npc_question_pending", question } as const;
const free = { type: "free_action" } as const;
const envelope = { campaign_id: "game", branch_id: "main", operation_id: "op",
  expected_state_version: 0, expected_session_revision: 0 };
const ctx: StoryContext = {
  story_version: STORY_VERSION, campaign_id: "game", branch_id: "main", turn_id: "turn",
  generation_attempt_id: "attempt", state_version: 0, session_revision: 0, history: [],
  state: { ...openingState(), intro_pending: false },
  command: { ...envelope, command_type: "player_action", payload: { text: "我走向守卫。" } },
};
const forward: StoryContext = { ...ctx, command: { ...envelope, command_type: "fast_forward", payload: { minutes: 5 } } };
const narration = (text: string) => ({ kind: "narration" as const, text });
const dialogue = (text = question) => ({ kind: "dialogue" as const, speaker: "guard" as const, text });
const proposal = (blocks: NarrativeProposal["blocks"], response_point: NarrativeProposal["response_point"] = stop): NarrativeProposal =>
  ({ blocks, events: [], response_point, sources: [] });

describe("ordinary response points", () => {
  it.each([
    [dialogue(`${question}把手伸出来。`), narration("他脸上淡淡的，按着册子等回话；城楼下落起了细雪。")],
    [dialogue("姓甚名谁，烦请相告。"), narration("风从门缝吹进来。")],
    [narration(`看院人把灯芯拨亮，忽而抬头：『${question}京里可有落脚的地方？』`)],
    [narration("门边的人敛袖肃立，等你开口。")],
  ].map(blocks => ({ blocks, text: blocks[0]!.text })))("accepts semantic extraction and preserves prose for $text", ({ blocks }) => {
    const approved = approveNarrative(ctx, proposal(blocks));
    const response = blocks[0]!.kind === "dialogue" ? { ...stop, asker_display_name: "守卫" } : stop;
    expect(approved.response).toEqual(response);
    expect(approved.proposal.blocks).toEqual(blocks);
    expect(approved.events).toEqual([{ type: "host_recorded", change: {} }, { type: "response_point_set", response_point: response }]);
  });

  it("retains ordinary time and a paraphrased public observation", () => {
    const observed = { type: "player_observed", fact: "官差已经准备登记" } as const;
    const draft = { ...proposal([narration("他把官簿摊在案面，捻住一页空白。")]),
      events: [{ type: "time_elapsed", minutes: 3 } as const, observed] };
    expect(approveNarrative(ctx, draft).events).toEqual([
      { type: "host_recorded", change: { minutes: 3 } }, { type: "host_recorded", change: { facts: [observed.fact] } },
      { type: "response_point_set", response_point: stop },
    ]);
  });

  it("still rejects blank questions and protected content in the response point or whole passage", () => {
    const concealed: StoryContext = { ...ctx, state: { ...ctx.state, visibility: "unknown_voice" } };
    expect(() => approveNarrative(ctx, proposal([dialogue()], { ...stop, question: "   " }))).toThrow();
    expect(() => approveNarrative(concealed, proposal([dialogue()], { ...stop, question: "林翩翩会开门吗" })))
      .toThrow("Private narrative material");
    expect(() => approveNarrative(concealed, proposal([dialogue(), narration("林翩翩抬起眼，等你回话。")]))).toThrow("Private narrative material");
  });

  it.each(["behind_wall", "unknown_voice"] as const)("still checks facial descriptions under %s", visibility => {
    const concealed: StoryContext = { ...ctx, state: { ...ctx.state, visibility, identity_known: visibility === "behind_wall" } };
    const voice = { kind: "dialogue", speaker: "unknown", text: question } as const;
    expect(() => approveNarrative(concealed, proposal([voice, narration("她抬起眼，望着你。")]))).toThrow("Face is out of sight");
    expect(() => approveNarrative(concealed, proposal([voice, narration("积雪从窗沿簌簌落下，她的嘴角跟着翘起来。")]))).toThrow("Face is out of sight");
    expect(approveNarrative(concealed, proposal([voice, narration("她没有再开口。")])).response)
      .toEqual({ ...stop, asker_display_name: "未知声源" });
  });

  it("reserves explicit player blocks and speech for the player", () => {
    expect(() => approveNarrative(ctx, proposal([{ kind: "player_action", text: "我报上姓名。" }], free))).toThrow();
    expect(() => {
      const projected = approveNarrative(ctx, proposal([{ kind: "dialogue", speaker: "player", text: "方知宥。" }], free));
      projectBlocks(projected.proposal, ctx, "candidate", ctx.state);
    }).toThrow();
  });
});

describe("fast-forward dialogue stops", () => {
  it("can reach a final NPC dialogue and copy its question", () => {
    const text = "姓名？从哪儿来？";
    const blocks = [narration("更鼓刚歇，守卫走到你跟前。"), dialogue(`「${text}」`)];
    expect(fastForwardQuestion(blocks)).toBe(text);
    expect(approveNarrative(forward, proposal(blocks, { ...stop, question: text })).response)
      .toEqual({ ...stop, question: text, asker_display_name: "守卫" });
  });

  it("can stop on an exact labeled guard request without a question mark", () => {
    const text = "姓名，哪里人氏。";
    const blocks = [narration("守卫把册子推到案沿。"), dialogue(text)];
    expect(fastForwardQuestion(blocks)).toBe(text);
    expect(approveNarrative(forward, proposal(blocks, { ...stop, question: text })).response)
      .toEqual({ ...stop, question: text, asker_display_name: "守卫" });
  });

  it("continues waiting through questions that do not require the player's reply", () => {
    const blocks = [narration("前头两人聊着。有人问：「这时候了，卖粥的还不来？」"),
      dialogue("那边的人都查过了？"), narration("半晌后檐下的灯才亮起来。")];
    const draft = { ...proposal(blocks, free), events: [{ type: "time_elapsed" as const, minutes: 3 }] };
    expect(approveNarrative(forward, draft)).toMatchObject({ proposal: { blocks }, response: free, events: [
      { type: "host_recorded", change: { minutes: 3 } }, { type: "response_point_set", response_point: free },
    ] });
  });

  it("does not finish an empty wait merely because someone asks a question", () => {
    expect(() => approveNarrative(forward, proposal([dialogue()], free)))
      .toThrow("No elapsed time or actual interruption was established");
  });

  it.each([
    proposal([dialogue(), narration("灯下又静了一阵。")]),
    proposal([dialogue(), dialogue("你这便跟我走。")]),
    proposal([narration(`守卫开口：「${question}」`)]),
    proposal([dialogue()], { ...stop, question: "你从哪里来" }),
    proposal([dialogue("姓名，哪里人氏。"), narration("灯下又静了一阵。")], { ...stop, question: "姓名，哪里人氏。" }),
    proposal([{ kind: "dialogue", text: "明日或可去东街。" }], { ...stop, question: "明日或可去东街。" }),
  ])("retains the host's stop without requiring a literal final line (%j)", draft => {
    expect(approveNarrative(forward, draft).response).toMatchObject(draft.response_point);
  });

  it("still forbids writing the player's answer", () => {
    expect(() => approveNarrative(forward, proposal([dialogue(`${question}你报了姓名。`)])))
      .toThrow("Waiting did not authorize a decision on the player's behalf");
  });

  it("blocks a decision taken for the player even during a question-free wait", () => {
    const draft = { ...proposal([narration("你随即答应了，把事交托给他。")], free),
      events: [{ type: "time_elapsed" as const, minutes: 1 }] };
    expect(() => approveNarrative(forward, draft)).toThrow("Waiting did not authorize a decision on the player's behalf");
  });

  it("blocks a narrated reply between questions in the final dialogue during a wait", () => {
    const speech = "姓甚名谁？你报了姓名，他又问，从哪儿来？";
    expect(() => approveNarrative(forward, proposal([dialogue(speech)], { ...stop, question: speech })))
      .toThrow("Waiting did not authorize a decision on the player's behalf");
  });
});
