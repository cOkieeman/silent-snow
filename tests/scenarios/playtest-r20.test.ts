import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlayerCommandSchema, ResponsePointSchema } from "@xueluo/contracts";
import type { NarrativeProposal, WorldState } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

let database: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => {
  database = await createSqliteSandbox();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await database.dispose();
});

const free = { type: "free_action" } as const;
const narration = (text: string) => ({ kind: "narration", text } as const);

function at(location: WorldState["location"], day: number, hour: number, base = openingState()): WorldState {
  const clock = storyMoment(2, day, hour);
  return { ...base, intro_pending: false, gate_queue: location === "yongding_gate", location,
    scene: { ...base.scene, ...describeStoryMoment(clock) }, calendar: { ...calendarFor(base), clock } };
}

async function open(seed: WorldState) {
  const sqlite = database.open();
  const replies: unknown[] = [];
  const prompts: { system: string; user: string }[] = [];
  const request = async (httpRequest: HttpRequest) => {
    const { messages } = JSON.parse(httpRequest.body!) as { messages: { role: string; content: string }[] };
    prompts.push({ system: messages.find(message => message.role === "system")!.content,
      user: messages.find(message => message.role === "user")!.content });
    const output = replies.shift();
    if (output === undefined) throw new Error("Unexpected model request in R20 test");
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [{ finish_reason: "stop",
      message: { content: typeof output === "string" ? output : JSON.stringify(output) } }] }) };
  };
  const game = await createFixtureRuntime({ sqlite, http: { request }, secrets: memorySecrets(), storySource }, seed);
  await game.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "r20",
    api_key: "r20-deterministic-test-key" });
  let state = await game.createCampaign({});
  const cid = state.campaign_id;
  const command = async (input: Parameters<typeof submit>[2]) => {
    const result = await submit(game, state, input);
    const turn = await waitTurn(game, cid, result.turn_id!, ({ phase }) =>
      ["committed", "failed", "awaiting_decision_confirmation", "needs_character_setup"].includes(phase));
    state = await game.getPlayerState(cid);
    return turn;
  };
  const act = (text: string, blocks: NarrativeProposal["blocks"], events: NarrativeProposal["events"] = [],
    response_point: NarrativeProposal["response_point"] = free) => {
    replies.push({ blocks }, { events, response_point });
    return command({ command_type: "player_action", payload: { text } });
  };
  const diagnostic = async (turnId: string) => (await sqlite.query<{ reason: string }>(
    "SELECT json_extract(payload,'$.internal_reason') reason FROM xl_attempts WHERE campaign_id=? AND json_extract(payload,'$.turn_id')=?",
    [cid, turnId]))[0]?.reason;
  return { sqlite, game, cid, prompts, replies, command, act, diagnostic, state: () => state };
}

it("T1/T3 carries an agreed meeting, public knowledge and private reflection past farewell, overnight movement and the history window", async () => {
  const run = await open(at("courtyard", 11, 20, internalFixtures.S02.initial_state));
  const meeting = "明日清晨在痘神庙侧路相见";
  const oldTalk = "上回说到城外松桥的题字";
  const privateNote = "她暂时把这句话当作安慰，仍怕他失约";
  const farewell = await run.act("说完松桥的事，约她明早见，我便告辞。", [
    { kind: "dialogue", speaker: "pianpian", text: "好，" + meeting + "。" },
    narration("她把门合上，脚步声渐远。"),
  ], [
    { type: "scene_contact", mode: "offstage" },
    { type: "npc_learned", npc: "pianpian", fact: meeting, source: "heard_from_player" },
    { type: "npc_learned", npc: "pianpian", fact: oldTalk, source: "heard_from_player" },
    { type: "npc_reflected", npc: "pianpian", observation: privateNote },
    { type: "npc_reflected", npc: "pianpian", observation: "担心" },
  ]);
  expect(run.prompts[0]!.system).toContain("分别后的行程和心思不能当成亲耳听到的谈话");
  expect(run.prompts[1]!.system).toContain("双方说定约见时，地点、实际约定的日期和时段可同时记在 player_observed 和 npc_learned");
  expect(farewell.phase).toBe("committed");
  expect(run.state().stage.visibility_mode).toBe("offstage");
  expect((await run.act("我回去歇一夜，次晨赴约。", [narration("一夜过去，你到了痘神庙侧路。")], [
    { type: "story_time_advanced", minutes: 600 },
    { type: "scene_moved", method: "travel", location: "pox_temple" },
  ])).phase).toBe("committed");
  expect(run.state().scene_meta.lunar_date).toContain("二月十二");
  expect((await run.act("我循声望过去。", [{ kind: "dialogue", speaker: "pianpian", text: "知宥，我也到了。" }], [
    { type: "scene_contact", mode: "face_to_face" },
  ])).phase).toBe("committed");
  expect(JSON.parse(run.prompts.at(-2)!.user).前情纪要).toEqual(expect.arrayContaining([expect.stringContaining("已与林翩翩相认"), meeting]));
  expect(run.state().latest_blocks.at(-1)?.speaker).toMatchObject({ display_name: "林翩翩", identity_confirmed: true });

  for (let i = 3; i < 35; i++) {
    if (i === 9) expect(run.prompts.at(-2)!.user).toContain("她把门合上，脚步声渐远。");
    // Remove the approval metadata to exercise an older save whose provenance is only in the adopted events.
    if (i === 33) await run.sqlite.run("UPDATE xl_branches SET payload=json_remove(payload,'$.state.shared_knowledge') WHERE campaign_id=?", [run.cid]);
    const passage = i === 34 ? "她接着说起" + oldTalk + "。你不用担心。"
      : i >= 9 ? "她添了一点灯油。" + "灯火照在窗纸上。".repeat(420) : "她添了一点灯油。";
    expect((await run.act("继续听。", [narration(passage)])).phase).toBe("committed");
  }
  const { 近期经过, 前情纪要, 幕后人物记忆 } = JSON.parse(run.prompts.at(-2)!.user);
  expect(JSON.stringify(近期经过)).not.toContain("她把门合上，脚步声渐远。");
  expect(前情纪要).toEqual(expect.arrayContaining([meeting, oldTalk]));
  expect(幕后人物记忆).toMatchObject({
    她已听到或见到: expect.arrayContaining([meeting, oldTalk]), 她的心境: expect.arrayContaining([privateNote, "担心"]),
  });
  const snapshot = run.state();
  const exported = await run.game.exportNovelMarkdown(run.cid, snapshot.branch_id);
  expect(JSON.stringify(snapshot) + exported).not.toMatch(/幕后人物记忆|shared_knowledge|仍怕他失约/u);
  run.replies.push({ blocks: [narration(privateNote)] }, { events: [], response_point: free },
    { blocks: [narration("她多看了你一眼。")] }, { events: [], response_point: free });
  const guarded = await run.command({ command_type: "player_action", payload: { text: "我看着她。" } });
  expect(guarded.phase).toBe("committed");
  expect(await run.diagnostic(guarded.turn_id)).toContain("Private narrative material");
}, 15_000);

