import { describe, expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";

import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const campaignId = "sample1";
const branchId = "route1";

async function seed(repository: SqliteRepository) {
  await repository.initialize();
  await repository.transaction(async (tx) => {
    await tx.putCampaign(campaignId, {
      campaign_id: campaignId,
      story_version: STORY_VERSION,
      title: "存档测试",
      active_branch_id: branchId,
      session_revision: 0,
    });
    await tx.put("branches", campaignId, branchId, {
      campaign_id: campaignId, branch_id: branchId, state_version: 0,
      parent_branch_id: null, fork_turn_id: null, head_turn_id: null,
      label: "主线", history: [], pending_turn_id: null,
      base_state: internalFixtures.S01.initial_state, state: internalFixtures.S01.initial_state,
    });
  });
}

describe("D01–D04 SQLite repository", () => {
  it("keeps one campaign-level CG exposure and moves it into an independent import", async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const repository = new SqliteRepository(sandbox.open());
      await seed(repository);
      await repository.transaction(async (tx) => {
        expect(await tx.recordExposure(campaignId, "cg_06", "cue_1")).toBe(true);
        expect(await tx.recordExposure(campaignId, "cg_06", "cue_2")).toBe(false);
        expect(await tx.recordExposure(campaignId, "cg_07", "cue_1")).toBe(false);
      });

      const archive = await repository.exportData(campaignId);
      expect(archive.exposures).toEqual([{ asset_id: "cg_06", cue_id: "cue_1" }]);
      await repository.importData(archive, "imported");
      expect(await repository.transaction((tx) => tx.listExposures("imported"))).toEqual(["cg_06"]);
      expect(await repository.transaction((tx) => tx.listExposures(campaignId))).toEqual(["cg_06"]);
    } finally {
      await sandbox.dispose();
    }
  });

  it("rejects invalid references and credential injection without overwriting or partially importing", async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const driver = sandbox.open();
      const repository = new SqliteRepository(driver);
      await seed(repository);
      const baseline = await repository.exportData(campaignId);
      await repository.transaction((tx) => tx.putSetting("model_ref", { model: "stub" }));
      expect(await repository.exportData(campaignId)).toEqual(baseline);

      const badBranchReference = {
        ...baseline,
        campaign: { ...baseline.campaign, active_branch_id: "missing_branch" },
      };
      await expect(repository.importData(badBranchReference, "invalid_reference")).rejects.toThrow();
      await expect(repository.importData({ ...baseline, content_hash: "0".repeat(64) }, "foreign_story"))
        .rejects.toThrow("different story content");
      const badCredential = {
        ...baseline,
        campaign: { ...baseline.campaign, api_key: "Q_TEST_SECRET_NEVER_EXPOSE" },
      };
      await expect(repository.importData(badCredential, "invalid_credential")).rejects.toThrow();
      await expect(repository.importData(baseline, campaignId)).rejects.toThrow();

      await driver.close();
      const reopened = new SqliteRepository(sandbox.open());
      await reopened.initialize();
      expect(await reopened.exportData(campaignId)).toEqual(baseline);
      expect(await reopened.transaction((tx) => tx.listCampaigns())).toEqual([baseline.campaign]);
    } finally {
      await sandbox.dispose();
    }
  });

  it("enforces an immutable locked roll in SQLite itself", async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const driver = sandbox.open();
      const repository = new SqliteRepository(driver);
      await seed(repository);
      const original = {
        campaign_id: campaignId, branch_id: branchId, turn_id: "turn_1",
        decision_id: "decision_1", raw_roll: 14, total: 16, roll_source: "tutorial_scripted", succeeded: true,
      };
      await repository.transaction(async (tx) => {
        await tx.put("turns", campaignId, "turn_1", {
          campaign_id: campaignId, branch_id: branchId, turn_id: "turn_1",
          parent_state: internalFixtures.S01.initial_state, command: internalFixtures.S01.commands[0],
        });
        await tx.put("decisions", campaignId, "decision_1", original);
      });

      for (const mutation of [
        { raw_roll: null }, { raw_roll: 15 }, { roll_source: "standard_random" },
        { total: 17 }, { succeeded: false },
      ]) {
        await expect(repository.transaction((tx) =>
          tx.put("decisions", campaignId, "decision_1", { ...original, ...mutation }),
        )).rejects.toThrow("locked decision is immutable");
      }
      expect(await repository.transaction((tx) => tx.get("decisions", campaignId, "decision_1"))).toEqual(original);
    } finally {
      await sandbox.dispose();
    }
  });
});
