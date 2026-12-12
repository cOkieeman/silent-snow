import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostRuling, NarrativeProposal, WorldState } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { developmentCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let db: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { db = await createSqliteSandbox(); });
afterEach(async () => { await db.dispose(); });

// Synthetic responses exercise real prompt assembly, rejection, commit and recall.
// The host judges intent and consent. The engine cannot infer either from prose.
function draft(blocks: NarrativeProposal["blocks"], ruling: HostRuling = {}) {
  return { blocks, ruling: { ...ruling, suggested_actions: [] } };
}

async function session(seed: WorldState) {
  const secrets = memorySecrets();
  let sqlite = db.open();
  const replies: ReturnType<typeof draft>[] = [];
  const requests: { system: string; user: string }[] = [];
  const http = { async request(req: HttpRequest) {
    const { messages } = JSON.parse(req.body!);
    requests.push({ system: messages[0].content, user: messages[1].content });
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected additional request");
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(reply) } },
    ] }) };
  } };
  const open = () => createFixtureRuntime({ sqlite, secrets, http, storySource }, seed);
  let game = await open();
  await game.saveModelConfig({ provider: "openai_compatible", model: "synthetic", base_url: "https://example.test",
    api_key: "synthetic-test-only" });
  const { campaign_id, branch_id } = await game.createCampaign({});
  const state = () => new SqliteRepository(sqlite).transaction(async tx => (await loadBranch(tx, campaign_id, branch_id)).state);
  async function act(text: string, ...script: ReturnType<typeof draft>[]) {
    requests.length = 0;
    replies.push(...script);
    const sent = await submit(game, await game.getPlayerState(campaign_id), { command_type: "player_action", payload: { text } });
    const turn = await waitTurn(game, campaign_id, sent.turn_id!, t => t.phase === "failed" || t.phase === "committed");
    expect(turn.phase).toBe("committed");
    expect(requests).toHaveLength(script.length);
    const before = await state();
    const snapshot = await game.getPlayerState(campaign_id);
    await sqlite.close();
    sqlite = db.open();
    game = await open();
    expect(await game.getPlayerState(campaign_id)).toEqual(snapshot);
    const restored = await state();
    expect(restored).toEqual(before);
    return { restored, snapshot, prompt: JSON.parse(requests.at(-1)!.user), rules: requests.at(-1)!.system };
  }
  return act;
}

it.each([
  ["我向卖早点的打听一下附近哪里可以避风看水。", "你要了一碗热豆汁，就着摊边的条凳坐了。"],
  ["我只问路，不买东西，也不坐。", "摊主把勺子搁在锅沿，抬手往巷口一指。"],
])("keeps the host's narration verbatim without turning a daily detail into a mandatory purchase: %s", async (input, line) => {
  const seed: WorldState = { ...internalFixtures.S01.initial_state, location: "city_street", gate_queue: false,
    scene: { ...internalFixtures.S01.initial_state.scene, location_label: "街边早点摊" } };
  const act = await session(seed);
  const { snapshot, restored, prompt } = await act(input, draft([{ kind: "narration", text: line }]));
  expect(prompt.本轮输入).toBe(input);
  expect(prompt.这一幕的注意处.join("")).toContain("尊重玩家明示的限制，日常小事可顺势带过");
  expect(prompt.上一份回复未通过校验).toBeUndefined();
  expect(snapshot.latest_blocks.map(b => b.text)).toEqual([input, line]);
  expect(restored.inventory).toEqual(seed.inventory);
  expect(restored.location).toBe(seed.location);
});