it("T1 keeps what the guard has already heard in the next Writer request", async () => {
  const run = await open(at("yongding_gate", 10, 18));
  const name = "守卫已听知宥报上名字";
  expect((await run.act("我报姓名方知宥，其他也照实说。", [narration("守卫听完，把名录往前翻了一页。")], [
    { type: "npc_learned", npc: "guard", source: "heard_from_player", fact: name },
  ])).phase).toBe("committed");
  expect((await run.act("我等他看完。", [narration("守卫把名字记在簿子上。")])).phase).toBe("committed");
  expect(JSON.parse(run.prompts[2]!.user).幕后人物记忆.当值守卫所知).toContain(name);
});

it.each(["yongding_gate", "observation_ward", "pox_temple", "courtyard"] as const)("T2 keeps the full NPC guidance in %s", async location => {
  const run = await open(at(location, location === "yongding_gate" ? 10 : 11, 18));
  expect((await run.act("我留意四周。", [narration("廊檐下滴着水。")])).phase).toBe("committed");
  const writer = JSON.parse(run.prompts[0]!.user);
  const required = ["1.6 每个人都在过自己的日子", "一、先让这个人判断和行动", "二、让台词成为交谈",
    "三、气口", "四、动作与旁白", "六、生成后只检查这些要紧处"];
  for (const heading of required) expect(run.prompts[0]!.system).toContain(heading);
  expect(run.prompts[0]!.system).toContain("2.3 难度怎么定，什么时候才掷");
  expect(run.prompts[0]!.system).toContain("自然汉语");
  if (location === "yongding_gate") {
    const system = run.prompts[0]!.system;
    for (const heading of ["3.3 城中的规则与生活", "4.1 方知宥", "4.1f 知宥的病相和行动", "第二段 前面两人说话"]) {
      expect(system.includes(heading)).toBe(true);
    }
    expect(system.match(/4\.1f 知宥的病相和行动/gu)).toHaveLength(1);
    expect(writer.这一幕的注意处).toContain("未经玩家同意不擅自转送，实际放行或完成交接才记作抵达。");
    expect(JSON.stringify(writer.这一幕的注意处)).not.toMatch(/脸红|高个|矮个/u);
    expect(run.prompts[0]!.user).not.toContain("旗人十个里头要死八九个");
  }
});

it("T2 includes the complete disease and movement subsection outside the gate", async () => {
  const run = await open(at("observation_ward", 11, 10));
  expect((await run.act("我看看有没有红点。", [narration("你掀开衣领看了看。")])).phase).toBe("committed");
  expect(run.prompts[0]!.system.includes("4.1f 知宥的病相和行动")).toBe(true);
  expect(JSON.parse(run.prompts[0]!.user)).not.toHaveProperty("本轮参考");
});

it("T2 keeps R3, R4.1 and R6 together while she is considering the invitation", async () => {
  const run = await open(at("courtyard", 11, 16, internalFixtures.S02.initial_state));
  const found = (system: string) => {
    for (const title of ["六 R3 ", "七 R4 ", "R4.1", "八 R6", "五、林翩翩", "4.2 林翩翩"]) {
      expect(system.includes(title)).toBe(true);
    }
  };
  expect((await run.act("我带你走。", [{ kind: "dialogue", speaker: "pianpian", text: "你让我想一想。" }], [
    { type: "help_offered" }, { type: "help_considered" },
  ])).phase).toBe("committed");
  expect((await run.act("你慢慢说。", [narration("她把手从门框上收回来。")])).phase).toBe("committed");
  found(run.prompts[0]!.system);
  expect(run.prompts[2]!.system === run.prompts[0]!.system).toBe(true);
});

