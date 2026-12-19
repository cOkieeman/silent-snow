import { afterEach, beforeEach, expect, it } from "vitest";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { customCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { loadCandidate, loadTurn } from "../../packages/engine/src/runtime/projection.js";
import type { BranchRow, CandidateRow, TurnRow } from "../../packages/engine/src/runtime/records.js";
import { readReviewTurn } from "../../packages/engine/src/runtime/review-history.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, offlineHttp, storySource, submit, waitState, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const prose = (text: string, ruling: HostChange = {}): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], ruling, events: [], sources: [], response_point: { type: "free_action" },
});

async function session(...script: (NarrativeProposal | Promise<NarrativeProposal>)[]) {
  const sqlite = db.open();
  const repo = new SqliteRepository(sqlite);
  const checkpoint = customCheckpoint({
    month: 2, day: 12, time_of_day: "上午", location: "city_street", location_label: "街口",
    visibility: "face_to_face", identity_known: true, relationships: "none", opening_premise: "两人在街口商量去处。",
  });
  const received: StoryContext[] = [];
  const game = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
    narrator: { async propose(ctx) {
      received.push(ctx);
      const next = script.shift();
      if (!next) throw new Error("Unexpected narration");
      return next;
    } },
  }, { ...checkpoint.state, player_specialty: "writing" });
  const start = await game.createCampaign({});
  const cid = start.campaign_id;
  async function act(from: PlayerSnapshot, text: string, ooc = false) {
    const sent = await submit(game, from, ooc
      ? { command_type: "ooc_question", payload: { text } }
      : { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.error).toBeNull();
    return game.getPlayerState(cid);
  }
  const read = (snapshot: PlayerSnapshot, turnId = snapshot.turn_id!) =>
    repo.transaction(tx => readReviewTurn(tx, cid, snapshot.branch_id, turnId));
  return { game, start, cid, sqlite, repo, act, read, received };
}

it("restores the ordinary roll as it was locked before the resulting narration", async () => {
  const { game, start, cid, received, read } = await session({
    ...prose("老者背过身去。"), decision: {
      kind: "ordinary", action_summary: "趁老者走神时悄悄溜过街口", difficulty_dc: 10, specialty_key: "cunning",
      success_stakes: "顺利通过。", failure_stakes: "惊动老者。",
    },
  }, prose("你悄悄从他身后走过。"));
  const sent = await submit(game, start, { command_type: "player_action", payload: { text: "我悄悄溜过去。" } });
  const ready = await waitState(game, cid, s => s.turn_phase === "awaiting_decision_confirmation");
  await submit(game, ready, { command_type: "submit_player_roll",
    payload: { decision_id: ready.pending_decision!.decision_id, raw_roll: 12 } });
  await waitTurn(game, cid, sent.turn_id!, t => t.phase === "committed");
  const ctx = await read(await game.getPlayerState(cid), sent.turn_id!);
  expect(ctx.decision).toMatchObject({ raw_roll: 12, status: "rolled_locked", succeeded: true });
  expect(ctx.decision).toEqual(received[1]!.decision);
  expect(ctx.history).toEqual([]);
});

it("reconstructs only the locked fate outcome without importing the resulting narrative", async () => {
  const { game, start, cid, act, received, read } = await session(
    prose("风一下紧了。", { request_fate: true }), prose("雪停了。"));
  const pending = await act(start, "我踏出门去。");
  const roll = await submit(game, pending, { command_type: "submit_player_roll",
    payload: { decision_id: pending.pending_fate!.decision_id, raw_roll: 1 } });
  await waitTurn(game, cid, roll.turn_id!, t => t.phase === "committed");
  const ctx = await read(await game.getPlayerState(cid), roll.turn_id!);
  expect(ctx.fate).toEqual({ survived: false });
  expect(ctx.fate).toEqual(received[1]!.fate);
  expect(JSON.stringify(ctx)).not.toContain("雪停了");
});

