import { expect, it, vi } from "vitest";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { approveNarrative, withCompaction } from "../../packages/engine/src/domain/narrative.js";
import { isReflectionNote, recordHostChange } from "../../packages/engine/src/domain/host.js";
import { storyMoment } from "../../packages/engine/src/domain/story-clock.js";
import { compactMemory } from "../../packages/engine/src/narrative/memory-compaction.js";
import { ProposalRejection, validateProposal } from "../../packages/engine/src/narrative/proposal-validator.js";
import { buildWriterPrompt } from "../../packages/engine/src/narrative/writer.js";
import { dynamicTrial } from "../support/dynamic-replay.js";

const quote = "我明日不会去桥头。";
const shared = "翩翩说明日不去桥头。";
const reflection = "【二月十四】她把去意告诉了知宥，仍担心他会在桥头空等。";
const answer = { shared, anchors: [quote], pianpian_reflection: reflection };
const solo = "知宥独自买了一匹茶青色的布";
const hidden = ["留在柜底的另一封信", "春杏还未动身去渡口", "她还在犹豫是否告诉知宥真相", "掌柜尚未转交那件事"];
const none = new Set<string>();
const memory = (fact: string) => ({ npc: "pianpian", fact, shared: true });

async function prefix(length = 24, midnight = 0) {
  const { ctx } = await dynamicTrial("theatre");
  ctx.history = [];
  ctx.history_moments = [];
  ctx.state.host = { notes: [hidden[0]!, "【待办·渡口】" + hidden[1]], maps: [] };
  ctx.state.reflection = [hidden[2]!];
  ctx.state = recordHostChange(ctx.state, { dispatches: [
    { id: "代收", kind: "gate", stage: "intermediary", summary: hidden[3]! },
  ] });
  for (let turn = 1; turn <= length; turn++) {
    const id = "turn_" + turn;
    ctx.history.push({ candidate_id: id, block_id: id, turn_id: id, seq: 0, ...(turn === 1 ? {
      kind: "dialogue" as const, text: quote,
      speaker: { identity_confirmed: true, speaker_id: "pianpian" as const, display_name: "林翩翩" },
    } : { kind: "narration" as const, text: "风从窗缝吹了进来。" }) });
    ctx.history_moments.push({ candidate_id: id, turn_index: turn, visibility: turn === 1 ? "face_to_face" : "offstage",
      clock: storyMoment(2, turn <= midnight ? 13 : 14, 8),
      records: turn === 1 ? [{ memories: [memory(shared), ...hidden.map(memory)] }]
        : turn === 2 ? [{ facts: [solo], items_received: ["茶青布"] }] : [] });
  }
  return ctx;
}

it("normalizes a bracketed reflection date but never supplies or changes the date",async()=>{
  const ctx=await prefix();
  const omitted:string[]=[];
  const read=(note:string)=>compactMemory(ctx,none,async()=>JSON.stringify({...answer,pianpian_reflection:note}),
    undefined,reason=>omitted.push(reason));
  expect((await read(reflection.replace("【二月十四】","[二月十四]")))?.reflection_notes).toEqual([reflection]);
  for(const date of ["[二月十三]",""]) {
    expect((await read(reflection.replace("【二月十四】",date)))?.reflection_notes).toBeUndefined();
  }
  expect(omitted).toEqual(["心境时日或依据不符","心境时日或依据不符"]);
});

it("isolates a mixed batch before extraction and attaches only observations from the adopted parent", async () => {
  const ctx = await prefix();
  ctx.history.push({ candidate_id: "ooc", block_id: "aside", turn_id: "aside", kind: "ooc_answer", text: "场外回答", seq: 0 });
  ctx.history.unshift({ candidate_id: "turn_1", block_id: "thought", turn_id: "turn_1", seq: 0,
    text: "我心想，我要送她一匹好布。", kind: "player_action" });
  ctx.history[3]!.text = "舞中一闪而过的私事";
  ctx.history_moments![2]!.records = [{ memories: [memory("舞中一闪而过的私事")] }];
  ctx.history_moments!.unshift({ ...ctx.history_moments![0]!, candidate_id: "discarded",
    records: [{ memories: [memory("旧分支上的完全不同的承诺")] }] });
  const original = structuredClone(ctx);
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify(answer));
  const result = await compactMemory(ctx, new Set(["turn_3"]), extract);
  expect(extract).toHaveBeenCalledOnce();
  const [system, user] = extract.mock.calls[0]!;
  expect(user.length).toBeLessThanOrEqual(2600);
  expect(user).toContain(quote);
  expect(user).toContain(shared);
  expect(system + user).not.toMatch(/开团与主持手册|01_人物|旧分支|场外回答|心想|茶青|舞中一闪/u);
  for (const word of hidden) expect(user).not.toContain(word);
  expect(result).toEqual({ episode_recap: { from_turn: 1, to_turn: 8, lunar_date: "二月十四",
    shared, anchors: [quote], zhiyou_only: "收下茶青布；" + solo }, reflection_notes: [reflection] });
  expect(ctx).toEqual(original);
  ctx.state = recordHostChange(ctx.state, result!);
  expect(await compactMemory(ctx, none, extract)).toBeUndefined();
  expect(extract).toHaveBeenCalledOnce();
});

it("grounds shared scenes in each adopted clock and place and accepts a dated reflection", async () => {
  const ctx = await prefix();
  const moments = ctx.history_moments!;
  for (const m of moments.slice(0, 8)) m.clock = { ...storyMoment(2, 12), minute_of_day: 992 };
  moments[0]!.location_label = "痘神庙前殿檐下";
  moments[1]!.location_label = "独行时的布庄";
  moments[2]!.records = [{ memories: [memory("翩翩提起约好的时辰。")] }];
  const note = "【二月十二】她相信知宥记得次日之约，仍有些犹疑。";
  const extract = vi.fn(async (_system: string, _user: string) =>
    JSON.stringify({ ...answer, pianpian_reflection: note }));
  const pending = await compactMemory(ctx, none, extract);
  const [system, user] = extract.mock.calls[0]!;
  const rows = JSON.parse(user);
  expect(rows[0]).toMatchObject({ date: "二月十二 申正二刻", location: "痘神庙前殿檐下" });
  expect(rows[1]).not.toHaveProperty("location");
  expect(rows[2]).not.toHaveProperty("location");
  expect(user).not.toContain("布庄");
  expect(system).toMatch(/date.*location.*比喻.*铺子/u);
  expect(system).toMatch(/pianpian_reflection.*【二月十二】.*次日之约/u);
  expect(isReflectionNote(note)).toBe(true);
  expect(pending?.reflection_notes).toEqual([note]);
  const raw: NarrativeProposal = { events: [], response_point: { type: "free_action" }, sources: [],
    blocks: [{ kind: "narration", text: "窗下掠过一声车响。" }] };
  expect(approveNarrative(ctx, withCompaction(raw, pending)).events).toContainEqual(
    expect.objectContaining({ type: "host_recorded", change: expect.objectContaining({ reflection_notes: [note] }) }));
});

it("dates a cross-day reflection by the last old turn, without spilling oversized or private places", async () => {
  const ctx = await prefix(24, 3);
  for (const m of ctx.history_moments!.slice(0, 8)) {
    m.visibility = "face_to_face";
    m.location_label = '"'.repeat(300);
    m.records = [{ memories: [memory(shared)] }];
  }
  ctx.history_moments![1]!.location_label = hidden[0]!;
  ctx.history_moments![7]!.location_label = "前门大街茶铺";
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify(answer));
  await compactMemory(ctx, none, extract);
  const [system, user] = extract.mock.calls[0]!;
  const rows = JSON.parse(user);
  expect(user.length).toBeLessThanOrEqual(2600);
  expect(user).toContain(quote);
  expect(user).not.toContain(hidden[0]);
  expect(rows[0]).toMatchObject({ date: "二月十三 辰正", shared });
  expect(rows[0]).not.toHaveProperty("location");
  expect(rows.at(-1)).toMatchObject({ date: "二月十四 辰正", location: "前门大街茶铺" });
  expect(system).toContain("【二月十四】");
});

