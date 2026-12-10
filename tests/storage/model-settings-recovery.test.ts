import { describe, expect, it, vi } from "vitest";
import type { HttpRequest, SecretStore } from "@xueluo/contracts/ports";
import { createGameRuntime } from "../../packages/engine/src/index.js";
import { deferred, storySource } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const initial = {
  provider: "openai_compatible", base_url: "https://writer.example.test", model: "first",
  api_key: "synthetic-writer-before", extractor_model: "reader", extractor_base_url: "https://reader.example.test",
  extractor_api_key: "synthetic-reader-before",
} as const;
const changed = { ...initial, model: "second", api_key: "synthetic-writer-after",
  extractor_api_key: "synthetic-reader-after" };
const answer = { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content: "OK" } }] }) };

async function setup() {
  const sandbox = await createSqliteSandbox();
  const db = sandbox.open();
  const values = new Map<string, string>();
  const secrets: SecretStore = {
    get: async key => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value); },
    delete: async key => { values.delete(key); },
  };
  const http = { request: vi.fn(async (_req: HttpRequest) => answer) };
  const common = { secrets, http, storySource };
  const game = await createGameRuntime({ ...common, sqlite: db });
  await game.saveModelConfig(initial);
  const reopen = () => createGameRuntime({ ...common, sqlite: sandbox.open() });
  return { sandbox, db, values, secrets, http, game, reopen };
}

describe("model settings across SQLite and the device secret store", () => {
  it.each(["second key", "settings write", "before commit", "after commit"] as const)(
    "recovers the durable pair after a fault at %s", async fault => {
      const { sandbox, db, values, secrets, http, game, reopen } = await setup();
      try {
        const originalSet = secrets.set;
        secrets.set = async (key, value) => {
          if (fault === "second key" && value === changed.extractor_api_key) throw Error("unavailable");
          await originalSet(key, value);
        };
        db.setFaultHook(p => {
          const trigger = fault === "settings write" ? p.operation === "run" && p.sql?.includes("INSERT INTO xl_settings")
            : p.operation === "commit" && fault === p.phase + " commit";
          if (trigger) { db.setFaultHook(undefined); throw Error("injected"); }
        });
        const edit = fault === "second key" ? changed : { ...changed, extractor_base_url: null, extractor_api_key: null };
        const saving = game.saveModelConfig(edit);
        if (fault === "after commit") await expect(saving).resolves.toMatchObject({ model: changed.model });
        else await expect(saving).rejects.toMatchObject({ detail: {
          code: fault === "second key" ? "MODEL_NOT_CONFIGURED" : "STORAGE_ERROR",
        } });

        const reopened = await reopen();
        const applied = fault === "after commit";
        expect((await reopened.getModelConfig()).model).toBe(applied ? changed.model : initial.model);
        expect(await reopened.testModelConnection()).toEqual({ ok: true });
        expect(http.request.mock.calls.map(([req]) => req.headers.Authorization))
          .toEqual((applied ? [changed.api_key] : [initial.api_key, initial.extractor_api_key]).map(key => "Bearer " + key));
        expect([...values.values()].sort()).toEqual((applied ? [changed.api_key] : [initial.api_key, initial.extractor_api_key]).sort());
        const rows = JSON.stringify(await db.query("SELECT * FROM xl_settings"));
        expect(rows).not.toContain("synthetic-");
      } finally { await sandbox.dispose(); }
    },
  );

  it("retains an incomplete undo record and recovers it on a later device reopen", async () => {
    const { sandbox, values, secrets, game, http, reopen } = await setup();
    try {
      const original = secrets.set;
      let unavailable = true;
      secrets.set = async (key, value) => {
        if (unavailable && (value === changed.extractor_api_key || value === initial.api_key)) throw Error("device busy");
        await original(key, value);
      };
      await expect(game.saveModelConfig(changed)).rejects.toThrow();
      await expect(game.getModelConfig()).rejects.toThrow();
      unavailable = false;
      const reopened = await reopen();
      expect(await reopened.testModelConnection()).toEqual({ ok: true });
      expect(http.request.mock.calls.map(([req]) => req.headers.Authorization))
        .toEqual([initial.api_key, initial.extractor_api_key].map(key => "Bearer " + key));
      expect([...values.values()].sort()).toEqual([initial.api_key, initial.extractor_api_key].sort());
    } finally { await sandbox.dispose(); }
  });

  it("serializes recovery with a queued save from another runtime", async () => {
    const { sandbox, secrets, game, reopen, http, values } = await setup();
    try {
      const other = await reopen();
      const reached = deferred<void>(), release = deferred<void>();
      const original = secrets.set;
      secrets.set = async (key, value) => {
        if (value === changed.extractor_api_key) {
          reached.resolve();
          await release.promise;
          throw Error("injected");
        }
        await original(key, value);
      };
      const failing = expect(game.saveModelConfig(changed)).rejects.toThrow();
      await reached.promise;
      const final = { ...initial, model: "third", api_key: "synthetic-writer-final", extractor_api_key: undefined };
      const saving = other.saveModelConfig(final);
      release.resolve();
      await failing;
      expect(await saving).toMatchObject({ model: "third", has_extractor_api_key: true });
      expect(await game.testModelConnection()).toEqual({ ok: true });
      expect(http.request.mock.calls.map(([req]) => req.headers.Authorization))
        .toEqual([final.api_key, initial.extractor_api_key].map(key => "Bearer " + key));
      expect([...values.values()].sort()).toEqual([final.api_key, initial.extractor_api_key].sort());
    } finally { await sandbox.dispose(); }
  });

  it("keeps both credentials of an in-flight request while another save commits", async () => {
    const { sandbox, game, http } = await setup();
    try {
      const reached = deferred<void>(), release = deferred<void>();
      http.request.mockImplementationOnce(async () => { reached.resolve(); await release.promise; return answer; });
      const testing = game.testModelConnection();
      await reached.promise;
      await game.saveModelConfig(changed);
      release.resolve();
      expect(await testing).toEqual({ ok: true });
      expect(await game.testModelConnection()).toEqual({ ok: true });
      expect(http.request.mock.calls.map(([req]) => req.headers.Authorization))
        .toEqual([initial.api_key, initial.extractor_api_key, changed.api_key, changed.extractor_api_key].map(key => "Bearer " + key));
    } finally { await sandbox.dispose(); }
  });
});
