import { expect, it } from "vitest";
import type { NarrativeProposal, WorldEvent } from "@xueluo/contracts/internal";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

function proposed(text: string, ...events: WorldEvent[]): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events, sources: [], response_point: { type: "free_action" } };
}

function reconciliationSeed(safe_reunion = true) {
  const state = internalFixtures.S02.initial_state;
  return { ...state, location: "outside_beijing" as const, scene: { ...state.scene, location_label: "两人歇脚的住处" },
    ending: { ...endingFor(state), health: "risk_resolved" as const, left_estate: true, departed_via: "gate" as const, together: true,
      safe_reunion, duoduo: "illness" as const, duoduo_news_known: true, outcome: "HE" as const,
      phase: "reconciliation" as const, reconciliation: "in_progress" as const },
  };
}

it("keeps the reconciliation dialogue and a real question, then closes the same branch on a later reply", async () => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const question = "你也愿意在这儿住下来么？";
    const firstLine = `旧事说开了，还有眼前的事。${question}`;
    const lastLine = "既然我们都想留下，明日就把屋后的柴理出来。";
    const replies = [
      { blocks: [{ kind: "dialogue", speaker: "pianpian", text: firstLine }] },
      { events: [{ type: "reconciliation_spoken", note: "旧事说开了，还有眼前的事。", settled: true }],
        response_point: { type: "npc_question_pending", question } },
      { blocks: [{ kind: "dialogue", speaker: "pianpian", text: lastLine }] },
      { events: [{ type: "reconciliation_spoken", note: lastLine, settled: true }], response_point: { type: "free_action" } },
      { blocks: [{ kind: "narration", text: "两人在城外的小屋留了下来。" }] },
      { events: [], response_point: { type: "free_action" } },
    ];
    const prompts: { content: string }[][] = [];
    const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), storySource, http: {
      async request(req) {
        const { messages } = JSON.parse(req.body!) as { messages: { content: string }[] };
        prompts.push(messages);
        const content = JSON.stringify(replies.shift());
        return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content } }] }) };
      },
    } }, reconciliationSeed());
    await runtime.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "reconciliation-fixture", api_key: "test-fixture-secret" });
    const initial = await runtime.createCampaign({});
    const first = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我愿意听你的想法。" } });
    expect(await waitTurn(runtime, initial.campaign_id, first.turn_id!, t => ["committed", "failed"].includes(t.phase)))
      .toMatchObject({ phase: "committed", error: null });
    const pending = await runtime.getPlayerState(initial.campaign_id);
    expect(prompts).toHaveLength(2);
    expect(JSON.parse(prompts[0]![1]!.content).这一幕的注意处).toEqual(expect.arrayContaining([expect.stringContaining('speaker:"pianpian"')]));
    expect(JSON.parse(prompts[1]![1]!.content).ending).toMatchObject({ reconciliation: "in_progress", safe_reunion: true });
    expect(pending.ending?.phase).toBe("reconciliation");
    expect(pending.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "林翩翩" });
    expect(pending.latest_blocks.at(-1)).toMatchObject({ text: firstLine, speaker: { speaker_id: "pianpian" } });
    expect(pending.allowed_commands).not.toContain("continue_narration");

    const second = await submit(runtime, pending, { command_type: "player_action", payload: { text: "我也想留在这里，咱们就住下吧。" } });
    expect(await waitTurn(runtime, initial.campaign_id, second.turn_id!, t => ["committed", "failed"].includes(t.phase)))
      .toMatchObject({ phase: "committed", error: null });
    const afterword = await runtime.getPlayerState(initial.campaign_id);
    expect(afterword.ending).toEqual({ outcome: "HE", phase: "afterword" });
    expect(afterword.branch_id).toBe(initial.branch_id);

    const final = await submit(runtime, afterword, { command_type: "continue_narration", payload: {} });
    expect(await waitTurn(runtime, initial.campaign_id, final.turn_id!, t => ["committed", "failed"].includes(t.phase)))
      .toMatchObject({ phase: "committed", error: null });
    expect((await runtime.getPlayerState(initial.campaign_id)).ending).toEqual({ outcome: "HE", phase: "finished" });
    expect(prompts).toHaveLength(6);
    const entries = await sqlite.query<{ event: string }>("SELECT json_extract(payload, '$.event') AS event FROM xl_events WHERE campaign_id=? AND json_extract(payload, '$.event.type')='reconciliation_spoken' ORDER BY rowid", [initial.campaign_id]);
    expect(entries.map(row => JSON.parse(row.event).settled)).toEqual([false, true]);
  } finally { await db.dispose(); }
});

