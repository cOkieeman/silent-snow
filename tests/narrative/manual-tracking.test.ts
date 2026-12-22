import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext, StoryMoment } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { approveNarrative } from "../../packages/engine/src/domain/narrative.js";
import { archivedMatters, checkEventAdvance, trackEvents } from "../../packages/engine/src/narrative/event-tracking.js";
import { charactersPath, manualPath } from "../../packages/engine/src/retrieval/index.js";
import { legacyStorySource as storySource } from "../support/game.js";

const manual = await storySource.readText(manualPath);
const characters = await storySource.readText(charactersPath);
const feb = (day: number, hour = 0) => storyMoment(2, day, hour);

function context(day = 16, hour = 10): StoryContext {
  const { commands, initial_state } = internalFixtures.S01;
  return {
    story_version: STORY_VERSION, campaign_id: "trial", branch_id: "main", turn_id: "now", generation_attempt_id: "a",
    state_version: 0, session_revision: 0, history: [], history_moments: [],
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我下楼喝茶。" } },
    state: { ...initial_state, location: "city_street", intro_pending: false, gate_queue: false,
      response_point: { type: "free_action" }, host: { notes: [], maps: [] },
      calendar: { ...calendarFor(initial_state), clock: feb(day, hour) } },
  };
}

function act(ctx: StoryContext, text: string) {
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
}
function wait(ctx: StoryContext, minutes: number) {
  ctx.command = { ...ctx.command, command_type: "fast_forward", payload: { minutes } };
}
function adopt(ctx: StoryContext, clock: StoryMoment, ...notes: string[]) {
  const candidate_id = "c" + ctx.history.length;
  ctx.history.push({ candidate_id, block_id: candidate_id, turn_id: candidate_id, seq: ctx.history.length,
    kind: "narration", text: "窗外起了风。" });
  ctx.history_moments!.push({ candidate_id, clock, visibility: "offstage", records: [{ notes }] });
  ctx.state.host!.notes.push(...notes);
}
async function inspect(ctx: StoryContext) {
  const before = structuredClone(ctx);
  const result = await trackEvents(ctx, manual, characters);
  expect(ctx).toEqual(before);
  if (!result.manual.verified) throw new Error("Source not verified");
  return { ...result, book: result.manual, omitted: result.manual.omittedPacks };
}

it.each([
  [10, 18, ["T1", "T1b"]], [11, 11, ["T1", "T1b", "T2"]], [11, 12, ["T1", "T1b", "T2", "T3"]],
  [12, 23, ["T1", "T1b", "T2", "T3"]], [13, 0, ["T2", "T3"]], [14, 17, ["T2", "T3"]],
  [14, 18, ["T2", "T3", "T4"]], [15, 0, ["T3", "T4"]], [16, 0, ["T3", "T4", "T5"]],
  [17, 23, ["T3", "T5"]], [18, 0, ["T5"]],
] as const)("mounts the actual time window on day %i at %i without scene-completion tags", async (day, hour, expected) => {
  const ctx = context(day, hour);
  if (day >= 13) ctx.state.host!.story_flags = ["first_dream_done"];
  const { book } = await inspect(ctx);
  expect(book.activePacks).toEqual(expected);
  expect(book.recalledPacks).toEqual([]);
  expect(book.kept.length + book.removed).toBe(manual.length);
  expect(book.kept).not.toContain("#### 只在 HE 后日谈结束之后");
});

it("keeps the ending scripts exclusively for confirmed ending, departure or outside Beijing", async () => {
  const ctx = context(26);
  act(ctx, "我想听夜宴的事，再问问桂林和结局。");
  expect((await inspect(ctx)).omitted).toContain("T6");
  ctx.state.ending = { ...endingFor(ctx.state), outcome: "HE", phase: "afterword" };
  expect((await inspect(ctx)).book.activePacks).toContain("T6");
  ctx.state.ending = { ...endingFor(ctx.state), outcome: null, phase: "playing", left_estate: true };
  expect((await inspect(ctx)).book.activePacks).toContain("T6");
  ctx.state.ending.left_estate = false;
  ctx.state.location = "outside_beijing";
  expect((await inspect(ctx)).book.activePacks).toContain("T6");
});

