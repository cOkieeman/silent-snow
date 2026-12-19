import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { HostChangeSchema, WorldStateSchema, type HostChange, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { recordHostChange } from "../../packages/engine/src/domain/host.js";
import { approveNarrative, canShowSuggestedAction } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { reviewEvents } from "../../packages/engine/src/narrative/event-review.js";
import { checkEventAdvance, trackEvents } from "../../packages/engine/src/narrative/event-tracking.js";
import { perspective, reportedKnowledge, reviewNarrativeBoundaries } from "../../packages/engine/src/narrative/perspective.js";
import { parseWriterDraft } from "../../packages/engine/src/narrative/writer.js";
import { ruleSources } from "../../packages/engine/src/retrieval/index.js";
import { dynamicTrial } from "../support/dynamic-replay.js";
import { storySource } from "../support/game.js";

const manual = await storySource.readText(ruleSources.dance.path);

function context(day = 11, hour = 8): StoryContext {
  const { commands, initial_state } = internalFixtures.S01;
  return {
    story_version: STORY_VERSION, campaign_id: "test", branch_id: "branch", turn_id: "now",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [], history_moments: [],
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "问掌柜，有没有人来找？" } },
    state: { ...initial_state, intro_pending: false, gate_queue: false, location: "city_street",
      scene: { ...initial_state.scene, location_label: "听雨客栈大堂" }, response_point: { type: "free_action" },
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, day, hour) } },
  };
}

function proposal(ruling: HostChange, text = "月光落在柜台上。"): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events: [], sources: [], ruling, response_point: { type: "free_action" } };
}

function darkRoom(action = "我不点灯，也不移步，站在原处辨认桌上那封信。", prior = "唯一一盏灯已吹灭，门窗紧闭。黑得伸手不见五指。桌上有封摊开的信。") {
  const ctx = context(12, 21);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: action } };
  ctx.history.push({ block_id: "old", turn_id: "prior", candidate_id: "old", seq: 0, kind: "narration", text: prior });
  ctx.history_moments!.push({ candidate_id: "old", clock: storyMoment(2, 12, 21), location_label: ctx.state.scene.location_label,
    visibility: ctx.state.visibility });
  return ctx;
}

it.each([
  "你往前倾了倾身子，隔着几步看得出那是两张叠着的纸，写得密，行距窄。一个字也辨不出。",
  "凑近些，纸上似有一行行墨迹，行距不匀，末尾像是落了个名字。再细，就看不清了。",
  "你不点灯。窗纸外透进一层灰白，这点光落在桌上，也只够把信纸和桌面分开。",
  "一缕月光从窗缝里漏进来。", "你点起了油灯，读出抬头的字。", "你适应了黑暗，能看清木盒上的细纹。",
  "你看见封口的印章是朱红色的。", "纸上写着「明日再会」。",
])("rejects invented light or precise visual claims immediately after a blackout: %s", text => {
  const ctx = darkRoom();
  const issue = expect.objectContaining({ internalReason: "context boundary: darkness" });
  expect(() => perspective(ctx, "").review(proposal({}, text))).toThrow(issue);
  expect(() => reviewNarrativeBoundaries(ctx, proposal({}, text), "")).toThrow(issue);
});

it.each([
  "你只隐约辨出桌子的轮廓，看不清纸上的墨迹。", "你摸到木头的细纹，指下触感很熟悉。",
  "你猜纸上写着问安的话。", "你记得临行时读过它，纸上写着母亲的叮嘱。",
  "你很熟悉这张纸，闭着眼也知道字迹疏密。", "没有半点月光透进来，鼻端只闻到墨味。",
  "你只能看见印章的轮廓，一个字也没能认出。", "信上写着什么，你未能看清。",
  "不用再看，你也知道信上写着动身的日子。",
  "要是点起油灯，也许能看清烛台上的细纹。", "门外有人说：「点上灯就看得清字迹了。」",
])("separates present vision from outlines, hearsay, memory, touch and guesses: %s", text => {
  expect(() => perspective(darkRoom(), "").review(proposal({}, text))).not.toThrow();
});

it("does not carry darkness through light, relocation or a later turn", () => {
  const moved = darkRoom();
  moved.state.scene.location_label = "客店外";
  const later = darkRoom();
  later.history.push({ ...later.history[0]!, block_id: "new", candidate_id: "new", turn_id: "new", text: "街上人来人往。" });
  for (const ctx of [moved, later, darkRoom("我点亮油灯再看。"), darkRoom("不点蜡烛，我推开窗户借光。"),
    darkRoom("我走出屋子，到街上看信。"), darkRoom(undefined, "屋里光线昏暗。"),
    darkRoom(undefined, "屋里漆黑一片。随后桌上亮起一盏灯。")]) {
    expect(() => perspective(ctx, "").review(proposal({}, "你看清纸上的字迹。"))).not.toThrow();
  }
  expect(() => perspective(darkRoom("我挪到桌前看看。"), "").review(proposal({}, "你看清纸上的字迹。")))
    .toThrow(expect.objectContaining({ internalReason: "context boundary: darkness" }));
});
const id = "gate:1";
const gate = { id, kind: "gate" } as const;
const summary = "明日到东桥听新戏。";
const reported = { ...gate, stage: "reported", place: "听雨客栈" } as const;
const pending = { ...gate, stage: "intermediary", summary } as const;
const delivered = { ...gate, stage: "delivered" } as const;