it("retries the Writer for missing reconciliation attribution and records the specific private reason", async () => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const line = "既然话都说开了，我愿在这里安顿。";
    const mark = { events: [{ type: "reconciliation_spoken", note: line, settled: true }], response_point: { type: "free_action" } };
    const replies = [
      { blocks: [{ kind: "dialogue", text: line }] }, mark,
      { blocks: [{ kind: "dialogue", speaker: "pianpian", text: line }] }, mark,
    ];
    const prompts: string[] = [];
    const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), storySource, http: {
      async request(req) {
        const { messages } = JSON.parse(req.body!) as { messages: { content: string }[] };
        prompts.push(messages[0]!.content + "\n" + messages[1]!.content);
        const content = JSON.stringify(replies.shift());
        return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content } }] }) };
      },
    } }, reconciliationSeed());
    await runtime.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "reconciliation-fixture", api_key: "test-fixture-secret" });
    const initial = await runtime.createCampaign({});
    const command = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我也愿意留在这里。" } });
    const turn = await waitTurn(runtime, initial.campaign_id, command.turn_id!, t => ["committed", "failed"].includes(t.phase));
    expect(turn).toMatchObject({ phase: "committed", error: null });
    expect(prompts.map(prompt => prompt.startsWith("【正文生成】"))).toEqual([true, false, true, false]);
    expect(prompts[1]).toContain("【协议提取】");
    expect(prompts[3]).toContain("【协议提取】");
    expect(prompts[2]).toContain("保留实际话语并标注");
    const diagnostics = await sqlite.query<{ reason: string }>("SELECT json_extract(payload, '$.internal_reason') AS reason FROM xl_attempts WHERE campaign_id=? AND json_extract(payload, '$.internal_reason') IS NOT NULL", [initial.campaign_id]);
    expect(diagnostics.map(row => row.reason)).toEqual(["Unestablished story outcome (reconciliation_spoken): missing_speaker"]);
    expect(JSON.stringify(turn)).not.toContain("missing_speaker");
    expect((await runtime.getPlayerState(initial.campaign_id)).ending?.phase).toBe("afterword");
  } finally { await db.dispose(); }
});

it("still refuses reconciliation before a safe reunion and records a state-specific reason", async () => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const line = "旧事已经讲完了。";
    const runtime = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => ({ ...proposed(line, { type: "reconciliation_spoken", note: line, settled: true }),
        blocks: [{ kind: "dialogue", speaker: "pianpian", text: line }] }) } }, reconciliationSeed(false));
    const initial = await runtime.createCampaign({});
    const command = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我先听她说。" } });
    const turn = await waitTurn(runtime, initial.campaign_id, command.turn_id!, t => ["committed", "failed"].includes(t.phase));
    expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
    const diagnostics = await sqlite.query<{ reason: string }>("SELECT json_extract(payload, '$.internal_reason') AS reason FROM xl_attempts WHERE campaign_id=? AND json_extract(payload, '$.internal_reason') IS NOT NULL", [initial.campaign_id]);
    expect(diagnostics.map(row => row.reason)).toEqual(["Unestablished story outcome (reconciliation_spoken): unavailable"]);
    expect(JSON.stringify(turn)).not.toContain("unavailable");
  } finally { await db.dispose(); }
});

