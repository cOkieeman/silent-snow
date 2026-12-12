import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostChange, NarrativeProposal, StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { loadBranch, loadCampaign } from "../../packages/engine/src/runtime/projection.js";
import type { BranchRow, CandidateRow } from "../../packages/engine/src/runtime/records.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { commitDirect } from "../../packages/engine/src/runtime/transitions.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { sandbox = await createSqliteSandbox(); });
afterEach(async () => { await sandbox.dispose(); });

const seed = internalFixtures.S02.initial_state;
const privateThen = "旧日未寄出的信仍藏在箱底";
const privateNow = "渡船的去处尚未告诉旁人";
const privateAlt = "掌柜将在闭门后另寄一封信";
const action = { command_type: "player_action", payload: { text: "我们一道动身。" } } as const;
const outcome = (text: string, ruling: HostChange): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events: [], ruling, sources: [], response_point: { type: "free_action" },
});
const depart = outcome("船已离岸，城楼远了。", {
  location: "outside_beijing", location_label: "江上小船", visibility: "face_to_face", identified: true,
  relationship: "completed", notes: [privateNow], items_given: ["旧信封"], minutes: 90,
});

it("reopens a fork of a legacy event log, adopts independent host changes and retains both histories after a save transfer", async () => {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  const contexts: StoryContext[] = [];
  const alt = outcome("客店门前挂着小灯。", {
    location: "city_street", location_label: "河畔客店", relationship: "permitted", notes: [privateAlt], minutes: 15,
  });
  const script = [depart, alt, outcome("河畔的灯灭了。", {})];
  const options = { sqlite, secrets: memorySecrets(), storySource, http: offlineHttp, narrator: {
    async propose(context: StoryContext) {
      contexts.push(context);
      const next = script.shift();
      if (!next) throw new Error("Unexpected host call");
      return next;
    },
  } };
  const game = await createFixtureRuntime(options, seed);
  const initial = await game.createCampaign({});
  const cid = initial.campaign_id;
  // Reproduce a save created before host_recorded existed. Both candidates have
  // only historical events, including an NPC reflection that must remain private.
  const first = await repo.transaction(async tx => {
    const campaign = await loadCampaign(tx, cid);
    const branch = await loadBranch(tx, cid, initial.branch_id);
    const first = await commitDirect(tx, campaign, branch, command(initial, action), "narration", "桌上搁着旧信封。", [
      { type: "player_observed", fact: "桌上搁着旧信封。" }, { type: "item_transferred", item: "旧信封", action: "received" },
      { type: "npc_reflected", npc: "pianpian", observation: privateThen }, { type: "help_considered" },
    ]);
    await commitDirect(tx, campaign, branch, command({ ...initial, turn_id: first.turn_id,
      state_version: branch.state_version, session_revision: campaign.session_revision }, action), "narration", "你仍在院里。", [
      { type: "player_observed", fact: "你仍在院里。" },
    ]);
    return first;
  });
  const root = await game.getPlayerState(cid);
  const fork = await submit(game, root, { command_type: "backtrack_to_turn", payload: { turn_id: first.turn_id } });
  const old = await game.importSaveArchive(await game.exportSaveArchive(cid));
  if (!old.ok) throw new Error(old.error.code);
  const active = await game.getPlayerState(old.campaign_id);
  expect(active.branch_id).toBe(fork.snapshot.branch_id);
  expect(active.latest_blocks).toEqual(fork.snapshot.latest_blocks);
  expect(contexts).toHaveLength(0);

  const sent = await submit(game, active, action);
  const turnId = sent.turn_id!;
  await waitTurn(game, old.campaign_id, turnId, t => t.phase === "committed");
  const original = await game.getPlayerState(old.campaign_id);
  expect(contexts[0]?.state.host).toBeUndefined();
  expect(contexts[0]?.state.reflection).toContain(privateThen);
  expect(contexts[0]?.state.relationships).toBe("considering");
  expect(contexts[0]?.state.facts).not.toContain("你仍在院里。");
  expect(original.scene_meta.location_label).toBe("江上小船");
  expect(original.ending).toBeUndefined();
  const read = () => repo.transaction(tx => loadBranch(tx, old.campaign_id, active.branch_id));
  const moved = (await read()).state;
  expect(moved.host?.notes).toEqual([privateNow]);
  expect(moved.inventory).not.toContain("旧信封");
  expect(moved.relationships).toBe("completed");

  await submit(game, original, { command_type: "regenerate_latest", payload: { turn_id: turnId } });
  const choice = await waitTurn(game, old.campaign_id, turnId, t => t.candidates.length === 2);
  expect((await read()).state).toEqual(moved);
  expect(contexts[1]?.state).toEqual(contexts[0]?.state);
  const alternative = choice.candidates.find(row => !row.adopted)!;
  const switched = await submit(game, await game.getPlayerState(old.campaign_id), {
    command_type: "adopt_candidate", payload: { candidate_id: alternative.candidate_id },
  });
  expect(switched.snapshot.scene_meta.location_label).toBe("河畔客店");
  const changed = (await read()).state;
  expect(changed.host?.notes).toEqual([privateAlt]);
  expect(changed.reflection).toContain(privateThen);
  expect(changed.inventory).toContain("旧信封");
  expect(changed.relationships).toBe("permitted");
  expect(changed.elapsed_minutes).toBe(seed.elapsed_minutes + 15);
  await sqlite.close();

  const opened = sandbox.open();
  const resumed = await createFixtureRuntime({ ...options, sqlite: opened }, seed);
  expect(await resumed.getPlayerState(old.campaign_id)).toEqual(switched.snapshot);
  const transferred = await resumed.importSaveArchive(await resumed.exportSaveArchive(old.campaign_id));
  if (!transferred.ok) throw new Error(transferred.error.code);
  const loaded = await resumed.getPlayerState(transferred.campaign_id);
  expect(loaded.latest_blocks).toEqual(switched.snapshot.latest_blocks);
  const history = await resumed.getHistory(transferred.campaign_id, loaded.branch_id);
  const siblings = await resumed.listBranches(transferred.campaign_id);
  expect(siblings).toHaveLength(2);
  expect(JSON.stringify([original, choice, switched.snapshot, loaded, history, siblings])).not.toMatch(
    new RegExp([privateThen, privateNow, privateAlt, "host_recorded", "items_given"].join("|")),
  );
  const follow = await submit(resumed, loaded, action);
  await waitTurn(resumed, loaded.campaign_id, follow.turn_id!, t => t.phase === "committed");
  expect(contexts[2]?.state).toEqual(changed);
  const back = await submit(resumed, await resumed.getPlayerState(loaded.campaign_id), {
    command_type: "activate_branch", payload: { branch_id: root.branch_id },
  });
  expect(back.snapshot.latest_blocks).toEqual(root.latest_blocks);
  const restored = await new SqliteRepository(opened).transaction(tx => loadBranch(tx, loaded.campaign_id, root.branch_id));
  expect(restored.state.host).toBeUndefined();
  expect(restored.state.reflection).toContain(privateThen);
  expect(restored.state.facts).toContain("你仍在院里。");
});