it("locks only the first address timestamp, keeps relay terms and never reopens terminal dispatches", () => {
  const ctx = context();
  const changes: HostChange[] = [
    { dispatches: [{ ...gate, stage: "name_only" }] },
    { minutes: 60, dispatches: [reported], story_flags: ["gate_settled"] },
    { minutes: 30, dispatches: [reported], story_flags: ["gate_settled", "first_dream_done"] },
    { minutes: 180, dispatches: [{ ...gate, stage: "entrusted" }] },
    { minutes: 15, dispatches: [pending] },
    { minutes: 45, dispatches: [delivered] },
  ];
  const before = structuredClone(ctx.state);
  const state = reduceEvents(ctx.state, changes.map(change => ({ type: "host_recorded", change })));
  expect(ctx.state).toEqual(before);
  expect(state.host).toMatchObject({ story_flags: ["gate_settled", "first_dream_done"], dispatches: [
    { ...delivered, place: "听雨客栈", summary, since_clock: storyMoment(2, 11, 8),
      address_clock: storyMoment(2, 11, 9), updated_clock: storyMoment(2, 11, 13.5) },
  ] });
  expect(recordHostChange(state, { dispatches: [pending] }).host).toEqual(state.host);
  expect(() => approveNarrative({ ...ctx, state }, proposal({ dispatches: [reported] }))).toThrow("Conflicting dispatch");
  expect(HostChangeSchema.safeParse({ dispatches: [{ ...gate, stage: "reported", address_clock: storyMoment(2, 11) }] }).success).toBe(false);
  expect(HostChangeSchema.safeParse({ appointments: [{ id: "bad id", stage: "met", note: "见过了。" }] }).success).toBe(false);
});

it("trims closed entries first, limits long-running active lists and keeps two opening cards plus the latest thirty", () => {
  let state = context().state;
  for (let i = 1; i <= 35; i++) {
    const id = "事" + i;
    const change = HostChangeSchema.parse({
      dispatches: [{ id, kind: "gate", stage: i === 20 ? "missed" : "reported" }],
      appointments: [{ id, note: "约在桥头", stage: i === 1 ? "proposed" : i === 25 ? "cancelled" : "agreed" }],
      episode_recap: { from_turn: i, to_turn: i, lunar_date: "二月十一", shared: "桥头话别" + i },
      reflection_notes: ["她想起桥头与他话别时的情景。"],
    });
    state = WorldStateSchema.parse(recordHostChange(state, change));
    if (i === 33) {
      expect(state.host?.dispatches?.map(d => d.id)).not.toContain("事20");
      expect(state.host?.appointments?.map(d => d.id)).not.toContain("事25");
      expect(state.host?.dispatches?.[0]?.id).toBe("事1");
      expect(state.host?.appointments?.[0]?.id).toBe("事1");
    }
  }
  expect(state.host?.dispatches).toHaveLength(32);
  expect(state.host?.appointments).toHaveLength(32);
  expect(state.host?.dispatches?.[0]?.id).toBe("事3");
  expect(state.host?.episode_recaps?.map(r => r.from_turn)).toEqual([1, 2, ...Array.from({ length: 30 }, (_, i) => i + 6)]);
  expect(state.reflection).toEqual(["她想起桥头与他话别时的情景。"]);
  const first = state.host!.episode_recaps![0]!;
  expect(recordHostChange(state, { episode_recap: { ...first, shared: "不许改写旧事" } }).host).toEqual(state.host);
  const full = { ...state, reflection: Array.from({ length: 1000 }, (_, i) => "她记得这一回所谈的事" + i) };
  const recent = recordHostChange(full, { reflection_notes: ["她记得风声盖过他的话音。"] });
  expect(recent.reflection).toHaveLength(1000);
  expect(recent.reflection.at(-1)).toBe("她记得风声盖过他的话音。");
});

it("only releases the addressed, witnessed relay, keeping proposals, memories and suggested actions private", () => {
  const ctx = context();
  ctx.state = recordHostChange(ctx.state, { dispatches: [reported, pending] });
  const speak = proposal({ dispatches: [delivered], facts: ["掌柜道，" + summary] });
  speak.blocks = [{ kind: "dialogue", speaker: "掌柜", text: "春杏说，" + summary }];
  expect(() => approveNarrative(ctx, speak)).not.toThrow();
  expect(() => approveNarrative(ctx, { ...speak, ruling: { facts: [summary] } })).toThrow("Private");
  expect(() => approveNarrative(ctx, proposal({ memories: [{ fact: summary, npc: "pianpian", shared: true }] }))).toThrow("Private");
  expect(() => approveNarrative(ctx, proposal({ dispatches: [delivered] }, summary))).toThrow("Private");
  expect(() => approveNarrative(context(), proposal({ dispatches: [pending] }, summary))).toThrow("Private");
  expect(canShowSuggestedAction(summary, ctx.state)).toBe(false);
  ctx.state.scene.location_label = "另一家客栈";
  expect(() => approveNarrative(ctx, speak)).toThrow("Private");
  expect(() => approveNarrative(ctx, { ...speak, ruling: { ...speak.ruling, location_label: "听雨客栈大堂" } })).not.toThrow();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我托掌柜传话，" + summary } };
  expect(() => approveNarrative(ctx, proposal({ dispatches: [pending] }, summary))).not.toThrow();
});

