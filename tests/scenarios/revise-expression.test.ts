import { afterEach, beforeEach, expect, it } from "vitest";
import type { GameRuntimePort, PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { sameExpression } from "../../packages/engine/src/domain/expression.js";
import type { BranchRow, CandidateRow } from "../../packages/engine/src/runtime/records.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

const court = internalFixtures.S02.initial_state;
const prose = (text: string): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events: [], response_point: { type: "free_action" }, sources: [],
});
async function boot(...script: NarrativeProposal[]) {
  const sqlite = db.open();
  const contexts: StoryContext[] = [];
  const options = { sqlite, http: offlineHttp, secrets: memorySecrets(), storySource, narrator: {
    propose: async (context: StoryContext) => {
      contexts.push(context);
      const next = script.shift();
      if (!next) throw new Error("Unexpected narrator call");
      return next;
    },
  } };
  const game = await createFixtureRuntime(options,court);
  return { game, repo: new SqliteRepository(sqlite), start: await game.createCampaign({}), contexts, options };
}
async function act(game: GameRuntimePort, state: PlayerSnapshot, text: string) {
  const result = await submit(game,state,{ command_type: "player_action", payload: { text } });
  const turn = await waitTurn(game,state.campaign_id,result.turn_id!,t => ["committed","failed"].includes(t.phase));
  expect(turn.error).toBeNull();
  return game.getPlayerState(state.campaign_id);
}
function revise(state: PlayerSnapshot, text: string, block_id?: string, turn_id = state.turn_id!) {
  return command(state,{ command_type: "revise_expression", payload: { turn_id, text, block_id } });
}

it("versions only the selected adopted prose and consistently publishes the same words to readers and the next narrator", async () => {
  const original = "她问，你还来吗？";
  const revised = "她问， 你还\n来吗?";
  const longer = "她问，　你还\n　来吗?";
  const question: NarrativeProposal = {
    ...prose("她停下来。"),
    blocks: [{ kind: "narration", text: "她停下来。" }, { kind: "dialogue", speaker: "pianpian", text: original }],
    response_point: { type: "npc_question_pending", question: "你还来吗？" },
  };
  const aside: NarrativeProposal = { ...prose(""), blocks: [{ kind: "ooc_answer", text: "轮到你答她了。" }] };
  const { game, start, repo, contexts, options } = await boot(question,aside,prose("窗前的灯还亮着。"));
  const state = await act(game,start,"我听她说。");
  const cid = state.campaign_id;
  const line = state.latest_blocks.at(-1)!;
  const originalRows = await repo.exportData(cid);
  // Legacy callers can omit the block ID when exactly one block matches.
  const request = revise(state,revised);
  const first = await game.submitCommand(cid,request);
  if (!first.ok) throw new Error(first.error.code);
  expect(first.snapshot).toMatchObject({ branch_id: state.branch_id, state_version: state.state_version,
    session_revision: state.session_revision + 1, response_point: { type: "npc_question_pending", question: "你还\n来吗?" } });
  expect(first.snapshot.latest_blocks.at(-1)).toEqual({ ...line, text: revised });
  expect(await game.submitCommand(cid,request)).toEqual(first);
  const second = await game.submitCommand(cid,revise(first.snapshot,longer,line.block_id));
  if (!second.ok) throw new Error(second.error.code);
  expect(second.snapshot.session_revision).toBe(first.snapshot.session_revision + 1);
  const noChange = await game.submitCommand(cid,revise(second.snapshot,longer,line.block_id));
  if (!noChange.ok) throw new Error(noChange.error.code);
  expect(noChange.snapshot.session_revision).toBe(second.snapshot.session_revision);
  expect(contexts).toHaveLength(1);
  expect(await game.listBranches(cid)).toHaveLength(1);
  const archive = await repo.exportData(cid);
  expect(archive.tables.candidates).toEqual(originalRows.tables.candidates);
  expect(archive.tables.events).toEqual(originalRows.tables.events);
  expect(archive.tables.decisions).toEqual(originalRows.tables.decisions);
  expect(archive.tables.turns).toEqual(originalRows.tables.turns);
  const branch = archive.tables.branches[0]!.value as BranchRow;
  expect(branch.state).toEqual((originalRows.tables.branches[0]!.value as BranchRow).state);
  expect(branch.expression_revisions?.map(r => r.text)).toEqual([revised,longer]);
  expect((await game.getTurn(cid,state.turn_id!)).candidates).toEqual([
    { candidate_id: line.candidate_id, adopted: true, blocks: second.snapshot.latest_blocks },
  ]);
  expect((await game.getHistory(cid,state.branch_id)).blocks).toEqual(second.snapshot.latest_blocks);
  expect(await game.exportNovelMarkdown(cid,state.branch_id)).toContain(longer);
  const reader = { branch_id: state.branch_id, block_id: line.block_id, block_offset: longer.length };
  expect(reader.block_offset).toBeGreaterThan(original.length);
  await game.saveReadingCursor(cid,"reader",reader);
  const reopened = await createFixtureRuntime({ ...options, sqlite: db.open() },court);
  expect((await reopened.getPlayerState(cid,"reader")).reading_cursor).toEqual(reader);
  const restored = await reopened.importSaveArchive(await game.exportSaveArchive(cid));
  if (!restored.ok) throw new Error(restored.error.code);
  expect(await reopened.getPlayerState(restored.campaign_id,"reader")).toMatchObject({
    reading_cursor: reader, latest_blocks: second.snapshot.latest_blocks, response_point: second.snapshot.response_point,
  });
  const restoredBranch = await repo.transaction(tx => tx.get<BranchRow>("branches",restored.campaign_id,state.branch_id));
  expect(restoredBranch?.expression_revisions).toEqual(branch.expression_revisions);
  const ooc = await submit(game,second.snapshot,{ command_type: "ooc_question", payload: { text: "轮到我说话了吗？" } });
  const asideTurn = await waitTurn(game,cid,ooc.turn_id!,t => ["committed","failed"].includes(t.phase));
  expect(asideTurn.error).toBeNull();
  expect(asideTurn.response_point).toEqual(second.snapshot.response_point);
  expect(contexts.at(-1)?.history.at(-1)).toEqual({ ...line, text: longer });
  const afterAside = await game.getPlayerState(cid);
  expect(afterAside.response_point).toEqual(second.snapshot.response_point);
  await act(game,afterAside,"我点了点头。");
  expect(contexts.at(-1)?.state.response_point)
    .toEqual({ type: "npc_question_pending", question: "你还\n　来吗?", asker_display_name: "林翩翩" });
});