it("does not preload later scripts from guesses, and intersects the authorized wait with every traversed act", async () => {
  const ctx = context(10, 19);
  act(ctx, "问起鸣玉园、主府、十五夜宴、献舞、偏院和提讯。");
  const opening = (await inspect(ctx)).book;
  expect(opening.activePacks).toEqual(["T1", "T1b"]);
  expect(opening.recalledPacks).toEqual([]);
  ctx.state.calendar!.clock = feb(13, 10);
  ctx.state.host!.story_flags = ["first_dream_done"];
  ctx.state.host!.appointments = [
    { id: "约一", stage: "agreed", note: "十四日午正在客店碰面", at: feb(14, 12), updated_clock: feb(13, 8) },
  ];
  wait(ctx, 48 * 60);
  const crossing = await inspect(ctx);
  expect(crossing.book.activePacks).toEqual(["T2", "T3", "T4"]);
  expect(crossing.checks.some(c => c.kind === "appointment")).toBe(true);
  expect(checkEventAdvance(ctx, 48 * 60)).toContain("约一");
});

it("keeps the actual gate, illness, observation or transfer open across the thirteenth", async () => {
  const ctx = context(13, 9);
  ctx.state.host!.story_flags = ["gate_settled", "first_dream_done"];
  for (const location of ["road", "yongding_gate", "lumberyard", "pox_temple", "pox_temple_laundry",
    "reception_shelter", "observation_ward"] as const) {
    ctx.state.location = location;
    expect((await inspect(ctx)).book.activePacks).toContain("T1");
  }
  wait(ctx, 24 * 60);
  expect((await inspect(ctx)).checks.some(c => c.kind === "ward")).toBe(true);
  ctx.state.location = "city_street";
  ctx.state.scene = { ...ctx.state.scene, location_label: "槐树胡同的木料行" };
  expect((await inspect(ctx)).book.activePacks).toContain("T1");
  ctx.state.scene.location_label = "街口";
  ctx.state.calendar!.inspection_result = "fever_only";
  expect((await inspect(ctx)).book.activePacks).toContain("T1");
  ctx.state.calendar!.inspection_result = null;
  expect((await inspect(ctx)).omitted).toContain("T1");
  ctx.state.gate_queue = true;
  expect((await inspect(ctx)).book.activePacks).toContain("T1");
});

it("permits early entry, retains unfinished danger and keeps the courtyard conditional on the actual route", async () => {
  const ctx = context(18);
  ctx.state.host!.story_flags = ["first_dream_done", "joint_deaths"];
  expect((await inspect(ctx)).book.activePacks).toEqual([]);
  for (const place of ["courtyard", "courtyard_outer_wall"] as const) {
    ctx.state.location = place;
    expect((await inspect(ctx)).book.activePacks).toEqual(["T5"]);
  }
  ctx.state.host!.story_flags = ["first_dream_done"];
  ctx.state.banquet_wine = { joint_deaths: true };
  ctx.state.location = "prince_residence_doorway";
  expect((await inspect(ctx)).book.activePacks).toEqual(["T3"]);
  ctx.state.location = "city_street";
  ctx.state.mansion = { chase: { kind: "private_meeting", rounds: 2, status: "active" } };
  expect((await inspect(ctx)).book.activePacks).toEqual(["T3"]);
  ctx.state.mansion.chase!.status = "caught";
  expect((await inspect(ctx)).book.activePacks).toEqual(["T3"]);
  ctx.state.mansion.chase!.status = "escaped";
  adopt(ctx, feb(18, 9), "【待办·危局】两人尚未脱身。", "【待办·双人过湖】两人还在冰上。");
  expect((await inspect(ctx)).book.activePacks).toEqual(["T3", "T4"]);
  adopt(ctx, feb(18, 10), "【已结·危局】已脱身。", "【已结·双人过湖】已上岸。");
  expect((await inspect(ctx)).book.activePacks).toEqual([]);
  ctx.state.calendar!.clock = feb(13);
  ctx.state.location = "courtyard_outer_wall";
  expect((await inspect(ctx)).book.activePacks).toContain("T5");
  ctx.state.calendar!.clock = feb(16);
  ctx.state.location = "clothing_shop";
  expect((await inspect(ctx)).book.activePacks).toContain("T2");
});