it.each(["entrusted", "intermediary", "missed", "structured"] as const)(
  "does not let a fact, shared memory or changed sentence ending release a private %s message", stage => {
    const ctx = context(11, 16);
    if (stage === "structured") ctx.state = recordHostChange(ctx.state, { dispatches: [reported, pending] });
    else ctx.state.mansion = {
      gate_reports: [{ participant: "zhiyou", address: reported.place, word: "方知宥", at: storyMoment(2, 11, 9) }],
      messages: [{ report_index: 0, outcome: stage, word: summary, at: storyMoment(2, 11, 15) }],
    };
    const bare = summary.slice(0, -1);
    for (const word of [summary, bare, bare + "！"]) {
      expect(() => approveNarrative(ctx, proposal({}, word))).toThrow("Private");
      expect(() => approveNarrative(ctx, proposal({ facts: [word] }, word))).toThrow("Private");
      expect(() => approveNarrative(ctx, proposal({ memories: [{ fact: "听说" + word, npc: "春杏", shared: true }] }))).toThrow("Private");
      expect(canShowSuggestedAction("问问姑娘，" + word, ctx.state)).toBe(false);
    }
    expect(() => approveNarrative(ctx, proposal({}, "明日到东桥看人放纸鸢。"))).not.toThrow();
    const known = recordHostChange(ctx.state, { facts: ["早已听说，" + bare + "！"] });
    expect(() => approveNarrative({ ...ctx, state: known }, proposal({ facts: [summary] }, summary))).not.toThrow();
    expect(canShowSuggestedAction(summary, known)).toBe(true);
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我对掌柜说，" + bare + "！" } };
    expect(() => approveNarrative(ctx, proposal({ facts: [summary] }, summary))).not.toThrow();
  });

it.each(["entrusted", "intermediary"] as const)("releases a legacy %s message only on a witnessed delivery", stage => {
  const ctx = context(11, 16);
  const report = { participant: "zhiyou", address: reported.place, word: "方知宥", at: storyMoment(2, 11, 9) } as const;
  const message = { report_index: 0, outcome: stage, word: summary, at: storyMoment(2, 11, 15) };
  ctx.state.mansion = { gate_reports: [report], messages: [message] };
  const spoken = proposal({ dispatches: [{ ...delivered, id: "gate:0" }], facts: [summary] });
  const speaker = stage === "entrusted" ? "春杏" : "店小二";
  spoken.blocks = [{ kind: "dialogue", speaker, text: "姑娘请您" + summary.slice(0, -1) + "！" }];
  expect(() => approveNarrative(ctx, spoken)).not.toThrow();
  const question = summary.slice(0, -1) + "？";
  expect(() => approveNarrative(ctx, { ...spoken, ruling: { dispatches: spoken.ruling!.dispatches },
    response_point: { type: "npc_question_pending", question } })).not.toThrow();
  expect(() => approveNarrative(ctx, { ...spoken, ruling: { notes: ["【已结·府门传话0】已送达｜当面告知。"] } })).not.toThrow();
  expect(() => approveNarrative(ctx, { ...spoken, ruling: { dispatches: [{ ...pending, id: "gate:0" }],
    notes: ["【已结·府门传话0】已送达｜当面告知。"] } })).toThrow("Private");
  expect(() => approveNarrative(ctx, { ...spoken, ruling: { dispatches: [delivered] } })).toThrow("Private");
  expect(() => approveNarrative(ctx, { ...spoken, blocks: [{ ...spoken.blocks[0], speaker: "路人" }] })).toThrow("Private");
  const legacy: NarrativeProposal = { ...spoken, ruling: undefined,
    events: [{ type: "mansion_message", outcome: "delivered", word: summary }] };
  expect(() => approveNarrative(ctx, legacy)).not.toThrow();
  ctx.state.scene.location_label = "东街";
  expect(() => approveNarrative(ctx, legacy)).toThrow("Private");
  legacy.events.unshift({ type: "scene_moved", method: "travel", location: "city_street", location_label: reported.place });
  expect(() => approveNarrative(ctx, legacy)).not.toThrow();
  ctx.state.mansion.gate_reports!.push(report);
  ctx.state.mansion.messages!.push({ ...message, report_index: 1 });
  expect(() => approveNarrative(ctx, legacy)).toThrow("Private");
});

it("does not release an old entrusted message against a future or missing report", () => {
  const ctx = context(11, 16);
  const message = { report_index: 0, word: summary };
  ctx.state.mansion = { messages: [
    { ...message, outcome: "entrusted", at: storyMoment(2, 11, 12) },
    { ...message, outcome: "delivered", at: storyMoment(2, 12, 9) },
  ] };
  expect(() => approveNarrative(ctx, proposal({ facts: [summary] }, summary))).toThrow("Private");
  expect(() => approveNarrative(ctx, proposal({ facts: [summary] }, "他给你捎了话，" + summary))).not.toThrow();
  ctx.state.calendar!.clock = storyMoment(2, 12, 10);
  expect(() => approveNarrative(ctx, proposal({}, summary))).not.toThrow();
});

it("drops dialogue masquerading as reflection without losing valid analysis or blocking a decision preview", () => {
  const analysis = "【心境·二月十四】她听过他这番话后，嘴上虽仍拿话挡着，心里已松动了先前的打算。";
  const reflection_notes = ["【心境·二月十四】我喜欢你", "她终于轻轻地说了一声「我喜欢你」。", analysis];
  const ctx = context();
  const { blocks } = proposal({});
  const parse = (ruling: unknown) => parseWriterDraft(JSON.stringify({ blocks, ruling })).ruling;
  expect(parse({ reflection_notes })).toEqual({ reflection_notes: [analysis] });
  ctx.state = recordHostChange(ctx.state, { reflection_notes });
  expect(ctx.state.reflection).toEqual([analysis]);
  expect(() => approveNarrative(ctx, proposal({}, "我喜欢你"))).not.toThrow();
  const decision = { kind: "ordinary", action_summary: "攀树", difficulty_dc: 11, specialty_key: "physique",
    success_stakes: "攀上树枝", failure_stakes: "没能爬上去" };
  expect(parse({ decision, story_flags: [], dispatches: [], appointments: [], reflection_notes: [], reflection_note: "",
    episode_recap: { from_turn: 1, to_turn: 8, lunar_date: "二月初十", shared: "无据的回忆" } })).toEqual({ decision });
});