it("attributes a parting-then-solo-travel turn to the pre-departure meeting and rejects post-departure solo places", async () => {
  const ctx = await prefix(32);
  const moments = ctx.history_moments!;
  const speaker = { identity_confirmed: true as const, speaker_id: "pianpian" as const, display_name: "林翩翩" };
  // Batch 1 (turns 1..8): already archived, ending at B6 in the temple hall face-to-face.
  ctx.state.host!.episode_recaps = [{ from_turn: 1, to_turn: 8, lunar_date: "二月十二", shared: "两人在痘神庙前殿说话。" }];
  moments[7]!.visibility = "face_to_face";
  moments[7]!.clock = { ...storyMoment(2, 12), minute_of_day: 16 * 60 + 53 };
  moments[7]!.location_label = "痘神庙前殿";
  // Batch 2 (turns 9..16):
  // Turn 9 (B7-like): says goodbye in temple, then sleeps alone at a nearby inn until next morning.
  const b7Quote = "明儿巳初，我先到檐下等你。";
  ctx.history[8] = { candidate_id: "turn_9", block_id: "turn_9", turn_id: "turn_9", seq: 0, kind: "dialogue", speaker, text: b7Quote };
  moments[8]!.visibility = "offstage";
  moments[8]!.clock = storyMoment(2, 13, 7);
  moments[8]!.location_label = "痘神庙近旁客店";
  moments[8]!.records = [{ memories: [memory("两人道别，约好次日巳初庙门外见。")], facts: ["在痘神庙近旁客店睡到辰初。"] }];
  // Turn 12 (B13-like): meets again outside the temple gate face-to-face; agrees to future Qianmen teahouse.
  ctx.history[11] = { candidate_id: "turn_12", block_id: "turn_12", turn_id: "turn_12", seq: 0, kind: "dialogue", speaker, text: "前门大街的茶铺，戌初。……成。" };
  moments[11]!.visibility = "face_to_face";
  moments[11]!.clock = { ...storyMoment(2, 13), minute_of_day: 9 * 60 + 46 };
  moments[11]!.location_label = "痘神庙门外";
  moments[11]!.records = [{ memories: [memory("两人在痘神庙门外听稿，约好次日戌初在前门大街的茶铺续听。")] }];
  // Turn 13 (B14-like): says goodbye at temple gate, then scouts Qianmen teahouse alone.
  const b14Quote = "好，这可是你自己说的。";
  ctx.history[12] = { candidate_id: "turn_13", block_id: "turn_13", turn_id: "turn_13", seq: 0, kind: "dialogue", speaker, text: b14Quote };
  moments[12]!.visibility = "offstage";
  moments[12]!.clock = { ...storyMoment(2, 13), minute_of_day: 11 * 60 + 21 };
  moments[12]!.location_label = "前门大街茶铺";
  moments[12]!.records = [{ memories: [memory("两人在庙门道别。")] }];
  // Turn 15: single-turn offstage -> offstage brief encounter (neither prior nor end place is proven).
  ctx.history[14] = { candidate_id: "turn_15", block_id: "turn_15", turn_id: "turn_15", seq: 0, kind: "dialogue", speaker, text: "慢走。" };
  moments[13]!.visibility = "offstage";
  moments[13]!.clock = storyMoment(2, 13, 12);
  moments[13]!.location_label = "书摊";
  moments[14]!.visibility = "offstage";
  moments[14]!.clock = storyMoment(2, 13, 15);
  moments[14]!.location_label = "德源客店";
  moments[14]!.records = [{ memories: [memory("两人匆匆照面又分开。")] }];
  moments[15]!.visibility = "offstage";
  moments[15]!.clock = storyMoment(2, 13, 16);
  moments[15]!.location_label = "南市绸缎铺";
  for (let i = 16; i < moments.length; i++) moments[i]!.clock = storyMoment(2, 14, 10);

  const fallback = await compactMemory(ctx, none);
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({
    shared: "二月十二申正三刻两人在痘神庙前殿道别，次日于痘神庙门外再会并约好二月十四戌初在前门大街茶铺相见。",
    anchors: [b7Quote, b14Quote],
    pianpian_reflection: "【二月十三】她记着与知宥在二月十四戌初前门大街茶铺的约定，盼着续听后文。",
  }));
  const clean = await compactMemory(ctx, none, extract);
  const [system, user] = extract.mock.calls[0]!;
  const rows = JSON.parse(user);
  expect(rows[0]).toMatchObject({ turn: 9, date: "二月十二 申正三刻", location: "痘神庙前殿", parted: true, together: true });
  expect(rows[4]).toMatchObject({ turn: 13, date: "二月十三 巳初三刻", location: "痘神庙门外", parted: true, together: true });
  expect(rows[6]).toMatchObject({ turn: 15, date: "二月十三", parted: true, together: true });
  expect(rows[6]).not.toHaveProperty("location");
  expect(user).not.toContain("痘神庙近旁客店");
  expect(user).not.toContain('"location":"前门大街茶铺"');
  expect(user).not.toContain("德源客店");
  expect(user).not.toContain("南市绸缎铺");
  expect(system).toContain("parted:true");
  expect(clean?.episode_recap.lunar_date).toBe("二月十二至二月十三");
  expect(clean?.episode_recap.shared).toContain("痘神庙前殿道别");
  expect(clean?.reflection_notes).toHaveLength(1);

  // Even if the extractor hallucinates parting at Zhiyou's unmentioned solo inn or solo destination, reject it.
  for (const polluted of [
    "知宥和翩翩在痘神庙近旁客店道别。",
    "两人在德源客店匆匆道别。",
    "两人在南市绸缎铺道别。",
  ]) {
    expect(await compactMemory(ctx, none, async () => JSON.stringify({
      shared: polluted, anchors: [b7Quote],
      pianpian_reflection: "【二月十三】她盼着在茶铺续听后文。",
    }))).toEqual(fallback);
  }
});

it("requests a single flat recap and never adopts nested per-turn output", async () => {
  const ctx = await prefix();
  const extract = vi.fn(async (_system: string) => JSON.stringify({ daily_minutes: [{ turn: 1, ...answer }] }));
  expect(await compactMemory(ctx, none, extract)).toEqual(await compactMemory(ctx, none));
  const system = extract.mock.calls[0]![0];
  expect(system).toContain('{"shared":"…","anchor_ids":["…"],"pianpian_reflection":"…"}');
  expect(system).toContain("不能把相邻轮次的台词嫁接在一起");
  expect(system).toContain("turn.seq");
  expect(system).toMatch(/第三人称.*一句.*引号/u);
  expect(system).toContain("不按轮");
  expect(system).toMatch(/比喻.*亲历/u);
});

async function exchangedPlan() {
  const ctx = await prefix();
  const question = "我提个主意，不如改到酉正，去北市看灯，你看好不好？";
  const reply = "酉正比申初强些。好，你在北市等我。";
  const fact = "知宥提议改到酉正在北市看灯，她答应了。";
  ctx.state.visibility = "face_to_face";
  ctx.state.identity_known = true;
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我看了看天色。" } };
  ctx.state.knowledge.pianpian = [fact];
  ctx.state.shared_knowledge = [fact];
  ctx.history_moments![0]!.records = [{ memories: [memory(fact)] }];
  const first = ctx.history[0]!;
  first.seq = 2;
  first.text = reply;
  ctx.history.unshift({ ...first, speaker: undefined, block_id: "proposal", seq: 0,
    kind: "player_action", text: "「" + question + "」" });
  return { ctx, question, reply, fact };
}