it("requires actual sleep for the legacy dream signal and keeps a question inside the dream", async () => {
  const ctx = context(13, 10);
  act(ctx, "我想睡到天亮。");
  const first = await inspect(ctx);
  expect(first.checks.some(c => c.kind === "dream")).toBe(true);
  expect(first.book.activePacks).toContain("T1b");
  ctx.state.calendar!.milestones.player_first_sleep = feb(13, 9.75);
  expect((await inspect(ctx)).book.activePacks).toContain("T1b");
  ctx.state.calendar!.clock = feb(13, 10.25);
  expect((await inspect(ctx)).omitted).toContain("T1b");
  ctx.state.response_point = { type: "npc_question_pending", question: "梦中打翻的粥碗，你要去捡么？" };
  expect((await inspect(ctx)).book.activePacks).toContain("T1b");
  adopt(ctx, feb(13, 10), "【已结·扬州首梦】梦醒｜记起旧事。");
  expect((await inspect(ctx)).omitted).toContain("T1b");
  delete ctx.state.calendar!.milestones.player_first_sleep;
  expect((await inspect(ctx)).book.activePacks).toContain("T1b");
  ctx.state.host!.story_flags = ["first_dream_done"];
  expect((await inspect(ctx)).omitted).toContain("T1b");
});

it("recalls a past early courtyard visit while a hypothetical or excluded route stays closed", async () => {
  const ctx = context(14, 11);
  act(ctx, "我问她那回在偏院隔着墙缝说了什么。");
  expect((await inspect(ctx)).omitted).toContain("T5");
  adopt(ctx, feb(13, 16));
  ctx.history[0]!.scene_meta = { ...ctx.state.scene, location_label: "偏院外墙" };
  expect((await inspect(ctx)).book.recalledPacks).toEqual(["T5"]);
  ctx.state.host!.story_flags = ["joint_deaths"];
  expect((await inspect(ctx)).omitted).toContain("T5");
  ctx.state.location = "courtyard";
  expect((await inspect(ctx)).book.activePacks).toContain("T5");
});

it("ignores OOC, future and proposed turns and keeps event checks through manuscript edits", async () => {
  const ctx = context(14, 10);
  for (const time of [feb(13), feb(18), feb(14)]) {
    adopt(ctx, time);
    ctx.history.at(-1)!.text = "酒车与老王。";
  }
  ctx.history[0]!.kind = "ooc_answer";
  ctx.history.at(-1)!.turn_id = ctx.turn_id;
  const original = await inspect(ctx);
  expect(original.omitted).toContain("T1");
  expect(original.checks.length).toBeGreaterThan(0);
  expect(original.guidance.length).toBeGreaterThan(0);
  const revised = await trackEvents(ctx, manual.replace("一", "二"), characters.replace("一", "二"));
  expect(revised.manual.verified).toBe(true);
  const broken = manual.replace('<a id="gate-wine"></a>', "");
  const fallback = await trackEvents(ctx, broken, characters);
  expect(fallback.manual.verified).toBe(false);
  expect(fallback.manual.kept === broken).toBe(true);
  for (const version of [revised, fallback]) {
    expect(version.guidance).toEqual(original.guidance);
    expect(version.checks).toEqual(original.checks);
  }
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "能否快进？" } };
  expect((await trackEvents(ctx, manual, characters)).guidance).toEqual([]);
  expect(checkEventAdvance(ctx, 999)).toBeUndefined();
});

it("does not offer a gate report or a second errand to copy before the theatre farewell", async () => {
  const ctx = context(14, 10);
  act(ctx, "在园外等她。");
  const outside = await inspect(ctx);
  expect(outside.checks.map(c => c.kind)).toEqual(["calendar", "theatre"]);
  expect(outside.guidance.join()).toContain("前提未成立不建待办");
  expect(outside.guidance.join()).not.toMatch(/府门传话|散戏再约|回府再想|已留址|已托出|代收/u);
  ctx.state.location = "theater";
  ctx.state.calendar!.clock = feb(14, 15);
  act(ctx, "我进了鸣玉园，看看台上唱的什么。");
  const inside = await inspect(ctx);
  expect(inside.checks.map(c => c.kind)).toEqual(["calendar", "theatre", "farewell"]);
  expect(inside.guidance.join()).not.toMatch(/府门传话|散戏再约|回府再想|已留址|已托出|代收/u);
  ctx.state.location = "city_street";
  ctx.state.calendar!.clock = feb(14, 17);
  ctx.state.host!.story_flags = ["theatre_done"];
  act(ctx, "我问掌柜有没有口信。");
  const after = (await inspect(ctx)).guidance.join();
  expect(after).toContain("确有未尽私谈");
  expect(after).toContain("散戏再约");
  expect(after).not.toMatch(/府门传话|已留址|【待办·散戏再约/u);
  const front = context(11, 12);
  front.state.location = "prince_residence_doorway";
  const gate = (await inspect(front)).guidance.join();
  expect(gate).toContain("确在府门报名");
  expect(gate).not.toMatch(/散戏再约|回府再想|【待办·府门传话/u);
});