it("keeps reflection and internal keys out of prose without banning the text of public recaps", () => {
  const ctx = context();
  const reflection_notes = ["她虽点头应了，心里仍记着那场误会。"];
  const episode_recap = { from_turn: 1, to_turn: 8, lunar_date: "二月初十", shared: "一起过了桥。" };
  ctx.state = recordHostChange(ctx.state, { reflection_notes, episode_recap });
  expect(() => approveNarrative(ctx, proposal({}, episode_recap.shared))).not.toThrow();
  for (const text of [...reflection_notes, "story_flags", "dispatches", "appointments", "episode_recaps",
    "episode_recap", "reflection_note", "reflection_notes", "分日情节纪要", "active_packs", "omitted_packs"]) {
    expect(() => approveNarrative(ctx, proposal({}, text))).toThrow("Private");
    expect(canShowSuggestedAction(text, ctx.state)).toBe(false);
  }
});

it("reschedules exact appointments by id without allowing a silent skip, even in a fallback manual", async () => {
  const ctx = context(13, 17);
  const meeting = { id: "约见一", stage: "agreed", at: storyMoment(2, 14, 8), note: "约在客栈见面" } as const;
  ctx.state = recordHostChange(ctx.state, {
    appointments: [meeting], notes: ["【待办·约见一】已约｜2-13 19:00｜旧地点"],
  });
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes: 48 * 60 } };
  const broken = manual.replace('id="palace-house"', 'id="renamed-house"');
  const before = structuredClone(ctx);
  const plan = await trackEvents(ctx, broken, "人员表有改动");
  expect(plan.manual.verified).toBe(false);
  expect(plan.checks.filter(c => c.kind === "appointment")).toMatchObject([{ matter_id: "约见一", window: expect.stringContaining("辰正") }]);
  expect(plan.guidance.length).toBeGreaterThan(0);
  const advance = (minutes: number, additions: HostChange = {}) =>
    () => reviewNarrativeBoundaries(ctx, proposal({ minutes, ...additions }), broken);
  expect(advance(900)).not.toThrow();
  expect(advance(901)).toThrow();
  expect(advance(901, { notes: ["【已结·约见一】旧记录不覆盖新约"] })).toThrow();
  expect(advance(901, { appointments: [{ ...meeting, at: undefined }] })).toThrow();
  expect(advance(901, { appointments: [{ ...meeting, at: storyMoment(2, 13, 16) }] })).toThrow();
  expect(advance(900, { appointments: [{ ...meeting, at: storyMoment(2, 14, 7) }] })).toThrow();
  expect(advance(900, { appointments: [{ ...meeting, id: "约见二", at: storyMoment(2, 14, 7) }] })).toThrow();
  expect(advance(900, { appointments: [{ ...meeting, id: "约见二" }] })).not.toThrow();
  expect(advance(901, { appointments: [{ ...meeting, at: storyMoment(2, 14, 9) }] })).not.toThrow();
  for (const stage of ["met", "cancelled"] as const) {
    expect(advance(901, { appointments: [{ ...meeting, stage }] })).not.toThrow();
  }
  expect(ctx).toEqual(before);
  const revised = recordHostChange(ctx.state, { appointments: [{ id: meeting.id, stage: "agreed", note: "改在明晚见" }] });
  expect(revised.host?.appointments?.[0]).not.toHaveProperty("at");
  expect((await trackEvents({ ...ctx, state: revised }, broken, "")).checks.some(c => c.kind === "appointment")).toBe(false);
});

it("distinguishes the daytime address from entrusting and requires a real update at midnight", async () => {
  const ctx = context(11, 8);
  const entrusted = { ...gate, stage: "entrusted" } as const;
  ctx.state = recordHostChange(ctx.state, { dispatches: [reported] });
  ctx.state = recordHostChange(ctx.state, { dispatches: [entrusted], minutes: 12 * 60 });
  const { checks } = await trackEvents(ctx, "", "");
  expect(checks).toMatchObject([{ stage: "entrusted", window: expect.stringContaining("留址当日下午") }]);
  const advance = (change: HostChange) => () => reviewNarrativeBoundaries(ctx, proposal({ minutes: 240, ...change }), "");
  expect(advance({})).toThrow();
  expect(advance({ dispatches: [{ ...entrusted, summary: "仍在路上" }] })).toThrow();
  expect(advance({ dispatches: [{ ...pending, id: "另一趟" }] })).toThrow();
  for (const stage of ["intermediary", "delivered", "missed", "cancelled"] as const) {
    expect(advance({ dispatches: [{ ...gate, stage }] })).not.toThrow();
  }
  const later = context(14, 18);
  later.state = recordHostChange(later.state, {
    story_flags: ["theatre_done"], dispatches: [{ id: "再约", kind: "theatre", stage: "entrusted" }],
  });
  expect(() => reviewNarrativeBoundaries(later, proposal({ minutes: 361 }), manual)).toThrow();
  const invitation = proposal({
    notes: ["春杏见无旁人便转告。"], dispatches: [{ id: "再约", kind: "theatre", stage: "delivered" }],
  });
  invitation.blocks = [{ kind: "dialogue", speaker: "春杏", text: "请您今晚戌初到柳桥边一见。方公子，您看方便么？" }];
  expect(() => reviewNarrativeBoundaries(later, invitation, manual)).not.toThrow();
  expect(() => approveNarrative(later, invitation)).not.toThrow();
});

it("keeps the relay example separate from a real instruction even if the manual fallback is active", () => {
  const ctx = context();
  ctx.state = recordHostChange(ctx.state, { dispatches: [reported, pending] });
  const reply = proposal({ dispatches: [delivered] });
  reply.blocks = [{ kind: "dialogue", speaker: "掌柜", text: summary + "您昨儿没回来，我一直等到半夜。" }];
  expect(() => reviewNarrativeBoundaries(ctx, reply, "")).not.toThrow();
  expect(() => approveNarrative(ctx, reply)).not.toThrow();
  reply.blocks[0]!.text += "那出戏是你们当年在江南听过的。";
  expect(() => reviewNarrativeBoundaries(ctx, reply, "")).toThrow();
});

