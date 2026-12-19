import { afterEach, beforeEach, expect, it } from "vitest";
import { maxStoryBlocks } from "@xueluo/contracts/internal";
import type { HostChange, NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const base = internalFixtures.S02.initial_state;
const pe: WorldState = {
  ...base, ending: { ...endingFor(base), outcome: "PE", phase: "afterword" },
  banquet_wine: { joint_deaths: true }, response_point: { type: "continue_allowed" },
};
const action = { command_type: "player_action", payload: { text: "我想看看窗外。" } } as const;
const continueStory = { command_type: "continue_narration", payload: {} } as const;
const passage = "banquet_afterword" as const;
function proposal(ruling: HostChange): NarrativeProposal {
  return { blocks: [{ kind: "narration", text: "窗外雪仍在下。" }], ruling, events: [], sources: [],
    response_point: { type: "free_action" } };
}

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

async function boot(initial: WorldState, script: NarrativeProposal[], override?: string) {
  const sqlite = db.open();
  const contexts: StoryContext[] = [];
  const reads: string[] = [];
  const runtime = await createFixtureRuntime({
    sqlite, secrets: memorySecrets(), http: offlineHttp, storySource: {
      async readText(path) {
        reads.push(path);
        if (override && path.startsWith("后日谈/")) return override;
        return storySource.readText(path);
      },
    },
    narrator: { async propose(context) {
      contexts.push(context);
      const next = script.shift();
      if (!next) throw new Error("Unexpected host call");
      return next;
    } },
  }, initial);
  const state = await runtime.createCampaign({});
  return { runtime, state, contexts, reads, repo: new SqliteRepository(sqlite) };
}

it("lets the host continue from an old terminal plot flag until an ending is actually recorded", async () => {
  const { runtime, state } = await boot({
    ...base, ending: { ...endingFor(base), health: "dead", zhiyou_alive: false, closure_ready: true },
  }, [proposal({ notes: ["接着写旧事"] })]);
  expect(state.allowed_commands).toContain("player_action");
  const result = await submit(runtime, state, action);
  await waitTurn(runtime, state.campaign_id, result.turn_id!, t => t.phase === "committed");
  const next = await runtime.getPlayerState(state.campaign_id);
  expect(next.ending).toBeUndefined();
  expect(next.allowed_commands).toContain("player_action");
  expect(next.latest_blocks.map(block => block.text)).toEqual([action.payload.text, "窗外雪仍在下。"]);
  expect(JSON.stringify(next)).not.toContain("接着写旧事");
});

it("passes one explicitly requested fate result to the host without manufacturing a verdict or a second die", async () => {
  const requested = proposal({ request_fate: true });
  const { runtime, state, contexts, repo } = await boot(base, [requested, proposal({}), requested]);
  const id = state.campaign_id;
  const result = await submit(runtime, state, action);
  await waitTurn(runtime, id, result.turn_id!, t => t.phase === "committed");
  const pending = await runtime.getPlayerState(id);
  expect(pending.pending_fate?.status).toBe("awaiting_choice");
  const roll = await submit(runtime, pending, {
    command_type: "submit_player_roll", payload: { decision_id: pending.pending_fate!.decision_id, raw_roll: 1 },
  });
  await waitTurn(runtime, id, roll.turn_id!, t => t.phase === "committed");
  expect(contexts[1]?.fate).toEqual({ survived: false });
  const resolved = await runtime.getPlayerState(id);
  expect(resolved.ending).toBeUndefined();
  expect(resolved.pending_fate).toBeUndefined();
  expect(JSON.stringify(resolved)).not.toMatch(/fate_survived|fate_requested|raw_roll/);
  expect((await repo.transaction(tx => loadBranch(tx, id, state.branch_id))).state.host)
    .toMatchObject({ fate_requested: false, fate_survived: false });
  const repeated = await submit(runtime, resolved, action);
  const rejected = await waitTurn(runtime, id, repeated.turn_id!, t => t.phase === "failed" || t.phase === "committed");
  expect(rejected.error?.code).toBe("INVALID_PROPOSAL");
  expect((await runtime.getPlayerState(id)).pending_fate).toBeUndefined();
  expect((await repo.transaction(tx => tx.lockedFate(id)))?.raw_roll).toBe(1);
});

it("uses the host's PE afterword by default and refuses original text on candidate preview", async () => {
  const { runtime, state, contexts, reads } = await boot(pe, [
    proposal({ ending: { phase: "finished" } }),
    proposal({ authored_passage: passage, ending: { phase: "finished" } }),
  ]);
  const id = state.campaign_id;
  const first = await submit(runtime, state, continueStory);
  const committed = await waitTurn(runtime, id, first.turn_id!, t => t.phase === "committed");
  const settled = await runtime.getPlayerState(id);
  expect(settled.latest_blocks.map(block => block.text)).toEqual(["窗外雪仍在下。"]);
  expect(settled.ending).toEqual({ outcome: "PE", phase: "finished" });
  await submit(runtime, settled, { command_type: "regenerate_latest", payload: { turn_id: first.turn_id! } });
  const refused = await waitTurn(runtime, id, first.turn_id!, t => t.job_status === "failed");
  expect(refused.error?.code).toBe("INVALID_PROPOSAL");
  expect(refused.candidates).toEqual(committed.candidates);
  expect(contexts).toHaveLength(2);
  expect(reads).toEqual([]);
});

it.each(["announced", "afterword"] as const)("preserves legacy %s continuation without bypassing an NPC's question", async phase => {
  const ending = { ...endingFor(pe), phase };
  const { runtime, state } = await boot({ ...pe, ending, response_point: { type: "free_action" } }, [
    { ...proposal({}), blocks: [{ kind: "dialogue", text: "这就走么？", speaker: "pianpian" }],
      response_point: { type: "npc_question_pending", question: "这就走么？" } },
  ]);
  expect(state.allowed_commands).toContain("continue_narration");
  const turn = await submit(runtime, state, continueStory);
  await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => t.phase === "committed");
  const next = await runtime.getPlayerState(state.campaign_id);
  expect(next.latest_blocks.at(-1)?.text).toBe("这就走么？");
  expect(next.allowed_commands).toContain("player_action");
  expect(next.allowed_commands).not.toContain("continue_narration");
});

