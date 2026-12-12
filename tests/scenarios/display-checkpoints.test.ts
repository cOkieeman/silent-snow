import { afterEach, describe, expect, it, vi } from "vitest";

import type { GameRuntimePort, PlayerSnapshot } from "@xueluo/contracts";
import type { NarrativeProposal } from "@xueluo/contracts/internal";
import type { HttpRequest, HttpTransport } from "@xueluo/contracts/ports";
import { createDevelopmentGameRuntime, createGameRuntime } from "@xueluo/engine";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const instances: Awaited<ReturnType<typeof createSqliteSandbox>>[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()));
});

async function sandbox() {
  const instance = await createSqliteSandbox();
  instances.push(instance);
  return instance;
}

function openAiScript(...proposals: NarrativeProposal[]) {
  const replies = proposals.flatMap(({ blocks, ...proposal }) => [{ blocks }, proposal]);
  let index = 0;
  const request = vi.fn(async (_input: HttpRequest) => {
    const value = replies[index++];
    if (!value) throw new Error("Unexpected model request");
    return {
      status: 200, headers: {},
      text: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] }),
    };
  });
  return { request } satisfies HttpTransport;
}

function readExtractionPrompt(request: HttpRequest) {
  const body = JSON.parse(request.body ?? "") as { messages: { role: string; content: string }[] };
  if (!body.messages.find(({ role }) => role === "system")?.content.startsWith("【协议提取】")) return undefined;
  const user = body.messages.find(({ role }) => role === "user");
  if (!user) throw new Error("Expected a production narrator request");
  return JSON.parse(user.content) as { location: string; visibility: string; identity_known: boolean };
}

function reply(text: string, expression?: number): NarrativeProposal {
  return {
    blocks: [{ kind: "dialogue", speaker: "pianpian", text }],
    events: [], sources: [], response_point: { type: "free_action" },
    ...(expression === undefined ? {} : { presentation: [{ kind: "pianpian_expression", expression }] }),
  };
}

const quiet = {
  blocks: [{ kind: "narration", text: "你在队中略站了一会儿。" }],
  events: [], sources: [], response_point: { type: "free_action" },
} satisfies NarrativeProposal;

const doorway = {
  ...reply("你先让我想一想。", 6),
  blocks: [
    { kind: "narration", text: "她垂眸沉思。" },
    { kind: "dialogue", speaker: "pianpian", text: "你先让我想一想。" },
  ],
  presentation: [
    { kind: "pianpian_expression", expression: 6 },
    { kind: "cg06", observed: "low_and_thoughtful" },
  ],
} satisfies NarrativeProposal;

const wallSuggestion = {
  ...reply("你还在外头吗？", 6),
  presentation: doorway.presentation,
} satisfies NarrativeProposal;

async function action(runtime: GameRuntimePort, initial: PlayerSnapshot, text: string) {
  const accepted = await submit(runtime, initial, { command_type: "player_action", payload: { text } });
  if (!accepted.turn_id) throw new Error("Action did not return a turn");
  const turn = await waitTurn(runtime, initial.campaign_id, accepted.turn_id,
    ({ phase }) => phase === "committed" || phase === "failed");
  expect(turn).toMatchObject({ phase: "committed", error: null });
  return runtime.getPlayerState(initial.campaign_id);
}

const model = {
  provider: "openai_compatible", base_url: "https://model.example.test", model: "fixture-model",
  api_key: "test-only-development-checkpoint-key",
} as const;

