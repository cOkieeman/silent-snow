import { expect, it } from "vitest";
import { SaveArchiveBundleSchema } from "@xueluo/contracts";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { ArchiveCapacityError, decodeArchive, encodeArchive } from "../../packages/engine/src/runtime/archive-codec.js";
import { loadBranch, loadCampaign } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { commitDirect } from "../../packages/engine/src/runtime/transitions.js";
import { SqliteRepository, type ArchiveData } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitState } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const encoder = new TextEncoder();

it("retains the old bytes at the exact limit and restores shortened, divergent and repeated histories", async () => {
  const ids = Array.from({ length: 32 }, (_, i) => `result_${i}`);
  const histories = [[], ids, ids.slice(0, 7), [...ids.slice(0, 6), "changed"], ids, ids, []];
  const archive: ArchiveData = {
    schema_version: 1, content_hash: "a".repeat(64), campaign: { title: "雪落无声" }, outbox: [], exposures: [],
    tables: {
      branches: [], decisions: [], jobs: [], attempts: [], candidates: [], events: [], operations: [], reading_cursors: [],
      turns: histories.map((parent_history, i) => ({ id: String(i), value: { parent_history } })),
    },
  };
  const original = encoder.encode(JSON.stringify(archive));
  const legacy = await encodeArchive(archive, original.length);
  expect(legacy).toEqual(original);
  expect(await decodeArchive(legacy.buffer)).toEqual(archive);
  const compact = await encodeArchive(archive, original.length - 1);
  expect(compact[0]).toBe(original[0]);
  expect(compact.length).toBeLessThan(original.length);
  expect(await decodeArchive(compact.buffer)).toEqual(archive);
  const compressed = await encodeArchive(archive, compact.length - 1);
  expect([...compressed.slice(0, 2)]).toEqual([0x1f, 0x8b]);
  expect(await decodeArchive(compressed.buffer)).toEqual(archive);
  expect(encoder.encode(JSON.stringify(archive))).toEqual(original);
  await expect(encodeArchive(archive, 1)).rejects.toBeInstanceOf(ArchiveCapacityError);
  await expect(decodeArchive(compressed.slice(0, -4).buffer)).rejects.toThrow();
});

it("rejects unknown encodings, impossible history references and malformed suffixes before the database import", async () => {
  for (const [history_encoding, parent_history] of [
    ["unknown", [0]], ["prefix-v1", []], ["prefix-v1", [1]], ["prefix-v1", [-1]],
    ["prefix-v1", [0.5]], ["prefix-v1", [0, 42]], ["prefix-v1", [0, ""]],
  ]) {
    const archive = { history_encoding, tables: { turns: [{ value: { parent_history } }] } };
    await expect(decodeArchive(encoder.encode(JSON.stringify(archive)).buffer)).rejects.toThrow();
  }
});

it("transfers a long campaign beyond the v1 payload limit and continues both sides of a fork", async () => {
  const source = await createSqliteSandbox();
  const target = await createSqliteSandbox();
  try {
    const sqlite = source.open();
    const initial = { ...openingState(), intro_pending: false };
    const ports = { http: offlineHttp, storySource, secrets: memorySecrets() };
    const game = await createFixtureRuntime({ ...ports, sqlite }, initial);
    const start = await game.createCampaign({ title: "长卷" });
    const cid = start.campaign_id;
    const repo = new SqliteRepository(sqlite);
    // Use the real commit path without waiting for a model job per turn.
    const forkTurn = await repo.transaction(async tx => {
      const campaign = await loadCampaign(tx, cid);
      const branch = await loadBranch(tx, cid, start.branch_id);
      let fork = "";
      for (let i = 1; i <= 1200; i++) {
        const action = command(start, { command_type: "player_action", payload: { text: "我望向远处。" } });
        const turn = await commitDirect(tx, campaign, branch, action, "narration", `第${i}回。雪落在屋檐上。`, []);
        if (i === 17) fork = turn.turn_id;
      }
      return fork;
    });
    const last = await game.getPlayerState(cid);
    const fork = await submit(game, last, { command_type: "backtrack_to_turn", payload: { turn_id: forkTurn } });
    await repo.transaction(async tx => {
      const campaign = await loadCampaign(tx, cid);
      const branch = await loadBranch(tx, cid, fork.snapshot.branch_id);
      const action = command(fork.snapshot, { command_type: "player_action", payload: { text: "我走向桥边。" } });
      await commitDirect(tx, campaign, branch, action, "narration", "桥边来了一个人。", []);
    });
    const before = await game.getPlayerState(cid);
    const [size] = await sqlite.query<{ bytes: number }>(
      "SELECT SUM(length(CAST(payload AS BLOB))) bytes FROM xl_turns WHERE campaign_id=?", [cid]);
    expect(size!.bytes).toBeGreaterThan(30_000_000);
    const options = { passphrase: "long-story-round-trip" };
    const bundle = SaveArchiveBundleSchema.parse(await game.exportSaveArchive(cid, options));
    const restored = await createFixtureRuntime({
      ...ports, sqlite: target.open(), secrets: memorySecrets(),
      narrator: { propose: async () => ({
        blocks: [{ kind: "narration", text: "雪渐渐停了。" }],
        response_point: { type: "free_action" }, events: [], sources: ["00§5.1"],
      }) },
    }, initial);
    const imported = await restored.importSaveArchive(bundle, options);
    if (!imported.ok) throw new Error(imported.error.code);
    const copy = imported.campaign_id;
    const branch = await restored.getPlayerState(copy);
    expect(branch.latest_blocks).toEqual(before.latest_blocks);
    for (const route of [start.branch_id, branch.branch_id]) {
      expect(await restored.exportNovelMarkdown(copy, route)).toBe(await game.exportNovelMarkdown(cid, route));
    }
    const continued = await submit(restored, branch, { command_type: "player_action", payload: { text: "我等等看。" } });
    const ready = await waitState(restored, copy, s => s.turn_id === continued.turn_id && s.turn_phase === "committed");
    const root = await submit(restored, ready, { command_type: "activate_branch", payload: { branch_id: start.branch_id } });
    expect(root.snapshot.latest_blocks).toEqual(last.latest_blocks);
    const next = await submit(restored, root.snapshot, { command_type: "player_action", payload: { text: "我看看天色。" } });
    await waitState(restored, copy, s => s.turn_id === next.turn_id && s.turn_phase === "committed");
  } finally {
    await Promise.all([source.dispose(), target.dispose()]);
  }
}, 60_000);