it("S01 / R03, R24 keeps an observer outside the queue after rejecting a host-spoken request, then allows explicit travel", async () => {
  const seed: WorldState = { ...internalFixtures.S01.initial_state, location: "road", identity_known: false,
    scene: { ...internalFixtures.S01.initial_state.scene, location_label: "永定门外官道旁" },
    gate_queue: false, facts: ["退队后未找到补伞摊。"] };
  const act = await session(seed);
  const text = "暂不另走，只在这里看看。";
  const seen = "有人从草棚里出来，抖开一柄湿伞。";
  const { restored, snapshot, prompt, rules } = await act(text,
    draft([{ kind: "narration", text: "你走到草棚前。" }, { kind: "dialogue", speaker: "player", text: "借我一根线。" }],
      { location_label: "草棚", items_received: ["青线"], notes: ["欠线一根"] }),
    draft([{ kind: "narration", text: seen }], { minutes: 1 }));
  expect(rules).not.toContain("玩家只在原地观察时");
  expect(prompt.这一幕的注意处.join("")).toContain("按玩家本轮授权记录实际经过");
  expect(prompt.这一幕的注意处.join("")).not.toMatch(/即便只挪几步|顺手替他消费/u);
  expect(prompt.本轮输入).toBe(text);
  expect(prompt.上一份回复未通过校验).toBeDefined();
  expect(JSON.stringify(prompt.上一份回复未通过校验)).toContain("禁止替玩家作答");
  expect(JSON.stringify(prompt.上一份回复未通过校验)).toContain("日常小事可用旁白带过");
  expect(snapshot.latest_blocks.map(b => b.text)).toEqual([text, seen]);
  expect(restored).toMatchObject({ location: seed.location, scene: { location_label: seed.scene.location_label },
    gate_queue: false, facts: seed.facts, inventory: [], host: { notes: [] } });
  const next = await act("现在走去草棚借一根线。", draft([{ kind: "narration", text: "到了棚下，那人递给你一根青线。" }],
    { location_label: "草棚", items_received: ["青线"] }));
  expect(JSON.stringify(next.prompt.近期经过)).not.toContain("借我一根线");
  expect(next.restored).toMatchObject({ scene: { location_label: "草棚" }, gate_queue: false, inventory: ["青线"] });
});

it("S03 / R12, R15 keeps an unconfirmed signal distinct from later assent, including private notes after restart", async () => {
  const act = await session(developmentCheckpoint("S03").state);
  const pending = "知宥提议敲一回两，门内未应允。";
  const note = "敲门信号尚未确认。";
  const agreed = "双方已说定敲一回两。";
  const confirmed = "门内已答应按暗号回敲。";
  const first = await act("我隔门提议，我敲一下，你回两下。",
    draft([{ kind: "narration", text: "门后传来林翩翩的声音。" }], { facts: [agreed], notes: [confirmed] }),
    draft([{ kind: "dialogue", speaker: "unknown", text: "谁在外头？" },
      { kind: "narration", text: "门里没有回敲。" }], { facts: [pending], notes: [note],
      memories: [{ npc: "pianpian", fact: pending, shared: true }] }));
  expect(first.prompt.本轮存档核对).toContain("未定的提议与已达成的约定分开记");
  expect(first.prompt.本轮存档核对).not.toMatch(/回敲|反问|沉默/);
  expect(first.restored).toMatchObject({ identity_known: false, visibility: "unknown_voice", host: { notes: [note] },
    knowledge: { pianpian: [pending] }, shared_knowledge: [pending] });
  expect(first.restored.facts).toContain(pending);
  expect(JSON.stringify(first.restored)).not.toContain(agreed);
  const recall = await act("刚才说定了吗？", draft([{ kind: "narration", text: "门里只问你是谁，还没应下。" }]));
  expect(recall.prompt.知宥已知事实).toContain(pending);
  expect(recall.prompt.幕后人物记忆.她已听到或见到).toContain(pending);
  expect(recall.prompt.主持记录.notes).toEqual([note]);
  expect(JSON.stringify(recall.prompt.近期经过)).not.toContain("林翩翩");
  for (const { snapshot } of [first, recall]) {
    expect(JSON.stringify(snapshot)).not.toMatch(/林翩翩|敲门信号尚未确认|双方已说定/u);
  }
  const later = await act("我再问一句，这样行吗？", draft([{ kind: "dialogue", speaker: "unknown", text: "行，你敲一下，我回两下。" }],
    { facts: [agreed], notes: [confirmed], memories: [{ npc: "pianpian", fact: agreed, shared: true }] }));
  expect(later.restored).toMatchObject({ identity_known: false, visibility: "unknown_voice",
    host: { notes: [note, confirmed] }, knowledge: { pianpian: [pending, agreed] } });
});