it("recovers missing shared_knowledge from adopted legacy npc_learned events without borrowing another branch's disclosures", async () => {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  const spoken = "明日清晨在松桥下碰面";
  const withheld = "桥头有人托付过一块玉佩";
  const contexts: StoryContext[] = [];
  const options = { sqlite, http: offlineHttp, storySource, secrets: memorySecrets(),
    narrator: { async propose(ctx: StoryContext) {
      contexts.push(ctx);
      return outcome(contexts.length === 1 ? "她又提起" + spoken + "的约定。" : withheld, {});
    } },
  };
  const game = await createFixtureRuntime(options, seed);
  const initial = await game.createCampaign({});
  const cid = initial.campaign_id;
  const first = await repo.transaction(async tx => {
    const campaign = await loadCampaign(tx, cid);
    const branch = await loadBranch(tx, cid, initial.branch_id);
    const first = await commitDirect(tx, campaign, branch, command(initial, action), "narration", "她点了点头。", [
      { type: "npc_learned", npc: "pianpian", source: "heard_from_player", fact: spoken },
      { type: "npc_learned", npc: "pianpian", source: "observed_in_scene", fact: withheld },
    ]);
    await commitDirect(tx, campaign, branch, command({ ...initial, turn_id: first.turn_id,
      state_version: branch.state_version, session_revision: campaign.session_revision }, action), "narration", "你说起桥边的事。", [
      { type: "npc_learned", npc: "pianpian", source: "heard_from_player", fact: withheld },
    ]);
    return first;
  });
  // Pre-v0.6 candidates, turn parents and branches all predate shared_knowledge.
  await sqlite.run("UPDATE xl_branches SET payload=json_remove(payload,'$.state.shared_knowledge') WHERE campaign_id=?", [cid]);
  await sqlite.run("UPDATE xl_candidates SET payload=json_remove(payload,'$.result_state.shared_knowledge') WHERE campaign_id=?", [cid]);
  await sqlite.run("UPDATE xl_turns SET payload=json_remove(payload,'$.parent_state.shared_knowledge') WHERE campaign_id=?", [cid]);
  const fork = await submit(game, await game.getPlayerState(cid), {
    command_type: "backtrack_to_turn", payload: { turn_id: first.turn_id },
  });
  expect(fork.snapshot.latest_blocks.at(-1)?.text).toBe("她点了点头。");
  const old = await repo.exportData(cid);
  const damaged = structuredClone(old);
  (damaged.tables.candidates[0]!.value as CandidateRow).result_state!.inventory.push("改写历史");
  await expect(repo.importData(damaged, "forged_old")).rejects.toThrow(/Result snapshot differs from its facts/);
  const forged = structuredClone(old);
  (forged.tables.candidates[0]!.value as CandidateRow).result_state!.shared_knowledge = [withheld];
  await expect(repo.importData(forged, "forged_old_shared")).rejects.toThrow(/Result snapshot differs from its facts/);
  expect(await game.importSaveArchive(await game.exportSaveArchive(cid))).toMatchObject({ ok: true });
  await sqlite.close();
  const resumed = await createFixtureRuntime({ ...options, sqlite: sandbox.open() }, seed);
  const next = await submit(resumed, await resumed.getPlayerState(cid), action);
  const accepted = await waitTurn(resumed, cid, next.turn_id!, t => t.phase === "committed" || t.phase === "failed");
  expect(accepted.error).toBeNull();
  const context = contexts[0]!;
  expect(context.state.shared_knowledge).toBeUndefined();
  expect(context.state.knowledge.pianpian).toEqual(expect.arrayContaining([spoken, withheld]));
  expect(JSON.stringify(context.history)).not.toContain(spoken);
  expect(context.previously_disclosed).toEqual([spoken]);
  const current = await resumed.getPlayerState(cid);
  expect(current.latest_blocks.at(-1)?.text).toContain(spoken);
  const attempted = await submit(resumed, current, action);
  const refused = await waitTurn(resumed, cid, attempted.turn_id!, t => t.phase === "failed" || t.phase === "committed");
  expect(refused.error?.code).toBe("INVALID_PROPOSAL");
  expect(JSON.stringify(await resumed.getHistory(cid, current.branch_id))).not.toContain(withheld);
  expect(await resumed.importSaveArchive(await resumed.exportSaveArchive(cid))).toMatchObject({ ok: true });
});

