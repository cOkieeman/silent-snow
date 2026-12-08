import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { StoryContext } from "@xueluo/contracts/internal";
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

it("supplies visible story material and a stop without forwarding event or presentation forms", () => {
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
  expect(system).toContain("不替知宥说话、选择或作承诺");
  expect(system).toContain("隔墙只写声音和可察线索，未辨身份不点姓名");
  expect(system).toContain("原稿明确标给玩家看的预制演出，按原稿授权的范围呈现");
  expect(system).toContain("只呈给玩家的情节不算知宥已经知道");
  expect(system).toContain("不要写墙内私情、未送达的命令、原稿未来情节");
  expect(system).toContain("正文里的引语用「……」或『……』");
  expect(system).toContain("unknown 只用于真正未辨的声源");
  expect(user).not.toContain("以当前农历日期、时刻起笔");
  expect(system).not.toContain("最后一块");
  for (const token of ["scene_moved", "calendar_milestone", "evidence", "events", "turn_preset", "密件知情", "私下心声", "内部图案触发"]) {
    expect(system + user).not.toContain(token);
  }
  expect(user).toContain("从哪里来？");
  expect(user).toContain("玩家可选择先不回答上一轮的问题");
  expect(user).toContain("守卫抬眼。");
  expect(user).toContain("玩家原输入");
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

it("keeps first-night dream narration within the authorized morning without limiting its scope", () => {
  const sleep = buildWriterPrompt({ ...ctx, command: { ...ctx.command, command_type: "player_action",
    payload: { text: "我回房睡到天亮。" },
  } }, material);
  expect(sleep.user).toContain("初夜梦境及醒来忆起的旧事依原稿与本局事实展开");
  expect(sleep.user).toContain("不越过次日清晨");
  expect(sleep.user).toContain("梦里的话放在梦境旁白里");
  expect(sleep.user).not.toMatch(/梦里一句话|只落在一个细节|不逐件清点/u);
});

it("hands off permitted scenes without prescribing camera angles or guard dialogue", () => {
  const supported = (location: StoryContext["state"]["location"], day: number) => {
    const clock = storyMoment(2, day, 18);
    const state: StoryContext["state"] = { ...ctx.state, location, scene: { ...ctx.state.scene, ...describeStoryMoment(clock) },
      calendar: { ...calendarFor(ctx.state), clock } };
    return JSON.parse(buildWriterPrompt({ ...ctx, state }, material).user);
  };
  const gatePrompt = supported("yongding_gate", 10);
  expect(gatePrompt.这一幕的注意处).toContain("未经玩家同意不擅自转送，实际放行或完成交接才记作抵达。");
  expect(gatePrompt.这一幕的注意处.join("\n")).not.toMatch(/查验桌|红痕|板车|高个|矮个/u);
  const temple = supported("pox_temple", 11);
  expect(temple.前情纪要).toEqual(["知宥尚未通过初夜梦境恢复扬州旧忆，本局尚未相认。"]);
  expect(temple.这一幕的注意处.join("\n")).not.toMatch(/远望|背影|侧脸|起身/u);
  expect(supported("observation_ward", 11).这一幕的注意处.join("\n")).not.toMatch(/看院人|问候|转收容/u);
});

it("keeps the gate tutorial stop even though the manuscript leads the scene", () => {
  const command: StoryContext["command"] = { ...ctx.command, command_type: "player_action",
    payload: { text: "我凑近一点偷听。" } };
  const { user } = buildWriterPrompt({ ...ctx, command }, material);
  expect(JSON.parse(user).这一幕的注意处).toContain("玩家主动细听，停在判定之前，不提前交付偷听线索或结果。");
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
  expect(user).toContain("依原稿与本局已经发生的事实续写后日谈，不重开原结局");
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
