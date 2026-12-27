import { migration016 } from "../../migrations/016-story-v28-2";
import { migration015 } from "../../migrations/015-story-v28-1";
import type { SaveArchiveBundle } from "@xueluo/contracts";
import type { SqliteDriver, SqliteTx } from "@xueluo/contracts/ports";
import { migration001, storageTables, type StorageTable } from "../../migrations/001-story-storage";
import { migration002 } from "../../migrations/002-content-release";
import { migration003 } from "../../migrations/003-campaign-activity";
import { migration004 } from "../../migrations/004-fate-roll";
import { migration005 } from "../../migrations/005-story-v20";
import { migration006 } from "../../migrations/006-story-v22";
import { migration007 } from "../../migrations/007-story-v22-8";
import { migration008 } from "../../migrations/008-story-v23-3";
import { migration009 } from "../../migrations/009-story-v23-4";
import { migration010 } from "../../migrations/010-story-v24-1";
import { migration011 } from "../../migrations/011-story-v24-5";
import { migration012 } from "../../migrations/012-story-v25-1";
import { migration013 } from "../../migrations/013-story-v26-5";
import { migration014 } from "../../migrations/014-story-v27-0";
import { legacyStoryReleases, sourceInventory, storyVersion } from "../retrieval/manifest";
import { parseArchive, type ArchiveData } from "./archive";
import { identifier, object, remapCampaign, type RecordValue } from "./records";
import { StoryTransaction, type Entry } from "./transaction";
import { updateOperationDisplays } from "./legacy-display.js";

export { StoryTransaction } from "./transaction";
export type { ArchiveData, StorageTable };

const latestMigration = 16;
const pendingMigrations = new WeakMap<SqliteDriver, Promise<void>>();
// Both directions use deferred foreign keys. Inserting candidates last makes SQLite
// re-read every turn's growing parent_history twice for every candidate.
const importOrder: StorageTable[] = ["branches", "candidates",
  ...storageTables.filter(table => table !== "branches" && table !== "candidates")];

async function verifyLegacyRelease(db: SqliteTx, version: keyof typeof legacyStoryReleases): Promise<void> {
  const [release] = await db.query<{ content_hash: string }>(
    "SELECT content_hash FROM xl_story_releases WHERE story_version=?", [version]);
  if (release?.content_hash !== legacyStoryReleases[version]) throw new Error("Story content version mismatch");
}

export class SqliteRepository {
  constructor(private readonly driver: SqliteDriver) {}

  initialize(): Promise<void> {
    // A same-driver hot reload must not toggle foreign keys during another initialization.
    const pending = pendingMigrations.get(this.driver);
    if (pending) return pending;
    const migration = this.initializeStorage().finally(() => pendingMigrations.delete(this.driver));
    pendingMigrations.set(this.driver, migration);
    return migration;
  }