it("inherits only visible historical revisions at a fork and clamps a reader to a shorter displayed version", async () => {
  const { game,start,repo } = await boot(prose("雨停了。"),prose("风也停了。"));
  const first = await act(game,start,"我望向窗外。");
  const cid = first.campaign_id;
  const firstBlock = first.latest_blocks.at(-1)!;
  const firstText = "雨\n　停了。";
  const revised = await game.submitCommand(cid,revise(first,firstText,firstBlock.block_id));
  if (!revised.ok) throw new Error(revised.error.code);
  const later = await act(game,revised.snapshot,"我听外面的声音。");
  const secondBlock = later.latest_blocks.at(-1)!;
  const second = await game.submitCommand(cid,revise(later,"风也　停了。",secondBlock.block_id));
  if (!second.ok) throw new Error(second.error.code);
  const fork = await submit(game,second.snapshot,{ command_type: "backtrack_to_turn", payload: { turn_id: first.turn_id! } });
  const child = fork.snapshot;
  const branch = await repo.transaction(tx => tx.get<BranchRow>("branches",cid,child.branch_id));
  expect(child.latest_blocks.at(-1)).toEqual({ ...firstBlock, text: firstText });
  expect(branch?.expression_revisions?.map(r => r.block_id)).toEqual([firstBlock.block_id]);
  await game.saveReadingCursor(cid,"reader",{ branch_id: child.branch_id, block_id: firstBlock.block_id, block_offset: firstText.length });
  const childRevision = await game.submitCommand(cid,revise(child,firstBlock.text,firstBlock.block_id));
  if (!childRevision.ok) throw new Error(childRevision.error.code);
  expect((await game.getPlayerState(cid,"reader")).reading_cursor?.block_offset).toBe(firstBlock.text.length);
  expect((await game.getTurn(cid,first.turn_id!)).candidates[0]?.blocks.at(-1)?.text).toBe(firstBlock.text);
  expect((await game.getHistory(cid,first.branch_id)).blocks.find(b => b.block_id === firstBlock.block_id)?.text).toBe(firstText);
  expect((await game.getTurn(cid,later.turn_id!)).candidates[0]?.blocks.at(-1)?.text).toBe("风也　停了。");
  const tampered = await repo.exportData(cid);
  const copy = tampered.tables.branches.find(row => row.id === child.branch_id)!.value as BranchRow;
  copy.expression_revisions![0]!.text = "雨 停了。";
  await expect(repo.importData(tampered,"fork_conflict")).rejects.toThrow("Conflicting copies");
  const imported = await game.importSaveArchive(await game.exportSaveArchive(cid));
  if (!imported.ok) throw new Error(imported.error.code);
  expect((await game.getHistory(imported.campaign_id,child.branch_id)).blocks.at(-1)).toEqual(firstBlock);
  expect((await game.getHistory(imported.campaign_id,first.branch_id)).blocks.at(-1)?.text).toBe("风也　停了。");
});