it("rejects placeholder dispatches even at zero elapsed time and ignores them as historical triggers", async () => {
  const ctx = context(14, 10);
  const examples = ["【待办·散戏再约一】回府再想｜未尽之问", "【待办·府门传话一】已留址｜原报处与进展",
    "【待办·府门传话二】已留址｜此前仅庙中相认与今日园外相见，别无传话往来。"];
  for (const note of examples) expect(checkEventAdvance(ctx, 0, [note])).toContain("空待办");
  expect(checkEventAdvance(ctx, 0, ["【待办·别事】未尽之问"])).toBeUndefined();
  expect(checkEventAdvance(ctx, 0, ["【待办·府门传话一】已留址｜昨日未留址，今日已报新店。"])).toBeUndefined();
  adopt(ctx, feb(14, 9), ...examples);
  const review = await inspect(ctx);
  expect(review.checks.map(c => [c.kind, c.stage])).toEqual([["calendar", undefined], ["theatre", undefined]]);
});

it("rejects a manuscript example inserted into a relay without enforcing verbatim retelling", async () => {
  const ctx = context(12, 9);
  const original = "明日请方公子去西街听戏。";
  ctx.state.mansion = {
    gate_reports: [0, 1].map(() => ({ participant: "zhiyou", word: "方知宥", address: "客店", at: feb(11, 10) })),
    messages: [original, "明日请方公子独自去西街听戏。"].map((word, report_index) =>
      ({ report_index, word, outcome: "intermediary", at: feb(11, 15) })),
  };
  const guidance = (await inspect(ctx)).guidance.join();
  expect(guidance).toContain("勿套用春杏");
  expect(guidance).toContain("逐字转告该条 word");
  expect(guidance).toContain("不补来访时辰或知宥去向");
  expect(guidance).not.toContain("独自赴约");
  const note = ["【已结·府门传话0】已送达｜已转告。"];
  const reply = (text: string) => [{ kind: "dialogue", speaker: "掌柜", text }] as const;
  const changed = reply("她原话是，明日请方公子独自去西街听戏。");
  expect(checkEventAdvance(ctx, 1, note, changed)).toBeUndefined();
  expect(checkEventAdvance(ctx, 1, note, reply("她原话是「明日，请方公子去西街听戏。」"))).toBeUndefined();
  expect(checkEventAdvance(ctx, 1, note, reply("她请您明儿到西街听戏。"))).toBeUndefined();
  expect(checkEventAdvance(ctx, 1, note, reply("明儿西街唱戏，是从前与您在江南听过的。"))).toContain("当年");
  expect(checkEventAdvance(ctx, 1, ["【已结·府门传话1】已送达｜已转告。"], changed)).toBeUndefined();
  expect(checkEventAdvance(ctx, 1, [], changed)).toBeUndefined();
});

it("allows a natural follow-up after the invitation and never parses private staging as dialogue", async () => {
  const ctx = context(14, 18);
  adopt(ctx, feb(14, 17), "【待办·散戏再约一】已托出｜只邀方公子今晚戌初到柳桥边一见。");
  const note = ["【已结·散戏再约一】已送达｜春杏见无旁人便转告。"];
  const reply = [{ kind: "dialogue", speaker: "春杏", text: "请您今晚戌初到柳桥边一见。方公子，您看方便么？" }] as const;
  const guidance = (await inspect(ctx)).guidance.join();
  expect(guidance).toContain("只传这趟");
  expect(guidance).toContain("只邀一人不代表要求他独自赴约");
  expect(guidance).toContain("同行限制须有明嘱");
  expect(guidance).not.toMatch(/府门传话|已留址|王府 messages|【待办·|【已结·/u);
  expect(checkEventAdvance(ctx, 5, note, reply)).toBeUndefined();
  for (const text of ["请您戌初到柳桥一见。就她同你。", "她说……她有些话，想同您当面说。"]) {
    expect(checkEventAdvance(ctx, 5, note, [{ ...reply[0], text }])).toBeUndefined();
  }
  expect(checkEventAdvance(ctx, 5, ["【待办·散戏再约一】已送达｜尚未答应。"])).toContain("状态和私记");
  expect(checkEventAdvance(ctx, 5, ["【已结·散戏再约一】代收｜掌柜收下。"])).toContain("状态和私记");
});