  private async initializeStorage(): Promise<void> {
    await this.driver.exec("PRAGMA foreign_keys = ON");
    const [pragma] = await this.driver.query<{foreign_keys: number}>("PRAGMA foreign_keys");
    if (pragma?.foreign_keys !== 1) throw new Error("SQLite foreign keys are required");
    // Hash the pinned content manifest, not a reconstructed source ZIP. Source verification
    // independently checks the files' bytes against the per-file hashes in this inventory.
    const manifest = sourceInventory.map(file => [file.path, file.size, file.sha256]);
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
    const contentHash = Array.from(digest, byte => byte.toString(16).padStart(2,"0")).join("");
    await this.driver.exec("CREATE TABLE IF NOT EXISTS xl_migrations (version INTEGER PRIMARY KEY)");
    const existing = await this.driver.query<{version: number}>("SELECT version FROM xl_migrations ORDER BY version");
    const needsRebuild = existing.length < latestMigration;
    try {
      if (needsRebuild) await this.driver.exec("PRAGMA foreign_keys = OFF");
      await this.driver.transaction(async db => {
        const versions = await db.query<{version: number}>("SELECT version FROM xl_migrations ORDER BY version");
        if (versions.length > latestMigration || versions.some((row, index) => row.version !== index+1)) {
          throw new Error("Unsupported SQLite storage version");
        }
        if (versions.length < latestMigration) {
          const [mode] = await db.query<{ foreign_keys: number }>("PRAGMA foreign_keys");
          if (mode?.foreign_keys !== 0) throw new Error("SQLite must suspend foreign keys for the campaign table rebuild");
        }
        if (versions.length === 0) {
          for (const sql of migration001) await db.exec(sql);
          await db.run("INSERT INTO xl_migrations(version) VALUES (1)");
        }
        if (versions.length < 2) {
          await db.exec(migration002);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v19.0", legacyStoryReleases["v19.0"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (2)");
        }
        if (versions.length < 3) {
          for (const sql of migration003) await db.exec(sql);
          await db.run("INSERT INTO xl_migrations(version) VALUES (3)");
        }
        if (versions.length < 4) {
          for (const sql of migration004) await db.exec(sql);
          await db.run("INSERT INTO xl_migrations(version) VALUES (4)");
        }
        if (versions.length < 5) {
          await verifyLegacyRelease(db, "v19.0");
          for (const sql of migration005) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v20.0", legacyStoryReleases["v20.0"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (5)");
        }
        if (versions.length < 6) {
          await verifyLegacyRelease(db, "v20.0");
          for (const sql of migration006) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v22.0", legacyStoryReleases["v22.0"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (6)");
        }
        if (versions.length < 7) {
          await verifyLegacyRelease(db, "v22.0");
          for (const sql of migration007) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v22.8", legacyStoryReleases["v22.8"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (7)");
        }
        if (versions.length < 8) {
          await verifyLegacyRelease(db, "v22.8");
          for (const sql of migration008) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v23.3", legacyStoryReleases["v23.3"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (8)");
        }
        if (versions.length < 9) {
          await verifyLegacyRelease(db, "v23.3");
          for (const sql of migration009) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v23.4", legacyStoryReleases["v23.4"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (9)");
        }
        if (versions.length < 10) {
          await verifyLegacyRelease(db, "v23.4");
          for (const sql of migration010) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v24.1", legacyStoryReleases["v24.1"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (10)");
        }
        if (versions.length < 11) {
          await verifyLegacyRelease(db, "v24.1");
          for (const sql of migration011) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v24.5", legacyStoryReleases["v24.5"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (11)");
        }
        if (versions.length < 12) {
          await verifyLegacyRelease(db, "v24.5");
          for (const sql of migration012) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v25.1", legacyStoryReleases["v25.1"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (12)");
        }
        if (versions.length < 13) {
          await verifyLegacyRelease(db, "v25.1");
          for (const sql of migration013) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",
            ["v26.5", legacyStoryReleases["v26.5"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (13)");
        }
        if (versions.length < 14) {
          await verifyLegacyRelease(db, "v26.5");
          for (const sql of migration014) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)", ["v27.0", legacyStoryReleases["v27.0"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (14)");
        }
        if (versions.length < 15) {
          await verifyLegacyRelease(db, "v27.0");
          for (const sql of migration015) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)", ["v28.1", legacyStoryReleases["v28.1"]]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (15)");
          if ((await db.query("PRAGMA foreign_key_check")).length) throw new Error("Foreign key check failed after migration");
        }
        if (versions.length < 16) {
          await verifyLegacyRelease(db, "v28.1");
          for (const sql of migration016) await db.exec(sql);
          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)", [storyVersion, contentHash]);
          await db.run("INSERT INTO xl_migrations(version) VALUES (16)");
          if ((await db.query("PRAGMA foreign_key_check")).length) throw new Error("Foreign key check failed after migration");
        }
        if (await new StoryTransaction(db).contentHash() !== contentHash) throw new Error("Story content version mismatch");
      });
    } finally {
      if (needsRebuild) {
        await this.driver.exec("PRAGMA foreign_keys = ON");
        const [restored] = await this.driver.query<{foreign_keys: number}>("PRAGMA foreign_keys");
        if (restored?.foreign_keys !== 1) throw new Error("SQLite foreign keys are required");
      }
    }
  }

  transaction<T>(fn: (tx: StoryTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(db => fn(new StoryTransaction(db)));
  }

  exportData(cid: string): Promise<ArchiveData> {
    return this.transaction(async tx => {
      const campaign = await tx.getCampaign<RecordValue>(cid);
      if (!campaign) throw new Error("Campaign unavailable");
      const tables = {} as Record<StorageTable,Entry[]>;
      for (const table of storageTables) tables[table] = await tx.entries(table, cid);
      // Generation diagnostics stay in the local database, including when an archive is exported.
      tables.attempts = tables.attempts.map(({ id, value }) => {
        const { internal_reason, prompt_trace, diagnostics, ...attempt } = object(value);
        return { id, value: attempt };
      });
      const outbox = await tx.eventsAfter(cid, 0);
      const exposures = await tx.exposures(cid);
      tables.operations = updateOperationDisplays(tables.operations, tables, exposures, outbox);
      // The 0.3.0 archive stores strict scene objects. Leave derived clock fields
      // out of exported receipts. Live snapshots reconstruct them from the saved clock.
      for (const { value } of tables.operations) {
        const result = object(object(value).result);
        if (result.ok !== true) continue;
        const scene = object(object(result.snapshot).scene_meta);
        delete scene.traditional_time;
        delete scene.minute_of_day;
      }
      return {
        schema_version: 1, content_hash: await tx.contentHash(), campaign, tables, outbox, exposures,
      };
    });
  }

  async importData(raw: unknown, newCampaignId: string, sourceStoryVersion: SaveArchiveBundle["story_version"] = storyVersion): Promise<void> {
    let candidate = raw;
    const fromLegacy = sourceStoryVersion !== storyVersion;
    if (fromLegacy) {
      const envelope = object(raw);
      if (envelope.content_hash !== legacyStoryReleases[sourceStoryVersion]) {
        throw new Error("Save belongs to different story content");
      }
      const campaign = object(envelope.campaign);
      if (campaign.story_version !== sourceStoryVersion) {
        throw new Error("Invalid campaign header or story version");
      }
      const tables = object(envelope.tables);
      const rawOps = Array.isArray(tables.operations) ? tables.operations : [];
      const upgradedOps = rawOps.map((rawEntry) => {
        const entry = object(rawEntry);
        const op = object(entry.value);
        const result = object(op.result);
        if (result.ok !== true) return rawEntry;
        const snapshot = object(result.snapshot);
        if (snapshot.story_version !== sourceStoryVersion) return rawEntry;
        return {
          ...entry,
          value: { ...op, result: { ...result, snapshot: { ...snapshot, story_version: storyVersion } } },
        };
      });
      candidate = {
        ...envelope,
        campaign: { ...campaign, story_version: storyVersion },
        tables: { ...tables, operations: upgradedOps },
      };
    }
    const data = parseArchive(candidate);
    const oldId = identifier(data.campaign.campaign_id);
    identifier(newCampaignId);
    const remap = (row: unknown) => remapCampaign(row, oldId, newCampaignId);
    // An uncommitted, fresh campaign provides an isolated staging area. Deferred FKs are
    // checked on COMMIT; the driver's rollback must also cover a failed COMMIT.
    await this.transaction(async tx => {
      if (await tx.getCampaign(newCampaignId)) throw new Error("Import destination exists");
      const expectedHash = fromLegacy ? legacyStoryReleases[sourceStoryVersion] : await tx.contentHash();
      if (data.content_hash !== expectedHash) throw new Error("Save belongs to different story content");
      await tx.putCampaign(newCampaignId, { ...data.campaign, campaign_id: newCampaignId, updated_at: await tx.activityTime() });
      for (const table of importOrder) {
        for (const row of data.tables[table]) {
          await tx.put(table, newCampaignId, row.id, remap(row.value));
        }
      }
      for (const event of data.outbox) await tx.restoreOutbox(newCampaignId, remap(event));
      for (const exposure of data.exposures) {
        if (!(await tx.recordExposure(newCampaignId, exposure.asset_id, exposure.cue_id))) {
          throw new Error("Conflicting CG exposure records");
        }
      }
    });
  }
}