it("restores only the preceding prose, question and sources as of submission, even after importing the save", async () => {
  const fact = "两人在石桥边碰头";
  const original = "明天还来吗？";
  const revised = "明天 还来吗？";
  const question: NarrativeProposal = {
    ...prose("", { minutes: 5, facts: [fact], notes: ["纸燕还没折完"],
      memories: [{ npc: "pianpian", fact, shared: true }] }),
    blocks: [{ kind: "dialogue", speaker: "pianpian", text: original }],
    response_point: { type: "npc_question_pending", question: original },
  };
  const aside: NarrativeProposal = { blocks: [{ kind: "ooc_answer", text: "现在等你回答。" }],
    events: [], sources: [], response_point: { type: "free_action" } };
  const { game, start, cid, act, read, received, repo, sqlite } = await session(question, aside,
    prose("她把纸燕递给了你。", { facts: ["收到了纸燕"] }), prose("街上亮起了灯。"));
  const first = await act(start, "我们在石桥见。");
  const revise = async (from: PlayerSnapshot, text: string) => (await submit(game, from, {
    command_type: "revise_expression", payload: { turn_id: first.turn_id!, text },
  })).snapshot;
  const amended = await revise(first, revised);
  const outside = await act(amended, "轮到谁了？", true);
  const target = await act(outside, "当然来。");
  const later = await act(await revise(target, original), "我抬头看看。");
  const changes = () => sqlite.query("SELECT total_changes() AS n");
  const before = await changes();
  const ctx = await read(later, target.turn_id!);
  expect(await changes()).toEqual(before);
  expect(ctx.command).toEqual(received[2]!.command);
  expect(ctx.session_revision).toBe(outside.session_revision);
  expect(ctx.state).toEqual(received[2]!.state);
  expect(ctx.state.response_point).toMatchObject({ question: revised });
  expect(ctx.history).toEqual(amended.latest_blocks);
  expect(ctx.history_moments).toEqual([{
    candidate_id: first.latest_blocks[0]!.candidate_id, turn_index: 1, clock: ctx.state.calendar!.clock,
    location_label: "街口", visibility: "face_to_face", question: revised, progress: [{ witnessed: [fact] }],
    records: [{ facts: [fact], notes: ["纸燕还没折完"], memories: [{ npc: "pianpian", fact, shared: true }] }],
  }]);
  expect(JSON.stringify(ctx)).not.toMatch(/收到了纸燕|街上亮起|轮到谁|等你回答/u);
  await expect(read(outside)).rejects.toThrow("in-story");
  const copy = await game.importSaveArchive(await game.exportSaveArchive(cid));
  if (!copy.ok) throw new Error(copy.error.code);
  const restored = await repo.transaction(tx => readReviewTurn(tx, copy.campaign_id, target.branch_id, target.turn_id!));
  expect(restored).toEqual({ ...ctx, campaign_id: copy.campaign_id, command: { ...ctx.command, campaign_id: copy.campaign_id } });
});

it("uses each adopted scene in live and review history and leaves legacy gaps unfilled", async () => {
  const { start, cid, act, received, read, sqlite } = await session(
    prose("你在檐下停了一会儿。", { location: "pox_temple", location_label: "痘神庙前殿檐下" }),
    prose("你走进茶铺。", { location: "city_street", location_label: "前门大街茶铺" }),
    prose("你要了一盏热茶。"), prose("你喝了一口。"));
  const temple = await act(start, "我走到痘神庙躲雨。");
  const tea = await act(temple, "我去前门大街茶铺。");
  const cup = await act(tea, "我要一盏热茶。");
  const moments = received[2]!.history_moments;
  expect(moments?.map(m => m.location_label)).toEqual(["痘神庙前殿檐下", "前门大街茶铺"]);
  expect((await read(cup)).history_moments).toEqual(moments);

  await sqlite.run("UPDATE xl_candidates SET payload=json_remove(payload,'$.result_state.scene.location_label') WHERE campaign_id=? AND id=?",
    [cid, temple.latest_blocks[0]!.candidate_id]);
  const last = await act(cup, "我喝点茶。");
  const legacy = received[3]!.history_moments;
  expect(legacy?.map(m => m.location_label)).toEqual([undefined, "前门大街茶铺", "前门大街茶铺"]);
  expect((await read(last)).history_moments).toEqual(legacy);
});