it("tracks separate errands, restores a gate relay after rollback, and leaves the post-theatre decision to the host", async () => {
  const ctx = context(14, 18);
  adopt(ctx, feb(11, 9), "【待办·府门传话一】仅留名｜方知宥");
  expect((await inspect(ctx)).checks.find(c => c.kind === "gate")?.stage).toBe("name_only");
  adopt(ctx, feb(12, 9), "【待办·府门传话一】已留址｜旧店");
  adopt(ctx, feb(12, 14), "【待办·府门传话一】代收｜旧店掌柜答应转交");
  ctx.state.host!.story_flags = ["theatre_done"];
  const later = await inspect(ctx);
  expect(later.book.activePacks).toContain("T2");
  expect(later.checks.map(c => c.kind)).toContain("farewell");
  expect(later.checks.some(c => c.kind === "delivery")).toBe(false);
  adopt(ctx, feb(14, 18), "【待办·散戏再约一】已托出｜今晚到新店");
  const both = await inspect(ctx);
  expect(both.checks.map(c => [c.kind, c.matter_id])).toEqual([["delivery", "散戏再约一"], ["relay", "府门传话一"]]);
  adopt(ctx, feb(14, 18), "【已结·府门传话一】已送达｜知宥已经听见。");
  expect((await inspect(ctx)).checks.map(c => c.kind)).toEqual(["delivery"]);
  ctx.history.pop();
  ctx.state.host!.notes.pop();
  expect((await inspect(ctx)).checks.some(c => c.kind === "relay")).toBe(true);
});

it("keeps the adopted address window through a changed inn without assigning the dispatch time to the original report", async () => {
  const ctx = context(12, 10);
  adopt(ctx, feb(11, 9), "【待办·府门传话一】仅留名｜没有去处");
  adopt(ctx, feb(12, 8), "【待办·府门传话一】已留址｜旧客店");
  adopt(ctx, feb(12, 9), "【待办·府门传话一】已托出｜仍去旧店");
  ctx.state.scene = { ...ctx.state.scene, location_label: "另家客店" };
  wait(ctx, 110);
  expect((await inspect(ctx)).checks.some(c => c.kind === "delivery")).toBe(false);
  wait(ctx, 24 * 60);
  expect((await inspect(ctx)).checks.find(c => c.kind === "delivery")?.window).toContain("当日下午");
  expect(checkEventAdvance(ctx, 900)).toContain("府门传话一");
  expect(checkEventAdvance(ctx, 900, ["【待办·府门传话一】代收｜掌柜转交"])).toBeUndefined();
  expect(checkEventAdvance(ctx, 60)).toBeUndefined();
  adopt(ctx, feb(12, 10), "【待办·府门传话一】代收｜接下半句话");
  expect(checkEventAdvance(ctx, 900)).toBeUndefined();
});

it("does not promote a dispatch time without a prior address to the daytime window", async () => {
  const ctx = context(11, 10);
  adopt(ctx, feb(11, 9), "【待办·府门传话一】已托出｜去原先的客店寻人");
  wait(ctx, 24 * 60);
  const checks = (await inspect(ctx)).checks.filter(c => c.kind === "delivery");
  expect(checks).toMatchObject([{ window: expect.stringContaining("回府及传话") }]);
  expect(checkEventAdvance(ctx, 24 * 60)).toBeUndefined();
});