describe("local stage and whitelisted development checkpoints", () => {
  it("initializes the three backgrounds without an unapproved character or a fake CG receipt", async () => {
    const database = await sandbox();
    const runtime = await createDevelopmentGameRuntime({
      sqlite: database.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
    });
    const gate = await runtime.createCampaign({});
    const face = await runtime.createCheckpointCampaign("S02");
    const unknown = await runtime.createCheckpointCampaign("S03");
    const known = await runtime.createCheckpointCampaign("S03_known_voice");

    expect(gate).toMatchObject({
      intro_pending: true, seen_cg_asset_ids: [],
      stage: { background_asset_id: "bg_yongding_gate_dusk", character_asset_id: null, visibility_mode: "offstage" },
    });
    expect(face).toMatchObject({
      intro_pending: false, seen_cg_asset_ids: [],
      stage: { background_asset_id: "bg_courtyard_interior_quiet", character_asset_id: null, visibility_mode: "face_to_face" },
    });
    expect(unknown).toMatchObject({
      intro_pending: false, seen_cg_asset_ids: [],
      stage: { background_asset_id: "bg_courtyard_outer_wall", character_asset_id: null, visibility_mode: "unknown_voice" },
    });
    expect(known).toMatchObject({
      intro_pending: false, seen_cg_asset_ids: [],
      stage: { background_asset_id: "bg_courtyard_outer_wall", character_asset_id: null, visibility_mode: "behind_wall" },
    });
    expect(JSON.stringify(unknown)).not.toMatch(/林翩翩|pianpian/iu);
    for (const state of [face, unknown, known]) {
      const history = await runtime.getHistory(state.campaign_id, state.branch_id);
      expect(history.blocks.some((block) => block.kind === "narration")).toBe(true);
      expect(state.cues.some((cue) => cue.channel === "cg" || cue.channel === "character_stage")).toBe(false);
    }
    expect(new Set((await runtime.listCampaigns()).map(({ campaign_id }) => campaign_id))).toEqual(
      new Set([gate, face, unknown, known].map(({ campaign_id }) => campaign_id)),
    );
  });

  it("rejects arbitrary checkpoint data and keeps checkpoint creation off the normal runtime", async () => {
    const database = await sandbox();
    const options = { sqlite: database.open(), http: offlineHttp, secrets: memorySecrets(), storySource };
    const normal = await createGameRuntime(options);
    expect(normal).not.toHaveProperty("createCheckpointCampaign");
    await expect(normal.createCampaign({ checkpoint_id: "S02" } as unknown as Parameters<typeof normal.createCampaign>[0]))
      .rejects.toMatchObject({ detail: { code: "INVALID_INPUT" } });

    const development = await createDevelopmentGameRuntime(options);
    type Checkpoint = Parameters<typeof development.createCheckpointCampaign>[0];
    for (const invalid of ["S04", "arbitrary-scene", { checkpoint_id: "S02", identity_known: true }]) {
      await expect(development.createCheckpointCampaign(invalid as Checkpoint))
        .rejects.toMatchObject({ detail: { code: "INVALID_INPUT" } });
    }
    expect(await development.listCampaigns()).toEqual([]);
  });

  it("uses the same real narrator for the default and restricted checkpoints, and only stages the latest approved expression", async () => {
    const database = await sandbox();
    const http = openAiScript(
      quiet, reply("请讲。", 1), reply("我听明白了。", 7), reply("好。", 2),
      wallSuggestion, wallSuggestion,
    );
    const runtime = await createDevelopmentGameRuntime({ sqlite: database.open(), http, secrets: memorySecrets(), storySource });
    await runtime.saveModelConfig(model);
    const gate = await runtime.createCampaign({});
    const face = await runtime.createCheckpointCampaign("S02");
    const unknown = await runtime.createCheckpointCampaign("S03");
    const known = await runtime.createCheckpointCampaign("S03_known_voice");
    expect(http.request).not.toHaveBeenCalled();

    await submit(runtime, gate, { command_type: "confirm_intro", payload: {} });
    const gateResult = await action(runtime, await runtime.getPlayerState(gate.campaign_id), "我先静静看着前面的队伍。");
    const first = await action(runtime, face, "我听你说。");
    expect(first.stage.character_asset_id).toBe("char_pianpian_exp_01");
    expect(first.cues.find((cue) => cue.channel === "character_stage")?.asset_id).toBe(first.stage.character_asset_id);
    const next = await action(runtime, first, "我点点头。");
    expect(next.stage.character_asset_id).toBe("char_pianpian_exp_07");
    const changed = await action(runtime, next, "我仍站在原处。");
    expect(changed.stage.character_asset_id).toBe("char_pianpian_exp_02");
    expect(changed.cues.find((cue) => cue.channel === "character_stage")?.asset_id).toBe(changed.stage.character_asset_id);

    const heardUnknown = await action(runtime, unknown, "我隔着墙说：有人吗？");
    expect(heardUnknown.stage.character_asset_id).toBeNull();
    expect(heardUnknown.latest_blocks.find((block) => block.kind === "dialogue")?.speaker)
      .toEqual({ display_name: "未知声源", identity_confirmed: false });
    expect(JSON.stringify(heardUnknown)).not.toMatch(/林翩翩|pianpian/iu);

    const heardKnown = await action(runtime, known, "我隔着墙说：听得见吗？");
    expect(heardKnown.stage.character_asset_id).toBeNull();
    expect(heardKnown.latest_blocks.find((block) => block.kind === "dialogue")?.speaker)
      .toMatchObject({ display_name: "林翩翩", identity_confirmed: true });
    for (const observed of [gateResult, heardUnknown, heardKnown]) {
      expect(observed.cues.some((cue) => cue.channel === "character_stage" || cue.channel === "cg")).toBe(false);
    }

    const requests = http.request.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(12);
    for (const request of requests) {
      expect(request).toMatchObject({ method: "POST", url: "https://model.example.test/v1/chat/completions" });
      expect(request.headers.Authorization).toBe("Bearer " + model.api_key);
    }
    expect(requests.map(readExtractionPrompt).filter(value => value !== undefined)).toMatchObject([
      { location: "yongding_gate", visibility: "offstage" },
      { location: "courtyard", visibility: "face_to_face" },
      { location: "courtyard", visibility: "face_to_face" },
      { location: "courtyard", visibility: "face_to_face" },
      { location: "courtyard_outer_wall", visibility: "unknown_voice", identity_known: false },
      { location: "courtyard_outer_wall", visibility: "behind_wall", identity_known: true },
    ]);
  });

  it("restores approved cues and records only actual CG receipts across two reopens", async () => {
    const database = await sandbox();
    const shared = { http: openAiScript(doorway), secrets: memorySecrets(), storySource };
    const first = database.open();
    const runtime = await createDevelopmentGameRuntime({ ...shared, sqlite: first });
    await runtime.saveModelConfig(model);
    const face = await runtime.createCheckpointCampaign("S02");
    const cid = face.campaign_id;

    const before = await action(runtime, face, "我站在门边等她回话。");
    const cg = before.cues.find((cue) => cue.channel === "cg");
    expect(cg).toMatchObject({ asset_id: "cg_06", timing: "on_turn_end" });
    expect(before.stage.character_asset_id).toBe("char_pianpian_exp_06");
    expect(before.seen_cg_asset_ids).toEqual([]);
    await first.close();

    const second = database.open();
    const pending = await createGameRuntime({ ...shared, sqlite: second });
    const unshown = await pending.getPlayerState(cid);
    expect(unshown.stage).toEqual(before.stage);
    expect(unshown.seen_cg_asset_ids).toEqual([]);
    expect(unshown.cues.find((cue) => cue.channel === "cg")?.cue_id).toBe(cg!.cue_id);
    expect(await pending.recordCgExposure(cid, { cue_id: "unissued-cue" })).toEqual({ recorded: false });
    expect(await pending.recordCgExposure(cid, { cue_id: cg!.cue_id })).toEqual({ recorded: true });
    expect(await pending.recordCgExposure(cid, { cue_id: cg!.cue_id })).toEqual({ recorded: false });
    await second.close();

    const ready = await createGameRuntime({ ...shared, sqlite: database.open() });
    const shown = await ready.getPlayerState(cid);
    expect(shown.seen_cg_asset_ids).toEqual(["cg_06"]);
    expect(shown.cues.some((cue) => cue.channel === "cg")).toBe(false);
    expect(shown.stage.character_asset_id).toBe(before.stage.character_asset_id);
    expect(shown.state_version).toBe(before.state_version);
    expect(shown.session_revision).toBe(before.session_revision);
    expect(shared.http.request).toHaveBeenCalledTimes(2);
    expect((await ready.createCampaign({})).seen_cg_asset_ids).toEqual([]);
  });
});
