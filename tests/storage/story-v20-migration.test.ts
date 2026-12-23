import { describe, expect, it } from "vitest";
import { createGameRuntime } from "@xueluo/engine";
import { LEGACY_STORY_VERSIONS, STORY_VERSION, SaveArchiveBundleSchema } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { migration001 } from "../../packages/engine/migrations/001-story-storage.js";
import { migration002 } from "../../packages/engine/migrations/002-content-release.js";
import { migration003 } from "../../packages/engine/migrations/003-campaign-activity.js";
import { migration004 } from "../../packages/engine/migrations/004-fate-roll.js";
import type { SqliteTx } from "@xueluo/contracts/ports";
import { migration005 } from "../../packages/engine/migrations/005-story-v20.js";
import { migration006 } from "../../packages/engine/migrations/006-story-v22.js";
import { migration007 } from "../../packages/engine/migrations/007-story-v22-8.js";
import { migration008 } from "../../packages/engine/migrations/008-story-v23-3.js";
import { migration009 } from "../../packages/engine/migrations/009-story-v23-4.js";
import { migration010 } from "../../packages/engine/migrations/010-story-v24-1.js";
import { migration011 } from "../../packages/engine/migrations/011-story-v24-5.js";
import { migration012 } from "../../packages/engine/migrations/012-story-v25-1.js";
import { migration015 } from "../../packages/engine/migrations/015-story-v28-1.js";
import { migration014 } from "../../packages/engine/migrations/014-story-v27-0.js";
import { migration013 } from "../../packages/engine/migrations/013-story-v26-5.js";
import { isGateOpening } from "../../packages/engine/src/retrieval/index.js";
import { legacyStoryReleases } from "../../packages/engine/src/retrieval/manifest.js";
import { SqliteRepository, type ArchiveData } from "../../packages/engine/src/storage/index.js";
import { calendarFor, compareStoryMoments, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { closedDayFor, storyStageFor } from "../../packages/engine/src/domain/story-stage.js";
import { loadBranch, loadCampaign } from "../../packages/engine/src/runtime/projection.js";
import { sha256 } from "../../packages/engine/src/runtime/save-archive.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { commitDirect } from "../../packages/engine/src/runtime/transitions.js";
import { command, historicalGateOpening, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const encoder = new TextEncoder();
type LegacyVersion = typeof LEGACY_STORY_VERSIONS[number];
const lastLegacyMigration = { "v19.0": 4, "v20.0": 5, "v22.0": 6, "v22.8": 7, "v23.3": 8, "v23.4": 9, "v24.1": 10, "v24.5": 11, "v25.1": 12, "v26.5": 13, "v27.0": 14, "v28.1": 15 } as const;

async function installLegacySchema(db: SqliteTx, version: LegacyVersion) {
  await db.exec("CREATE TABLE xl_migrations (version INTEGER PRIMARY KEY)");
  const migrations = [migration001, [migration002], migration003, migration004, migration005, migration006, migration007, migration008, migration009, migration010, migration011, migration012, migration013, migration014, migration015];
  const releases = new Map<number, LegacyVersion>([[2, "v19.0"], [5, "v20.0"], [6, "v22.0"], [7, "v22.8"], [8, "v23.3"], [9, "v23.4"], [10, "v24.1"], [11, "v24.5"], [12, "v25.1"], [13, "v26.5"], [14, "v27.0"], [15, "v28.1"]]);
  for (const [index, statements] of migrations.slice(0, lastLegacyMigration[version]).entries()) {
    const number = index + 1;
    for (const sql of statements) await db.exec(sql);
    const release = releases.get(number);
    if (release) {
      await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
        [release, legacyStoryReleases[release]]);
    }
    await db.run("INSERT INTO xl_migrations(version) VALUES (?)", [number]);
  }
}

function asLegacyArchive(archive: ArchiveData, version: LegacyVersion): ArchiveData {
  return {
    ...archive,
    content_hash: legacyStoryReleases[version],
    campaign: { ...archive.campaign, story_version: version },
    tables: { ...archive.tables, operations: archive.tables.operations.map(entry => {
      const op = entry.value as { result: { ok: boolean; snapshot: Record<string, unknown> } };
      if (!op.result.ok) return entry;
      const { unlocked_map_asset_ids, ...oldSnapshot } = op.result.snapshot;
      return { ...entry, value: { ...op, result: { ...op.result, snapshot: { ...oldSnapshot, story_version: version } } } };
    }) },
  };
}

async function sealLegacyArchive(rawPayload: unknown, passphrase: string, version: LegacyVersion) {
  const plain = encoder.encode(JSON.stringify(rawPayload));
  const header = crypto.getRandomValues(new Uint8Array(29));
  header[0] = 1;
  const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: header.slice(1, 17), iterations: 310_000, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: header.slice(17), additionalData: encoder.encode(`xueluo/full-save/v1/${version}`) },
    key,
    plain,
  ));
  const packet = new Uint8Array(header.length + cipher.length);
  packet.set(header);
  packet.set(cipher, header.length);
  let binary = "";
  for (let i = 0; i < packet.length; i += 8192) {
    binary += String.fromCharCode(...packet.subarray(i, i + 8192));
  }
  return SaveArchiveBundleSchema.parse({
    format_version: 1,
    story_version: version,
    checksum: await sha256(packet),
    payload: btoa(binary),
  });
}