it("keeps old candidate versions when switching candidates and restores their displayed reading lengths", async () => {
  const { game,start,repo } = await boot(prose("灯还亮着。"),prose("窗前的灯映亮了照壁。"));
  const state = await act(game,start,"我看着窗前。");
  const cid = state.campaign_id;
  const original = state.latest_blocks.at(-1)!;
  const longer = "灯　还　亮　着。";
  const revision = await game.submitCommand(cid,revise(state,longer,original.block_id));
  if (!revision.ok) throw new Error(revision.error.code);
  await submit(game,revision.snapshot,{ command_type: "regenerate_latest", payload: { turn_id: state.turn_id! } });
  const turn = await waitTurn(game,cid,state.turn_id!,t => t.phase === "committed" && t.candidates.length === 2);
  const other = turn.candidates.find(c => c.candidate_id !== original.candidate_id)!;
  const move = await submit(game,await game.getPlayerState(cid),{ command_type: "adopt_candidate", payload: { candidate_id: other.candidate_id } });
  await game.saveReadingCursor(cid,"reader",{ branch_id: state.branch_id, block_id: other.blocks.at(-1)!.block_id, block_offset: longer.length });
  const archivedOther = await game.importSaveArchive(await game.exportSaveArchive(cid));
  expect(archivedOther.ok).toBe(true);
  const restored = await submit(game,move.snapshot,{ command_type: "adopt_candidate", payload: { candidate_id: original.candidate_id } });
  expect(await game.getPlayerState(cid,"reader")).toMatchObject({ reading_cursor: { block_id: original.block_id, block_offset: longer.length } });
  expect((await game.getPlayerState(cid)).latest_blocks.at(-1)).toEqual({ ...original, text: longer });
  const again = await submit(game,restored.snapshot,{ command_type: "adopt_candidate", payload: { candidate_id: other.candidate_id } });
  const rows = (await repo.exportData(cid)).tables.events.map(row => row.value as {
    turn_id: string; candidate_id: string; state_version: number; event: { type: string };
  });
  const byTurn = rows.filter(row => row.turn_id === state.turn_id);
  for (const [candidate, version] of [[original, restored.snapshot.state_version], [other, again.snapshot.state_version]] as const) {
    const events = byTurn.filter(row => row.candidate_id === candidate.candidate_id);
    expect(events.map(row => row.event.type)).toEqual(["host_recorded", "response_point_set"]);
    expect(events.map(row => row.state_version)).toEqual([version, version]);
  }
  expect(byTurn).toHaveLength(4);
  expect((await game.importSaveArchive(await game.exportSaveArchive(cid))).ok).toBe(true);
});