it("restores the authorized opening before the reply without making player speech selectable", async () => {
  const { ctx, question, reply, fact } = await exchangedPlan();
  // A long closing exchange would otherwise push the first reply out of
  // this turn's share of the budget. Other turns have space left.
  const spoken = ctx.history[1]!;
  ctx.history.splice(2, 0, { ...spoken, block_id: "later", seq: 4, text: "出门时记得带件衣裳。".repeat(15) });
  const original = structuredClone(ctx);
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({ shared: fact, anchor_ids: ["1.2"] }));
  const result = await compactMemory(ctx, none, extract);
  const [system, user] = extract.mock.calls[0]!;
  expect(system).toContain("seq 从小到大");
  expect(system).toContain("不能推成亲耳听到");
  expect(user.length).toBeLessThanOrEqual(2600);
  const blocks = JSON.parse(user)[0].blocks;
  expect(blocks[0]).toEqual({ seq: 0, kind: "player_action", speaker: "知宥", text: question });
  expect(blocks[1]).toEqual({ id: "1.2", seq: 2, kind: "dialogue", speaker: "林翩翩", text: reply });
  expect(result?.episode_recap.anchors).toEqual([reply]);
  const fallback = await compactMemory(ctx, none);
  for (const patch of [{ anchor_ids: ["1.0"] }, { anchors: [question] }]) {
    expect(await compactMemory(ctx, none, async () => JSON.stringify({ shared: fact, ...patch }))).toEqual(fallback);
  }
  expect(ctx).toEqual(original);
});

it.each([
  ["申正", "傍晚", "酉初一刻"],
  ["08:30", "11:45", "14:20"],
  ["午前", "黄昏", "夜半"],
])("keeps competing proposals distinct from the last shared decision (%s)", async (first, other, final) => {
  const { ctx } = await exchangedPlan();
  const pending = "她提议改到" + other + "去北市看灯，等知宥答复。";
  const agreed = "两人说定" + final + "在北市见面，若下雨就不去。";
  ctx.history[0]!.text = "「明日" + first + "，一起去北市看灯，好不好？」";
  const reply = ctx.history[1]!;
  reply.text = "还是" + other + "吧，成么？";
  ctx.state.shared_knowledge = [pending, agreed];
  ctx.state.knowledge.pianpian = [pending, agreed];
  ctx.history_moments![0]!.records = [{ memories: [memory(pending)] }];
  ctx.history_moments![1]!.records = [{ memories: [memory(agreed)] }];
  const fallback = await compactMemory(ctx, none);
  expect(fallback?.episode_recap.shared).toContain(agreed);
  const extra = "她把手里的扇子借给知宥。";
  ctx.history_moments![3]!.records = [{ memories: [memory(extra)] }];
  const produce = (summary: string, note = reflection) => compactMemory(ctx, none, async () =>
    JSON.stringify({ shared: summary, pianpian_reflection: note }));
  const extract = vi.fn(async (_s: string, _u: string) => JSON.stringify({ shared: extra, pianpian_reflection: reflection }));
  const card = await compactMemory(ctx, none, extract);
  expect(extract).toHaveBeenCalledOnce();
  const wire = JSON.parse(extract.mock.calls[0]![1]);
  expect(wire.slice(0, 2)).toMatchObject([{ fixed: true, shared: pending, blocks: [] }, { fixed: true, shared: agreed, blocks: [] }]);
  expect(wire[3]).not.toHaveProperty("fixed");
  const combined = [extra, pending, agreed].join("\n");
  expect(card?.episode_recap.shared).toBe(combined);
  expect(card?.reflection_notes).toEqual([reflection]);
  // Even duplicating the facts verbatim cannot legitimize an invented preface.
  const stable = await compactMemory(ctx, none);
  for (const wrong of ["知宥先约" + other + "去北市。" + agreed, "并非" + pending + agreed,
    "二人说定" + first + "在北市看灯。", agreed.replace("若下雨就不去", "下雨也去"), "风".repeat(240)]) {
    const rejected = await produce(wrong);
    expect(rejected?.episode_recap.shared).toEqual(stable?.episode_recap.shared);
    expect(rejected?.reflection_notes).toEqual([reflection]);
  }
  const stale = await produce(extra, "【二月十四】她盼着" + first + "的相会，心里又有些忐忑。");
  expect(stale?.episode_recap).toEqual(card?.episode_recap);
  expect(stale?.reflection_notes).toBeUndefined();
  const forged = await compactMemory(ctx, none, async () => JSON.stringify({ shared: extra, anchor_ids: ["1.2"] }));
  expect(forged).toEqual(stable);

  const cancelled = "她临时有事，取消了看灯的约定。";
  ctx.history_moments![2]!.records = [{ memories: [memory(cancelled)] }];
  expect((await produce(extra))?.episode_recap.shared).toBe(combined + "\n" + cancelled);
  // A redacted proposal cannot create a constraint or supply any content.
  const ordinary = "两人只谈了看灯的事。";
  const redacted = await compactMemory(ctx, new Set(["proposal"]), async () => JSON.stringify({ shared: ordinary }));
  expect(redacted?.episode_recap.shared).toBe(ordinary);
});

it("keeps separate engagements and a subsequent correction in order across turns", async () => {
  const ctx = await prefix();
  const facts = ["两人约好卯正到渡口看船。", "她提议把渡口之约改到未正。", "两人另约黄昏去书铺。"];
  facts.forEach((fact, i) => { ctx.history_moments![i]!.records = [{ memories: [memory(fact)] }]; });
  ctx.history[0]!.text = "桥上风大。";
  const extract = (text: string) => compactMemory(ctx, none, async () => JSON.stringify({ shared: text }));
  const card = await extract("本段无新增共同见闻");
  expect(card?.episode_recap.shared).toBe(facts.join("\n"));
  const fallback = await compactMemory(ctx, none);
  expect((await extract(facts.slice(1).join("")))?.episode_recap).toEqual(fallback?.episode_recap);
  expect((await extract([...facts].reverse().join("")))?.episode_recap).toEqual(fallback?.episode_recap);
  expect((await extract(facts.join("").replace("她提议", "知宥答应")))?.episode_recap).toEqual(fallback?.episode_recap);
});

it("does not grant the extractor mixed or unconfirmed actions on the strength of a similar subject", async () => {
  const { ctx, question } = await exchangedPlan();
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({ shared }));
  for (const address of ["我对翩翩说：", "我轻声问她：", ""]) {
    ctx.history[0]!.text = address + "「" + question + "」";
    await compactMemory(ctx, none, extract);
    expect(extract.mock.calls.at(-1)![1]).toContain(question);
  }
  const variants: ((c: StoryContext) => void)[] = [
    c => { c.state.shared_knowledge = []; },
    c => { c.state.knowledge.pianpian = []; },
    c => { c.history_moments![0]!.visibility = "behind_wall"; },
    c => { c.history_moments![0]!.records = []; },
    c => { c.history_moments![0]!.records!.push({ memories: [{ npc: "guard", fact: "听见了", shared: true }] }); },
    c => { c.history[0]!.seq = 5; },
    c => { c.history[0]!.text = "我心想：" + c.history[0]!.text; },
    c => { c.history[0]!.text = "我对掌柜说：" + c.history[0]!.text; },
    c => { c.history[0]!.text += "我独自去试探守卫。"; },
    c => { c.history[1]!.speaker = { identity_confirmed: true, display_name: "过客" }; },
    c => { c.state.host!.notes.push("去北市看灯"); },
  ];
  for (const change of variants) {
    const clone = structuredClone(ctx);
    change(clone);
    extract.mockClear();
    await compactMemory(clone, none, extract);
    expect(extract.mock.calls[0]?.[1] ?? "").not.toContain(question);
  }
  for (const id of ["proposal", "turn_1"]) {
    extract.mockClear();
    await compactMemory(ctx, new Set([id]), extract);
    expect(extract.mock.calls[0]?.[1] ?? "").not.toContain(question);
  }
});

