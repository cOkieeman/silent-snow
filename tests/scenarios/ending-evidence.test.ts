import { expect, it } from "vitest";
import type { HostChange, NarrativeProposal } from "@xueluo/contracts/internal";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

function proposed(text: string, ruling: HostChange = {}): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events: [], ruling, sources: [], response_point: { type: "free_action" } };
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
      { blocks: [{ kind: "dialogue", speaker: "pianpian", text: firstLine }],
        ruling: { notes: ["有一件未完的事"], response_point: { type: "npc_question_pending", question } } },
      { blocks: [{ kind: "dialogue", speaker: "pianpian", text: lastLine }],
        ruling: { ending: { phase: "afterword" }, response_point: { type: "continue_allowed" } } },
      { blocks: [{ kind: "narration", text: "两人在城外的小屋留了下来。" }], ruling: { ending: { phase: "finished" } } },
    ];
    const prompts: { content: string }[][] = [];
    const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), storySource, http: {
      async request(req) {
        const { messages } = JSON.parse(req.body!) as { messages: { content: string }[] };
        prompts.push(messages);
        const content = JSON.stringify(messages[0]!.content.includes("【协议提取】") ? { suggested_actions: [] } : replies.shift());
        return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ message: { content } }] }) };
      },
    } }, reconciliationSeed());
    await runtime.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "reconciliation-fixture", api_key: "test-fixture-secret" });
    const initial = await runtime.createCampaign({});
    const first = await submit(runtime, initial, { command_type: "player_action", payload: { text: "我愿意听你的想法。" } });
    expect(await waitTurn(runtime, initial.campaign_id, first.turn_id!, t => ["committed", "failed"].includes(t.phase)))
      .toMatchObject({ phase: "committed", error: null });
    const pending = await runtime.getPlayerState(initial.campaign_id);
    expect(prompts[0]![0]!.content).toContain("ruling");
    expect(JSON.stringify(pending)).not.toContain("有一件未完的事");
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
    expect(JSON.stringify(afterword)).not.toContain("隐藏结局");

    const final = await submit(runtime, afterword, { command_type: "continue_narration", payload: {} });
    expect(await waitTurn(runtime, initial.campaign_id, final.turn_id!, t => ["committed", "failed"].includes(t.phase)))
      .toMatchObject({ phase: "committed", error: null });
    const closed = await runtime.getPlayerState(initial.campaign_id);
    expect(closed.ending).toEqual({ outcome: "HE", phase: "finished" });
    const invitation = (await storySource.readText("00_开团与主持手册.md"))
      .split('<a id="he-again"></a>')[1]!.split('<a id="pe-yangzhou"></a>')[0]!
      .split(/\r?\n/u).filter(line => line.startsWith("> ")).map(line => line.slice(2).replace(/\*\*/gu, ""));
    expect(invitation).toHaveLength(15);
    expect(closed.latest_blocks.map(b => b.text)).toEqual(["两人在城外的小屋留了下来。", "——", ...invitation]);
    expect(invitation).toContain("而那瓶酒，早在五天以前，便随一骑快马，从永定门外的长队旁掠过。");
    expect(invitation.at(-1)).toBe("欢迎回到永定门外。");
    expect(closed.branch_id).toBe(initial.branch_id);
    expect(closed.allowed_commands).not.toContain("continue_narration");
    expect(replies).toHaveLength(0);
    expect(prompts.some(messages => messages[1]!.content.includes("有一件未完的事"))).toBe(true);
    const saved = await runtime.importSaveArchive(await runtime.exportSaveArchive(initial.campaign_id));
    if (!saved.ok) throw new Error(saved.error.code);
    const reloaded = await runtime.getPlayerState(saved.campaign_id);
    expect(reloaded.ending).toEqual(closed.ending);
    expect(reloaded.latest_blocks.map(b => b.text)).toEqual(closed.latest_blocks.map(b => b.text));
  } finally { await db.dispose(); }
});

it.each([true,false])("does not force a reconciliation line or guess its timing from a legacy flag (safe_reunion=%s)", async safe => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const line = "从今往后，就在这里住着吧。";
    let calls = 0;
    const runtime = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { async propose() {
        calls++;
        return { ...proposed(line,{ending:{phase:"afterword"}}), blocks: [{kind:"dialogue", text:line}] };
      } } }, reconciliationSeed(safe));
    const state = await runtime.createCampaign({});
    const command = await submit(runtime, state, { command_type:"player_action",payload:{text:"我听她说。"} });
    const turn = await waitTurn(runtime, state.campaign_id, command.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.error).toBeNull();
    const after = await runtime.getPlayerState(state.campaign_id);
    expect(after.ending).toEqual({outcome:"HE",phase:"afterword"});
    expect(after.latest_blocks.map(b=>b.text)).toEqual(["我听她说。",line]);
    expect(calls).toBe(1);
  } finally { await db.dispose(); }
});