it("reconciles typed legacy report indices with adopted journal results without closing the wrong errand", async () => {
  const ctx = context(12, 9);
  ctx.state.mansion = {
    gate_reports: [0, 1].map(() => ({ participant: "zhiyou", word: "方知宥", address: "客店", at: feb(11, 10) })),
    messages: [0, 1].map(report_index => ({ report_index, outcome: "intermediary", word: "有话", at: feb(11, 14) })),
  };
  adopt(ctx, feb(12, 8), "【已结·府门传话0】已送达｜已听见第一趟");
  expect((await inspect(ctx)).checks.filter(c => c.kind === "relay").map(c => c.matter_id)).toEqual(["gate:1"]);
});

it("checks only exact, current appointments and refuses an unreported overrun without declaring a missed meeting", async () => {
  const ctx = context(13, 17);
  adopt(ctx, feb(13, 9), "【待办·约见一】已约｜2-13 18:30｜城门外");
  adopt(ctx, feb(13, 14), "【待办·约见一】已约｜2-14 辰正｜客店");
  wait(ctx, 51 * 60);
  const checks = (await inspect(ctx)).checks;
  expect(checks.filter(c => c.kind === "appointment")).toMatchObject([{ candidate_id: "c1", window: expect.stringContaining("辰正") }]);
  expect(checks.map(c => c.kind)).toEqual(["calendar", "sunset", "theatre", "appointment", "farewell", "dance", "illness"]);
  expect(checks[0]).toMatchObject({ source: "详本/14.md#ritual", window: expect.stringContaining("法事只办一次") });
  expect(checkEventAdvance(ctx, 15 * 60)).toBeUndefined();
  expect(checkEventAdvance(ctx, 15 * 60 + 1)).toContain("约见一");
  expect(checkEventAdvance(ctx, 16 * 60, ["【已结·约见二】已见到"])).toContain("约见一");
  expect(checkEventAdvance(ctx, 16 * 60, ["【待办·约见一】已约｜2-14 辰正｜客店"])).toContain("约见一");
  expect(checkEventAdvance(ctx, 16 * 60, ["【待办·约见一】已约｜2-14 08:00｜新店"])).toContain("约见一");
  expect(checkEventAdvance(ctx, 15 * 60, ["【待办·约见一】已约｜2-14 07:10｜新店"])).toContain("约见一");
  expect(checkEventAdvance(ctx, 15 * 60, ["【待办·约见一】已约｜2-14 07:10｜新店",
    "【已结·约见一】取消｜对方有事"])).toBeUndefined();
  expect(checkEventAdvance(ctx, 16 * 60, ["【待办·约见一】已约｜2-14 10:00｜新店"])).toBeUndefined();
  expect(checkEventAdvance(ctx, 16 * 60, ["【待办·约见一】受阻，没能见到。"])).toBeUndefined();
  act(ctx, "我睡到明日午后。");
  expect(checkEventAdvance(ctx, 16 * 60)).toContain("约见一");
  for (const label of ["2-14 上午", "3-30 08:00", "2-14 25:00", "明天"]) {
    adopt(ctx, feb(13, 15), "【待办·约见一】已约｜" + label + "｜客店");
    expect(checkEventAdvance(ctx, 16 * 60)).toBeUndefined();
    expect((await inspect(ctx)).checks.some(c => c.kind === "appointment")).toBe(false);
  }
});

it("resolves a follow-up against the prior story exchange, excluding a later out-of-character question", async () => {
  const ctx = context();
  ctx.state.host!.gate_wine = "arrived";
  adopt(ctx, feb(11, 19));
  ctx.history.at(-1)!.text = "掌柜让你再问问那辆酒车的车夫。";
  adopt(ctx, feb(11, 19));
  ctx.history.at(-1)!.kind = "ooc_answer";
  ctx.history.at(-1)!.text = "排队时可以偷听。";
  act(ctx, "我接着追问原话。");
  const review = await inspect(ctx);
  expect(review.book.recalledPacks).toEqual(["T1"]);
  expect(review.book.recalled).toContain("## 5.1 永定门排队");
});

function afterMovingIntoCity() {
  const ctx = context(13, 11);
  ctx.state.scene = { ...ctx.state.scene, location_label: "前门大街东头茶铺外" };
  ctx.state.host!.story_flags = ["gate_settled", "first_dream_done"];
  return ctx;
}