it("binds selected turn.seq references to full visible lines in model order, without persisting IDs", async () => {
  const ctx = await prefix();
  const first = ctx.history[0]!;
  first.seq = 11;
  first.text = "不，先别走。等船到了再说。";
  const second = "再过半刻便开船。";
  ctx.history[2] = { ...ctx.history[2]!, kind: "dialogue", speaker: first.speaker, seq: 11, text: second };
  const recap = "两人商量等船。";
  const result = await compactMemory(ctx, none, async (_, user) => {
    expect(user.length).toBeLessThanOrEqual(2600);
    const rows = JSON.parse(user);
    expect(rows[0].blocks[0].id).toBe("1.11");
    expect(rows[2].blocks[0].id).toBe("3.11");
    return JSON.stringify({ shared: recap, anchor_ids: ["3.11", "1.11"], pianpian_reflection: reflection });
  });
  expect(result?.episode_recap).toMatchObject({ shared: recap, anchors: [second, first.text] });
  expect(result?.episode_recap).not.toHaveProperty("anchor_ids");
  expect(result?.reflection_notes).toEqual([reflection]);
  const empty = await compactMemory(ctx, none, async () => JSON.stringify({ shared: recap, anchor_ids: [] }));
  expect(empty?.episode_recap).toMatchObject({ shared: recap, anchors: [] });
});

it("keeps long lines as context without advertising impossible anchor references", async () => {
  const ctx = await prefix();
  const first = ctx.history[0]!;
  first.text = "等".repeat(60);
  ctx.history[1] = { ...ctx.history[1]!, kind: "dialogue", speaker: first.speaker, text: "慢".repeat(61) };
  const result = await compactMemory(ctx, none, async (_, user) => {
    const rows = JSON.parse(user);
    expect(rows[0].blocks[0].id).toBe("1.0");
    expect(rows[1].blocks[0].text).toBe(ctx.history[1]!.text);
    expect(rows[1].blocks[0]).not.toHaveProperty("id");
    return JSON.stringify({ shared: "两人相约暂候。", anchor_ids: ["1.0"], pianpian_reflection: reflection });
  });
  expect(result?.episode_recap.anchors).toEqual([first.text]);
  expect(result?.reflection_notes).toEqual([reflection]);
});

it("fails closed for conflicting, repeated, unavailable, malformed and oversized dialogue references", async () => {
  const ctx = await prefix();
  const first = ctx.history[0]!;
  ctx.history[1] = { ...ctx.history[1]!, kind: "dialogue", speaker: first.speaker, text: "等".repeat(61) };
  ctx.history[2] = { ...ctx.history[2]!, kind: "dialogue", speaker: first.speaker, text: "不可转述。" };
  const excluded = new Set(["turn_3"]);
  const fallback = await compactMemory(ctx, excluded);
  for (const patch of [
    { anchors: [quote], anchor_ids: ["1.0"] },
    ...[["1.0", "1.0"], ["2.0"], ["3.0"], ["4.0"], ["9.0"], [1.0], ["01.0"], ["1"], ["1.0", "1.1", "1.2"]]
      .map(anchor_ids => ({ anchor_ids })),
    { anchor_ids: ["1.0"], pianpian_reflection: "【二月十四】她仍记得他说过的那句『我会再来』。" },
    { anchor_ids: ["1.0"], shared: solo },
  ]) {
    const rejected = await compactMemory(ctx, excluded, async () =>
      JSON.stringify({ shared: "两人相约暂候。", pianpian_reflection: reflection, ...patch }));
    expect(rejected).toEqual(fallback);
  }
  ctx.history.splice(1, 0, { ...first, block_id: "ambiguous", text: "临时改了主意。" });
  const ambiguous = await compactMemory(ctx, excluded, async () =>
    JSON.stringify({ shared: "两人相约暂候。", anchor_ids: ["1.0"], pianpian_reflection: reflection }));
  expect(ambiguous).toEqual(await compactMemory(ctx, excluded));
});

async function departure() {
  const ctx = await prefix();
  const [start, end] = ctx.history_moments!;
  start!.location_label = "庙门外";
  start!.records = [{ memories: [memory("两人在庙门外说话，约好二月十五在东街的茶馆听稿。")] }];
  ctx.history[0]!.text = "东街的茶馆，明儿巳初，不见不散。";
  ctx.history[1] = { ...ctx.history[1]!, kind: "dialogue", speaker: ctx.history[0]!.speaker, text: "明儿见。" };
  end!.earlier_visibility = ["face_to_face"];
  end!.location_label = "庙门近旁客店";
  end!.records = [{ memories: [memory("两人在庙门外道别。")] }];
  ctx.history_moments![2]!.location_label = "东街茶馆";
  return ctx;
}

it("distinguishes planning a visit from having been there, including modified place names", async () => {
  const ctx = await departure();
  const fallback = await compactMemory(ctx, none);
  for (const shared of [
    "两人在庙门近旁的客店道别。", "她在庙门近旁 的 客店等他。",
    "他们在东街茶馆喝了茶才分别。", "两人在东街的茶馆听完了故事。",
    "两人相约去东街茶馆，已在那里一同喝过茶。",
  ]) {
    expect(await compactMemory(ctx, none, async () => JSON.stringify({ shared })), shared).toEqual(fallback);
  }
  const plan = { shared: "二人在庙门外道别，约好二月十五在东街茶馆听稿。", anchors: [ctx.history[0]!.text],
    pianpian_reflection: "【二月十四】她仍惦念东街的茶馆之约，有心早些去等。" };
  const clean = await compactMemory(ctx, none, async () => JSON.stringify(plan));
  expect(clean?.episode_recap).toMatchObject({ shared: plan.shared, anchors: plan.anchors });
  expect(clean?.reflection_notes).toEqual([plan.pianpian_reflection]);
  const bad = { ...plan, pianpian_reflection: "【二月十四】她回想两人在东街的茶馆道别时的情景。" };
  expect((await compactMemory(ctx, none, async () => JSON.stringify(bad)))?.reflection_notes).toBeUndefined();
  // Later in the same batch they really meet at the previously solo destination.
  const meeting = ctx.history_moments![4]!;
  meeting.location_label = "东街的茶馆";
  meeting.visibility = "face_to_face";
  const actual = "两人在东街茶馆听完了故事。";
  meeting.records = [{ memories: [memory(actual)] }];
  expect((await compactMemory(ctx, none, async () => JSON.stringify({ shared: actual })))?.episode_recap.shared).toBe(actual);
});

it("keeps the shop in a comparison without turning it into the meeting place", async () => {
  const ctx = await prefix();
  const first = ctx.history_moments![0]!;
  first.location_label = "痘神庙前殿檐下";
  first.records = [{ memories: [memory("知宥说裁缝铺的剪子落在绸缎上像蚕吃叶子。")] }];
  const run = (shared: string) => compactMemory(ctx, none, async () => JSON.stringify({ shared }));
  const wrong = "知宥与林翩翩在雪夜裁缝铺旁相遇，谈起铺里剪子落绸缎的声响。";
  expect(await run(wrong)).toEqual(await compactMemory(ctx, none));
  const comparison = "两人在痘神庙前殿檐下说起裁缝铺的剪子。";
  expect((await run(comparison))?.episode_recap.shared).toBe(comparison);
  first.records[0]!.memories!.push(memory("约定次日在裁缝铺旁见面。"));
  const plan = "两人约好在裁缝铺旁见面。";
  expect((await run(plan))?.episode_recap.shared).toBe(plan);
  first.location_label = "裁缝铺旁";
  const visit = "两人在裁缝铺旁见面。";
  expect((await run(visit))?.episode_recap.shared).toBe(visit);
});

it("does not move the farewell back to the origin after a shared walk", async () => {
  const ctx = await departure();
  const fact = "两人从庙门外同行到柳桥，在柳桥桥头道别。";
  ctx.history_moments![1]!.records = [{ memories: [memory(fact)] }];
  ctx.history[1]!.text = "就走到这桥头，咱们在这儿道别吧。";
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({ shared: "知宥与翩翩在庙门外道别。" }));
  const pending = await compactMemory(ctx, none, extract);
  const row = JSON.parse(extract.mock.calls[0]![1])[1];
  expect(row).toMatchObject({ date: "二月十四", parted: true, shared: fact });
  expect(row).not.toHaveProperty("location");
  expect(pending).toEqual(await compactMemory(ctx, none));
  expect(pending?.episode_recap.shared).toContain(fact);
  const correct = "两人从庙门外走到柳桥，随后在桥头分别。";
  expect((await compactMemory(ctx, none, async () => JSON.stringify({ shared: correct })))?.episode_recap.shared).toBe(correct);
});