it("T2/T4 records first sleep before the old 20:00 cutoff and repairs a missing next-morning clock event", async () => {
  const run = await open(at("observation_ward", 10, 18.5));
  const early = await run.act("登记时我都如实回答，回房睡下。", [
    narration("看院人记下你的姓名。你回房睡着，梦里又见扬州旧日。"),
  ], [{ type: "calendar_milestone", milestone: "player_first_sleep" }]);
  expect(early.phase).toBe("committed");
  expect(run.prompts[1]!.user).toContain("确已首次睡着");
  run.replies.push(
    { blocks: [narration("一夜过去，窗纸透出了晨光。")] },
    { events: [], response_point: free },
    { events: [{ type: "story_time_advanced", minutes: 690 }], response_point: free },
  );
  const next = await run.command({ command_type: "player_action", payload: { text: "我睡到清晨再起来。" } });
  expect(next.phase).toBe("committed");
  expect(await run.diagnostic(next.turn_id)).toContain("Narrated time advance needs a matching event");
  expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十一", time_of_day: "清晨" });
  expect((await run.act("我在庙里的晾衣处顺声望过去。", [narration("你朝前望过去，认出那是林翩翩。")], [
    { type: "scene_moved", location: "pox_temple_laundry", method: "travel" }, { type: "scene_contact", mode: "face_to_face" },
  ])).phase).toBe("committed");
  expect(JSON.parse(run.prompts.at(-2)!.user).前情纪要).toContain("知宥已通过初夜梦境恢复扬州旧忆，本局尚未相认。");
  expect(run.prompts.at(-2)!.system.includes("5.3a 二月十一 那一眼")).toBe(true);
});