describe(`legacy SQLite and encrypted archive upgrades to ${STORY_VERSION}`, () => {
  it.each(LEGACY_STORY_VERSIONS)("upgrades an existing %s database with intact FKs, operations and exposures", async version => {
    const sandbox = await createSqliteSandbox();
    try {
      // Populate a separate file using the exact legacy schema chain and existing campaign records.
      const setupDriver = sandbox.open();
      const secrets = memorySecrets();
      const setupRuntime = await createGameRuntime({ sqlite: setupDriver, http: offlineHttp, secrets, storySource });
      const created = await setupRuntime.createCampaign({ title: "旧版手卷" });
      const skipCmd = command(created, { command_type: "skip_intro", payload: {} });
      const skipped = await setupRuntime.submitCommand(created.campaign_id, skipCmd);
      if (!skipped.ok) throw new Error(skipped.error.code);
      const usesManuscriptOpening = lastLegacyMigration[version] >= 6;
      const historicalOpening = usesManuscriptOpening
        ? historicalGateOpening(version)
        : "旧档正文：你前头还有几个人，尚未轮到你。";
      await setupDriver.run("UPDATE xl_candidates SET payload=json_set(payload,'$.blocks[0].text',?) WHERE campaign_id=? AND id=?",
        [historicalOpening, created.campaign_id, skipped.snapshot.latest_blocks[0]!.candidate_id]);
      await setupDriver.run("UPDATE xl_operations SET payload=json_set(payload,'$.result.snapshot.latest_blocks[0].text',?) WHERE campaign_id=? AND id=?",
        [historicalOpening, created.campaign_id, skipCmd.operation_id]);
      await setupDriver.run(
        "INSERT INTO xl_exposures(campaign_id, asset_id, cue_id) VALUES (?,?,?)",
        [created.campaign_id, "cg_01", "legacy_cue_1"],
      );
      const snapshotExport = await new SqliteRepository(setupDriver).exportData(created.campaign_id);
      expect(snapshotExport.content_hash).toBe("051c8e1242fd555b086e63e8f863dcff4f55715b43560df151074cfbce7a7211");
      await setupDriver.close();

      const legacy = asLegacyArchive(snapshotExport, version);
      const legacyBox = await createSqliteSandbox();
      try {
        const legacyDriver = legacyBox.open();
        await legacyDriver.exec("PRAGMA foreign_keys = OFF");
        await legacyDriver.transaction(async db => {
          await installLegacySchema(db, version);
          await db.run("INSERT INTO xl_campaigns(rowid,id,payload) VALUES (73,?,?)",
            [created.campaign_id, JSON.stringify(legacy.campaign)]);
          for (const [table, rows] of Object.entries(legacy.tables)) {
            for (const row of rows) {
              await db.run(`INSERT INTO xl_${table}(campaign_id,id,payload) VALUES (?,?,?)`,
                [created.campaign_id, row.id, JSON.stringify(row.value)]);
            }
          }
          for (const ev of snapshotExport.outbox) {
            await db.run("INSERT INTO xl_outbox(campaign_id,cursor,payload) VALUES (?,?,?)",
              [created.campaign_id, ev.cursor, JSON.stringify(ev)]);
          }
          for (const exp of snapshotExport.exposures) {
            await db.run("INSERT INTO xl_exposures(campaign_id,asset_id,cue_id) VALUES (?,?,?)",
              [created.campaign_id, exp.asset_id, exp.cue_id]);
          }
        });
        await legacyDriver.close();

        const upgradedDriver = legacyBox.open();
        const upgradedRepo = new SqliteRepository(upgradedDriver);
        const releaseOrder = [...LEGACY_STORY_VERSIONS, STORY_VERSION];
        if (lastLegacyMigration[version] >= 6) {
          const nextMigration = lastLegacyMigration[version] + 1;
          upgradedDriver.setFaultHook(({ phase, operation, sql }) => {
            if (phase === "before" && operation === "run" && sql?.includes(`xl_migrations(version) VALUES (${nextMigration})`)) {
              throw new Error("Interrupted story migration");
            }
          });
          await expect(upgradedRepo.initialize()).rejects.toThrow("Interrupted story migration");
          upgradedDriver.setFaultHook();
          expect(await upgradedDriver.query("SELECT json_extract(payload,'$.story_version') AS version FROM xl_campaigns"))
            .toEqual([{ version }]);
          expect(await upgradedDriver.query("SELECT json_extract(payload,'$.result.snapshot.story_version') AS version FROM xl_operations WHERE id=?",
            [skipCmd.operation_id])).toEqual([{ version }]);
          expect(await upgradedDriver.query("SELECT MAX(version) AS version FROM xl_migrations"))
            .toEqual([{ version: lastLegacyMigration[version] }]);
          expect(await upgradedDriver.query("SELECT story_version FROM xl_story_releases WHERE story_version=?",
            [releaseOrder[releaseOrder.indexOf(version) + 1]!])).toEqual([]);
          expect(await upgradedDriver.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
        }
        const [upgradedRuntime] = await Promise.all([
          createGameRuntime({ sqlite: upgradedDriver, http: offlineHttp, secrets, storySource }),
          upgradedRepo.initialize(),
        ]);
        expect(await upgradedRepo.exportData(created.campaign_id)).toEqual(snapshotExport);
        if (version === "v27.0" || version === "v28.1") {
          expect(await upgradedDriver.query("SELECT rowid AS original_row FROM xl_campaigns WHERE id=?", [created.campaign_id]))
            .toEqual([{ original_row: 73 }]);
        }
        expect(await upgradedDriver.query("PRAGMA foreign_key_check")).toEqual([]);
        expect(await upgradedDriver.query("SELECT MAX(version) AS version FROM xl_migrations")).toEqual([{ version: 16 }]);
        expect(await upgradedDriver.query("SELECT json_extract(payload,'$.result.snapshot.story_version') AS version FROM xl_operations WHERE id=?",
          [skipCmd.operation_id])).toEqual([{ version: STORY_VERSION }]);
        await expect(upgradedDriver.run("UPDATE xl_campaigns SET payload=json_set(payload,'$.story_version',?) WHERE id=?",
          [version, created.campaign_id])).rejects.toThrow(/CHECK constraint failed/u);
        const [fk] = await upgradedDriver.query<{ foreign_keys: number }>("PRAGMA foreign_keys");
        expect(fk?.foreign_keys).toBe(1);

        const campaigns = await upgradedRuntime.listCampaigns();
        expect(campaigns).toHaveLength(1);
        expect(campaigns[0]).toMatchObject({
          campaign_id: created.campaign_id,
          title: "旧版手卷",
          story_version: STORY_VERSION,
        });

        const state = await upgradedRuntime.getPlayerState(created.campaign_id);
        expect(state.story_version).toBe(STORY_VERSION);
        expect(state.intro_pending).toBe(false);
        expect(state.latest_blocks[0]?.text).toBe(historicalOpening);
        if (usesManuscriptOpening) expect(isGateOpening(state.latest_blocks[0]!.text)).toBe(true);
        expect(state.seen_cg_asset_ids).toEqual(["cg_01"]);

        // Replaying the idempotent command from before upgrade still returns a valid current snapshot.
        const replayed = await upgradedRuntime.submitCommand(created.campaign_id, skipCmd);
        expect(replayed).toMatchObject({ ok: true, snapshot: { story_version: STORY_VERSION } });

        // New campaigns and updates to migrated campaigns still obey the constraints.
        const fresh = await upgradedRuntime.createCampaign({ title: "新开手卷" });
        expect(fresh.story_version).toBe(STORY_VERSION);
        await expect(upgradedRuntime.renameCampaign(created.campaign_id, "续写手卷")).resolves.toMatchObject({
          title: "续写手卷",
          story_version: STORY_VERSION,
        });
      } finally {
        await legacyBox.dispose();
      }
    } finally {
      await sandbox.dispose();
    }
  });

  it.each(LEGACY_STORY_VERSIONS)("rejects an altered %s release fingerprint without partially migrating", async version => {
    const sandbox = await createSqliteSandbox();
    try {
      const driver = sandbox.open();
      await driver.exec("PRAGMA foreign_keys = OFF");
      await driver.transaction(async db => {
        await installLegacySchema(db, version);
        await db.run("UPDATE xl_story_releases SET content_hash=? WHERE story_version=?", ["f".repeat(64), version]);
      });
      await expect(new SqliteRepository(driver).initialize()).rejects.toThrow("Story content version mismatch");
      expect(await driver.query("SELECT MAX(version) AS version FROM xl_migrations"))
        .toEqual([{ version: lastLegacyMigration[version] }]);
      const [fk] = await driver.query<{ foreign_keys: number }>("PRAGMA foreign_keys");
      expect(fk?.foreign_keys).toBe(1);
    } finally {
      await sandbox.dispose();
    }
  });

  it.each(LEGACY_STORY_VERSIONS)("imports an encrypted %s archive and rejects its forged hash", async version => {
    const sandbox = await createSqliteSandbox();
    try {
      const driver = sandbox.open();
      const secrets = memorySecrets();
      const runtime = await createGameRuntime({ sqlite: driver, http: offlineHttp, secrets, storySource });
      const created = await runtime.createCampaign({ title: "旧档导入测试" });
      const skipCmd = command(created, { command_type: "skip_intro", payload: {} });
      await runtime.submitCommand(created.campaign_id, skipCmd);

      const exported = await new SqliteRepository(driver).exportData(created.campaign_id);
      const legacyPlain = asLegacyArchive(exported, version);
      const passphrase = "test-archive-passphrase";
      const validLegacyBundle = await sealLegacyArchive(legacyPlain, passphrase, version);
      const report = await runtime.importSaveArchive(validLegacyBundle, { passphrase });
      expect(report.ok).toBe(true);
      if (report.ok) {
        const importedState = await runtime.getPlayerState(report.campaign_id);
        expect(importedState.story_version).toBe(STORY_VERSION);
        expect(importedState.title).toBe("旧档导入测试");
        expect(importedState.intro_pending).toBe(false);
        expect(await driver.query("PRAGMA foreign_key_check")).toEqual([]);
        expect((await runtime.exportSaveArchive(report.campaign_id, { passphrase })).story_version).toBe(STORY_VERSION);
        const replayed = await runtime.submitCommand(report.campaign_id, { ...skipCmd, campaign_id: report.campaign_id });
        expect(replayed).toMatchObject({ ok: true, snapshot: { campaign_id: report.campaign_id, story_version: STORY_VERSION } });
      }

      const forgedLegacyBundle = await sealLegacyArchive(
        { ...legacyPlain, content_hash: "0".repeat(64) },
        passphrase, version,
      );
      const rejected = await runtime.importSaveArchive(forgedLegacyBundle, { passphrase });
      expect(rejected).toMatchObject({ ok: false, error: { code: "INVALID_ARCHIVE" } });
      expect(await runtime.listCampaigns()).toHaveLength(2);
    } finally {
      await sandbox.dispose();
    }
  });

  it("resumes the v26.5 reconciliation outside Beijing after encrypted import and restart without assuming sleep", async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const sqlite = sandbox.open();
      const ports = { http: offlineHttp, secrets: memorySecrets(), storySource };
      const seed = internalFixtures.S02.initial_state;
      const place = "永定门外的茶棚";
      const question = "往后，你也愿意同我在这里住下来么？";
      const privateNote = "两人已出京，在茶棚谈及往后的日子。";
      const firstAction = "我把那封旧信摊在桌上，听她说。";
      const game = await createFixtureRuntime({ ...ports, sqlite, narrator: {
        async propose() {
          return {
            blocks: [{ kind: "dialogue", speaker: "pianpian", text: question }], events: [], sources: [],
            ruling: { notes: [privateNote] }, response_point: { type: "npc_question_pending", question },
          };
        },
      } }, {
        ...seed, location: "outside_beijing", scene: { ...seed.scene, location_label: place }, cg06_doorway: false,
        ending: { ...endingFor(seed), health: "risk_resolved", left_estate: true, departed_via: "gate", together: true,
          safe_reunion: true, duoduo: "illness", duoduo_news_known: true, outcome: "HE",
          phase: "reconciliation", reconciliation: "in_progress" },
      });
      const created = await game.createCampaign({});
      const before = await submit(game, created, { command_type: "player_action", payload: { text: firstAction } });
      expect(await waitTurn(game, created.campaign_id, before.turn_id!, t => ["committed", "failed"].includes(t.phase)))
        .toMatchObject({ phase: "committed", error: null });
      const raw = asLegacyArchive(await new SqliteRepository(sqlite).exportData(created.campaign_id), "v26.5");
      expect(JSON.stringify(raw)).not.toContain('"closed_day"');
      const passphrase = "legacy-reconciliation-test";
      const imported = await game.importSaveArchive(await sealLegacyArchive(raw, passphrase, "v26.5"), { passphrase });
      if (!imported.ok) throw new Error(imported.error.code);
      await sqlite.close();

      const reopened = sandbox.open();
      const contexts: StoryContext[] = [];
      const resumed = await createFixtureRuntime({ ...ports, sqlite: reopened, narrator: {
        async propose(context) {
          contexts.push(context);
          return {
            blocks: [{ kind: "dialogue", speaker: "pianpian", text: "那明早，咱们一道去理屋后的柴。" }],
            events: [], sources: [], ruling: { ending: { phase: "afterword" } }, response_point: { type: "continue_allowed" },
          };
        },
      } }, openingState());
      const pending = await resumed.getPlayerState(imported.campaign_id);
      expect(pending).toMatchObject({
        story_version: STORY_VERSION, scene_meta: { location_label: place }, ending: { outcome: "HE", phase: "reconciliation" },
        response_point: { type: "npc_question_pending", question },
      });
      const reply = await submit(resumed, pending, { command_type: "player_action", payload: { text: "我也想留下来。" } });
      expect(await waitTurn(resumed, imported.campaign_id, reply.turn_id!, t => ["committed", "failed"].includes(t.phase)))
        .toMatchObject({ phase: "committed", error: null });
      expect(contexts).toHaveLength(1);
      const { state, history } = contexts[0]!;
      expect(state.location).toBe("outside_beijing");
      expect(state.host?.notes).toContain(privateNote);
      expect(state.host?.closed_day).toBeUndefined();
      expect([storyStageFor(state), closedDayFor(state)]).toEqual([16, 9]);
      expect(history.map(block => block.text)).toEqual([firstAction, question]);
      const after = await resumed.getPlayerState(imported.campaign_id);
      expect(after).toMatchObject({ scene_meta: { location_label: place }, ending: { outcome: "HE", phase: "afterword" } });
      expect(JSON.stringify([pending, after])).not.toContain(privateNote);
      expect(await reopened.query("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      await sandbox.dispose();
    }
  });

  it("imports a v23.4 wall sighting and preserves the old event, receipt and branch knowledge on replay", async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const sqlite = sandbox.open();
      const start = openingState();
      const clock = storyMoment(2, 14, 12);
      const game = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource }, {
        ...start, intro_pending: false, gate_queue: false, location: "city_street",
        scene: { ...describeStoryMoment(clock), location_label: "主府外街" }, calendar: { ...calendarFor(start), clock },
      });
      const created = await game.createCampaign({});
      const repo = new SqliteRepository(sqlite);
      const event = { type: "wall_discovered" } as const;
      const action = command(created, { command_type: "player_action", payload: { text: "我看一眼墙脚。" } });
      const sighting = await repo.transaction(async tx => {
        const campaign = await loadCampaign(tx, created.campaign_id);
        const branch = await loadBranch(tx, campaign.campaign_id, campaign.active_branch_id);
        return commitDirect(tx, campaign, branch, action, "narration", "你看见墙下的砖缝，转身离开。", [event]);
      });
      const seen = await game.getPlayerState(created.campaign_id);
      const ack = command(seen, { command_type: "activate_branch", payload: { branch_id: seen.branch_id } });
      expect((await game.submitCommand(created.campaign_id, ack)).ok).toBe(true);
      const raw = asLegacyArchive(await repo.exportData(created.campaign_id), "v23.4");
      const passphrase = "legacy-wall-test";
      const result = await game.importSaveArchive(await sealLegacyArchive(raw, passphrase, "v23.4"), { passphrase });
      if (!result.ok) throw new Error(result.error.code);
      const imported = await game.getPlayerState(result.campaign_id);
      const maps = ["map_mansion_perimeter"];
      expect(imported.unlocked_map_asset_ids).toEqual(maps);
      expect(await game.submitCommand(result.campaign_id, { ...ack, campaign_id: result.campaign_id }))
        .toMatchObject({ ok: true, snapshot: { unlocked_map_asset_ids: maps } });
      const fork = await game.submitCommand(result.campaign_id, command(imported,
        { command_type: "backtrack_to_turn", payload: { turn_id: sighting.turn_id } }));
      if (!fork.ok) throw new Error(fork.error.code);
      const branch = await repo.transaction(tx => loadBranch(tx, result.campaign_id, fork.snapshot.branch_id));
      expect(branch.state.calendar?.wall).toEqual({ site: "main_residence", discovered_at: clock });
      expect(branch.state.mansion).toBeUndefined();
      expect(fork.snapshot.unlocked_map_asset_ids).toEqual(maps);
      const exported = await repo.exportData(result.campaign_id);
      expect(exported.tables.candidates.map(row => row.value)).toContainEqual(expect.objectContaining({ events: [event] }));
    } finally {
      await sandbox.dispose();
    }
  });

  it("replays an archived v22.8 temple receipt with the current label and its original prose and events", async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const sqlite = sandbox.open();
      const game = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource },
        { ...openingState(), intro_pending: false });
      const created = await game.createCampaign({});
      const repo = new SqliteRepository(sqlite);
      const oldLabel = "痘神庙东偏院观察院";
      const originalProse = "到了痘神庙东偏院观察院，车夫把车慢慢停下。";
      const event = { type: "scene_moved", location: "observation_ward", method: "observation_transfer", location_label: oldLabel } as const;
      await repo.transaction(async tx => {
        const campaign = await loadCampaign(tx, created.campaign_id);
        const branch = await loadBranch(tx, campaign.campaign_id, campaign.active_branch_id);
        await commitDirect(tx, campaign, branch, command(created, { command_type: "player_action", payload: { text: "我上车。" } }),
          "narration", originalProse, [event]);
      });
      const atWard = await game.getPlayerState(created.campaign_id);
      const checkpoint = command(atWard, { command_type: "activate_branch", payload: { branch_id: atWard.branch_id } });
      const receipt = await game.submitCommand(created.campaign_id, checkpoint);
      if (!receipt.ok) throw new Error(receipt.error.code);
      const inspection = { type: "calendar_milestone", milestone: "observation_inspected" } as const;
      await repo.transaction(async tx => {
        const campaign = await loadCampaign(tx, created.campaign_id);
        const branch = await loadBranch(tx, campaign.campaign_id, campaign.active_branch_id);
        const minutes = compareStoryMoments(storyMoment(2, 13, 7), calendarFor(branch.state).clock);
        await commitDirect(tx, campaign, branch, command(atWard, { command_type: "player_action", payload: { text: "我留在铺上。" } }),
          "narration", "看院人来过，已在簿上记下了今晨的病相。", [{ type: "story_time_advanced", minutes }, inspection]);
      });
      const legacy = asLegacyArchive(await repo.exportData(created.campaign_id), "v22.8");
      const historical = legacy.tables.operations.find(entry => entry.id === checkpoint.operation_id)!;
      const op = historical.value as { result: { snapshot: { scene_meta: { location_label: string } } } };
      op.result.snapshot.scene_meta.location_label = oldLabel;
      const passphrase = "test-legacy-temple";
      const imported = await game.importSaveArchive(await sealLegacyArchive(legacy, passphrase, "v22.8"), { passphrase });
      if (!imported.ok) throw new Error(imported.error.code);
      const replay = await game.submitCommand(imported.campaign_id, { ...checkpoint, campaign_id: imported.campaign_id });
      expect(replay).toMatchObject({ ok: true, snapshot: {
        scene_meta: { location_label: "痘神庙后殿" }, latest_blocks: [{ text: originalProse }],
      } });
      const exported = await repo.exportData(imported.campaign_id);
      expect(exported.tables.candidates.map(row => row.value)).toContainEqual(expect.objectContaining({
        events: [expect.objectContaining({ type: "story_time_advanced" }), inspection],
      }));
      expect(exported.tables.candidates.map(row => row.value)).toContainEqual(expect.objectContaining({
        blocks: [expect.objectContaining({ text: originalProse })], events: [event],
      }));
    } finally {
      await sandbox.dispose();
    }
  });

  it(`retains a committed v22.0 March onset when importing and branching in ${STORY_VERSION}`, async () => {
    const sandbox = await createSqliteSandbox();
    try {
      const sqlite = sandbox.open();
      const clock = storyMoment(3, 6, 8);
      const opening = openingState();
      const game = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource }, {
        ...opening, intro_pending: false, gate_queue: false, location: "city_street",
        scene: { ...describeStoryMoment(clock), location_label: "京城街面" },
        calendar: { ...calendarFor(opening), clock, milestones: { pianpian_original_action_completed: storyMoment(2, 15, 20) } },
      });
      const created = await game.createCampaign({ title: "保留旧档三月起病" });
      const repo = new SqliteRepository(sqlite);
      // Write an already approved historical event, without going through the v22.8 proposal policy.
      const original = await repo.transaction(async tx => {
        const campaign = await loadCampaign(tx, created.campaign_id);
        const branch = await loadBranch(tx, campaign.campaign_id, campaign.active_branch_id);
        const action = command(created, { command_type: "player_action", payload: { text: "我看向街口。" } });
        return commitDirect(tx, campaign, branch, action, "narration", "街口一阵马蹄响。", [
          { type: "calendar_milestone", milestone: "doduo_onset" },
        ]);
      });
      const raw = asLegacyArchive(await repo.exportData(created.campaign_id), "v22.0");
      const passphrase = "test-legacy-march";
      const report = await game.importSaveArchive(await sealLegacyArchive(raw, passphrase, "v22.0"), { passphrase });
      if (!report.ok) throw new Error(report.error.code);
      const imported = await game.getPlayerState(report.campaign_id);
      expect(imported.latest_blocks[0]?.text).toBe("街口一阵马蹄响。");
      const forked = await game.submitCommand(report.campaign_id,
        command(imported, { command_type: "backtrack_to_turn", payload: { turn_id: original.turn_id } }));
      if (!forked.ok) throw new Error(forked.error.code);
      const fork = await repo.transaction(tx => loadBranch(tx, report.campaign_id, forked.snapshot.branch_id));
      expect(fork.state.calendar?.milestones.doduo_onset).toEqual(clock);
      expect(forked.snapshot.scene_meta).toEqual(imported.scene_meta);
    } finally {
      await sandbox.dispose();
    }
  });
});