it("keeps a stationary farewell grounded despite farewell blessings, doorway steps, story retellings or later solo walks", async () => {
  for (const variant of [
    { dialogue: "外头路滑，你一路小心。明儿巳初，我先到檐下等你。", narration: "你出了痘神庙，一路走到近旁客店。", fact: "翩翩在庙门外嘱咐知宥一路小心。" },
    { dialogue: "那客商穿过暗渠来到城外，明儿给我接着讲。", narration: "前殿香客没人留意你们。她转身进了内殿。你出了痘神庙，一路走到近旁客店。", fact: "两人道别。" },
    { dialogue: "明儿巳初见。", narration: "她站起身送你到阶边，和你道了别。你转身离开庙门，一路走到前门大街茶铺。", fact: "两人在庙门外道别。" },
  ]) {
    const ctx = await departure();
    ctx.history[1]!.text = variant.dialogue;
    ctx.history.splice(2, 0, { candidate_id: "turn_2", block_id: "turn_2_nar", turn_id: "turn_2", seq: 1,
      kind: "narration", text: variant.narration });
    ctx.history_moments![1]!.records = [{ memories: [memory(variant.fact)] }];
    const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({
      shared: "两人在庙门外道别。",
      pianpian_reflection: "【二月十四】她记着约好的时辰，盼着听后文。",
    }));
    const pending = await compactMemory(ctx, none, extract);
    const row = JSON.parse(extract.mock.calls[0]![1])[1];
    expect(row, variant.dialogue).toMatchObject({ location: "庙门外", parted: true });
    expect(pending?.episode_recap.shared, variant.dialogue).toBe("两人在庙门外道别。");
    expect(pending?.reflection_notes, variant.dialogue).toHaveLength(1);
  }
});

it("attributes each place to its own clause, separating talk, plans and visits", async () => {
  const ctx = await departure();
  const [start, end] = ctx.history_moments!;
  start!.records = [{ memories: [memory("两人在庙门外谈到东街的茶馆。")] }];
  end!.records = [{ memories: [memory("两人约好明日一起去东街的茶馆听稿，在庙门外道别。")] }];
  const note = "【二月十四】她对约好的听稿仍有几分期待。";
  const run = (shared: string) => compactMemory(ctx, none, async () =>
    JSON.stringify({ shared, pianpian_reflection: note }));
  for (const line of ["两人在东街茶馆道别。", "两人在东街茶馆相见，约好次日听稿。", "次日两人在东街茶馆相见。",
    "两人在东街茶馆约好次日听稿。", "两人在东街茶馆约定次日听稿。", "两人在东街的茶馆谈起庙门口的事。"]) {
    expect(await run(line), line).toEqual(await compactMemory(ctx, none));
  }
  for (const line of ["二人约在东街茶馆听稿，随后在庙门外道别。", "两人在庙门外道别，约好下回在东街茶馆听稿。",
    "两人提到东街茶馆。", "她还记着东街茶馆之约。"]) {
    expect(await run(line), line).toMatchObject({ episode_recap: { shared: line }, reflection_notes: [note] });
  }
  end!.location_label = "东街茶馆";
  end!.records = [{ memories: [memory("知宥与翩翩在东街茶馆一同喝茶，翩翩先告辞。")] }];
  const shared = "两人同在东街茶馆喝茶，翩翩先告辞。";
  expect(await run(shared)).toMatchObject({ episode_recap: { shared }, reflection_notes: [note] });
});

it("does not borrow a place across a missing turn or date a brief encounter by the following morning", async () => {
  for (const gap of ["ordinal", "missing clock", "overnight"]) {
    const ctx = await departure();
    const [prior, end] = ctx.history_moments!;
    if (gap === "ordinal") ctx.history_moments!.forEach((m, i) => { m.turn_index = i ? i + 2 : 0; });
    if (gap === "missing clock") ctx.history.splice(1, 0, { candidate_id: "gap", turn_id: "gap", block_id: "gap",
      kind: "narration", seq: 0, text: "两人走到了桥头。" });
    if (gap === "overnight") {
      prior!.visibility = "offstage";
      prior!.clock = storyMoment(2, 13, 17);
      prior!.records = [];
      ctx.history[0] = { ...ctx.history[0]!, kind: "narration", speaker: undefined, text: "天快黑了。" };
    }
    end!.records = [{ memories: [memory("两人短暂照面，各自回去。")] }];
    const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({
      shared: "两人打过照面。", pianpian_reflection: "【二月十四】她匆匆问候，心里有些遗憾未能多说几句。" }));
    const card = await compactMemory(ctx, none, extract);
    const [system, user] = extract.mock.calls[0]!;
    const row = JSON.parse(user)[1];
    expect(row, gap).not.toHaveProperty("location");
    expect(row.date, gap).toBe(gap === "overnight" ? "二月十三至二月十四" : "二月十四");
    if (gap === "overnight") {
      expect(system).not.toContain("【二月十四】");
      expect(card?.reflection_notes).toBeUndefined();
    }
  }
});

it("keeps a valid recap and its verbatim anchor while dropping an ungrounded reflection", async () => {
  const ctx = await prefix();
  const card = { shared: "翩翩说明不会去桥头。", anchors: [quote] };
  for (const note of [
    "【二月十五】她对桥头的约定始终还有些拿不定主意。",
    "她仍惦记那天檐下的约定，想听一听接下去的故事。",
    "【二月十四】她心里仍惦念明日之约，有些不知如何是好。",
    "【二月十四】她盼着次月初八船开后能再见一面。",
    "【二月十四】她仍在意上个月没来得及说的话。",
    "【二月十四】她主动把约定的时辰和地方又复述了一遍。",
  ]) {
    const pending = await compactMemory(ctx, none, async () => JSON.stringify({ ...card, pianpian_reflection: note }));
    expect(pending?.episode_recap).toMatchObject(card);
    expect(pending?.reflection_notes, note).toBeUndefined();
  }
});

it("keeps only a confirmed spoken request to repeat, never a private thought or another listener's question", async () => {
  const ctx = await prefix();
  const reply = ctx.history[0]!;
  reply.text = "明儿巳初，老地方。我先到檐下等你。";
  reply.seq = 1;
  ctx.history_moments![0]!.records = [];
  const action = { ...reply, block_id: "request", kind: "player_action" as const, seq: 0, speaker: undefined,
    text: "我笑答翩翩：「是啊，先卖个关子。你再说一遍，明儿我几时到哪儿等？我怕记岔了。」" };
  ctx.history.unshift(action);
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify({ shared: "两人说定了听稿的时辰。",
    anchors: [reply.text], pianpian_reflection: "【二月十四】她主动把次日的约定又复述了一遍。" }));
  const pending = await compactMemory(ctx, none, extract);
  const wire = extract.mock.calls[0]![1];
  expect(wire).toContain("知宥请翩翩复述");
  expect(wire).not.toMatch(/卖个关子|记岔|哪儿等/u);
  expect(pending?.episode_recap.shared).toContain("知宥请翩翩复述");
  expect(pending?.episode_recap.anchors).toEqual([reply.text]);
  expect(pending?.reflection_notes).toBeUndefined();
  for (const reverse of ["翩翩请知宥复述约定，知宥依言重复了一遍。", "应翩翩的请求，知宥又复述了一遍约定。"]) {
    const wrong = await compactMemory(ctx, none, async () => JSON.stringify({ shared: reverse }));
    expect(wrong, reverse).toEqual(await compactMemory(ctx, none));
  }
  const note = "【二月十四】她仍担心知宥忘了约好的时辰。";
  for (const line of ["知宥主动请翩翩再说一遍，她便重复了前面的约定。", "应知宥之请，翩翩又复述了一遍约定。"]) {
    const valid = await compactMemory(ctx, none, async () => JSON.stringify({ shared: line, pianpian_reflection: note }));
    expect(valid?.episode_recap.shared, line).toBe(line);
    expect(valid?.reflection_notes).toEqual([note]);
  }
  for (const text of [
    "我心想：「你再说一遍。」", "我问掌柜：「你再说一遍。」", "我问翩翩：「你不必再说一遍。」",
    "假如我问翩翩：「你再说一遍。」", "我问翩翩和掌柜：「你再说一遍。」", "我问翩翩：「你再说一遍这件事就糟了。」",
  ]) {
    action.text = text;
    await compactMemory(ctx, none, extract);
    expect(extract.mock.calls.at(-1)![1], text).not.toContain("知宥请翩翩复述");
  }
  action.text = "我问翩翩：「你再说一遍。」";
  await compactMemory(ctx, new Set(["request"]), extract);
  expect(extract.mock.calls.at(-1)![1]).not.toContain("知宥请翩翩复述");
});

