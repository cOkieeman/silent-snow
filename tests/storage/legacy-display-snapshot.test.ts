import { expect, it, vi } from "vitest";
import type { CommandResult } from "@xueluo/contracts";
import type { NarrativeProposal } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

it("recovers historical stages and CG receipts in old operation retries and sealed archive imports", async () => {
  const sandbox = await createSqliteSandbox();
  try {
    const first = sandbox.open();
    const options = {
      http: offlineHttp, storySource, secrets: memorySecrets(),
      narrator: { propose: async (): Promise<NarrativeProposal> => ({
        blocks: [{ kind: "narration", text: "她垂眸沉思。" }, { kind: "dialogue", speaker: "pianpian", text: "让我想想。" }],
        events: [], sources: [], response_point: { type: "free_action" },
        presentation: [{ kind: "pianpian_expression", expression: 6 }, { kind: "cg06", observed: "low_and_thoughtful" }],
      }) },
    };
    const state = { ...internalFixtures.S02.initial_state, cg06_doorway: true };
    const runtime = await createFixtureRuntime({ ...options, sqlite: first }, state);
    const initial = await runtime.createCampaign({});
    const cid = initial.campaign_id;
    const action = command(initial, { command_type: "player_action", payload: { text: "我等她开口。" } });
    const accepted = await runtime.submitCommand(cid, action);
    if (!accepted.ok || !accepted.turn_id) throw new Error("Action was not accepted");
    await waitTurn(runtime, cid, accepted.turn_id, turn => turn.phase === "committed");
    const before = await runtime.getPlayerState(cid);
    const cg = before.cues.find(cue => cue.channel === "cg")!;
    expect(cg.asset_id).toBe("cg_06");
    const checkpoint = { command_type: "activate_branch", payload: { branch_id: initial.branch_id } } as const;
    const beforeCommand = command(before, checkpoint);
    const beforeResult = await runtime.submitCommand(cid, beforeCommand);
    expect(await runtime.recordCgExposure(cid, { cue_id: cg.cue_id })).toEqual({ recorded: true });
    const afterCommand = command(await runtime.getPlayerState(cid), checkpoint);
    const afterResult = await runtime.submitCommand(cid, afterCommand);
    expect(beforeResult).toMatchObject({ snapshot: { stage: { character_asset_id: "char_pianpian_exp_06" }, seen_cg_asset_ids: [] } });
    expect(afterResult).toMatchObject({ snapshot: { seen_cg_asset_ids: ["cg_06"] } });
    const repo = new SqliteRepository(first);
    const legacy = await repo.exportData(cid);
    for (const entry of legacy.tables.operations) {
      const operation = entry.value as { result: Extract<CommandResult, { ok: true }> };
      const { stage, seen_cg_asset_ids, unlocked_map_asset_ids, ...old } = operation.result.snapshot;
      entry.value = { ...operation, result: { ...operation.result, snapshot: old } };
    }
    // Produce a genuine sealed container with the original 0.2.0 receipt payload.
    const exporter = vi.spyOn(SqliteRepository.prototype, "exportData").mockResolvedValueOnce(legacy);
    const bundle = await runtime.exportSaveArchive(cid).finally(() => exporter.mockRestore());
    await first.run("UPDATE xl_operations SET payload=json_remove(payload,'$.result.snapshot.stage','$.result.snapshot.seen_cg_asset_ids','$.result.snapshot.unlocked_map_asset_ids') WHERE campaign_id=?", [cid]);
    await first.close();
    const driver = sandbox.open();
    const reopened = await createFixtureRuntime({ ...options, sqlite: driver, narrator: { propose: async () => { throw new Error("Unexpected model call"); } } }, state);
    for (const [cmd, expected] of [[action, accepted], [beforeCommand, beforeResult], [afterCommand, afterResult]] as const) {
      expect(await reopened.submitCommand(cid, cmd)).toEqual(expected);
    }
    const imported = await reopened.importSaveArchive(bundle);
    if (!imported.ok) throw new Error(imported.error.code);
    for (const [cmd, exposed] of [[beforeCommand, []], [afterCommand, ["cg_06"]]] as const) {
      const result = await reopened.submitCommand(imported.campaign_id, { ...cmd, campaign_id: imported.campaign_id });
      expect(result).toMatchObject({ ok: true, snapshot: { stage: before.stage, seen_cg_asset_ids: exposed } });
    }
    // Even a genuine later exposure must not be copied into an earlier acknowledgement.
    await driver.run("UPDATE xl_operations SET payload=json_set(payload,'$.result.snapshot.seen_cg_asset_ids',json(?)) WHERE campaign_id=? AND id=?",
      ['["cg_06"]', cid, beforeCommand.operation_id]);
    expect(await reopened.submitCommand(cid, beforeCommand)).toMatchObject({ ok: false, error: { code: "STORAGE_ERROR" } });
    const forged = structuredClone(legacy);
    const entry = forged.tables.operations.find(row => row.id === beforeCommand.operation_id)!;
    entry.value = { ...(entry.value as object), result: beforeResult.ok
      ? { ...beforeResult, snapshot: { ...beforeResult.snapshot, seen_cg_asset_ids: ["cg_07"] } } : beforeResult };
    await expect(new SqliteRepository(driver).importData(forged, "invalid_display")).rejects.toThrow("Unrecorded CG");
    if (!beforeResult.ok) throw new Error("Missing historical receipt");
    entry.value = { ...(entry.value as object), result: { ...beforeResult, snapshot: {
      ...beforeResult.snapshot, unlocked_map_asset_ids: ["map_mansion_courtyard"],
    } } };
    await expect(new SqliteRepository(driver).importData(forged, "invalid_map")).rejects.toThrow("Saved player maps");
    expect(await driver.query("SELECT id FROM xl_campaigns WHERE id='invalid_map'")).toEqual([]);
  } finally { await sandbox.dispose(); }
});