it("keeps willing, permitted, actually out of the estate and actually out of Beijing distinct through SQLite", async () => {
  const db = await createSqliteSandbox();
  try {
    const left = "她半步在前，知宥紧随，府中的灯火早隔了两重坊巷。";
    const departed = "街上的石砖尽了，向南只剩一径冻土。";
    const script = [
      proposed("守卫勾掉了册上那一行，恭敬地让开去路。", { type: "permission_obtained" }),
      proposed(left, { type: "pianpian_left_estate", together: true, evidence: "两人已到府外街巷" }),
      proposed(departed, { type: "pianpian_departed", via: "gate", together: true, evidence: "两人已经离京" }),
    ];
    const opts = { sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => script.shift()! } };
    const runtime = await createFixtureRuntime(opts, { ...internalFixtures.S02.initial_state, relationships: "agreed" });
    let state = await runtime.createCampaign({});
    for (const text of ["我听守卫传令。", "我同她一起离府。", "我陪她出城。"]) {
      const command = await submit(runtime, state, { command_type: "player_action", payload: { text } });
      const turn = await waitTurn(runtime, state.campaign_id, command.turn_id!, t => ["failed", "committed"].includes(t.phase));
      expect(turn.error).toBeNull();
      state = await runtime.getPlayerState(state.campaign_id);
      if (text === "我同她一起离府。") expect(state.scene_meta.location_label).toBe("城内街面");
      if (text !== "我陪她出城。") expect(state.scene_meta.location_label).not.toBe("北京城外");
    }
    expect(state.scene_meta.location_label).toBe("北京城外");
    expect(state.ending).toBeUndefined();
    expect(state.pending_decision).toBeNull();
    expect(state).not.toHaveProperty("pending_fate");
    const restored = await runtime.importSaveArchive(await runtime.exportSaveArchive(state.campaign_id));
    expect(restored.ok).toBe(true);
    if (restored.ok) expect((await runtime.getPlayerState(restored.campaign_id)).scene_meta).toEqual(state.scene_meta);
  } finally { await db.dispose(); }
});

it("uses the explicit joint exit flag for new events and preserves saved events without the flag", () => {
  const estate = internalFixtures.S02.initial_state;
  const oldEvidence = "你们一同出了府门。";
  expect(reduceEvent(estate, { type: "pianpian_left_estate", evidence: oldEvidence }).location).toBe("city_street");
  expect(reduceEvent(estate, { type: "pianpian_left_estate", evidence: oldEvidence, together: false })).toMatchObject({
    location: estate.location, visibility: "offstage", ending: { left_estate: true },
  });
  expect(reduceEvent(estate, { type: "pianpian_left_estate", evidence: "府灯已在身后。", together: true }).location).toBe("city_street");
});

it.each([
  "你们一起走出了城门。",
  "守门的兵丁收了路引，摆手放行，你们并肩穿过那段幽暗的砖洞，脚下从石板换成了夯土。再抬头时，城楼已在身后，眼前是望不到头的官道……",
  "守门的兵丁收了路引……挥手放行。你们并肩走出门洞，踏上南去的官道。……回望时，永定门的城楼灰沉沉立在晨光里……",
])("records one departure and locks one fate die from model wire evidence (%s)", async evidence => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const prompts: string[] = [];
    const seed = internalFixtures.S02.initial_state;
    const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), storySource, http: {
      async request(req) {
        const { messages } = JSON.parse(req.body!) as { messages: { content: string }[] };
        prompts.push(messages[0]!.content + "\n" + messages[1]!.content);
        const leaving = prompts.length <= 2;
        const content = JSON.stringify(prompts.at(-1)!.startsWith("【正文生成】") ? {
          blocks: [{ kind: "narration", text: leaving ? evidence : "路旁的灯只余一盏。" }],
        } : {
          events: leaving ? [{ type: "pianpian_departed", via: "gate", together: true, evidence_from_block: 1 }] : [],
          response_point: { type: "free_action" },
        });
        return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content } }] }) };
      },
    } }, {
      ...seed, location: "city_street", scene: { ...seed.scene, location_label: "城内街面" }, relationships: "permitted",
      ending: { ...endingFor(seed), left_estate: true, health: "ill_at_risk", duoduo: "illness", duoduo_news_known: true },
    });
    await runtime.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "fate-fixture", api_key: "test-fixture-secret" });
    const initial = await runtime.createCampaign({});
    const request = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我陪她一起走出城门。" } });
    const turn = await waitTurn(runtime, initial.campaign_id, request.turn_id!, t => ["committed", "failed"].includes(t.phase));
    expect(turn).toMatchObject({ phase: "committed", error: null });
    const departed = await runtime.getPlayerState(initial.campaign_id);
    expect(departed.scene_meta.location_label).toBe("北京城外");
    expect(departed.pending_fate).toBeUndefined();
    expect(JSON.stringify({ departed, turn })).not.toMatch(/evidence_from_block|departure_focus/u);
    expect(prompts[0]).not.toContain("evidence_from_block");
    expect(prompts[1]).toContain('"evidence_from_block":1');
    expect(prompts[1]).toContain("同行离京只提交一次 pianpian_departed");

    const skipped = await submit(runtime, departed, {command_type:"player_action", payload:{text:"我抬头数一数路旁的灯。"}});
    await waitTurn(runtime, initial.campaign_id, skipped.turn_id!, t => t.phase === "committed");
    const pending = await runtime.getPlayerState(initial.campaign_id);
    const { decision_id, turn_id } = pending.pending_fate!;
    const self = await submit(runtime, pending, { command_type: "choose_player_self_roll", payload: { decision_id } });
    await submit(runtime, self.snapshot, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: 11 } });
    await waitTurn(runtime, initial.campaign_id, turn_id, t => t.phase === "committed");
    expect(prompts).toHaveLength(4);
    expect(prompts[3]).toContain("pianpian_cared_for");
    const repo = new SqliteRepository(sqlite);
    expect(await repo.transaction(tx => tx.lockedFate(initial.campaign_id))).toMatchObject({ raw_roll: 11, source: "player" });
    const settled = await runtime.getPlayerState(initial.campaign_id);
    expect(settled.ending).toMatchObject({ outcome: "HE", phase: "afterword" });
  } finally { await db.dispose(); }
});