it("does not label a witnessed interaction as a solo outing when records use other wording", async () => {
  const ctx = await prefix();
  const interaction = ctx.history_moments![0]!.records![0]!;
  interaction.facts = ["翩翩告诉知宥她明日不会赴约。", "知宥独自藏好旧纸条。"];
  interaction.items_received = ["绢帕一角"];
  const extract = vi.fn(async (_system: string, _user: string) => JSON.stringify(answer));
  const result = await compactMemory(ctx, none, extract);
  expect(result?.episode_recap.zhiyou_only).toBe("收下茶青布；" + solo);
  expect(extract.mock.calls[0]![1]).not.toMatch(/纸条|绢帕|茶青/u);
  expect(result?.episode_recap.shared).toBe(shared);
  // An unattributed fact remains protected even if omitted from both halves.
  const invented = { ...answer, shared: "知宥独自藏好旧纸条。" };
  expect((await compactMemory(ctx, none, async () => JSON.stringify(invented)))?.reflection_notes).toBeUndefined();
});

it("normalizes zero-based legacy ordinals without reusing the first turn or closing a gap", async () => {
  const ctx = await prefix();
  ctx.history_moments!.forEach((m, i) => { m.turn_index = i < 6 ? i : i + 3; });
  const card = await compactMemory(ctx, none);
  expect(card?.episode_recap).toMatchObject({ from_turn: 1, to_turn: 10, anchors: [quote] });
  ctx.state = recordHostChange(ctx.state, card!);
  expect(await compactMemory(ctx, none)).toBeUndefined();
});

it("limits crowded transcripts including the per-block envelopes and retains complete speech", async () => {
  const ctx = await prefix();
  const first = ctx.history[0]!;
  first.text = "她在灯下坐了一会儿。".repeat(80) + quote;
  for (let i = 1; i < 8; i++) {
    const base = ctx.history[i]!;
    for (let j = 1; j < 96; j++) ctx.history.push({ ...first, candidate_id: base.candidate_id,
      turn_id: base.turn_id, seq: j, block_id: i + "_more_" + j, text: "嗯。" });
  }
  let wire = "";
  const result = await compactMemory(ctx, none, async (_, user) => {
    wire = user;
    return JSON.stringify(answer);
  });
  expect(wire.length).toBeLessThanOrEqual(2600);
  expect(wire).toContain(quote);
  expect(result?.reflection_notes).toEqual([reflection]);
});

it("uses the last completed date boundary only after four old turns, otherwise waits for eight", async () => {
  for (const [count, split, end] of [[19, 3, 0], [20, 0, 0], [20, 4, 4], [23, 3, 7], [23, 0, 0], [24, 0, 8]] as const) {
    const ctx = await prefix(count, split);
    const result = await compactMemory(ctx, none);
    expect(result?.episode_recap.to_turn ?? 0).toBe(end);
    if (end === 7) expect(result?.episode_recap.lunar_date).toBe("二月十三至二月十四");
  }
  const ctx = await prefix(32);
  ctx.state = recordHostChange(ctx.state, (await compactMemory(ctx, none))!);
  ctx.command = { ...ctx.command, command_type: "continue_narration", payload: {} };
  expect((await compactMemory(ctx, none))?.episode_recap).toMatchObject({ from_turn: 9, to_turn: 16 });
});

it("does not extrapolate a joint memory from a private action or send solo facts to the extractor", async () => {
  const ctx = await prefix();
  ctx.history[0] = { ...ctx.history[0]!, kind: "player_action", speaker: undefined, text: "我想约她明日午正来。" };
  ctx.history_moments![0]!.records = [];
  const extract = vi.fn(async () => JSON.stringify(answer));
  const card = await compactMemory(ctx, none, extract);
  expect(card?.episode_recap.shared).toBe("本段无新增共同见闻");
  expect(card?.episode_recap.zhiyou_only).toContain(solo);
  expect(JSON.stringify(card)).not.toContain("午正");
  expect(extract).not.toHaveBeenCalled();
  const ooc: StoryContext["command"] = { ...ctx.command, command_type: "ooc_question", payload: { text: "问一件事。" } };
  const wait: StoryContext["command"] = { ...ctx.command, command_type: "fast_forward", payload: { minutes: 5 } };
  for (const command of [ooc, wait]) expect(await compactMemory({ ...ctx, command }, none, extract)).toBeUndefined();
  ctx.fact_edit = { candidate_id: "turn_1", block_id: "turn_1", kind: "narration", original: "旧文", replacement: "改文" };
  expect(await compactMemory(ctx, none, extract)).toBeUndefined();
});

it("rejects invented, negation-stripped and private claims without losing the deterministic card", async () => {
  const ctx = await prefix();
  const fallback = await compactMemory(ctx, none);
  expect(fallback?.episode_recap.shared).toBe(shared);
  expect(fallback?.reflection_notes).toBeUndefined();
  for (const patch of [
    { anchors: ["会去桥头。"] }, { anchors: ["去"] }, { anchors: ["从未有这句。"] },
    { shared: solo }, { shared: "绝不能带出分日情节纪要。" }, { shared: "dispatches" },
    { pianpian_reflection: "我喜欢你" }, { pianpian_reflection: "她想起了那句「明日不去桥头」。" },
    ...hidden.map(value => ({ shared: value })),
  ]) {
    expect(await compactMemory(ctx, none, async () => JSON.stringify({ ...answer, ...patch }))).toEqual(fallback);
  }
  expect(await compactMemory(ctx, none, async () => { throw new Error("offline"); })).toEqual(fallback);
});

it("keeps private notes and undelivered messages out of extraction and fallback across punctuation changes", async () => {
  const ctx = await prefix();
  ctx.state.host!.notes.push("纸鸢放在画铺后院的暗格里。", "桥头？");
  ctx.state.host!.dispatches![0]!.summary = "天一亮，便去东街米铺等她！";
  ctx.state.mansion = { messages: [{ report_index: 0, at: storyMoment(2, 11, 12),
    outcome: "entrusted", word: "她已经把那封信，留给了班主。" }] };
  const secrets = ["纸鸢放在画铺后院的暗格里", "天一亮便去 东街米铺等她。", "她已经把那封信留给了班主！", "她昨日已经见过那名守卫。"];
  const publicFact = "桥头有两盏灯。";
  ctx.history_moments![0]!.records = [{ notes: ["【待办·旧事】她昨日　已经见过那名守卫！"],
    memories: [...secrets, publicFact].map(memory) }];
  ctx.history[1] = { ...ctx.history[1]!, kind: "dialogue", speaker: ctx.history[0]!.speaker, text: secrets[1]! };
  const fallback = await compactMemory(ctx, none);
  expect(fallback?.episode_recap.shared).toBe(publicFact);
  expect(fallback?.episode_recap.anchors).toEqual([quote]);
  let prompt = "";
  const result = await compactMemory(ctx, none, async (_, user) => {
    prompt = user;
    return JSON.stringify(answer);
  });
  expect(prompt).toContain(publicFact);
  expect(result?.reflection_notes).toEqual([reflection]);
  for (const secret of secrets) {
    expect(prompt).not.toContain(secret);
    expect(JSON.stringify(fallback)).not.toContain(secret);
    expect(await compactMemory(ctx, none, async () => JSON.stringify({ ...answer, shared: secret }))).toEqual(fallback);
  }
  expect(await compactMemory(ctx, none, async () => JSON.stringify({ ...answer, pianpian_reflection: secrets[2] }))).toEqual(fallback);
});

