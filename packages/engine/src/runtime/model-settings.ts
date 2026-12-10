import { z } from "zod";
import type { PublicModelConfig, SaveModelConfigInput } from "@xueluo/contracts";
import type { HttpTransport, SecretStore } from "@xueluo/contracts/ports";
import { createModelService, ModelError, type ModelSettings } from "../providers/index.js";
import type { SqliteRepository, StoryTransaction } from "../storage/index.js";
import { newId } from "./records.js";

const settingsKey = "model_config";
const commitKey = "model_config_commit";
const journalKey = "xueluo.model-settings.undo";
const journalSchema = z.strictObject({
  commit: z.string().regex(/^cfg_[0-9a-f]{32}$/),
  before: z.array(z.tuple([z.string().regex(/^xueluo\.(model|extractor)\./), z.string().nullable()])).max(3),
});

export function createModelSettingsStore(repo: SqliteRepository, secrets: SecretStore, http: HttpTransport) {
  async function writeVerified(key: string, value: string | null) {
    try {
      if (value === null) await secrets.delete(key);
      else await secrets.set(key, value);
      if (await secrets.get(key) === value) return;
    } catch { /* Map platform errors without returning secret-bearing messages. */ }
    throw new ModelError("MODEL_NOT_CONFIGURED");
  }

  // Always hold the SQLite write lock while inspecting or changing the journal and its keys.
  async function recover(tx: StoryTransaction) {
    const raw = await secrets.get(journalKey);
    if (raw === null) return;
    const journal = journalSchema.parse(JSON.parse(raw));
    if (await tx.getSetting<string>(commitKey) !== journal.commit) {
      for (const [key, value] of journal.before) {
        if (await secrets.get(key) !== value) await writeVerified(key, value);
      }
    }
    await writeVerified(journalKey, null);
  }

  function read<T>(work: (settings: ModelSettings | null) => Promise<T>) {
    return repo.transaction(async tx => {
      await recover(tx);
      return work(await tx.getSetting<ModelSettings>(settingsKey));
    });
  }

  async function save(config: SaveModelConfigInput): Promise<PublicModelConfig> {
    const commit = newId("cfg_");
    let saved: PublicModelConfig;
    try {
      saved = await repo.transaction(async tx => {
        await recover(tx);
        // Let the provider apply its existing endpoint/key rules to an in-memory overlay.
        const changes = new Map<string, string | null>();
        const staging = createModelService(http, {
          get: async key => changes.has(key) ? changes.get(key)! : secrets.get(key),
          set: async (key, value) => { changes.set(key, value); },
          delete: async key => { changes.set(key, null); },
        });
        const result = await staging.save(config, await tx.getSetting<ModelSettings>(settingsKey));
        const before: [string, string | null][] = [];
        for (const [key, value] of changes) {
          const previous = await secrets.get(key);
          if (previous !== value) before.push([key, previous]);
        }
        if (before.length) {
          // Only the platform secret store ever sees the undo values.
          await writeVerified(journalKey, JSON.stringify({ commit, before }));
          for (const [key] of before) await writeVerified(key, changes.get(key)!);
        }
        const { has_api_key, has_extractor_api_key, ...settings } = result;
        await tx.putSetting(settingsKey, settings);
        await tx.putSetting(commitKey, commit);
        return result;
      });
    } catch (error) {
      // A driver may report an error after COMMIT. Determine the durable outcome first.
      const committed = await repo.transaction(async tx => {
        await recover(tx);
        if (await tx.getSetting<string>(commitKey) !== commit) return null;
        return createModelService(http, secrets).getPublic(await tx.getSetting<ModelSettings>(settingsKey));
      });
      if (committed) return committed;
      throw error;
    }
    // If cleanup is interrupted the next reader or writer finishes it under the same lock.
    await repo.transaction(recover).catch(() => undefined);
    return saved;
  }

  return { read, save, recover: () => repo.transaction(recover) };
}