it.each(["prose", "health event"])("stops a premature verdict before the fate draw (%s)", async (form) => {
  const db = await createSqliteSandbox();
  try {
    const seed = internalFixtures.S02.initial_state;
    const text = "你们一起走出了城门。大夫确认她已经脱险，她活了下来。";
    const events: WorldEvent[] = [{ type: "pianpian_departed", via: "gate", together: true, evidence: "你们一起走出了城门" }];
    if (form === "health event") events.push({ type: "pianpian_health_observed", health: "risk_resolved", evidence: "大夫确认她已经脱险" });
    const runtime = await createFixtureRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => proposed(text, ...events) } }, {
      ...seed, ending: { ...endingFor(seed), left_estate: true, health: "ill_at_risk" },
    });
    const state = await runtime.createCampaign({});
    const accepted = await submit(runtime, state, { command_type: "player_action", payload: { text: "我陪她出城。" } });
    const turn = await waitTurn(runtime, state.campaign_id, accepted.turn_id!, t => ["committed", "failed"].includes(t.phase));
    expect(turn.error?.code).toBe("INVALID_PROPOSAL");
    expect((await runtime.getPlayerState(state.campaign_id)).state_version).toBe(state.state_version);
  } finally { await db.dispose(); }
});

it.each([
  ["未到双方商定阶段便放行", { type: "permission_obtained" }],
  ["未离府便离京", { type: "pianpian_departed", via: "gate", together: true, evidence: "一起走出了城门" }],
  ["未有病情或照护便说病险已解", { type: "pianpian_health_observed", health: "risk_resolved", evidence: "医者说她已无险" }],
  ["未有日历病故便记已获死讯", { type: "duoduo_outcome_known", outcome: "illness", evidence: "已收到王爷的病故消息" }],
] satisfies [string, WorldEvent][])("rejects an ending event without its state prerequisites: %s", async (_label, event) => {
  const db = await createSqliteSandbox();
  try {
    const runtime = await createFixtureRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => proposed("事情已经办妥。", event) } }, { ...internalFixtures.S02.initial_state, relationships: "considering" });
    const state = await runtime.createCampaign({});
    const cmd = await submit(runtime, state, { command_type: "player_action", payload: { text: "我问起这件事。" } });
    const turn = await waitTurn(runtime, state.campaign_id, cmd.turn_id!, t => ["failed", "committed"].includes(t.phase));
    expect(turn.error?.code).toBe("INVALID_PROPOSAL");
    expect((await runtime.getPlayerState(state.campaign_id)).state_version).toEqual(state.state_version);
  } finally { await db.dispose(); }
});