it.each(["prose", "location", "question"] as const)("keeps a new private note out of %s and the committed log on retry", async target => {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  const leaked = structuredClone(depart);
  if (target === "prose") leaked.blocks[0]!.text = privateNow;
  if (target === "location") leaked.ruling!.location_label = privateNow;
  if (target === "question") leaked.response_point = { type: "npc_question_pending", question: privateNow + "？" };
  const replies = [leaked, depart];
  const game = await createFixtureRuntime({ sqlite, http: offlineHttp, storySource, secrets: memorySecrets(),
    narrator: { propose: async () => replies.shift()! } }, seed);
  const state = await game.createCampaign({});
  const cid = state.campaign_id;
  const sent = await submit(game, state, action);
  const turn = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "failed" || t.phase === "committed");
  expect(turn.error?.code).toBe("INVALID_PROPOSAL");
  expect(turn.candidates).toEqual([]);
  expect((await repo.exportData(cid)).tables.events).toHaveLength(0);
  const failed = await game.getPlayerState(cid);
  expect(failed.state_version).toBe(state.state_version);
  expect(JSON.stringify([turn, failed])).not.toContain(privateNow);
  await submit(game, failed, { command_type: "regenerate_latest", payload: { turn_id: turn.turn_id } });
  const retried = await waitTurn(game, cid, turn.turn_id, t => t.phase === "committed");
  expect(retried.candidates).toHaveLength(1);
  expect(JSON.stringify(retried)).not.toContain(privateNow);
  const saved = await repo.transaction(tx => loadBranch(tx, cid, state.branch_id));
  expect(saved.state.host?.notes).toEqual([privateNow]);
});