it("does not recall T1 on routine fan mentions or homographs after moving into the city, but recalls natural fan-retrieval phrasing", async () => {
  const ctx = afterMovingIntoCity();
  for (const routine of [
    "她把团扇拢进袖里。",
    "她拿团扇在掌心轻轻一磕，把团扇拢进袖里。",
    "她还扇着风。",
    "她还把团扇收起来了。",
    "她还团扇掩面笑着。",
    "她拿着团扇还回头看了一眼。",
    "堂里那盏旧灯笼的光从门口斜进来，落在桌角她的团扇上。",
    "她把茶碗轻轻搁回桌上，往桌边凑近了些，团扇也忘了拿。",
    "只有巷口一家茶铺还留着半扇门。",
  ]) {
    ctx.history = [];
    ctx.history_moments = [];
    adopt(ctx, feb(13, 10));
    ctx.history.at(-1)!.text = routine;
    act(ctx, "我在街口停下，认清招牌，顺着前门大街走到一处书摊前。");
    const result = await inspect(ctx);
    expect(result.book.activePacks, routine).toEqual(["T2", "T3"]);
    expect(result.book.recalledPacks, routine).toEqual([]);
    expect(result.omitted, routine).toContain("T1");
  }
  ctx.history = [];
  ctx.history_moments = [];
  for (const cue of [
    "我问起那回取扇的事。",
    "二月十二回来取团扇时说的原话是什么？",
    "你回来取那把团扇，头一句说的是什么？",
    "你那回回来拿团扇时说了什么？",
    "你落下的那把团扇最后找回来了吗？",
    "你把团扇忘在筐边那回说了什么？",
    "那柄团扇落在筐边是谁捡的？",
    "你后来把扇子还给她了吗？",
    "团扇的下落你打听清楚了吗？",
    "我问起那回还扇的事。",
    "我问起拾扇和归还团扇的事。",
  ]) {
    act(ctx, cue);
    expect((await inspect(ctx)).book.recalledPacks, cue).toEqual(["T1"]);
  }
});

it.each([
  "二月十二她把扇子取回来时说了什么？",
  "你把那柄团扇取回去时，第一句说的是什么？",
  "我问起那回还扇子的事。",
  "还扇的事你还记得吗？",
  "二月十二你来拿那柄团扇时说过什么？",
  "那柄团扇后来是谁捡到的？",
  "那把扇子被谁拿走了？",
  "她的团扇还在你这儿吗？",
  "我的扇子是不是在你这儿？",
  "团扇是不是落在你那儿了？",
  "扇子是否丢了？",
])("recalls the fan scene when the fan is the object of the action: %s", async text => {
  const ctx = afterMovingIntoCity();
  act(ctx, text);
  const { book } = await inspect(ctx);
  expect(book.recalledPacks).toEqual(["T1"]);
  expect(book.recalled).toContain("## 5.3b 二月十二 她亲自来取扇");
});

it.each([
  "她的团扇上落了几片雪。",
  "她拿着团扇俯身捡起一张纸。",
  "她伸手捡起团扇旁边的纸片。",
  "她握着团扇的手落在膝上。",
  "她拿着团扇去拾地上的帕子。",
  "她拿团扇还给自己扇了两下风。",
  "她拿着团扇还给你扇了两下风。",
])("ignores a nearby action involving a different object: %s", async text => {
  const ctx = afterMovingIntoCity();
  adopt(ctx, feb(13, 10));
  ctx.history.at(-1)!.text = text;
  act(ctx, "我去街口看看。");
  const { book } = await inspect(ctx);
  expect(book.omittedPacks).toContain("T1");
  expect(book.kept).not.toContain("## 5.3b 二月十二 她亲自来取扇");
});

it("requires real dates for the second trip and keeps the later opportunity separate from the first", async () => {
  const ctx = context(14, 18);
  adopt(ctx, feb(12, 16), "【已结·府门传话一】已送达｜已转告",
    "【待办·散戏再约一】已托出｜尚未散戏，过早的标记");
  expect((await inspect(ctx)).checks.map(c => c.kind)).toEqual(["farewell"]);
  adopt(ctx, feb(14, 17), "【待办·散戏再约一】回府再想｜还有问题没谈完");
  expect((await inspect(ctx)).checks.map(c => c.stage)).toEqual(["thinking"]);
  adopt(ctx, feb(14, 18), "【待办·散戏再约一】已托出｜赴原址寻人");
  wait(ctx, 420);
  expect(checkEventAdvance(ctx, 420)).toContain("散戏再约一");
  expect(checkEventAdvance(ctx, 420, ["【已结·府门传话一】取消｜改意"])).toContain("散戏再约一");
  expect(checkEventAdvance(ctx, 420, ["【待办·散戏再约一】代收｜掌柜代收"])).toBeUndefined();
});