it("keeps the original intermediary's words even if the writer forgets or miskeys the delivery", async () => {
  const { ctx } = await dynamicTrial("relay");
  const text = "「她说，二月十四什刹海西胡同鸣玉园有一出《荆轲刺秦王》，是从前与您在江南听过的。鸣玉园就在什刹海西胡同，您到时候也去瞧瞧吧。」";
  const relay = (ruling: HostChange, line = text, speaker: NarrativeProposal["blocks"][number]["speaker"] = "掌柜"): NarrativeProposal => ({
    ...proposal(ruling), blocks: [{ kind: "dialogue", speaker, text: line }],
  });
  const recorded = { dispatches: [{ ...delivered, id: "gate:0" }] };
  for (const change of [{}, { minutes: 10 }, { dispatches: [{ ...delivered, id: "府门传话0" }] }, recorded]) {
    expect(() => reviewNarrativeBoundaries(ctx, relay(change), manual)).toThrow();
  }
  const plain = "姑娘说，请您十四日到鸣玉园看《荆轲刺秦王》。方公子，可要再添一碗茶？";
  expect(() => reviewNarrativeBoundaries(ctx, relay(recorded, plain), manual)).not.toThrow();
  expect(() => approveNarrative(ctx, relay(recorded, plain))).not.toThrow();
  expect(() => approveNarrative(ctx, relay(recorded, plain, "路人"))).toThrow("Private");
  expect(() => reviewNarrativeBoundaries(ctx, relay({}, "我从前在江南听过这出戏。"), manual)).not.toThrow();
  expect(() => reviewNarrativeBoundaries(ctx, relay({}, text, "春杏"), manual)).not.toThrow();
  ctx.state.scene.location_label = "东街";
  expect(() => approveNarrative(ctx, relay(recorded, plain))).toThrow("Private");
  expect(() => reviewNarrativeBoundaries(ctx, relay({}, text), manual)).not.toThrow();
});

it("does not close a relay on an unrelated remark or expose the other envelope next turn", () => {
  const ctx = context();
  const other = { ...pending, id: "gate:2", place: reported.place, summary: "明夜在西厢房相见。" };
  ctx.state = recordHostChange(ctx.state, { dispatches: [reported, pending, other] });
  const tea = proposal({ dispatches: [delivered] });
  tea.blocks = [{ kind: "dialogue", speaker: "掌柜", text: "客官请用茶。" }];
  expect(() => approveNarrative(ctx, tea)).toThrow("Private");
  const both = proposal({ dispatches: [delivered, { ...delivered, id: other.id }] });
  both.blocks = [{ kind: "dialogue", speaker: "掌柜", text: "姑娘请您" + summary }];
  expect(() => approveNarrative(ctx, both)).toThrow("Private");
  const sent = approveNarrative(ctx, { ...tea, blocks: both.blocks });
  const next = { ...ctx, state: reduceEvents(ctx.state, sent.events) };
  expect(() => approveNarrative(next, proposal({ facts: [other.summary] }, other.summary))).toThrow("Private");
  const partial = { ...tea, blocks: [{ ...tea.blocks[0]!, text: "姑娘托我请您去东桥，不知您得不得空？" }] };
  const retold = approveNarrative(ctx, partial);
  const after = { ...ctx, state: reduceEvents(ctx.state, retold.events) };
  expect(() => approveNarrative(after, proposal({ facts: [summary] }, summary))).toThrow("Private");
  expect(canShowSuggestedAction(summary, after.state)).toBe(false);
  after.state.facts.push(summary);
  expect(() => approveNarrative(after, proposal({}, summary))).not.toThrow();
});

it("requires content beyond a salutation before recording delivery", async () => {
  const { ctx } = await dynamicTrial("relay");
  const reply = proposal({ dispatches: [{ ...delivered, id: "gate:0" }] });
  const speak = (text: string) => ({ kind: "dialogue" as const, speaker: "掌柜" as const, text });
  reply.blocks = [speak("方公子，您可回来了。有件事要告诉您。")];
  expect(() => approveNarrative(ctx, reply)).toThrow("Private");
  expect(() => reviewNarrativeBoundaries(ctx, reply, manual)).toThrow(expect.objectContaining({
    internalReason: "context boundary: unverified relay",
  }));
  expect(() => approveNarrative(ctx, { ...reply, ruling: {} })).not.toThrow();
  reply.blocks.push(speak("有人邀您十四日去鸣玉园看戏。"));
  expect(() => approveNarrative(ctx, reply)).not.toThrow();
  expect(() => reviewNarrativeBoundaries(ctx, reply, manual)).not.toThrow();
});

it("does not close a different dispatch on the recipient's title alone", () => {
  const ctx = context();
  const message = "请李先生到码头拿行李。";
  ctx.state = recordHostChange(ctx.state, { dispatches: [reported, { ...pending, summary: message }] });
  const reply = proposal({ dispatches: [delivered] });
  reply.blocks = [{ kind: "dialogue", speaker: "店小二", text: "李先生您稍候，有人留了句话。" }];
  expect(() => approveNarrative(ctx, reply)).toThrow("Private");
  reply.blocks[0]!.text = "李先生，叫您去码头一趟呢。";
  expect(() => approveNarrative(ctx, reply)).not.toThrow();
  reply.blocks[0]!.text = message;
  expect(() => approveNarrative(ctx, reply)).not.toThrow();
});