it.each(["snapshot", "shared", "event", "legacy", "control"] as const)("rejects a tampered host archive before importing any rows (%s)", async kind => {
  const sqlite = sandbox.open();
  const repo = new SqliteRepository(sqlite);
  const withKnowledge = outcome("她应声收起了灯。", { ...depart.ruling,
    memories: [{ npc: "pianpian", fact: "明日从桥头动身", shared: true }] });
  const game = await createFixtureRuntime({ sqlite, http: offlineHttp, storySource, secrets: memorySecrets(),
    narrator: { propose: async () => withKnowledge } }, seed);
  const state = await game.createCampaign({});
  const sent = await submit(game, state, action);
  await waitTurn(game, state.campaign_id, sent.turn_id!, t => t.phase === "committed");
  const valid = await repo.exportData(state.campaign_id);
  const damaged = structuredClone(valid);
  const candidate = damaged.tables.candidates[0]!.value as CandidateRow;
  const branch = damaged.tables.branches[0]!.value as BranchRow;
  const row = damaged.tables.events[0]!.value as { event: WorldEvent };
  expect(row.event.type).toBe("host_recorded");
  const fake: WorldEvent = { type: "host_recorded", change: { notes: ["擅改的私下记录"] } };
  switch (kind) {
    case "snapshot":
      candidate.result_state!.host!.notes.push("擅改的私下记录");
      break;
    case "shared":
      expect(candidate.result_state!.shared_knowledge).toEqual(["明日从桥头动身"]);
      delete candidate.result_state!.shared_knowledge;
      break;
    case "event":
      row.event = fake;
      break;
    case "legacy":
      candidate.events.push({ type: "banquet_check_resolved", check: { kind: "street_exit" }, succeeded: true });
      break;
    case "control": {
      const id = "unbound_event";
      branch.state.host!.notes.push("擅改的私下记录");
      branch.state_version++;
      damaged.tables.events.push({ id, value: {
        ...row, event_id: id, candidate_id: null, event: fake, state_version: branch.state_version,
      } });
      break;
    }
  }
  const reasons = {
    snapshot: /Result snapshot differs from its facts/, shared: /Result snapshot differs from its facts/,
    event: /Domain event differs from adopted candidate/,
    legacy: /Mixed host and legacy story records/, control: /Story records require an adopted candidate/,
  };
  await expect(repo.importData(damaged, "broken_" + kind)).rejects.toThrow(reasons[kind]);
  expect(await game.listCampaigns()).toHaveLength(1);
  await repo.importData(valid, "valid_roundtrip");
  expect((await game.getPlayerState("valid_roundtrip")).scene_meta.location_label).toBe("江上小船");
});