it("keeps an interrupted dance past midnight, then relies on the structured flag and actual location", async () => {
  const ctx = context(16, 1);
  adopt(ctx, feb(15, 19), "【待办·献舞】中断｜被叫住", "【已结·舞忆一】仅玩家｜旧事一");
  const review = await inspect(ctx);
  expect(review.book.activePacks).toContain("T4");
  expect(review.checks.some(c => c.stage === "interrupted")).toBe(true);
  expect(review.checks.filter(c => c.kind === "visibility")).toEqual([]);
  ctx.state.host!.story_flags = ["dance_done"];
  expect((await inspect(ctx)).omitted).toContain("T4");
  ctx.state.location = "qianhai_shore";
  expect((await inspect(ctx)).book.activePacks).toContain("T4");
  ctx.state.location = "city_street";
  act(ctx, "我回想她的舞步。");
  expect((await inspect(ctx)).book.recalledPacks).toEqual(["T4"]);
});

it("derives the next investigation window from actual illness across a lunar month and excludes the alternative route", async () => {
  const ctx = context(25, 10);
  ctx.state.host!.onset_day = 25;
  expect((await inspect(ctx)).checks.map(c => c.window).join()).toContain("预排");
  ctx.state.calendar!.clock = storyMoment(3, 1, 18);
  expect((await inspect(ctx)).checks).toEqual([]);
  ctx.state.calendar!.milestones.doduo_onset = feb(25, 20);
  wait(ctx, 48 * 60);
  const checks = (await inspect(ctx)).checks;
  expect(checks.map(c => c.source)).toEqual(["详本/16.md L13", "详本/16.md L14"]);
  expect(checks[0]?.window).toContain("三月初二");
  ctx.state.banquet_wine = { joint_deaths: true };
  expect((await inspect(ctx)).checks).toEqual([]);
});

it("recovers only still-current obligations and needed results beyond the thousand-note state window", async () => {
  const ctx = context(14, 18);
  const revised = "【待办·约见一】已约｜2-14 19:00｜城门外";
  const result = "【已结·鸣玉园场内】散场｜已分别";
  adopt(ctx, feb(13, 8), "【待办·约见一】已约｜2-14 18:30｜戏院",
    "【待办·另约】去旧店", "【待办·未决】等回信", "【待办·听戏】十四赶到");
  adopt(ctx, feb(14, 16), revised, "【已结·另约】取消", result, "【已结·无关】旧事");
  for (let i = 0; i < 40; i++) adopt(ctx, feb(14, 17), ...Array.from({ length: 25 }, (_, j) => "常规私记" + (25 * i + j)));
  adopt(ctx, feb(14, 18), "【待办·未决】已另约一处", "【已结·听戏】");
  ctx.state.host!.notes = ctx.state.host!.notes.slice(-1000);
  expect(archivedMatters(ctx)).toEqual([revised]);
  const leaks = { blocks: [{ kind: "narration", text: "已约｜2-14 19:00｜城门外" }],
    events: [], sources: [], response_point: { type: "free_action" } };
  expect(() => approveNarrative(ctx, leaks)).toThrow("Private narrative material");
  expect(ctx.state.host!.notes).toHaveLength(1000);
  expect(checkEventAdvance(ctx, 61)).toContain("约见一");
  const reviewed = await inspect(ctx);
  expect(reviewed.book.activePacks).toContain("T2");
  expect(reviewed.checks.find(c => c.kind === "appointment")?.candidate_id).toBe("c1");
  const merged = structuredClone(ctx);
  merged.state.host!.notes.unshift(...archivedMatters(ctx));
  expect(archivedMatters(merged)).toEqual([]);
  expect((await inspect(merged)).checks).toEqual(reviewed.checks);
  ctx.state.host!.notes[0] = "不属于本分支的记录";
  expect(archivedMatters(ctx)).toEqual([]);
  expect(checkEventAdvance(ctx, 61)).toBeUndefined();
  expect((await inspect(ctx)).book.activePacks).toContain("T2");
});