it("lets the player answer both carriage questions before the already-printed variant of the PE", async () => {
  const ask = (question: string): NarrativeProposal => ({
    ...proposal({}), blocks: [{ kind: "dialogue", speaker: "pianpian", text: question }],
    response_point: { type: "npc_question_pending", question },
  });
  const questions = ["你还记得么？", "你说，回去的路上，他们会聊些什么呀？"];
  const { runtime, state, reads } = await boot(pe, [
    ...questions.map(ask),
    { ...proposal({}), blocks: [{ kind: "narration", text: "你们还在说扬州。" }], response_point: { type: "continue_allowed" } },
    proposal({ authored_passage: "banquet_afterword_part_one", location_label: "南下官道", ending: { phase: "finished" } }),
  ]);
  let next = state;
  for (const [i, question] of questions.entries()) {
    const turn = await submit(runtime, next, i ? { command_type: "player_action", payload: { text: "记得那一碗面。" } } : continueStory);
    await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => t.phase === "committed");
    next = await runtime.getPlayerState(state.campaign_id);
    expect(next.latest_blocks.at(-1)?.text).toBe(question);
    expect(next.allowed_commands).not.toContain("continue_narration");
    expect(next.allowed_commands).toContain("player_action");
    expect(reads).toEqual([]);
  }
  const last = await submit(runtime, next, { command_type: "player_action", payload: { text: "他们会说起家乡。" } });
  await waitTurn(runtime, state.campaign_id, last.turn_id!, t => t.phase === "committed");
  next = await runtime.getPlayerState(state.campaign_id);
  expect(next.latest_blocks.at(-1)?.text).toBe("你们还在说扬州。");
  const finish = await submit(runtime, next, continueStory);
  await waitTurn(runtime, state.campaign_id, finish.turn_id!, t => t.phase === "committed");
  next = await runtime.getPlayerState(state.campaign_id);
  expect(next.ending).toEqual({ outcome: "PE", phase: "finished" });
  expect(next.latest_blocks).toHaveLength(21);
  expect(reads).toEqual(["索引/装载.json", "后日谈/PE.md"]);
  expect(next.scene_meta.location_label).toBe("桂林");
  expect(next.latest_blocks[9]?.text).toBe("桂林有家书坊，正等着你写完《狮驼国》的下半部。为了这桩事，你们便在桂林住了下来。");
  expect(JSON.stringify(next)).not.toMatch(/未能刊印|隐藏结局|欢迎回到永定门外|authored_passage/u);
});

it.each(["HE", "PE"] as const)("does not replace a pending question with the %s ending", async outcome => {
  const question = "你还记得么？";
  const { runtime, state, reads } = await boot({ ...pe, ending: { ...endingFor(pe), outcome } }, [
    { ...proposal({ ending: { phase: "finished" } }), blocks: [{ kind: "dialogue", speaker: "pianpian", text: question }],
      response_point: { type: "npc_question_pending", question } },
  ]);
  const turn = await submit(runtime, state, continueStory);
  const refused = await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => ["failed", "committed"].includes(t.phase));
  expect(refused.error?.code).toBe("INVALID_PROPOSAL");
  expect(reads).toEqual([]);
});