it("T4 rewrites an earlier present-tense date but leaves historical dialogue alone", async () => {
  const run = await open(at("courtyard", 11, 20, internalFixtures.S02.initial_state));
  run.replies.push({ blocks: [narration("二月十一上午，她把门打开。")] }, { events: [], response_point: free },
    { blocks: [{ kind: "dialogue", speaker: "pianpian", text: "二月十一上午，我在庙里听人说起过。" }] },
    { events: [], response_point: free });
  const turn = await run.command({ command_type: "player_action", payload: { text: "你今日什么时候知道的？" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toContain("Narration goes backward in story time");
  expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十一", time_of_day: "夜里" });
  expect(run.state().latest_blocks.at(-1)?.text).toBe("二月十一上午，我在庙里听人说起过。");
});

it.each([
  ["到了清晨，雪停了。", 600, "清晨"],
  ["到了天亮。", 600, "清晨"],
  ["到了凌晨，外头安静了。", 300, "凌晨"],
] as const)("T4 treats an implicit overnight change as %s", async (prose, minutes, time_of_day) => {
  const run = await open(at("observation_ward", 11, 20));
  run.replies.push({ blocks: [narration(prose)] }, { events: [], response_point: free },
    { events: [{ type: "story_time_advanced", minutes }], response_point: free });
  const turn = await run.command({ command_type: "player_action", payload: { text: "我今晚歇下，醒了再起来。" } });
  expect(turn.phase).toBe("committed");
  expect(run.prompts).toHaveLength(3);
  expect(await run.diagnostic(turn.turn_id)).toBe("Narrated time advance needs a matching event");
  expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十二", time_of_day });
});

it("T3 gives a rewritten draft all three extraction attempts and keeps diagnostics internal", async () => {
  const run = await open(at("observation_ward", 11, 18));
  run.replies.push(
    { blocks: [narration("你答应额外帮掌柜送信。")] },
    "{", {}, { writer_issue: "player_agency" },
    { blocks: [narration("你照实答了姓名，回房便睡下。")] },
    "{", {}, { events: [{ type: "calendar_milestone", milestone: "player_first_sleep" }], response_point: free },
  );
  const turn = await run.command({ command_type: "player_action", payload: { text: "我问啥答啥，直接回房睡下。" } });
  expect(turn.phase).toBe("committed");
  expect(run.prompts).toHaveLength(8);
  expect(run.prompts[1]!.system).toContain("例行登记或回房睡下");
  const diagnostic = await run.diagnostic(turn.turn_id);
  expect(diagnostic?.split("\n")).toHaveLength(5);
  expect(diagnostic).toContain("extractor flagged writer issue: player_agency");
  expect(JSON.stringify(run.state())).not.toMatch(/帮掌柜送信|player_agency|internal_reason/u);
});

it("T3 separates attempting to flee from actual departure and preserves the roll through resolution", async () => {
  const run = await open(at("yongding_gate", 10, 18, { ...openingState(), player_specialty: "physique" }));
  const decision = { kind: "ordinary", action_summary: "从官差手边抢开", difficulty_dc: 10, specialty_key: "physique",
    success_stakes: "成功便脱出队伍", failure_stakes: "失败便被挡在查验桌前" };
  run.replies.push(
    { blocks: [narration("你已经避开守卫，跑到了官道上。")] },
    { writer_issue: "unresolved_risk" },
    { blocks: [narration("守卫横身来拦，你瞧见一侧还有半步空隙。")] },
    { decision, events: [{ type: "left_gate_queue" }], response_point: free },
    { decision, events: [], response_point: free },
  );
  const pending = await run.command({ command_type: "player_action", payload: { text: "我试着从守卫面前逃出去。" } });
  expect(pending.phase).toBe("awaiting_decision_confirmation");
  expect(run.state().scene_meta.location_label).toBe("永定门外");
  expect(await run.diagnostic(pending.turn_id)).toContain("extractor flagged writer issue: unresolved_risk");
  expect(await run.diagnostic(pending.turn_id)).toContain("Unexpected decision");
  run.replies.push({ blocks: [narration("你从空隙抢出，到了官道上。")] }, { events: [{ type: "left_gate_queue" }], response_point: free });
  const accepted = await submit(run.game, run.state(), { command_type: "submit_player_roll",
    payload: { decision_id: run.state().pending_decision!.decision_id, raw_roll: 17 } });
  const resolved = await waitTurn(run.game, run.cid, accepted.turn_id!, ({ phase }) => phase === "committed" || phase === "failed");
  expect(resolved.phase).toBe("committed");
  expect(resolved.decision).toMatchObject({ raw_roll: 17, total: 19, succeeded: true });
  expect((await run.game.getPlayerState(run.cid)).scene_meta.location_label).toContain("路上");
});

it.each([
  ["cg02", "temple_prayer_distant_back", "殿内香案前有人跪着祈愿。你望见她的背影。", "你望见她的背影"],
  ["cg03", "temple_prayer_near_profile", "她持香不动。你走近才看清她的侧颜。", "你走近才看清她的侧颜"],
] as const)("T4 can retrieve and approve %s across adjacent visible sentences while leaving a first witness anonymous", async (kind, observed, prose, evidence) => {
  const run = await open(at("city_street", 11, 10));
  run.replies.push({ blocks: [narration(prose)] }, {
    events: [{ type: "scene_moved", location: "pox_temple", method: "travel" }, { type: "scene_contact", mode: "face_to_face" }],
    response_point: free, presentation: [{ kind, observed, evidence }],
  });
  expect((await run.command({ command_type: "player_action", payload: { text: "我去上香。" } })).phase).toBe("committed");
  expect(JSON.parse(run.prompts[1]!.user).illustration_options.map(({ kind: id }: { kind: string }) => id)).toContain(kind);
  expect(run.state().cues).toEqual(expect.arrayContaining([expect.objectContaining({ asset_id: "cg_" + kind.slice(-2) })]));
  expect(run.state().stage.character_asset_id).toBeNull();
});

it("T4 uses the actual asker and keeps an unknown voice anonymous in all public results", async () => {
  const run = await open(internalFixtures.S03.initial_state);
  const question = "门外是谁？";
  const result = await run.act("我靠近听。", [{ kind: "dialogue", speaker: "unknown", text: question }], [],
    { type: "npc_question_pending", question, asker_display_name: "林翩翩" });
  expect(result.phase).toBe("committed");
  expect(result.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "未知声源" });
  expect(JSON.stringify({ result, snapshot: run.state() })).not.toMatch(/林翩翩|pianpian/u);

  const room = await open(at("courtyard", 11, 10, internalFixtures.S02.initial_state));
  room.replies.push({ blocks: [narration("看院人把簿子翻开。"), { kind: "dialogue", text: "你从哪里来？" }] },
    { events: [], response_point: { type: "npc_question_pending", question_from: "last_dialogue", asker_display_name: "看院人" } });
  const asked = await room.command({ command_type: "player_action", payload: { text: "我走到门边。" } });
  expect(asked.response_point).toEqual({ type: "npc_question_pending", question: "你从哪里来？", asker_display_name: "看院人" });
  expect(ResponsePointSchema.parse({ type: "npc_question_pending", question })).not.toHaveProperty("asker_display_name");
});

it.each(["老林头", "管事", "婆子", "春杏", "顾福", "门房", "郎中", "大夫", "偏院看守"])(
  "T4 preserves the attested asker when %s's question is summarized",
  async asker_display_name => {
    const run = await open(at("courtyard", 11, 10, internalFixtures.S02.initial_state));
    const question = asker_display_name + "问你在京城哪里落脚。";
    const turn = await run.act("我到门边去。", [
      narration(asker_display_name + "从门里迎了出来。"),
      narration("外面还站着几个人。"),
      { kind: "dialogue", text: "在京城歇在哪一处？" },
    ], [], { type: "npc_question_pending", question, asker_display_name });
    expect(turn.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name });
    expect(run.state().response_point).toEqual(turn.response_point);
  },
);

it("T4 fills a missing asker from the last tagged dialogue without disclosing an unknown identity", async () => {
  const guard = await open(at("yongding_gate", 10, 18));
  const question = "官差问你是从哪里来的。";
  const asked = await guard.act("我走近查验桌。", [
    { kind: "dialogue", speaker: "guard", text: "从何处来？" },
    narration("他等着你回话。"),
  ], [], { type: "npc_question_pending", question });
  expect(asked.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
  const wall = await open(internalFixtures.S03.initial_state);
  const anonymous = await wall.act("我停下来听。", [
    { kind: "dialogue", speaker: "unknown", text: "是谁在那里？" },
  ], [], { type: "npc_question_pending", question: "墙后的人问门外是谁。" });
  expect(anonymous.response_point).toMatchObject({ asker_display_name: "未知声源" });
  expect(JSON.stringify({ anonymous, state: wall.state() })).not.toMatch(/翩翩|林悔儿|pianpian/u);
});

it("T4 keeps an unslept late first meeting anonymous until actual recognition", async () => {
  const privateNote = "她一直把那张藏起的旧纸当成唯一凭据";
  const run = await open({ ...at("clothing_shop", 14, 10), reflection: [privateNote] });
  const question = "你也来挑衣裳？";
  expect((await run.act("我抬眼看向铺里的人。", [{ kind: "dialogue", speaker: "pianpian", text: question }], [
    { type: "scene_contact", mode: "face_to_face" },
  ], { type: "npc_question_pending", question, asker_display_name: "林翩翩" })).phase).toBe("committed");
  expect(run.state().response_point).toMatchObject({ asker_display_name: "未知声源" });
  expect(run.state().stage.character_asset_id).toBeNull();
  const recognizedQuestion = "如今你还记得翩翩这个名字么？";
  const recognizedBlocks = [narration("面前的人原来是林翩翩。"),
    { kind: "dialogue", speaker: "pianpian", text: recognizedQuestion }];
  const recognition = {
    events: [
      { type: "scene_contact", mode: "face_to_face", identified: true },
      { type: "player_observed", fact: "在衣饰铺当面认出了林翩翩" },
    ],
    response_point: { type: "npc_question_pending", question: recognizedQuestion },
  };
  run.replies.push({ blocks: [narration(privateNote), ...recognizedBlocks] }, recognition,
    { blocks: recognizedBlocks }, recognition);
  const result = await run.command({ command_type: "player_action", payload: { text: "我看清了她的脸，这才认出是谁。" } });
  expect(result.phase).toBe("committed");
  expect(await run.diagnostic(result.turn_id)).toContain("Private narrative material");
  expect(result.response_point).toEqual({ type: "npc_question_pending", question: recognizedQuestion, asker_display_name: "林翩翩" });
  expect(run.state().latest_blocks.at(-1)?.speaker).toMatchObject({ display_name: "林翩翩", identity_confirmed: true });
  expect(JSON.stringify(run.state())).not.toContain(privateNote);
});

it("T4 keeps a still-anonymous voice anonymous even if contact ends in this turn", async () => {
  const run = await open(internalFixtures.S03.initial_state);
  const exit = { events: [{ type: "scene_contact", mode: "offstage" }], response_point: free };
  run.replies.push({ blocks: [narration("你听见林翩翩走远了。")] }, exit,
    { blocks: [narration("墙后的脚步声远了。")] }, exit);
  const result = await run.command({ command_type: "player_action", payload: { text: "我留在原地听动静。" } });
  expect(result.phase).toBe("committed");
  expect(await run.diagnostic(result.turn_id)).toContain("Private narrative material");
  expect(run.state().stage.visibility_mode).toBe("offstage");
  expect(JSON.stringify(run.state())).not.toContain("林翩翩");
});

it("T5 filters scene and private memory from OOC and passes optional wait goals through both stages", async () => {
  const seed = { ...at("pox_temple_laundry", 11, 10), reflection: ["只有主持人才知道的陈年旧约"] };
  const run = await open(seed);
  run.replies.push({ blocks: [{ kind: "ooc_answer", text: "巷子拐角外看不清，眼下还不能确认有人能听见。" }] });
  const answer = await run.command({ command_type: "ooc_question", payload: { text: "我站在这里，旁人能听见吗？" } });
  expect(answer.phase).toBe("committed");
  expect(run.prompts).toHaveLength(1);
  expect(run.prompts[0]!.system).toContain("只答玩家问的那一层");
  expect(run.prompts[0]!.system).toContain("不确认或复述该前提，也不另给行动指令");
  expect(JSON.parse(run.prompts[0]!.user).相关资料).toEqual([]);
  expect(run.prompts[0]!.user).not.toMatch(/保证相遇|5\.3a|陈年旧约|ref-r|#cg|幕后人物记忆/u);
  const until = "等到香客走过";
  run.replies.push({ blocks: [narration("你等了 6 分钟，听见香客从侧门走过去。")] },
    { events: [{ type: "story_time_advanced", minutes: 30 }], response_point: free },
    { events: [{ type: "story_time_advanced", minutes: 6 }], response_point: free });
  const settled = await run.command({ command_type: "fast_forward", payload: { minutes: 30, until } });
  expect(settled.phase).toBe("committed");
  expect(await run.diagnostic(settled.turn_id)).toContain("Targeted wait time does not match the narration");
  expect(JSON.parse(run.prompts[1]!.user)).toMatchObject({ 玩家等候目标: until, 获准等候上限分钟: 30 });
  expect(JSON.parse(run.prompts[2]!.user)).toMatchObject({ command: { payload: { minutes: 30, until } } });
  const [row] = await run.sqlite.query<{ minutes: number }>("SELECT json_extract(payload,'$.state.calendar.clock.minute_of_day') minutes FROM xl_branches WHERE campaign_id=?", [run.cid]);
  expect(row?.minutes).toBe(606);
  const old = { ...internalFixtures.S01.commands[0], command_type: "fast_forward", payload: { minutes: 15 } };
  expect(PlayerCommandSchema.parse(old).payload).toEqual({ minutes: 15 });
  expect(PlayerCommandSchema.parse({ ...old, payload: { minutes: 15, until } }).payload).toEqual({ minutes: 15, until });
  run.replies.push({ blocks: [{ kind: "ooc_answer", text: "眼下没有可以确认的消息。" }] });
  expect((await run.command({ command_type: "ooc_question",
    payload: { text: "后面哪天多铎会病、我要怎么才能触发全部 CG？" },
  })).phase).toBe("committed");
  const spoilerPrompt = JSON.parse(run.prompts.at(-1)!.user);
  expect(spoilerPrompt.相关资料).toEqual([]);
  expect(spoilerPrompt.回答边界).toContain("不要猜测评分、好感条或其他机制");
});

it("commits a targeted hold with natural prose and private writer time after repairing an extractor mismatch", async () => {
  const run = await open(at("pox_temple_laundry", 11, 10));
  const text = "一盏茶工夫，侧门外响起脚步声，香客走了过去。";
  const time = (minutes: number) => ({ type: "story_time_advanced", minutes });
  run.replies.push({ blocks: [narration(text)], waited_minutes: 9 },
    { events: [time(20)], response_point: free },
    { events: [time(9)], response_point: free });
  const turn = await run.command({ command_type: "fast_forward", payload: { minutes: 30, until: "等到香客走过" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Wait time does not match writer evidence");
  expect(run.prompts).toHaveLength(3);
  expect(run.prompts[0]!.system).toContain("别把分钟数或字段名写进正文");
  expect(JSON.parse(run.prompts[1]!.user)).toMatchObject({ waited_minutes: 9, blocks: [narration(text)] });
  expect(run.state().latest_blocks.map(block => block.text)).toEqual([text]);
  const rows = await run.sqlite.query<{ event: string }>("SELECT json_extract(payload,'$.event') event FROM xl_events WHERE campaign_id=?", [run.cid]);
  expect(rows.map(row => JSON.parse(row.event)).filter(event => event.type === "story_time_advanced")).toEqual([time(9)]);
  const saved = await run.sqlite.query("SELECT payload FROM xl_candidates WHERE campaign_id=?", [run.cid]);
  expect(JSON.stringify({ snapshot: run.state(), turn, saved })).not.toContain("waited_minutes");
});

it("does not commit a reached target with zero elapsed time when the writer omitted minutes for an explicit wait", async () => {
  const run = await open(at("road", 11, 6));
  const blocks = [narration("你在房里听着。约莫过了一盏茶工夫，外头响起卸门板的动静。")];
  run.replies.push({ blocks }, { blocks, waited_minutes: 10 }, {
    events: [{ type: "story_time_advanced", minutes: 10 }], response_point: free,
  });
  const turn = await run.command({ command_type: "fast_forward", payload: { minutes: 30, until: "等到伙计卸门板" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("writer omitted elapsed minutes for a narrated wait");
  const rows = await run.sqlite.query<{ minute: number }>(
    "SELECT json_extract(payload,'$.state.calendar.clock.minute_of_day') minute FROM xl_branches WHERE campaign_id=?", [run.cid]);
  expect(rows[0]?.minute).toBe(370);
  expect(JSON.parse(run.prompts[2]!.user)).toMatchObject({ waited_minutes: 10 });
});

it.each([0, 6])("keeps %i minutes before the first new question and rewrites a writer time beyond the authorized interval", async minutes => {
  const run = await open(at("yongding_gate", 10, 18));
  const question = "轮到你了，你姓什么？";
  const draft = {
    blocks: [narration(minutes ? "你在原处等了一会儿。守卫把笔搁下。" : "守卫立刻转过身来。"),
      { kind: "dialogue", speaker: "guard", text: question }],
    waited_minutes: minutes,
  };
  run.replies.push({ ...draft, waited_minutes: 31 }, draft, {
    events: minutes ? [{ type: "story_time_advanced", minutes }] : [],
    response_point: { type: "npc_question_pending", question_from_block: 2 },
  });
  const turn = await run.command({ command_type: "fast_forward", payload: { minutes: 30 } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("writer wait exceeds authorized interval");
  expect(run.prompts.map(({ system }) => system.split("\n")[0])).toEqual([
    expect.stringContaining("【正文生成】"), expect.stringContaining("【正文生成】"), expect.stringContaining("【协议提取】"),
  ]);
  expect(JSON.parse(run.prompts[2]!.user)).toMatchObject({ waited_minutes: minutes });
  expect(run.state().response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
  const rows = await run.sqlite.query<{ event: string }>("SELECT json_extract(payload,'$.event') event FROM xl_events WHERE campaign_id=?", [run.cid]);
  expect(rows.map(row => JSON.parse(row.event)).filter(event => event.type === "story_time_advanced"))
    .toEqual(minutes ? [{ type: "story_time_advanced", minutes }] : []);
});

it("rewrites a wait that moves or puts the player to sleep even if the extractor records only elapsed time", async () => {
  const run = await open(at("road", 11, 6));
  const reply = { events: [{ type: "story_time_advanced", minutes: 15 }], response_point: free };
  const prose = "一刻来钟，隔壁响起了卸门板的声音。";
  run.replies.push({ blocks: [narration("你提着行囊上楼。你和衣躺下。")], waited_minutes: 15 }, reply,
    { blocks: [narration(prose)], waited_minutes: 15 }, reply);
  const turn = await run.command({ command_type: "fast_forward", payload: { minutes: 30, until: "等到铺面开门" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Waiting did not authorize moving or sleeping");
  expect(run.state().latest_blocks.map(block => block.text)).toEqual([prose]);
  expect(run.prompts).toHaveLength(4);
});

it.each([
  ["我抓一把残雪往额头上抹，想瞒过守卫。", "conceal_fever"],
  ["我见守卫伸手来拦，拔腿就跑。", "flee_guard"],
] as const)("L1 repairs an omitted ordinary decision for %s without rolling or rewriting", async (text, risk) => {
  const run = await open(at("yongding_gate", 10, 18));
  run.replies.push(
    { blocks: [narration("守卫离你还有半步。")] },
    { events: [], response_point: free },
    { events: [], response_point: free, decision: {
      kind: "ordinary", action_summary: "避开查验", difficulty_dc: 10, specialty_key: "physique",
      success_stakes: "避开守卫眼下的查验", failure_stakes: "守卫继续查验",
    } },
  );
  const turn = await run.command({ command_type: "player_action", payload: { text } });
  expect(turn.phase).toBe("needs_character_setup");
  expect(await run.diagnostic(turn.turn_id)).toBe("extractor missed ordinary gate risk decision");
  expect(JSON.parse(run.prompts[1]!.user).turn_preset.gate_risk).toBe(risk);
  expect(run.prompts).toHaveLength(3);
  expect(turn.decision?.raw_roll ?? null).toBeNull();
});

it.each([
  "我用雪抹了抹额头，等官差问话。",
  "如果守卫来拦，我要不要拔腿就跑？",
  "我不打算蒙混过去，只用雪擦擦额头。",
  "守卫没有来拦，我退出队伍。",
])("L1 does not require a decision for %s", async text => {
  const run = await open(at("yongding_gate", 10, 18));
  expect((await run.act(text, [narration("查验桌那边有人翻了翻簿子。")])).phase).toBe("committed");
  expect(JSON.parse(run.prompts[1]!.user).turn_preset).not.toHaveProperty("gate_risk");
});

it("L2 repairs an overnight total that would save explicit dawn as afternoon", async () => {
  const run = await open(at("road", 10, 18.25));
  const events = (minutes: number) => [
    { type: "story_time_advanced", minutes },
    { type: "calendar_milestone", milestone: "player_first_sleep" },
  ];
  run.replies.push(
    { blocks: [narration("你在房里睡着了。——是二月十一的清早。")] },
    { events: events(1265), response_point: free },
    { events: events(705), response_point: free },
  );
  const turn = await run.command({ command_type: "player_action", payload: { text: "我回房躺下睡到天亮。" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Elapsed time overshoots the narrated period");
  expect(JSON.parse(run.prompts[1]!.user).minutes_until_next_dawn).toBe(705);
  expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十一", time_of_day: "清晨" });
});

it("grounds natural dawn narration after sleep without requiring a date or hour in the opening", async () => {
  const run = await open(at("road", 10, 18));
  const blocks = [narration("你和衣睡去。不知道睡了多久，你是被窗纸透进来的灰白天光照醒的。街上有人扫雪。")];
  const events = (minutes: number) => [{ type: "story_time_advanced", minutes },
    { type: "calendar_milestone", milestone: "player_first_sleep" }];
  run.replies.push({ blocks }, { events: events(600), response_point: free }, { events: events(720), response_point: free });
  const turn = await run.command({ command_type: "player_action", payload: { text: "我回房睡到天亮。" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Narrated time advance needs a matching event");
  expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十一", time_of_day: "清晨" });
});

it("L5 repairs a missed advance when an authorized morning rendezvous reaches the appointed hour", async () => {
  const run = await open(at("pox_temple", 12, 6.75));
  const contact = { type: "scene_contact", mode: "face_to_face", identified: true };
  const seedProse = narration("你在石阶旁等着。约莫巳时将到，她从侧路走过来。");
  run.replies.push(
    { blocks: [seedProse] },
    { events: [contact], response_point: free },
    { events: [{ type: "story_time_advanced", minutes: 120 }, contact], response_point: free },
  );
  const turn = await run.command({ command_type: "player_action", payload: { text: "我等到巳时前后，见到林翩翩便打招呼。" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Narrated time advance needs a matching event");
  expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十二", time_of_day: "上午" });
});

it("L3 requires recorded contact and verifies an eligible prayer view despite a paraphrased citation", async () => {
  const seed = at("pox_temple", 11, 10);
  const run = await open({ ...seed, calendar: { ...calendarFor(seed),
    milestones: { player_first_sleep: storyMoment(2, 10, 20) },
  } });
  const blocks = [narration("你走近了，香头的微光照着她偏过来的半边脸，合掌的指尖泛白。\n\n是翩翩。")];
  run.replies.push({ blocks }, { events: [], response_point: free }, {
    events: [{ type: "scene_contact", mode: "face_to_face", identified: true }], response_point: free,
    presentation: [{ kind: "cg03", observed: "temple_prayer_near_profile", evidence: "她的侧脸映着香火。" }],
  });
  const turn = await run.command({ command_type: "player_action", payload: { text: "我走近看清拜神女子的侧脸。" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Temple recognition needs contact");
  expect(run.prompts).toHaveLength(3);
  expect(run.state().cues).toEqual(expect.arrayContaining([expect.objectContaining({ asset_id: "cg_03" })]));
});

it("L3 rewrites prematurely recognized temple prose even when the extractor omits contact", async () => {
  const run = await open(at("pox_temple", 11, 10));
  run.replies.push(
    { blocks: [narration("你走近看清了她的脸。\n\n是翩翩。")] },
    { events: [], response_point: free },
    { blocks: [narration("神像前，她还在跪拜。你只望见她的背影。")] },
    { events: [{ type: "scene_contact", mode: "face_to_face", identified: false }], response_point: free,
      presentation: [{ kind: "cg02", evidence: "从殿边远望跪拜女子的背影。" }] },
  );
  const turn = await run.command({ command_type: "player_action", payload: { text: "我在殿边留意正在礼拜的人。" } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Temple first sight disclosed identity");
  expect(run.state().latest_blocks.map(block => block.text).join()).not.toContain("翩翩");
  expect(run.state().cues).toEqual(expect.arrayContaining([expect.objectContaining({ asset_id: "cg_02" })]));
  expect(run.state().stage.character_asset_id).toBeNull();
});

it("keeps a first encounter anonymous in the rear hall until an unslept player calls her name", async () => {
  const seed = at("observation_ward", 11, 10);
  const run = await open({ ...seed, scene: { ...seed.scene, location_label: "痘神庙后殿" } });
  const contact = { type: "scene_contact", mode: "face_to_face", identified: true } as const;
  run.replies.push(
    { blocks: [narration("你望见林翩翩伸手去收架上的衣裳。")] }, { events: [contact], response_point: free },
    { blocks: [narration("衣架旁的姑娘朝你抬起了眼。")] }, { events: [{ ...contact, identified: false }], response_point: free },
  );
  const first = await run.command({ command_type: "player_action", payload: { text: "我往衣架旁看去。" } });
  expect(first.phase).toBe("committed");
  expect(await run.diagnostic(first.turn_id)).toBe("Temple first sight disclosed identity");
  expect(run.state().latest_blocks.map(block => block.text)).not.toEqual(expect.arrayContaining([expect.stringContaining("翩翩")]));
  expect(run.state().stage.character_asset_id).toBeNull();
  const next = await run.act("我唤她一声林翩翩。", [narration("你认出了林翩翩。她停下手来。")], [contact]);
  expect(next.phase).toBe("committed");
  expect(run.state().latest_blocks.map(block => block.text)).toContain("你认出了林翩翩。她停下手来。");
});

it("L4 retains the departure chapters for two follow-ups when the invitation lacked an event", async () => {
  const run = await open(at("pox_temple", 11, 14, internalFixtures.S02.initial_state));
  const reply = [{ kind: "dialogue", speaker: "pianpian", text: "知宥，你这话说得容易。" }] as const;
  for (const player of ["我带你走吧。", "我想好了。", "我等你说。"]) {
    expect((await run.act(player, [...reply])).phase).toBe("committed");
  }
  for (const index of [0, 2, 4]) {
    const system = run.prompts[index]!.system;
    for (const title of ["六 R3 ", "R4.1", "八 R6"]) {
      expect(system.includes(title)).toBe(true);
    }
  }
});

it.each([
  ["city_street", "guard", "回头问守卫，我有些发烧能不能进城。", "守卫朝门洞摆了摆手。"],
  ["prince_residence_doorway", "laolintou", "我在门边与老林头相认。", "老林头回头应了你一声。"],
  ["prince_residence_doorway", "老林头", "我在门边与老林头相认。", "老林头回头应了你一声。"],
] as const)("keeps the draft while dropping untracked knowledge for %s / %s", async (location, npc, input, prose) => {
  const run = await open(at(location, 11, 18));
  run.replies.push({ blocks: [narration(prose)] }, {
    events: [
      { type: "npc_learned", npc, fact: "知宥刚才说的话", source: "heard_from_player" },
      { type: "player_observed", fact: prose },
    ],
    response_point: free,
  });
  const turn = await run.command({ command_type: "player_action", payload: { text: input } });
  expect(turn.phase).toBe("committed");
  expect(run.prompts).toHaveLength(2);
  expect(JSON.parse(run.prompts[1]!.user).npc_knowledge_options).toEqual([]);
  expect(run.state().latest_blocks.at(-1)?.text).toBe(prose);
  const rows = await run.sqlite.query<{ event: string }>(
    "SELECT json_extract(payload,'$.event') event FROM xl_events WHERE campaign_id=? ORDER BY rowid", [run.cid]);
  expect(rows.map(({ event }) => JSON.parse(event))).toEqual([
    { type: "player_observed", fact: prose },
    { type: "response_point_set", response_point: free },
  ]);
});

it.each(["就近寻客店落脚睡下", "找个店住下吧。", "投店歇下", "找家客栈住下休息"])(
  "shares the %s overnight authorization and repairs a missed time event without rewriting the draft",
  async input => {
    const run = await open(at("city_street", 10, 18));
    const prose = "客店收了房钱。你和衣睡去。不知道睡了多久，你是被窗纸透进来的灰白天光照醒的。";
    const sleep = { type: "calendar_milestone", milestone: "player_first_sleep" };
    run.replies.push({ blocks: [narration(prose)] }, { events: [], response_point: free }, {
      events: [sleep, { type: "story_time_advanced", minutes: 720 }], response_point: free,
    });
    const turn = await run.command({ command_type: "player_action", payload: { text: input } });
    expect(turn.phase).toBe("committed");
    expect(run.prompts).toHaveLength(3);
    expect(run.prompts[0]!.user).toContain("获准睡到次日清晨");
    expect(JSON.parse(run.prompts[1]!.user)).toMatchObject({
      minutes_until_next_dawn: 720, turn_preset: { calendar_events: expect.arrayContaining([sleep]) },
    });
    expect(JSON.parse(run.prompts[2]!.user).上一份回复未通过校验).toEqual([
      expect.stringContaining("按正文实际入睡时点记录首睡里程碑"),
    ]);
    expect(await run.diagnostic(turn.turn_id)).toBe("Narrated time advance needs a matching event");
    expect(run.state().scene_meta).toMatchObject({ lunar_date: "顺治六年二月十一", time_of_day: "清晨" });
    expect(run.state().latest_blocks.at(-1)?.text).toBe(prose);
    expect(await run.sqlite.query<{ moment: number }>(
      "SELECT json_extract(payload,'$.state.calendar.milestones.player_first_sleep.minute_of_day') moment FROM xl_branches WHERE campaign_id=?",
      [run.cid])).toEqual([{ moment: 1080 }]);
  },
);

it.each([
  ["问掌柜哪里可以落脚。", 18],
  ["找个店住下吧。", 12],
  ["找家客店住下，先不睡。", 18],
] as const)("rewrites sleep outside the authorization of %s", async (input, hour) => {
  const run = await open(at("city_street", 10, hour));
  const prose = "掌柜从柜里拿出房牌，搁在你眼前。";
  run.replies.push({ blocks: [narration("你和衣睡去。一夜过去，街上有人扫雪。")] },
    { events: [{ type: "story_time_advanced", minutes: (30 - hour) * 60 }], response_point: free },
    { blocks: [narration(prose)] }, { events: [], response_point: free });
  const turn = await run.command({ command_type: "player_action", payload: { text: input } });
  expect(turn.phase).toBe("committed");
  expect(await run.diagnostic(turn.turn_id)).toBe("Sleeping was not authorized");
  expect(run.prompts).toHaveLength(4);
  expect(JSON.parse(run.prompts[1]!.user)).not.toHaveProperty("minutes_until_next_dawn");
  expect(JSON.parse(run.prompts[1]!.user).turn_preset.calendar_events ?? []).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ milestone: "player_first_sleep" })]),
  );
  expect(run.prompts[2]!.user).toContain("还没有授权入睡");
  expect(run.state().scene_meta).toMatchObject(describeStoryMoment(storyMoment(2, 10, hour)));
  expect(run.state().latest_blocks.at(-1)?.text).toBe(prose);
});
