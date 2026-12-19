import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { StoryContext } from "@xueluo/contracts/internal";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { calendarFor, describeStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { buildWriterPrompt, parseWriterDraft, parseWriterOutput, trimWriterSignoff, WriterOutputError } from "../../packages/engine/src/narrative/writer.js";
import { developmentCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";

const gate = internalFixtures.S01;
const ctx: StoryContext = {
  campaign_id: "gate", branch_id: "first", turn_id: "exam", generation_attempt_id: "attempt", state_version: 0,
  session_revision: 0, story_version: STORY_VERSION, state: gate.initial_state, history: [],
  command: { ...gate.commands[0]!, command_type: "player_action", payload: { text: "我往官差那里走。" } },
};
const material = { history: [{ kind: "player_action", text: "刚回答过来处。" }], excerpts: [{ ref: "人物与图#cg07", text: "内部图案触发" }],
  turnExcerpts: [{ ref: "02#321", text: "守卫抬眼。" }] };

it.each([18, 25])("keeps the host's planned day %i private and distinct from an actual onset", onset_day => {
  const proposal = { blocks: [{ kind: "narration", text: "风卷起了细雪。" }], events: [], sources: [],
    ruling: { onset_day }, response_point: { type: "free_action" } };
  const plan = approveNarrative(ctx, proposal);
  const state = reduceEvents(ctx.state, plan.events);
  expect(state.host?.onset_day).toBe(onset_day);
  expect(state.calendar?.milestones.doduo_onset).toBeUndefined();
  expect(JSON.parse(buildWriterPrompt({ ...ctx, state }, material).user).主持记录.onset_day).toBe(onset_day);
  for (const day of [17, 26, 23]) {
    expect(() => approveNarrative({ ...ctx, state }, { ...proposal, ruling: { onset_day: day } })).toThrow();
  }
  expect(() => approveNarrative(ctx, { ...proposal, blocks: [{ kind: "narration", text: "onset_day" }] })).toThrow();
});

it("keeps only the declared ending name out of language repairs", () => {
  const draft = parseWriterDraft(JSON.stringify({ blocks: [{ kind: "narration", text: "本局结局 HE。PE hello" }],
    ruling: { ending: { outcome: "HE", phase: "announced" } } }));
  expect(draft.latin_words).toEqual(["PE", "hello"]);
});

it("supplies the host with the ruling format, private memory, visible history and the last question", () => {
  const { system, user } = buildWriterPrompt({ ...ctx, state: { ...ctx.state,
    knowledge: { priv: ["密件知情"] }, reflection: ["私下心声"],
    response_point: { type: "npc_question_pending", question: "从哪里来？" },
  } }, material);
  expect(system.startsWith("【正文生成】")).toBe(true);
  expect(system).toContain("可留风雪、静候或眼前神态");
  expect(system).toContain("旁白始终用第二人称「你」");
  expect(system).toContain("同场连写不在段首重报年月时辰");
  expect(system).toContain("就从眼下的事务、物件、脚步和声响接下去");
  expect(system).toContain("不加交代玩家下一步怎么安排的主持人尾句");
  expect(system).not.toContain("写到眼前画面或声音收住");
  expect(system).toContain("不替知宥说话、表态或作承诺");
  expect(system).toContain("大笔开销、危险行动和关键答复仍留给玩家");
  expect(system).toContain("隔墙只写声音和可察线索，未辨身份不点姓名");
  expect(system).toContain("原稿明确标给玩家看的预制演出，按原稿授权的范围呈现");
  expect(system).toContain("只呈给玩家的情节不算知宥已经知道");
  expect(system).toContain("不要写墙内私情、未送达的命令、原稿未来情节");
  expect(system).toContain("正文里的引语用「……」或『……』");
  expect(system).toContain("unknown 只用于真正未辨的声源");
  expect(user).not.toContain("以当前农历日期、时刻起笔");
  expect(system).not.toContain("最后一块");
  expect(system).toContain("ruling");
  expect(system).toContain("自行裁定");
  expect(user).toContain("密件知情");
  expect(user).toContain("私下心声");
  for (const token of ["scene_moved", "calendar_milestone", "evidence", "events", "turn_preset", "内部图案触发"]) {
    expect(system + user).not.toContain(token);
  }
  expect(user).toContain("从哪里来？");
  expect(user).toContain("玩家可选择先不回答上一轮的问题");
  expect(user).toContain("守卫抬眼。");
  expect(user).toContain("玩家原输入");
});

it("asks for actual custody and agreements without deriving a result from the player's phrasing", () => {
  const prompt = (text: string) => buildWriterPrompt({ ...ctx, command: {
    ...ctx.command, command_type: "player_action", payload: { text },
  } }, material);
  const one = prompt("我想把寄下的衣裳取回，再约好碰头。");
  const check = JSON.parse(one.user).本轮存档核对;
  expect(check).toBe(JSON.parse(prompt("我在檐下看雪。").user).本轮存档核对);
  const form = JSON.stringify({ items_given: [], items_received: [], facts: [], memories: [], appointments: [], notes: [] });
  expect(one.system).toContain(form);
  expect(check).toContain(form);
  expect(check).toContain("shared:true");
  expect(check).toContain("未定");
  expect(JSON.parse(one.user).已成立关系).not.toContain("尚未谈妥约定");
  const ooc = buildWriterPrompt({ ...ctx, command: { ...ctx.command,
    command_type: "ooc_question", payload: { text: "若改个日子呢？" },
  } }, material);
  expect(ooc.system).toMatch(/单方提议.*对方应允.*约定/u);
  expect(ooc.user + ooc.system).not.toMatch(/本轮存档核对|items_given|items_received/u);
});

it("checks returns against known facts and visible actions without claiming a complete record", () => {
  const ooc = buildWriterPrompt({ ...ctx, state: { ...ctx.state, facts: ["书签已还。"], reflection: ["私下心声"] },
    command: { ...ctx.command, command_type: "ooc_question", payload: { text: "今天已经还过什么东西？" } },
  }, { history: [{ kind: "narration", text: "你把两只空碗送还摊主。" }], excerpts: [] });
  const data = JSON.parse(ooc.user);
  expect(data.知宥已知事实).toContain("书签已还。");
  expect(data.近期经过).toContainEqual({ 内容: "你把两只空碗送还摊主。" });
  expect(ooc.system).toMatch(/归还.*已知事实.*近期经过.*不.*断言/u);
  expect(ooc.user).not.toMatch(/私下心声|主持记录|本轮存档核对/u);
});

it("keeps response fields inside the host ruling and limits wait and OOC instructions to their modes", () => {
  const normal = buildWriterPrompt(ctx, material);
  const wait = buildWriterPrompt({ ...ctx, command: { ...ctx.command, command_type: "fast_forward",
    payload: { minutes: 10 } } }, material);
  const ooc = buildWriterPrompt({ ...ctx, command: { ...ctx.command, command_type: "ooc_question",
    payload: { text: "这里是哪儿？" } } }, material);
  expect(normal.system === wait.system).toBe(true);
  const reminder = JSON.parse(normal.user).出稿前核对;
  expect(reminder).toContain("回应点全在 ruling 内");
  expect(reminder).toContain("正常交还行动权可省略 response_point");
  expect(reminder).toContain('"memories":[]');
  expect(reminder).toContain('"location_label":"新地点名"');
  expect(JSON.parse(wait.user).出稿前核对).toContain("不要填写地点");
  expect(wait.user).not.toContain("新地点名");
  expect(ooc.user).not.toContain("出稿前核对");
});

it("limits private writer minutes to wait drafts and retains the legacy reader", () => {
  const blocks = [{ kind: "narration", text: "等过一盏茶，门环响了。" }];
  const document = JSON.stringify({ blocks, waited_minutes: 9 });
  expect(parseWriterDraft(document, "wait")).toEqual({ blocks, waited_minutes: 9 });
  expect(() => parseWriterOutput(document)).toThrow(WriterOutputError);
  expect(() => parseWriterDraft(JSON.stringify({ blocks }), "wait")).toThrow("omitted elapsed minutes");
  expect(() => parseWriterDraft(JSON.stringify({ blocks, waited_minutes: 0 }), "wait")).toThrow("omitted elapsed minutes");
  expect(parseWriterDraft(JSON.stringify({
    blocks: [{ kind: "dialogue", text: "等一盏茶再来。" }], waited_minutes: 0,
  }), "wait").waited_minutes).toBe(0);
  expect(() => parseWriterDraft(JSON.stringify({ blocks, waited_minutes: 3.5 }), "wait")).toThrow(WriterOutputError);
  expect(() => parseWriterDraft(JSON.stringify({
    blocks: [{ kind: "narration", text: "等了40分钟。" }], waited_minutes: 40,
  }), "wait")).toThrow("modern elapsed minutes");
  expect(parseWriterDraft(JSON.stringify({ blocks: [{ kind: "narration", text: "等了 3 分钟。" }] }), "wait"))
    .toEqual({ blocks: [{ kind: "narration", text: "等了 3 分钟。" }] });
});

it("removes an attested host signoff only from the trailing narration", () => {
  const signoff = "这一晚接下来怎么过，都由你。";
  const blocks = parseWriterDraft(JSON.stringify({ blocks: [
    { kind: "dialogue", text: signoff },
    { kind: "narration", text: "灯芯爆了一声。" + signoff },
  ] })).blocks;
  trimWriterSignoff(blocks);
  expect(blocks.map(block => block.text)).toEqual([signoff, "灯芯爆了一声。"]);
  blocks.push({ kind: "narration", text: "下一步怎么走，都随你。" });
  trimWriterSignoff(blocks);
  expect(blocks).toHaveLength(2);
  blocks.push({ kind: "narration", text: "纸笔收好，这一晚怎么歇，由你自己定。" });
  trimWriterSignoff(blocks);
  expect(blocks.at(-1)?.text).toBe("纸笔收好。");
  const question = { kind: "narration", text: "她给你让出半步，由你把话说完。" } as const;
  const kept = [question];
  trimWriterSignoff(kept);
  expect(kept).toEqual([question]);
});

it("passes the authorized morning to the host without prescribing the dream or fixing its duration", () => {
  const sleep = buildWriterPrompt({ ...ctx, command: { ...ctx.command, command_type: "player_action",
    payload: { text: "我回房睡到天亮。" },
  } }, material);
  expect(JSON.parse(sleep.user).本轮输入).toBe("我回房睡到天亮。");
  expect(sleep.user).not.toContain("不越过次日清晨");
  expect(sleep.user).not.toContain("梦里的话放在梦境旁白里");
  expect(sleep.user).not.toMatch(/梦里一句话|只落在一个细节|不逐件清点/u);
});

it("permits incidental actions only on free turns, without supplying an example to imitate", () => {
  const normal = buildWriterPrompt(ctx, material);
  expect(normal.user).toContain("尊重玩家明示的限制，日常小事可顺势带过");
  expect(normal.user).toContain("改变局面的选择留给玩家");
  const guidance = JSON.parse(normal.user).这一幕的注意处.join("");
  expect(guidance).toMatch(/观察.*回想.*站位.*旁白.*推测.*场外/u);
  expect(guidance).toMatch(/观察.*询价.*购买.*转场/u);
  expect(normal.system + normal.user).not.toMatch(/顺带要做的选择也留给玩家|豆汁|点早点|顺便付钱/u);
  const locked: StoryContext["decision"] = {
    decision_id: "locked", turn_id: ctx.turn_id, status: "rolled_locked", action_summary: "听清话语", difficulty_dc: 10,
    specialty_key: "cunning", bonus: 2, success_stakes: "听清", failure_stakes: "未听清", allow_gm_roll: true,
    allow_player_self_roll: true, rule_ref: "00§5.1", roll_source: "player_self_report", raw_roll: 8, total: 10, succeeded: true,
  };
  const others: StoryContext[] = [
    { ...ctx, decision: locked }, { ...ctx, fate: { survived: true } },
    { ...ctx, command: { ...ctx.command, command_type: "fast_forward", payload: { minutes: 10 } } },
    { ...ctx, command: { ...ctx.command, command_type: "continue_narration", payload: {} } },
    { ...ctx, command: { ...ctx.command, command_type: "ooc_question", payload: { text: "这里是哪儿？" } } },
  ];
  for (const other of others) {
    const prompt = buildWriterPrompt(other, material);
    expect(prompt.user + prompt.system).not.toContain("日常小事可顺势带过");
    expect(prompt.user + prompt.system).not.toContain("询价");
  }
});

it("drops only a verbatim player answer and preserves the guard's reply and handoff", () => {
  const echo = { kind: "dialogue", speaker: "player", text: "小生方知宥，从扬州来。" };
  const guard = { kind: "dialogue", speaker: "guard", text: "到那边桌旁等着。" };
  const ruling = { response_point: { type: "free_action" }, gate_wine: "asked_aside" };
  const parse = (first: unknown, tag = "答道") => parseWriterDraft(
    JSON.stringify({ blocks: [first, guard], ruling }), "story", undefined, `我${tag}：「小生方知宥，从扬州来。」`);
  for (const tag of ["答道", "答", "回道", "回", "应道", "应"]) {
    expect(parse(echo, tag)).toEqual({ blocks: [guard], ruling });
  }
  const repeated = { ...echo, speaker: "guard" };
  expect(parse(repeated).blocks).toEqual([repeated, guard]);
  expect(() => parse({ ...echo, text: "小生方知宥，从苏州来。" })).toThrow(WriterOutputError);
  expect(() => parse({ ...echo, extra: true })).toThrow(WriterOutputError);
});

it("leaves the decision to comply with a new guard instruction to the player after answering", () => {
  const pending: StoryContext = { ...ctx, state: { ...ctx.state,
    response_point: { type: "npc_question_pending", question: "叫什么名字？打哪儿来？", asker_display_name: "城门守卫" },
  }, command: { ...ctx.command, command_type: "player_action", payload: { text: "我答道：「小生方知宥，从扬州来。」" } } };
  const opening = buildWriterPrompt(ctx, material);
  const answer = buildWriterPrompt(pending, material);
  const guidance = JSON.parse(answer.user).这一幕的注意处.join("");
  expect(answer.system).toBe(opening.system);
  expect(JSON.parse(opening.user).这一幕的注意处.join("")).toContain("仍在原地省略 location；尚未触发留置或快马时省略 gate_wine。");
  expect(guidance).toMatch(/旁白.*未知声源.*替知宥辩解/u);
  expect(guidance).toMatch(/嘱咐留观.*即停.*等玩家决定/u);
  expect(guidance).toContain('"response_point":{"type":"free_action"}');
  expect(guidance).toContain('"gate_wine":"asked_aside"');
  expect(opening.user).not.toContain("替知宥辩解");
  const later = buildWriterPrompt({ ...pending, state: { ...pending.state,
    host: { notes: [], maps: [], gate_wine: "asked_aside" },
  }, command: { ...ctx.command, command_type: "player_action", payload: { text: "我依言站到桌旁。" } } }, material);
  expect(later.user).toContain("守卫已嘱咐去旁边等");
  expect(later.user).not.toContain("替知宥辩解");
  expect(buildWriterPrompt({ ...pending, state: { ...pending.state, location: "city_street" } }, material).user)
    .not.toContain("嘱咐留观");
});

it("hands off permitted scenes without prescribing camera angles or guard dialogue", () => {
  const supported = (location: StoryContext["state"]["location"], day: number) => {
    const clock = storyMoment(2, day, 18);
    const state: StoryContext["state"] = { ...ctx.state, location, scene: { ...ctx.state.scene, ...describeStoryMoment(clock) },
      calendar: { ...calendarFor(ctx.state), clock } };
    return JSON.parse(buildWriterPrompt({ ...ctx, state }, material).user);
  };
  const gatePrompt = supported("yongding_gate", 10);
  expect(gatePrompt.这一幕的注意处.join("\n")).toContain("条件未满足不结算");
  expect(gatePrompt.这一幕的注意处.join("\n")).toContain("改变局面的选择留给玩家");
  expect(gatePrompt.这一幕的注意处.join("\n")).not.toMatch(/查验桌|红痕|板车|高个|矮个|转送|交接/u);
  const temple = supported("pox_temple", 11);
  expect(temple.主持记录.已相认).toBe(false);
  expect(temple.主持记录.历次记载.milestones).toEqual({});
  expect(temple.这一幕的注意处.join("\n")).not.toMatch(/远望|背影|侧脸|起身/u);
  expect(supported("observation_ward", 11).这一幕的注意处.join("\n")).not.toMatch(/看院人|问候|转收容/u);
});

it("gives the host a roll protocol but does not force a tutorial based on a keyword", () => {
  const command: StoryContext["command"] = { ...ctx.command, command_type: "player_action",
    payload: { text: "我凑近一点偷听。" } };
  const { system, user } = buildWriterPrompt({ ...ctx, command }, material);
  expect(system).toContain("确需新检定时停在结果出现之前");
  expect(JSON.parse(user).这一幕的注意处).toEqual(JSON.parse(buildWriterPrompt(ctx, material).user).这一幕的注意处);
});

it("keeps the actual relationship and history without steering dialogue on departure or a new topic", () => {
  const clock = storyMoment(2, 11, 14);
  const face = internalFixtures.S02.initial_state;
  const state: StoryContext["state"] = { ...face, location: "pox_temple", relationships: "considering",
    scene: { ...describeStoryMoment(clock), location_label: "痘神庙" }, calendar: { ...calendarFor(ctx.state), clock },
  };
  const priorOffer = { kind: "player_action", text: "我想带你走。",
    block_id: "previous-input", turn_id: "previous-turn", candidate_id: "previous-draft", seq: 0,
  } satisfies StoryContext["history"][number];
  for (const text of [priorOffer.text, "我抬头看看庙檐上的积雪。"]) {
    const prompt = buildWriterPrompt({ ...ctx, state, history: [priorOffer],
      command: { ...ctx.command, command_type: "player_action", payload: { text } },
    }, { ...material, history: [priorOffer] });
    expect(prompt.system).toContain("已说开的事继续算数，尚未同意的事不写成已经答应");
    expect(prompt.user).toContain("她在考虑，尚未同意");
    expect(prompt.user).toContain(priorOffer.text);
    expect(prompt.user).toContain("守卫抬眼。");
    expect(prompt.system + prompt.user).not.toMatch(/她累而自持|先由她说自己|只问一个|行动前谈同行|索要证明/u);
  }
});

it("leaves the afterword length to the story while preserving the announced ending", () => {
  const state = developmentCheckpoint("W11_RECONCILIATION").state;
  const { system, user } = buildWriterPrompt({ ...ctx, state: { ...state, ending: { ...state.ending!, phase: "afterword" } },
    command: { ...ctx.command, command_type: "continue_narration", payload: {} },
  }, material);
  expect(JSON.parse(user).主持记录.结局).toMatchObject({ phase: "afterword", outcome: state.ending!.outcome });
  expect(system + user).not.toContain("三五句");
});

it("accepts only the requested block kind and preserves direct text", () => {
  const text = "守卫低下头。\n案头纸响。";
  expect(parseWriterOutput(JSON.stringify({ blocks: [{ kind: "narration", text, speaker: null }] }))).toEqual([
    { kind: "narration", text },
  ]);
  const ooc = JSON.stringify({ blocks: [{ kind: "ooc_answer", text: "尚未核实。" }] });
  expect(parseWriterOutput(ooc, "ooc")).toEqual([{ kind: "ooc_answer", text: "尚未核实。" }]);
  expect(() => parseWriterOutput(ooc)).toThrow(WriterOutputError);
});

it.each([
  ["老林头", "老林头"], [" laolintou ", "老林头"], ["掌柜", "掌柜"], ["守卫", "guard"],
  ["林翩翩", "pianpian"], ["未知声源", "unknown"], ["新掌柜的亲眷", undefined],
])("normalizes the writer's speaker %s without turning an ordinary NPC into an unknown voice", (speaker, expected) => {
  const [block] = parseWriterOutput(JSON.stringify({ blocks: [{ kind: "dialogue", text: "前面那条路还走得通么？", speaker }] }));
  expect(block!.speaker).toBe(expected);
});

it.each([
  { blocks: [{ kind: "narration", text: "风来。" }], events: [] },
  { blocks: [{ kind: "narration", text: "风来。" }], decision: null },
  { blocks: [{ kind: "narration", text: "风来。" }], presentation: null },
  { blocks: [{ kind: "dialogue", speaker: "player", text: "我来。" }] },
  { blocks: [{ kind: "dialogue", speaker: "方知宥", text: "我来。" }] },
  { blocks: [{ kind: "narration", text: "  " }] },
  { blocks: [{ kind: "narration", text: "<em>风来。</em>" }] },
])("rejects form fields and non-writer blocks before extraction", output => {
  expect(() => parseWriterOutput(JSON.stringify(output))).toThrow(/^writer schema:/u);
});


it("marks Latin words for silent correction in story and wait drafts only", () => {
  const draft = JSON.stringify({ blocks: [{ kind: "narration", text: "半 morning 的工夫。" }] });
  expect(parseWriterDraft(draft, "story").latin_words).toEqual(["morning"]);
  expect(parseWriterDraft(draft, "wait").latin_words).toEqual(["morning"]);
  const ooc = JSON.stringify({ blocks: [{ kind: "ooc_answer", text: "CG 与 DC 是场外术语。" }] });
  expect(parseWriterDraft(ooc, "ooc")).not.toHaveProperty("latin_words");
});
