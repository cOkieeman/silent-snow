import { expect, it } from "vitest";
import type { HostChange, NarrativeProposal, WorldState } from "@xueluo/contracts/internal";
import { advanceStoryClock } from "../../packages/engine/src/domain/calendar.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { loadManifestPacks } from "../../packages/engine/src/narrative/manifest-packs.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const draft = (text: string, ruling: HostChange): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events: [], ruling, sources: [], response_point: { type: "free_action" },
});

it("rolls back sleep, inventory and private records together, retries once and restores the exact 15/14 fork", async () => {
  const sandbox = await createSqliteSandbox();
  try {
    const sqlite = sandbox.open();
    const repo = new SqliteRepository(sqlite);
    const index = createStoryIndex(storySource);
    const manifest = await index.loadManifest();
    if (!manifest) throw new Error("Expected the modular v28.2 manuscript");
    const active = async (state: WorldState) => (await loadManifestPacks(index, manifest, state)).packs.activePacks;
    const seed: WorldState = {
      ...advanceStoryClock(openingState(), (5 * 24 + 3) * 60), intro_pending: false, gate_queue: false,
      location: "city_street", host: { notes: [], maps: [], story_flags: ["first_dream_done"], closed_day: 14 },
    };
    seed.scene.location_label = "客店";
    const change: HostChange = {
      minutes: 480, closed_day: 15, facts: ["船靠西岸了。"], items_received: ["船票"],
      notes: ["船家另留了一舱。"], memories: [{ npc: "innkeeper", fact: "客人拾了行李。" }],
      ending: { outcome: "PE", phase: "announced" },
    };
    const sleep = draft("你一觉睡到天亮。船靠西岸了。掌柜将船票交给你。", change);
    const script = [draft("窗外的雪停了。", { minutes: 60 }), sleep, sleep];
    const game = await createFixtureRuntime({ sqlite, http: offlineHttp, storySource, secrets: memorySecrets(),
      narrator: { async propose() { return script.shift()!; } } }, seed);
    const start = await game.createCampaign({});
    const cid = start.campaign_id;
    const read = async (branch = start.branch_id, id = cid) => (await repo.transaction(tx => loadBranch(tx, id, branch))).state;
    const first = await submit(game, start, { command_type: "player_action", payload: { text: "我看看窗外。" } });
    await waitTurn(game, cid, first.turn_id!, turn => turn.phase === "committed");
    const before = await read();
    expect(await active(before)).toEqual(expect.arrayContaining(["15/14", "简本/偏院预告.md", "详本/15.md"]));
    const prior = await game.getPlayerState(cid);
    let inserting = false;
    let interrupted = false;
    sqlite.setFaultHook(({ operation, phase, sql }) => {
      if (operation === "run" && phase === "after" && sql?.includes("INSERT INTO xl_events")) inserting = true;
      if (inserting && operation === "commit" && phase === "before") {
        sqlite.setFaultHook();
        interrupted = true;
        throw new Error("Injected fault before sleep COMMIT");
      }
    });
    const sent = await submit(game, prior, { command_type: "player_action", payload: { text: "睡到天亮。" } });
    const turnId = sent.turn_id!;
    const failed = await waitTurn(game, cid, turnId, turn => turn.phase === "failed" || turn.phase === "committed");
    expect(interrupted).toBe(true);
    expect(failed.phase).toBe("failed");
    expect(failed.candidates).toEqual([]);
    expect(await read()).toEqual(before);
    const records = async () => (await sqlite.query<{ change: string }>(
      "SELECT json_extract(payload,'$.event.change') AS change FROM xl_events WHERE campaign_id=? AND turn_id=? AND json_extract(payload,'$.event.type')='host_recorded'",
      [cid, turnId])).map(row => JSON.parse(row.change));
    expect(await records()).toEqual([]);
    const retry = command(await game.getPlayerState(cid), { command_type: "regenerate_latest", payload: { turn_id: turnId } });
    const [result, duplicate] = await Promise.all([game.submitCommand(cid, retry), game.submitCommand(cid, retry)]);
    expect(result.ok).toBe(true);
    expect(duplicate).toEqual(result);
    const retried = await waitTurn(game, cid, turnId, turn => turn.phase === "committed");
    expect(retried.candidates).toHaveLength(1);
    expect(script).toHaveLength(0);
    expect(await records()).toEqual([change]);
    const after = await read();
    expect(after.host).toMatchObject({ closed_day: 15, notes: change.notes });
    expect(after.inventory).toEqual(change.items_received);
    expect(after.facts).toEqual(change.facts);
    expect(after.knowledge.innkeeper).toEqual(["客人拾了行李。"]);
    expect(after.ending?.outcome).toBe("PE");
    const selected = await active(after);
    expect(selected).toEqual(expect.arrayContaining(["16/15", "详本/16.md", "简本/15.md", "后日谈/PE.md"]));
    for (const removed of ["详本/15.md", "详本/赴宴前.md", "简本/偏院预告.md"]) expect(selected).not.toContain(removed);
    const current = await game.getPlayerState(cid);
    const fork = await submit(game, current, { command_type: "backtrack_to_turn", payload: { turn_id: first.turn_id! } });
    const forkId = fork.snapshot.branch_id;
    expect(forkId).not.toBe(start.branch_id);
    const restored = await read(forkId);
    expect(restored).toEqual(before);
    const reverted = await active(restored);
    expect(reverted).toContain("简本/偏院预告.md");
    expect(reverted).not.toContain("详本/16.md");
    expect(reverted).not.toContain("后日谈/PE.md");
    expect(await read()).toEqual(after);
    const imported = await game.importSaveArchive(await game.exportSaveArchive(cid));
    if (!imported.ok) throw new Error(imported.error.code);
    expect(await read(forkId, imported.campaign_id)).toEqual(before);
    expect(await read(start.branch_id, imported.campaign_id)).toEqual(after);
    expect(await sqlite.query("PRAGMA foreign_key_check")).toEqual([]);
    expect(JSON.stringify([retried, current, fork.snapshot, await game.getHistory(cid, start.branch_id)]))
      .not.toMatch(/closed_day|后日谈\/|详本\/|简本\/|16\/15|船家另留了一舱/u);
  } finally { await sandbox.dispose(); }
});