it("retains witnessed contact before departure, including a visit within one adopted turn", async () => {
  const fact = "她当面看过纸上的小舟";
  const { start, act, received, read } = await session(
    prose("你们在街口告别。", { visibility: "offstage" }),
    { ...prose("她看过小舟，同你道别。"), ruling: {
      earlier_contact: { visibility: "face_to_face", identified: true }, visibility: "offstage",
      memories: [{ npc: "pianpian", fact, shared: true }],
    } },
    { ...prose("墙那边的声音渐渐远了。"), ruling: {
      earlier_contact: { visibility: "behind_wall", identified: true }, visibility: "offstage",
    } },
    prose("街上已点灯了。"), prose("你回到了店里。"));
  const parted = await act(start, "我向她道别。");
  const visit = await act(parted, "我回去一趟，当面展开给她看小舟，随后回去。");
  const wall = await act(visit, "我走到墙外听了一阵。");
  const alone = await act(wall, "我往回走。");
  const last = await act(alone, "我走进店里。");
  const ctx = await read(last);
  expect(ctx.history_moments).toEqual(received.at(-1)!.history_moments);
  expect(ctx.history_moments?.map(m => [m.visibility, m.earlier_visibility])).toEqual([
    ["offstage", ["face_to_face"]], ["offstage", ["face_to_face"]],
    ["offstage", ["behind_wall"]], ["offstage", undefined],
  ]);
  expect(ctx.history_moments?.[1]?.records).toMatchObject([{ memories: [{ npc: "pianpian", fact, shared: true }] }]);
  expect(JSON.stringify(last)).not.toContain("earlier_visibility");
});

it("follows the selected branch across backtracking and alternative adoption without borrowing a sibling turn", async () => {
  const { game, start, cid, act, read, sqlite, repo } = await session(
    prose("她指向石桥。", { facts: ["约在石桥"] }), prose("她指向茶室。", { facts: ["约在茶室"] }),
    prose("两人走上石桥。"), prose("两人进了茶室。"));
  const first = await act(start, "去哪里碰头？");
  const turn_id = first.turn_id!;
  await submit(game, first, { command_type: "regenerate_latest", payload: { turn_id } });
  const drafts = await waitTurn(game, cid, turn_id, t => t.phase === "committed" && t.candidates.length === 2);
  const other = drafts.candidates.find(c => !c.adopted)!;
  const bridge = await act(await game.getPlayerState(cid), "我随她走。");
  const old = await read(bridge);
  expect(old.history).toEqual(first.latest_blocks);
  expect(JSON.stringify(old)).not.toContain("茶室");

  const fork = (await submit(game, bridge, { command_type: "backtrack_to_turn", payload: { turn_id } })).snapshot;
  await expect(read(fork, bridge.turn_id!)).rejects.toThrow("outside");
  const switched = (await submit(game, fork, { command_type: "adopt_candidate",
    payload: { candidate_id: other.candidate_id } })).snapshot;
  expect((await read(switched)).history).toEqual([]);
  const tea = await act(switched, "我也跟过去。");
  const alternate = await read(tea);
  expect(alternate.history).toEqual(other.blocks);
  expect(alternate.state.facts).toContain("约在茶室");
  expect(JSON.stringify(alternate)).not.toContain("石桥");
  await expect(read(tea, bridge.turn_id!)).rejects.toThrow("outside");
  await expect(read(bridge, tea.turn_id!)).rejects.toThrow("outside");

  // Both alternatives really were adopted. A valid sibling id inserted into
  // a prefix must still fail before any import rows are committed.
  const archive = await repo.exportData(cid);
  await repo.importData(archive, "legitimate_fork");
  const sibling = first.latest_blocks[0]!.candidate_id;
  const mixed = structuredClone(archive);
  (mixed.tables.branches.find(b => b.id === tea.branch_id)!.value as BranchRow).history[0] = sibling;
  await expect(repo.importData(mixed, "mixed")).rejects.toThrow("Inconsistent adopted parent chain");
  const stale = structuredClone(archive);
  (stale.tables.turns.find(t => t.id === tea.turn_id)!.value as TurnRow).parent_history[0] = sibling;
  await expect(repo.importData(stale, "stale")).rejects.toThrow("Inconsistent adopted parent chain");
  const wrongOrigin = structuredClone(archive);
  (wrongOrigin.tables.candidates.find(c => c.id === other.candidate_id)!.value as CandidateRow).branch_id = tea.branch_id;
  await expect(repo.importData(wrongOrigin, "wrong_origin")).rejects.toThrow("source turn");
  const wrongChoice = structuredClone(archive);
  (wrongChoice.tables.turns.find(t => t.id === tea.turn_id)!.value as TurnRow).adopted_id = sibling;
  await expect(repo.importData(wrongChoice, "wrong_choice")).rejects.toThrow("Invalid turn adoption");
  const wrongBranch = structuredClone(archive);
  (wrongBranch.tables.turns.find(t => t.id === tea.turn_id)!.value as TurnRow).command.branch_id = bridge.branch_id;
  await expect(repo.importData(wrongBranch, "wrong_branch")).rejects.toThrow("Invalid turn identity");
  for (const id of ["mixed", "stale", "wrong_origin", "wrong_choice", "wrong_branch"]) {
    expect(await repo.transaction(tx => tx.getCampaign(id))).toBeNull();
  }
  await sqlite.close();
  const reopened = new SqliteRepository(db.open());
  for (const ctx of [old, alternate]) {
    expect(await reopened.transaction(tx => readReviewTurn(tx, cid, ctx.branch_id, ctx.turn_id))).toEqual(ctx);
  }
});