it("drops a reflection copied from public evidence without losing a valid card or blocking later dialogue", async () => {
  const ctx = await prefix();
  const card = "她已当面说定，明日不去桥头。";
  const narration = "她明天要去石桥东头等人。";
  const speech = "她昨夜早已把那盏灯收回去了。";
  const witness = "她在戏台前听见了换场的锣声。";
  const fact = "她留下的旧伞已经还给了主人。";
  const joint = "她托人送来的布料是茶青色的。";
  const disclosed = "她早就答应过要教小丫头弹琴。";
  const anchor = "她从没说过要知宥留在这里。";
  ctx.history[0]!.text = anchor;
  ctx.history[18]!.text = "据老人说，" + narration + "日落就走。";
  ctx.history[20] = { ...ctx.history[20]!, kind: "dialogue", text: speech,
    speaker: { identity_confirmed: true, speaker_id: "guard", display_name: "守卫" } };
  ctx.history_moments![0]!.records = [{ memories: [memory(witness)] }];
  ctx.state.facts.push(fact);
  ctx.state.shared_knowledge = [joint];
  ctx.previously_disclosed = [disclosed];
  const dated = "【二月十四】";
  for (const line of [narration, speech, witness, fact, joint, disclosed, anchor, card, "她明天，要去 石桥东头等人！",
    dated + witness, dated + fact, dated + anchor, dated + "她在戏台前，听见了 换场的锣声！"]) {
    let prompt = "";
    const pending = await compactMemory(ctx, none, async (_, user) => {
      prompt = user;
      return JSON.stringify({ shared: card, anchors: [anchor], pianpian_reflection: line });
    });
    expect(prompt).not.toContain(narration);
    expect(prompt).not.toContain(fact);
    expect(pending?.episode_recap).toMatchObject({ shared: card, anchors: [anchor] });
    expect(pending?.reflection_notes, line).toBeUndefined();
    const raw: NarrativeProposal = { events: [], response_point: { type: "free_action" }, sources: [],
      blocks: [{ kind: "narration", text: line }] };
    expect(() => approveNarrative(ctx, withCompaction(raw, pending))).not.toThrow();
  }
  const copied = { shared: card, pianpian_reflection: anchor + "她心中对此仍有疑虑。" };
  expect(await compactMemory(ctx, none, async () => JSON.stringify(copied))).toEqual(await compactMemory(ctx, none));
});

it("checks earlier cards locally while ignoring future narration and OOC text", async () => {
  const ctx = await prefix(33);
  const older = "她昨夜答应过来戏台看灯。";
  const earlierQuote = "她今日唱的是新排的曲子。";
  ctx.state = recordHostChange(ctx.state, { episode_recap: {
    from_turn: 1, to_turn: 8, lunar_date: "二月十四", shared: older, anchors: [earlierQuote],
  } });
  ctx.history_moments![8]!.records = [{ memories: [memory(shared)] }];
  ctx.history_moments![29]!.clock = storyMoment(2, 27, 8);
  ctx.history[29]!.text = reflection;
  ctx.history.push({ candidate_id: "ooc", block_id: "ooc", turn_id: "ooc", kind: "ooc_answer", text: reflection, seq: 0 });
  const card = "翩翩说明了没有赴约的打算。";
  for (const note of [older, earlierQuote, reflection]) {
    let prompt = "";
    const result = await compactMemory(ctx, none, async (_, user) => {
      prompt = user;
      return JSON.stringify({ shared: card, pianpian_reflection: note });
    });
    expect(prompt).not.toContain(note);
    expect(result?.episode_recap).toMatchObject({ from_turn: 9, to_turn: 16, shared: card });
    expect(result?.reflection_notes).toEqual(note === reflection ? [reflection] : undefined);
  }
});