it("keeps a split message private and allows its actual speaker to relay it over two blocks", async () => {
  const { ctx } = await dynamicTrial("relay");
  const word = ctx.state.mansion!.messages![0]!.word;
  const parts = word.split("，");
  const leak = proposal({});
  leak.blocks = parts.map(text => ({ kind: "narration", text }));
  expect(() => approveNarrative(ctx, leak)).toThrow("Private");
  expect(() => approveNarrative(ctx, { ...leak, ruling: { facts: [parts.join("。")] } })).toThrow("Private");
  expect(() => approveNarrative(ctx, proposal({ facts: parts }))).toThrow("Private");
  const heard = proposal({ dispatches: [{ ...delivered, id: "gate:0" }], facts: [word] });
  heard.blocks = parts.map(text => ({ kind: "dialogue", speaker: "掌柜", text }));
  expect(() => approveNarrative(ctx, heard)).not.toThrow();
  heard.blocks[1]!.speaker = "路人";
  expect(() => approveNarrative(ctx, heard)).toThrow("Private");
});

it("does not turn a denial or a purported conversation into a source for the dance memories", async () => {
  const { ctx } = await dynamicTrial("dance");
  ctx.state.host!.notes = [];
  const question = "她是怎么学会的，你知道得其实有限。";
  const claim = "她提过自己小小年纪就进了绮罗阁，端茶提壶地熬上来，吹弹歌舞都是阁里教的、自己练的。";
  const denial = "至于她深夜里一个人怎样练的、腰疼得下不来床那类事，她从没对你说过半个字。";
  const bridge = "那袖子怎样从肩后荡过来，那一步怎样在桥头轻轻落下，你都不知道。";
  for (const text of [question + claim + "她也没同你讲过。", denial, bridge]) {
    expect(() => reviewNarrativeBoundaries(ctx, proposal({}, text), manual)).toThrow();
    expect(() => perspective(ctx, manual).review(proposal({}, text))).toThrow();
  }
  expect(() => reviewNarrativeBoundaries(ctx, proposal({}, question + "她从没跟你讲过学舞的事。"), manual)).not.toThrow();
  ctx.state.facts.push("你听她提过，她在绮罗阁端茶提壶，后来才登台学舞。");
  expect(() => reviewNarrativeBoundaries(ctx, proposal({}, claim), manual)).not.toThrow();
  expect(() => reviewNarrativeBoundaries(ctx, proposal({}, denial), manual)).toThrow();
  const scope = perspective(ctx, manual);
  const intercut = expect.objectContaining({ internalReason: "context boundary: player-only intercut" });
  expect(() => scope.review(proposal({}, bridge))).toThrow(intercut);
  expect(() => scope.review(proposal({}, "你记得台上她的袖子从肩后荡过来。她怎样学的舞，你不知道。"))).not.toThrow();
  expect(() => scope.review(proposal({}, "你记得走到桥头时，心跳得很快。"))).not.toThrow();
  const explained = proposal({ facts: ["她那一步是在桥头轻轻落下的。"] });
  expect(() => scope.review(explained)).toThrow(intercut);
  explained.blocks.unshift({ kind: "dialogue", speaker: "pianpian", text: "当年我在月下过桥，跳了这么一步。" });
  expect(() => scope.review(explained)).not.toThrow();
});

it("allows a brief rest while waiting but does not silently put the player to sleep until the meeting", async () => {
  const { ctx } = await dynamicTrial("overnight");
  const wait = proposal({ minutes: 900 }, "窗纸上沙沙地响到后半夜，你才合上眼。");
  wait.blocks.push({ kind: "narration", text: "再醒来时，窗纸透着青灰的光。" });
  expect(() => approveNarrative(ctx, wait)).toThrow("Waiting did not authorize moving or sleeping");
  wait.blocks[1]!.text = "你仍听得见脚步声。";
  expect(() => approveNarrative(ctx, wait)).not.toThrow();
});

it("uses only the displayed dance passages, normalizes quotation marks, and allows a later actual retelling", async () => {
  const { ctx } = await dynamicTrial("dance");
  ctx.state.host!.notes = [];
  ctx.history_moments![0]!.records = [];
  const quoted = ctx.history.find(b => b.text.includes("好春杏"))!;
  quoted.text = quoted.text.replace("“", "「").replace("”", "」");
  const broken = manual.replace('id="dance-15"', 'id="edited"').replace('id="gate-wine"', 'id="changed"');
  const scope = perspective(ctx, broken);
  expect(scope.labels.get(quoted.block_id)).toBe("演出往事，仅玩家看到");
  expect(scope.excluded.has(quoted.block_id)).toBe(true);
  const known = ["她端茶时偷看姐姐跳舞。", "她在房里试着下腰。", "她月下过桥时跳了一步。", "春杏在雪地里替她打拍子。"];
  for (const fact of known) {
    const change = { memories: [{ npc: "pianpian", fact, shared: true }] };
    expect(() => scope.review(proposal(change))).toThrow();
    expect(() => reviewNarrativeBoundaries(ctx, proposal({ facts: [fact] }), broken)).toThrow();
    expect(() => scope.review(proposal({ memories: [{ npc: "pianpian", fact, shared: false }] }))).not.toThrow();
  }
  ctx.history = [quoted];
  const copy = structuredClone(ctx);
  expect(() => reviewNarrativeBoundaries(ctx, proposal({ facts: [known[3]!] }), broken)).toThrow();
  expect(() => reviewNarrativeBoundaries(ctx, proposal({ facts: [known[0]!] }), broken)).not.toThrow();
  const explained = proposal({ facts: [known[3]!] });
  explained.blocks = [{ kind: "dialogue", speaker: "pianpian", text: "我练舞时，春杏在雪地里替我打拍子。" }];
  expect(() => reviewNarrativeBoundaries(ctx, explained, broken)).not.toThrow();
  expect(ctx).toEqual(copy);
});