it("keeps willing, permitted, actually out of the estate and actually out of Beijing distinct through SQLite", async () => {
  const db = await createSqliteSandbox();
  try {
    const left = "她半步在前，知宥紧随，府中的灯火早隔了两重坊巷。";
    const departed = "街上的石砖尽了，向南只剩一径冻土。";
    const script = [
      proposed("守卫勾掉了册上那一行，恭敬地让开去路。", { relationship: "permitted" }),
      proposed(left, { location:"city_street",location_label:"城内街面",visibility:"face_to_face",identified:true }),
      proposed(departed, { location:"outside_beijing",location_label:"北京城外",visibility:"face_to_face",identified:true }),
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
])("records an explicit host request and one fate die across varied departure prose (%s)", async evidence => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const writerCalls: string[] = [];
    const seed = internalFixtures.S02.initial_state;
    const shelter = "灯下有处荒了的茶棚，你们终于在里头坐定。";
    const runtime = await createFixtureRuntime({ sqlite, secrets: memorySecrets(), storySource, http: {
      async request(req) {
        const { messages } = JSON.parse(req.body!) as { messages: { content: string }[] };
        const extracting = messages[0]!.content.includes("【协议提取】");
        const phase = writerCalls.length;
        if (!extracting) writerCalls.push(messages[1]!.content);
        const outcomes = [
          {location:"outside_beijing",location_label:"北京城外",notes:["途中，未安顿"]},
          {notes:["已安顿，待玩家行动"]},
          {request_fate:true},
          {ending:{outcome:"HE",phase:"afterword"}},
        ];
        const content = JSON.stringify(extracting ? {suggested_actions:[]} : {
          blocks:[{kind:"narration",text:[evidence,shelter,"路旁的灯只余一盏。","夜里她的热退去了。"][phase]}],
          ruling:outcomes[phase],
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
    expect(JSON.stringify({ departed, turn })).not.toMatch(/evidence_from_block|departure_focus|awaiting_settlement|departure_care_window/u);
    expect(writerCalls).toHaveLength(1);

    const stopped = await submit(runtime, departed, {command_type:"player_action", payload:{text:"既然有处背风的，我们去里面坐一坐。"}});
    await waitTurn(runtime, initial.campaign_id, stopped.turn_id!, t => t.phase === "committed");
    const resting = await runtime.getPlayerState(initial.campaign_id);
    expect(resting.pending_fate).toBeUndefined();
    const skipped = await submit(runtime, resting, {command_type:"player_action", payload:{text:"我抬头数一数路旁的灯。"}});
    await waitTurn(runtime, initial.campaign_id, skipped.turn_id!, t => t.phase === "committed");
    const pending = await runtime.getPlayerState(initial.campaign_id);
    const { decision_id, turn_id } = pending.pending_fate!;
    const self = await submit(runtime, pending, { command_type: "choose_player_self_roll", payload: { decision_id } });
    await submit(runtime, self.snapshot, { command_type: "submit_player_roll", payload: { decision_id, raw_roll: 11 } });
    await waitTurn(runtime, initial.campaign_id, turn_id, t => t.phase === "committed");
    expect(writerCalls).toHaveLength(4);
    expect(writerCalls[2]).toContain("已安顿，待玩家行动");
    const repo = new SqliteRepository(sqlite);
    expect(await repo.transaction(tx => tx.lockedFate(initial.campaign_id))).toMatchObject({ raw_roll: 11, source: "player" });
    const settled = await runtime.getPlayerState(initial.campaign_id);
    expect(settled.ending).toMatchObject({ outcome: "HE", phase: "afterword" });
  } finally { await db.dispose(); }
});

it.each([
  ["a forged die result", { type: "fate_resolved", survived: true }],
  ["a forged recorded ruling", { type: "host_recorded", change: { ending: { outcome: "HE" } } }],
  ["a control event", { type: "specialty_selected", specialty: "writing" }],
] as const)("rejects %s supplied as model events, even alongside a valid ruling", async (_label, event) => {
  const db = await createSqliteSandbox();
  try {
    const runtime = await createFixtureRuntime({ sqlite: db.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => ({ ...proposed("街头的灯一盏盏暗了下去。"), events: [event] }) } },
      internalFixtures.S02.initial_state);
    const state = await runtime.createCampaign({});
    const accepted = await submit(runtime, state, { command_type: "player_action", payload: { text: "我看向街头。" } });
    const turn = await waitTurn(runtime,state.campaign_id,accepted.turn_id!, t => ["failed", "committed"].includes(t.phase));
    expect(turn.error?.code).toBe("INVALID_PROPOSAL");
    expect((await runtime.getPlayerState(state.campaign_id)).state_version).toBe(state.state_version);
  } finally { await db.dispose(); }
});

it.each([
  ["permission without an earlier offer", { relationship: "permitted" }],
  ["travel without a prescribed route", { location: "outside_beijing", location_label: "水面尽头" }],
  ["an ending before the old calendar", { ending: { outcome:"OTHER",phase:"announced" } }],
  ["a private illness report without a dated milestone", { notes:["已收到王爷的病故消息"] }],
] satisfies [string, HostChange][])("records the host's change without rechecking story prerequisites: %s", async (_label, ruling) => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const runtime = await createFixtureRuntime({ sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
      narrator: { propose: async () => proposed("事情已经办妥。", ruling) } },
      { ...internalFixtures.S02.initial_state, relationships: "considering" });
    const state = await runtime.createCampaign({});
    const cmd = await submit(runtime, state, { command_type: "player_action", payload: { text: "我问起这件事。" } });
    const turn = await waitTurn(runtime,state.campaign_id,cmd.turn_id!, t => ["failed", "committed"].includes(t.phase));
    expect(turn.error).toBeNull();
    const imported = await runtime.importSaveArchive(await runtime.exportSaveArchive(state.campaign_id));
    if (!imported.ok) throw new Error(imported.error.code);
    const data = await new SqliteRepository(sqlite).exportData(imported.campaign_id);
    expect(data.tables.events.map(row=>row.value)).toContainEqual(expect.objectContaining({event:{type:"host_recorded",change:ruling}}));
    expect(JSON.stringify(await runtime.getPlayerState(imported.campaign_id))).not.toContain("已收到王爷的病故消息");
  } finally { await db.dispose(); }
});