it("cancels the optional extractor after 12 s even when transport ignores abort", async () => {
  const ctx = await prefix();
  vi.useFakeTimers();
  try {
    let signal: AbortSignal | undefined;
    const pending = compactMemory(ctx, none, async (_, _user, abort) => {
      signal = abort;
      return new Promise<string>(() => {});
    });
    await vi.advanceTimersByTimeAsync(11999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual(await compactMemory(ctx, none));
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("never reaches across an oversized correction to reinstate an earlier commitment", async () => {
  const ctx = await prefix();
  ctx.history_moments![4]!.records = [{ facts: ["已经收下银子。"] }];
  ctx.history_moments![6]!.records = [{ facts: ["银子已退还，另附" + "一封信".repeat(53)] }];
  ctx.history_moments![7]!.records = [{ facts: ["手中只有印记。"] }];
  expect((await compactMemory(ctx, none))?.episode_recap.zhiyou_only).toBe("手中只有印记。");
});

it("can append to a validated legacy result without letting a model mix rulings and events", async () => {
  const ctx = await prefix();
  const events: NarrativeProposal["events"] = [{ type: "player_observed", fact: "树上有一只鸟。" }];
  const raw: NarrativeProposal = { events, response_point: { type: "free_action" }, sources: [],
    blocks: [{ kind: "narration", text: "树上有一只鸟。" }] };
  const pending = await compactMemory(ctx, none, async () => JSON.stringify(answer));
  const merged = withCompaction(validateProposal(raw, ctx), pending);
  expect(() => validateProposal(merged, ctx)).toThrow(ProposalRejection);
  expect(() => approveNarrative(ctx, structuredClone(merged))).toThrow(/Only the engine/u);
  expect(() => approveNarrative(ctx, { ...raw, events: [], ruling: pending })).toThrow(/Only the engine/u);
  expect(() => approveNarrative(ctx, { ...merged, ruling: { ...merged.ruling, minutes: 1 } })).toThrow(/Conflicting/u);
  expect(approveNarrative(ctx, merged).events[0]).toMatchObject({ type: "host_recorded", change: { ...pending, facts: ["树上有一只鸟。"] } });
});

it("bounds the visible recap field and never duplicates private cards in the host journal", async () => {
  const ctx = await prefix();
  for (let i = 1; i <= 36; i++) ctx.state = recordHostChange(ctx.state, {
    episode_recap: { from_turn: i, to_turn: i, lunar_date: "二月十四", shared: "琴".repeat(260),
      zhiyou_only: "灯".repeat(160), anchors: ["问".repeat(60), "答".repeat(60)] },
  });
  const { user, segments } = buildWriterPrompt(ctx, { history: [], excerpts: [], supplement: { label: "补充", text: "雨停了。" } });
  const data = JSON.parse(user);
  const records = data.分日情节纪要.记录;
  expect(records.slice(0, 2).map((r: { 回合: number[] }) => r.回合[0])).toEqual([1, 2]);
  expect(records.at(-1).回合).toEqual([36, 36]);
  expect(segments.find(s => s.id === "recaps")!.characters).toBeLessThanOrEqual(3600);
  expect(data.主持记录.episode_recaps).toBeUndefined();
  const keys = Object.keys(data);
  expect(keys[keys.indexOf("近期经过") - 1]).toBe("分日情节纪要");
  expect(keys.slice(-2)).toEqual(["编剧补充规则", "本轮输入"]);
});

it("binds the shared timeline to actual versions, preserving an unrelated line and rejecting a stale time", async () => {
  const { ctx, fact } = await exchangedPlan();
  const plan = { id: "internal-only", stage: "proposed", place: "街口", note: "看灯", proposer: "pianpian" } as const;
  const line = "这柄扇子先放在你那里吧。";
  ctx.history[1]!.text = line;
  const secret = "她曾私下去过别处";
  ctx.history_moments![0]!.records = [{ appointments: [plan, { ...plan, id: "solo", note: secret }],
    memories: [memory(fact), { ...memory(secret), shared: false }] }];
  const second = ctx.history_moments![1]!;
  second.visibility = "face_to_face";
  second.records = [{ appointments: [{ ...plan, proposer: "zhiyou", place: "南桥" },
    { ...plan, proposer: "zhiyou", place: "南桥", stage: "agreed" }], memories: [memory("她已答应。")] }];
  const extra = "她将扇子暂放在知宥那里。";
  const extract = vi.fn(async (_s: string, _u: string) => JSON.stringify({ shared: extra, anchor_ids: ["1.2"],
    pianpian_reflection: "【二月十四】她盼着酉正的相见，心里暗喜。" }));
  const card = await compactMemory(ctx, none, extract);
  const wire = extract.mock.calls[0]![1];
  expect(wire).not.toContain(plan.id);
  expect(wire).not.toContain(secret);
  expect(card?.episode_recap.shared).not.toContain(secret);
  expect(wire).not.toContain(fact);
  expect(JSON.parse(wire)[0].blocks).toContainEqual(expect.objectContaining({ id: "1.2", text: line }));
  expect(card?.episode_recap.anchors).toEqual([line]);
  expect(card?.episode_recap.shared.split("\n")).toEqual([extra,
    "第1轮翩翩提议（未定） 街口 看灯", "第2轮知宥提议（未定） 南桥 看灯",
    "第2轮现有约定（知宥提议） 看灯"]);
  expect(card?.reflection_notes).toBeUndefined();
  expect((await compactMemory(ctx, none))?.episode_recap.shared).not.toContain(fact);
  const hiddenPlan = await compactMemory(ctx, new Set(["proposal"]));
  expect(hiddenPlan?.episode_recap.shared).not.toContain("街口");
});

// Minimal adopted B23 prefix. The fifth exchange pre-dates the typed
// schedule. Its counterproposal must survive the sixth exchange's decision.
async function mixedDay() {
  const ctx = await prefix(23, 7);
  ctx.history[0]!.kind = "narration";
  ctx.history[0]!.speaker = undefined;
  const sharedLines = [
    [], ["知宥把裁缝铺里剪子落绸缎的声音比作蚕吃叶子，还问她这比方好不好。"],
    ["她听见知宥说「灯火小，也照得见归路」，并自己说了一句「我借你的光」。"],
    [], ["知宥说他在写《狮驼国》，两页墨未干，想明日把布头还给她并念这两页给她听。",
      "她以府中清早不便出门为由，提议改到明日午后，在同一处檐下相会，等对方答。"],
    ["知宥提议改到巳初，并说自己到时不必再往辰初那趟；翩翩应下明日巳初，仍在这檐下相见。"],
  ];
  sharedLines.forEach((facts, i) => {
    const moment = ctx.history_moments![i]!;
    moment.records = [{ memories: facts.map(memory) }];
    moment.visibility = "face_to_face";
    moment.location_label = "痘神庙前殿檐下";
    if (i === 2 || i === 5) Object.assign(ctx.history[i]!, { kind: "dialogue", seq: i === 2 ? 5 : 2,
      speaker: { identity_confirmed: true, speaker_id: "pianpian", display_name: "林翩翩" },
      text: i === 2 ? "那我便说一句老实的。你可别嫌俗——我借你的光。" : "巳初比辰初强些。" });
  });
  ctx.history_moments![5]!.records![0]!.appointments = [{ id: "internal", stage: "agreed", at: storyMoment(2, 14, 9),
    note: "知宥与翩翩约定二月十四巳初在痘神庙前殿檐下相见，知宥还布头并念《狮驼国》两页；辰初之约改此。" }];
  return ctx;
}

it("B23 keeps the legacy proposal and earlier experiences in fallback and after a faithful recap", async () => {
  const ctx = await mixedDay();
  const feeling = "【二月十三】她答应赴约，既盼着相见，又怕辜负约定。";
  const recap = {
    shared: "知宥用蚕吃叶子比剪子响，二人各吟一句，她说我借你的光。她给知宥一块干净的布头。她以府中不便为由改提午后，知宥又改提巳初。",
    anchor_ids: ["3.5", "6.2"], pianpian_reflection: feeling,
  };
  const result = await compactMemory(ctx, none, async () => JSON.stringify(recap));
  for (const card of [await compactMemory(ctx, none), result]) {
    const text = card!.episode_recap.shared;
    expect(text).toMatch(/蚕吃叶子.*我借你的光.*午后.*巳初/su);
    expect(text).not.toContain("internal");
    expect(text.length).toBeLessThanOrEqual(260);
  }
  expect(result?.episode_recap.shared).toContain("她给知宥一块干净的布头");
  expect(result?.reflection_notes).toEqual([feeling]);
  expect(result?.episode_recap.anchors).toHaveLength(2);
  const falseTime = await compactMemory(ctx, none, async () => JSON.stringify({ ...recap,
    shared: "二人各吟一句。她已答应改到亥初。", pianpian_reflection: "【二月十三】她盼着亥初的相见。" }));
  expect(falseTime?.episode_recap.shared).not.toContain("亥初");
  expect(falseTime?.episode_recap.shared).toContain("午后");
  expect(falseTime?.reflection_notes).toBeUndefined();
});

it("keeps revisions compact, without losing different places, speakers or earlier shared details", async () => {
  const ctx = await mixedDay();
  const old = ctx.history_moments![5]!.records![0]!;
  const place = "东街拐角那家挂旧灯笼的茶铺";
  old.appointments = [7, 8, 9, 10].map((hour, i) => ({ id: "private", stage: i === 3 ? "agreed" : "proposed",
    at: storyMoment(2, 14, hour), place: i === 0 ? "西街" : place, proposer: i === 1 ? "pianpian" : "zhiyou", note: "看画" }));
  const card = (await compactMemory(ctx, none))!.episode_recap.shared;
  expect(card.length).toBeLessThanOrEqual(260);
  expect(card.split(place)).toHaveLength(2);
  expect(card).toMatch(/蚕吃叶子.*午后.*知宥.*辰初.*西街.*翩翩.*辰正.*巳初.*巳正/su);
  expect(card).not.toContain("private");
});

it("links a silent proposal only to a witnessed reply on the same appointment", async () => {
  const ctx = await prefix();
  const [, offer, reply] = ctx.history_moments!;
  const action = ctx.history[1]!;
  action.kind = "player_action";
  action.text = "我问：「后天酉初在东门一起放风筝，可好？」";
  const plan = { id: "kite", stage: "proposed", proposer: "zhiyou", note: "知宥提议酉初放风筝。" } as const;
  const counter = { ...plan, id: "kite", proposer: "pianpian", note: "她提议改到申正。" };
  offer!.visibility = reply!.visibility = "face_to_face";
  offer!.records = [{ appointments: [plan], facts: ["知宥自己藏好了风筝线。"] }];
  reply!.records = [{ appointments: [counter] }];
  Object.assign(ctx.history[2]!, { kind: "dialogue", text: "早一点，申正吧。", speaker: ctx.history[0]!.speaker });
  const recap = async (excluded = none) => (await compactMemory(ctx, excluded))!.episode_recap.shared;
  const card = await recap();
  expect(card).toMatch(/知宥提议.*酉初.*翩翩提议.*申正/su);
  expect(card).not.toContain("风筝线");
  for (const id of ["turn_2", "turn_3"]) expect(await recap(new Set([id]))).not.toContain("酉初");
  counter.id = "other";
  expect(await recap()).not.toContain("酉初");
  counter.id = plan.id;
  offer!.visibility = "offstage";
  expect(await recap()).not.toContain("酉初");
  offer!.visibility = "face_to_face";
  action.text = "我心想：「后天酉初在东门一起放风筝，可好？」";
  expect(await recap()).not.toContain("酉初");
});

it("keeps suggestions about a shared activity separate from scheduling and rejects a spurious reschedule", async () => {
  const ctx = await mixedDay();
  const line = "她提议两人各折一只纸船，知宥折好后递给她。";
  ctx.history_moments![1]!.records = [{ memories: [memory("知宥依她的话折了纸船。")] }];
  const card = await compactMemory(ctx, none, async () => JSON.stringify({
    shared: "两人谈起了折纸。" + line + "她又把见面改到亥初。", anchor_ids: ["3.5"],
  }));
  expect(card?.episode_recap.shared).toContain(line);
  expect(card?.episode_recap.shared).not.toContain("亥初");
  expect(card?.episode_recap.shared).toMatch(/午后.*巳初/su);
});