it("keeps a revised intercut in its own group and checks facts translated from legacy deliveries", async () => {
  const { ctx } = await dynamicTrial("dance");
  ctx.state.host!.notes = [];
  ctx.history_moments![0]!.records = [];
  const revised = manual.replace("北京前几日落了雪", "北京前几日下了雪").replace('id="dance-15"', 'id="dance-edit"');
  const quote = ctx.history.find(b => b.text.includes("好春杏"))!;
  const opening = ctx.history.find(b => b.text.includes("北京前几日落了雪"))!;
  const word = "春杏在雪地帮她打拍子。";
  const draft: NarrativeProposal = { ...proposal({}), ruling: undefined,
    events: [{ type: "mansion_message", outcome: "delivered", word }] };
  expect(reportedKnowledge(draft)).toContain(word);
  for (const displayed of [opening, { ...quote, text: "「好春杏,这一回你背过身去敲.」" }]) {
    ctx.history = [displayed];
    const scope = perspective(ctx, revised);
    expect(scope.excluded.has(displayed.block_id)).toBe(true);
    expect(() => scope.review(draft)).toThrow();
    expect(() => reviewNarrativeBoundaries(ctx, draft, revised)).toThrow();
    expect(() => scope.review(proposal({ facts: [word] }))).toThrow();
    expect(() => scope.review(proposal({ facts: ["她在月下过桥时跳了一步。"] }))).not.toThrow();
  }
  ctx.state.facts.push(word);
  expect(() => reviewNarrativeBoundaries(ctx, draft, revised)).not.toThrow();
});

it("does not treat a passing thought or a paraphrased poem memory as a permanent prohibition", () => {
  const ctx = context(14);
  ctx.history.push({ block_id: "thought", turn_id: "old", candidate_id: "prior", kind: "player_action", seq: 0,
    text: "我心想：「明日午正去看看」" });
  ctx.history_moments!.push({ candidate_id: "prior", clock: storyMoment(2, 13), visibility: "offstage" });
  ctx.state.visibility = "face_to_face";
  ctx.state.identity_known = true;
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我展开诗笺给她看，「灯影落花前」。" } };
  const answer = proposal({ memories: [{ npc: "pianpian", fact: "他给我看了一首写夜色的诗。", shared: true }] });
  answer.blocks = [{ kind: "dialogue", speaker: "pianpian", text: "明日午正去看看，可好？" }];
  expect(() => reviewNarrativeBoundaries(ctx, answer, manual)).not.toThrow();
  expect(() => approveNarrative(ctx, answer)).not.toThrow();
});

it("does not turn an unrequested doze and awakening into a valid wait", async () => {
  const { ctx } = await dynamicTrial("overnight");
  const wait = proposal({ minutes: 900 }, "你拨了拨灯芯，天亮前不知何时合了合眼，又醒了，也没有睡实。");
  expect(() => approveNarrative(ctx, wait)).toThrow("Waiting did not authorize moving or sleeping");
  for (const text of ["你拨了拨灯芯，合了合眼，再睁眼时灯还亮着。", "他在对面合了合眼，又醒了。",
    "你倦得合了合眼，隔壁的孩子又醒了。", "你没有合眼，连邻房的人醒了也听得见。"]) {
    expect(() => approveNarrative(ctx, proposal({ minutes: 900 }, text))).not.toThrow();
  }
});

it("stops for an unanswered NPC question before registering the player's supposed reply", () => {
  const ctx = context();
  const draft = proposal({}, "他提笔要写，等你答。");
  draft.blocks.push({kind: "narration", text: "答完登记，他把簿子合上，又交代了一遍规矩。"});
  expect(() => approveNarrative(ctx, draft)).toThrow("Narrator spoke for the player");
  draft.blocks[1]!.text = "没等你答完，旁边的人挤上来。";
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
  draft.blocks[1]!.text = "一旁的人答完登记，挪开半步。";
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
  draft.blocks[1]!.text = "答完登记，他把簿子合上。";
  ctx.command = { ...ctx.command, command_type: "player_action", payload: {text: "我如实回答登记的问题。"} };
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
});

it("puts the gate question in the player's prose, not just in the pending response", async () => {
  const { ctx } = await dynamicTrial("opening");
  const draft = proposal({}, "守卫朝你招了招手。他上下打量了你一眼。");
  draft.response_point = {type: "npc_question_pending", question: "姓名、来处", asker_display_name: "守卫"};
  expect(() => approveNarrative(ctx, draft)).toThrow("Pending question missing from prose");
  draft.blocks.push({kind: "dialogue", speaker: "guard", text: "叫什么？打哪儿来？"});
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
  draft.blocks = [{kind: "narration", text: "守卫照例问了你的姓名和来处。"}];
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
});

it("does not lock a free turn behind a placeholder claiming no question is pending", () => {
  const draft = proposal({}, "她把伞倚在檐柱上。");
  draft.response_point = {type: "npc_question_pending", question: "（无待答之问，她正等你开口）"};
  expect(() => approveNarrative(context(), draft)).toThrow("Pending question missing from prose");
  draft.response_point.question = "你还记得上回的问题么？";
  expect(() => approveNarrative(context(), draft)).not.toThrow();
});

it("does not answer a shopkeeper on the player's behalf during a wait", async () => {
  const { ctx } = await dynamicTrial("overnight");
  const draft = proposal({minutes: 20}, "你应了一声，仍立在檐下。");
  draft.blocks.unshift({kind: "dialogue", speaker: "掌柜", text: "客官不进去坐？"});
  expect(() => approveNarrative(ctx, draft)).toThrow("Waiting did not authorize a decision");
  for (const text of ["你没应声，仍立在檐下。", "店小二朝你应了一声，转身进了后院。", "客人对你点头应允。"]) {
    draft.blocks[1]!.text = text;
    expect(() => approveNarrative(ctx, draft)).not.toThrow();
  }
});

