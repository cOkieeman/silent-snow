import { expect, it } from "vitest";
import { createGameRuntime } from "@xueluo/engine";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { storageTables } from "../../packages/engine/migrations/001-story-storage.js";
import { command, deferred, memorySecrets, offlineHttp, storySource } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

it("orders actual writes and preserves both story versions across a rename", async () => {
  const sandbox = await createSqliteSandbox();
  try {
    const sqlite = sandbox.open();
    const shared = { sqlite, http: offlineHttp, secrets: memorySecrets(), storySource };
    const game = await createGameRuntime(shared);
    const first = await game.createCampaign({ title: "旧卷" });
    const other = await game.createCampaign({ title: "另一局" });
    const list = await game.listCampaigns();
    expect(list.map(c => c.campaign_id)).toEqual([other.campaign_id, first.campaign_id]);
    const renamed = await game.renameCampaign(first.campaign_id, "  春日  ");
    expect(renamed.title).toBe("春日");
    expect(renamed.updated_at > list[0]!.updated_at).toBe(true);
    expect(await game.renameCampaign(first.campaign_id, "春日")).toEqual(renamed);
    await expect(game.renameCampaign(first.campaign_id, "  ")).rejects.toMatchObject({ detail: { code: "INVALID_INPUT" } });
    expect(await game.getPlayerState(first.campaign_id)).toMatchObject({
      title: "春日", state_version: first.state_version, session_revision: first.session_revision,
    });
    expect(await game.listCampaigns()).toEqual([renamed, list[0]]);
    const at = { branch_id: other.branch_id, block_id: other.latest_blocks[0]!.block_id };
    await game.saveReadingCursor(other.campaign_id, "pc", at);
    const active = await game.listCampaigns();
    expect(active[0]!.campaign_id).toBe(other.campaign_id);
    await game.saveReadingCursor(other.campaign_id, "pc", at);
    expect(await game.listCampaigns()).toEqual(active);
    const repo = new SqliteRepository(sqlite);
    const old = await repo.exportData(first.campaign_id);
    delete old.campaign.updated_at;
    await repo.importData(old, "old_import");
    expect((await game.listCampaigns())[0]).toMatchObject({ campaign_id: "old_import", title: "春日" });
    await sqlite.run("UPDATE xl_campaigns SET payload=json_remove(payload,'$.updated_at') WHERE id=?", [first.campaign_id]);
    await sqlite.exec("DROP INDEX xl_latest_campaign");
    await sqlite.exec("DROP INDEX xl_campaign_fate");
    await sqlite.exec("DROP TRIGGER xl_fate_result_immutable");
    await sqlite.exec("DROP TRIGGER xl_fate_one_insert");
    await sqlite.exec("DROP TRIGGER xl_fate_one_update");
    await sqlite.run("DELETE FROM xl_migrations WHERE version>=3");
    await sqlite.run("DELETE FROM xl_story_releases WHERE story_version<>'v19.0'");
    await repo.initialize();
    expect((await game.listCampaigns()).at(-1)).toMatchObject({campaign_id:first.campaign_id,updated_at:"1970-01-01T00:00:00.000Z"});
  } finally { await sandbox.dispose(); }
});

it("rolls back a failed deletion, removes exactly one campaign, and fences late model responses", async () => {
  const sandbox = await createSqliteSandbox();
  try {
    const sqlite = sandbox.open();
    const started = deferred<void>();
    const output = deferred<(typeof internalFixtures.S01.proposals)[number]>();
    const game = await createFixtureRuntime({
      sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => { started.resolve(); return output.promise; } },
    }, internalFixtures.S01.initial_state);
    const target = await game.createCampaign({ title: "测试删除" });
    const keeper = await game.createCampaign({ title: "保留" });
    await game.saveModelConfig({ provider:"openai_compatible", base_url:"https://example.test/v1", model:"stub", api_key:"test-only" });
    const request = command(target, {command_type:"player_action", payload:{text:"我细听前面两个人说话。"}});
    const cid = target.campaign_id;
    const accepted = await game.submitCommand(cid, request);
    expect(accepted.ok).toBe(true);
    await started.promise;
    sqlite.setFaultHook(point => {
      if (point.operation === "run" && point.phase === "before" && point.sql?.includes("DELETE FROM xl_candidates")) {
        throw new Error("Interrupted delete");
      }
    });
    await expect(game.deleteCampaign(cid)).rejects.toMatchObject({ detail: {code:"STORAGE_ERROR"} });
    sqlite.setFaultHook();
    expect((await game.getPlayerState(cid)).turn_id).toBeTruthy();
    expect(await game.deleteCampaign(cid)).toEqual({deleted:true});
    output.resolve(internalFixtures.S01.proposals[0]!);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(await game.deleteCampaign(cid)).toEqual({deleted:false});
    for (const table of [...storageTables,"exposures","outbox"]) {
      expect(await sqlite.query(`SELECT COUNT(*) AS n FROM xl_${table} WHERE campaign_id=?`,[cid])).toEqual([{n:0}]);
    }
    expect(await game.getPlayerState(keeper.campaign_id)).toEqual(keeper);
    expect(await game.getModelConfig()).toMatchObject({model:"stub",has_api_key:true});
    expect(await game.submitCommand(cid, request)).toMatchObject({ok:false,error:{code:"NOT_FOUND"}});
  } finally { await sandbox.dispose(); }
});