it("prints the HE invitation only once even when the host started quoting it", async () => {
  const first = "感谢你游玩《雪落无声》。";
  const { runtime, state, reads } = await boot({ ...pe, ending: { ...endingFor(pe), outcome: "HE" } }, [
    { ...proposal({ ending: { phase: "finished" } }), blocks: [{ kind: "narration", text: "窗外雪仍在下。\n\n" + first }] },
  ]);
  const turn = await submit(runtime, state, continueStory);
  await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => t.phase === "committed");
  const text = (await runtime.getPlayerState(state.campaign_id)).latest_blocks.map(b => b.text);
  expect(text.slice(0, 3)).toEqual(["窗外雪仍在下。", "——", first]);
  expect(text.filter(t => t === first)).toHaveLength(1);
  expect(text.at(-1)).toBe("欢迎回到永定门外。");
  // The injected narrator may also consult the dance text for a knowledge check.
  expect(reads.filter(path => path.startsWith("后日谈/"))).toEqual(["后日谈/二周目.md"]);
  expect(reads).not.toContain("00_开团与主持手册.md");
  expect(text.join("")).not.toMatch(/好春杏|端茶的小丫头|详本\/15/u);
});

it("appends the invitation without taking any of the host's 96 blocks", async () => {
  const blocks = Array.from({ length: maxStoryBlocks }, (_, i) => ({ kind: "narration" as const, text: "雪落。" + i }));
  const { runtime, state } = await boot({ ...pe, ending: { ...endingFor(pe), outcome: "HE" } }, [
    { ...proposal({ ending: { phase: "finished" } }), blocks },
  ]);
  const turn = await submit(runtime, state, continueStory);
  await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => t.phase === "committed");
  const output = (await runtime.getPlayerState(state.campaign_id)).latest_blocks;
  expect(output.slice(0, maxStoryBlocks).map(b => b.text)).toEqual(blocks.map(b => b.text));
  expect(output.at(-1)).toMatchObject({ seq: maxStoryBlocks + 15, text: "欢迎回到永定门外。" });
});

it("keeps the HE workbench passage behind the same private-text checks", async () => {
  const book = '<a id="he-again"></a>\n#### 提示\n> 主持私记不得公开';
  const { runtime, state } = await boot({ ...pe, ending: { ...endingFor(pe), outcome: "HE" } },
    [proposal({ ending: { phase: "finished" } })], book);
  const turn = await submit(runtime, state, continueStory);
  const refused = await waitTurn(runtime, state.campaign_id, turn.turn_id!, t => ["failed", "committed"].includes(t.phase));
  expect(refused.error?.code).toBe("INVALID_PROPOSAL");
  expect(refused.candidates).toHaveLength(0);
  expect((await runtime.getPlayerState(state.campaign_id)).ending).toEqual(state.ending);
});

it.each(["playing", "other ending", "ooc", "check", "private override"])("blocks an unauthorized authored passage (%s)", async mode => {
  const proposalWithText = proposal({ authored_passage: passage });
  if (mode === "ooc") proposalWithText.blocks = [{ kind: "ooc_answer", text: "请继续阅读。" }];
  if (mode === "check") proposalWithText.decision = {
    kind: "ordinary", specialty_key: null, difficulty_dc: 10, action_summary: "看清雪中的字迹",
    success_stakes: "看得清楚。", failure_stakes: "仍看不清。",
  };
  const seed = mode === "playing" ? base : mode === "other ending" ?
    { ...pe, ending: { ...endingFor(pe), outcome: "HE" as const } } : pe;
  const invalidBook = '<a id="banquet-pe-epilogue"></a>\n### 历史尾声\n> 主持私记不得公开';
  const { runtime, state, reads } = await boot(seed, [proposalWithText], invalidBook);
  const result = await submit(runtime, state, mode === "ooc" ?
    { command_type: "ooc_question", payload: { text: "能说说后日谈吗？" } } : action);
  const turn = await waitTurn(runtime, state.campaign_id, result.turn_id!, t => t.job_status === "failed" || t.phase === "committed");
  expect(turn.error?.code).toBe("INVALID_PROPOSAL");
  expect(turn.candidates).toHaveLength(0);
  expect(reads).toEqual(mode === "private override" ? ["索引/装载.json", "后日谈/PE.md"] : []);
  expect(JSON.stringify(turn)).not.toContain("主持私记");
  const after = await runtime.getPlayerState(state.campaign_id);
  expect(after.latest_blocks).toEqual(state.latest_blocks);
  expect(after.ending).toEqual(state.ending);
  expect(after.state_version).toBe(state.state_version);
});