it("allows an in-flight regeneration only against the adopted head and its own prefix", async () => {
  let finish!: (proposal: NarrativeProposal) => void;
  const pending = new Promise<NarrativeProposal>(resolve => { finish = resolve; });
  const { game, start, cid, act, repo } = await session(prose("雪停了。"), prose("风也停了。"), pending);
  const first = await act(start, "我抬起头。");
  const second = await act(first, "我伸出手。");
  const turn_id = second.turn_id!;
  await submit(game, second, { command_type: "regenerate_latest", payload: { turn_id } });
  try {
    const archive = await repo.exportData(cid);
    await repo.importData(archive, "regenerating");
    const branch = archive.tables.branches[0]!.value as BranchRow;
    expect(branch.pending_turn_id).toBe(turn_id);
    branch.pending_turn_id = first.turn_id;
    await expect(repo.importData(archive, "wrong_pending")).rejects.toThrow("outside its branch");
    expect(await repo.transaction(tx => tx.getCampaign("wrong_pending"))).toBeNull();
  } finally {
    finish(prose("掌心还有一点凉意。"));
    await waitTurn(game, cid, turn_id, t => t.phase === "committed" && t.candidates.length === 2);
  }
});

it("rejects broken parent chains, unadopted drafts and future evidence in a damaged sandbox", async () => {
  const { start, cid, act, repo } = await session(prose("雨停了。"), prose("风小了。"));
  const first = await act(start, "我看看天。");
  const target = await act(first, "我走出门。");
  const turnId = target.turn_id!;
  const id = first.latest_blocks[0]!.candidate_id;
  await repo.transaction(async tx => {
    const read = () => readReviewTurn(tx, cid, target.branch_id, turnId);
    const turn = await loadTurn(tx, cid, turnId);
    await tx.put("turns", cid, turnId, { ...turn, parent_history: [target.latest_blocks[0]!.candidate_id] });
    await expect(read()).rejects.toThrow("outside");
    await tx.put("turns", cid, turnId, turn);
    const firstRow = await loadCandidate(tx, cid, id);
    await tx.put("candidates", cid, id, { ...firstRow, ever_adopted: false });
    await expect(read()).rejects.toThrow("Invalid adopted");
    firstRow.result_state!.calendar!.clock.date.day++;
    await tx.put("candidates", cid, id, firstRow);
    await expect(read()).rejects.toThrow("Future evidence");
  });
});