it("requires evidence for new questions regardless of place and preserves an unresolved earlier question", () => {
  const ctx = context();
  const draft = proposal({}, "柜台上的算盘响了一声。");
  draft.response_point = { type: "npc_question_pending", question: "住店的天数", asker_display_name: "店小二" };
  expect(() => approveNarrative(ctx, draft)).toThrow("Pending question missing from prose");
  ctx.state.response_point = draft.response_point;
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
  ctx.state.response_point = { type: "free_action" };
  draft.blocks[0]!.text = "店小二问你想住几晚。";
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
});

it("keeps an unfinished answer open in another scene, even if the player explicitly declines to reply", () => {
  const ctx = context();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: {text: "我不答，只看窗外。"} };
  const draft = proposal({}, "她等着你回话。你回答完，她提起茶壶。");
  expect(() => approveNarrative(ctx, draft)).toThrow("Narrator spoke for the player");
  draft.blocks[0]!.text = "她等着你回话。你一声没吭。";
  expect(() => approveNarrative(ctx, draft)).not.toThrow();
});

it("separates a player's involuntary sleep during a wait from closing eyes or hearing someone else wake", async () => {
  const { ctx } = await dynamicTrial("overnight");
  for (const text of ["你打了个盹，等你醒来时马车已经走了。", "落雨声把你带进一场浅浅的瞌睡，又断断续续地醒。",
    "你靠在柱旁，闭上双眼。再醒来时船已靠岸。", "你坐在廊下，合了合眼，醒来时周围已无人。"]) {
    expect(() => approveNarrative(ctx, proposal({ minutes: 180 }, text))).toThrow("Waiting did not authorize moving or sleeping");
  }
  for (const text of ["你有些困倦，听见隔壁的人醒了。", "你听到船夫打盹。再醒来时天也亮了。", "你合上眼，听见咳声，又睁开眼。","你闭上双眼。她醒来后走了。", "你没有闭上眼。再醒来的是船夫。"]) {
    expect(() => approveNarrative(ctx, proposal({ minutes: 180 }, text))).not.toThrow();
  }
});

it("rejects sleeping as a state of the waiting player without requiring a subsequent wake-up", async () => {
  const { ctx } = await dynamicTrial("overnight");
  for (const text of ["这一夜你半醒半睡。", "你在舟中睡去。", "你靠着门，睡着了。", "知宥在廊下睡得很熟。"]) {
    expect(() => approveNarrative(ctx, proposal({ minutes: 100 }, text))).toThrow("Waiting did not authorize moving or sleeping");
  }
  for (const text of ["你毫无睡意。", "你坐在船头，船夫靠在舱门旁睡去。", "你听见隔壁的客人睡得很沉。", "你没睡着。",
    "你睡意全无。", "你不曾睡。", "你以为小猫睡去了。", "你差点就睡着。", "你身旁的孩子早已睡熟。", "你低声说「等我睡醒再说」。",
    "你听到隔壁的孩子睡着了，过了半晌又醒来。", "你静坐片刻。船夫睡熟了，醒来时雨停了。",
    "你看着船夫睡着了。", "你难以入睡。", "你身后有人睡着了。"]) {
    expect(() => approveNarrative(ctx, proposal({ minutes: 100 }, text))).not.toThrow();
  }
});

it("reads older stored appointment shapes without defaults or rewriting existing state", () => {
  // Minimal host slices from the gate run and two independent B checkpoints.
  const versions = [
    { version: "0.9.4", fields: {} },
    { version: "0.9.5", fields: { appointments: [{ id: "meet_temple_d13", stage: "met",
      note: "二月十三巳初痘神庙前殿檐下，两人如期见面，还帕角、念两页《狮驼国》。", updated_clock: { ...storyMoment(2, 13, 9), minute_of_day: 560 } }] } },
    { version: "0.9.6", fields: { appointments: [{ id: "temple_reading_13", stage: "met",
      note: "二月十三巳初，两人如约在痘神庙前殿檐下相见，知宥候着，翩翩已到。", updated_clock: storyMoment(2, 13, 9) }] } },
  ];
  for (const { version, fields } of versions) {
    const state = { ...context().state, host: { maps: [], notes: [], ...fields } };
    expect(WorldStateSchema.parse(JSON.parse(JSON.stringify(state))), version).toStrictEqual(state);
  }
  for (const stage of ["agreed", "met", "cancelled"]) {
    const old = { appointments: [{ id: "旧约", note: "午后会合", stage }] };
    expect(HostChangeSchema.parse(old)).toStrictEqual(old);
  }
});

it("only an agreed time requires the player to stop and decide", () => {
  const ctx = context(13, 17);
  const plan = { id: "bridge", stage: "proposed", proposer: "zhiyou", place: "西桥", at: storyMoment(2, 14, 8), note: "一起听戏" } as const;
  const change = HostChangeSchema.parse({ appointments: [plan] });
  for (const patch of [{ proposer: "" }, { proposer: "人".repeat(33) }, { place: "" }, { place: "巷".repeat(65) }]) {
    expect(HostChangeSchema.safeParse({ appointments: [{ ...plan, ...patch }] }).success).toBe(false);
  }
  ctx.state = recordHostChange(ctx.state, change);
  const due = () => reviewEvents(ctx, [], 901).filter(c => c.kind === "appointment" && c.choice);
  expect(ctx.state.host?.appointments).toMatchObject([plan]);
  expect(checkEventAdvance(ctx, 901)).toBeUndefined();
  expect(due()).toEqual([]);
  ctx.state = recordHostChange(ctx.state, { appointments: [{ ...plan, stage: "agreed" }] });
  expect(checkEventAdvance(ctx, 901)).toContain("越过已约时辰");
  expect(due()).toMatchObject([{ matter_id: plan.id }]);
  expect(checkEventAdvance(ctx, 901, [], [], change)).toBeUndefined();
});