it.each([
  { kind: "narration", original: "门外有12个人。", replacement: "门外有1 2个人。" },
  { kind: "dialogue", original: "她会来吗？", replacement: "她会来吗。" },
] as const)("forbids semantic changes to $kind with or without an explicit block ID", async ({ kind, original, replacement }) => {
  const block = kind === "narration" ? { kind, text: original } : { kind, speaker: "pianpian" as const, text: original };
  const { game, start, contexts, repo } = await boot({ ...prose(original), blocks: [block] });
  const before = await act(game, start, "我注意听。");
  const cid = start.campaign_id;
  const target = before.latest_blocks.at(-1)!;
  await game.saveReadingCursor(cid, "reader", { branch_id: before.branch_id, block_id: target.block_id, block_offset: original.length });
  const displayed = await game.getPlayerState(cid, "reader");
  const rows = (await repo.exportData(cid)).tables;
  for (const blockId of [undefined, target.block_id]) {
    expect(await game.submitCommand(cid, revise(before, replacement, blockId)))
      .toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  }
  expect(await game.getPlayerState(cid, "reader")).toEqual(displayed);
  expect((await game.getHistory(cid, before.branch_id)).blocks).toEqual(before.latest_blocks);
  const after = (await repo.exportData(cid)).tables;
  for (const table of ["branches", "candidates", "events", "turns", "jobs"] as const) {
    expect(after[table]).toEqual(rows[table]);
  }
  expect(contexts).toHaveLength(1);
});

it("rejects ambiguous and non-narrative targets and forged revision records before importing", async () => {
  const text = "灯亮着。";
  const { game,start,repo,contexts } = await boot({ ...prose(text), blocks: [{ kind:"narration",text },{ kind:"narration",text }] });
  const state = await act(game,start,"我望着灯。");
  const cid = state.campaign_id;
  const revised = "灯　亮着。";
  const block = state.latest_blocks.at(-1)!;
  expect(await game.submitCommand(cid,revise(state,"院门已经关了。"))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(contexts).toHaveLength(1);
  expect(await game.listBranches(cid)).toHaveLength(1);
  expect(await game.submitCommand(cid,revise(state,revised))).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(await game.submitCommand(cid,revise(state,revised,state.latest_blocks[0]!.block_id))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  const accepted = await game.submitCommand(cid,revise(state,revised,block.block_id));
  if (!accepted.ok) throw new Error(accepted.error.code);
  expect(accepted.snapshot.latest_blocks.filter(b => b.text === revised)).toHaveLength(1);
  const archive = await repo.exportData(cid);
  for (const fields of [{ text: "灯灭了。" }, { extra: "内部文字" }, { session_revision: 0 },
    { session_revision: accepted.snapshot.session_revision + 1 }, { block_id: state.latest_blocks[0]!.block_id },
    { candidate_id: "unknown_candidate" }, { text }]) {
    const copy = structuredClone(archive);
    const row = copy.tables.branches[0]!.value as BranchRow;
    Object.assign(row.expression_revisions![0]!,fields);
    await expect(repo.importData(copy,"forged")).rejects.toThrow();
  }
  expect(await game.listCampaigns()).toHaveLength(1);
  const candidate = await repo.transaction(tx => tx.get<CandidateRow>("candidates",cid,block.candidate_id));
  expect(candidate?.blocks.at(-1)).toEqual(block);
});

it("preserves significant punctuation, number spacing and word boundaries", () => {
  expect(sameExpression("窗前，灯亮着。","窗前,\n灯亮着.")).toBe(true);
  for (const [before,after] of [["1。2","1.2"],["1 2","12"],["1.2","1 .2"],["stand by","standby"],["她答应了？","她答应了。"],
    ["她说到了渡口。","她说了渡口。"],["她说：“去。”","她说：”去。“"]]) {
    expect(sameExpression(before!,after!)).toBe(false);
  }
});

it("versions an equivalent direct-speech attribution while preserving the exact authored R1 question", async () => {
  const fixed = "那你也记得，那时你怎样待我的吗？";
  const original = "她说：“" + fixed + "”";
  const changed = "她说道：「" + fixed + "」";
  const { game,start,contexts } = await boot(prose(original));
  const state = await act(game,start,"我听她问。");
  const cid = state.campaign_id;
  const line = state.latest_blocks.at(-1)!;
  const request = await game.submitCommand(cid,revise(state,changed,line.block_id));
  if (!request.ok) throw new Error(request.error.code);
  expect(request.snapshot).toMatchObject({ branch_id: state.branch_id, state_version: state.state_version });
  expect(request.snapshot.latest_blocks.at(-1)).toEqual({ ...line, text: changed });
  expect(await game.submitCommand(cid,revise(request.snapshot,changed.replace("？","?"),line.block_id)))
    .toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(contexts).toHaveLength(1);
  expect((await game.listBranches(cid))).toHaveLength(1);
});
