import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import { HostChangeSchema, WorldStateSchema, type HostChange, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { recordHostChange } from "../../packages/engine/src/domain/host.js";
import { approveNarrative, InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { requestedWakeTarget, requestsSleep, sleepClosureError, sleepCorrection } from "../../packages/engine/src/domain/sleep-closure.js";
import { closedDayFor, storyEndingFor, storyStageFor } from "../../packages/engine/src/domain/story-stage.js";
import { hostProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { ProposalRejection, validateProposal } from "../../packages/engine/src/narrative/proposal-validator.js";

function context(day = 10, hour = 22): StoryContext {
  const { commands, initial_state } = internalFixtures.S01;
  return {
    story_version: STORY_VERSION, campaign_id: "test", branch_id: "branch", turn_id: "now",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [],
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我要睡到天亮。" } },
    state: { ...initial_state, intro_pending: false, gate_queue: false, location: "city_street",
      scene: { ...initial_state.scene, location_label: "客栈西厢" }, response_point: { type: "free_action" },
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, day, hour) } },
  };
}

const log: HostChange = { minutes: 480, closed_day: 10, milestones: ["player_first_sleep"],
  occurred_at: storyMoment(2, 10, 22), story_flags: ["first_dream_done"], facts: ["记起扬州方院的旧事。"] };
const prose = "你沉沉睡去。梦里又见扬州。你醒来时，窗纸透进一线天光。";
function proposal(ruling: NarrativeProposal["ruling"] = log, text = prose): NarrativeProposal {
  return { blocks: [{ kind: "narration", text }], events: [], sources: [], ruling, response_point: { type: "free_action" } };
}
function reject(ctx: StoryContext, draft: NarrativeProposal) {
  expect(() => validateProposal(draft, ctx)).toThrow(ProposalRejection);
  expect(() => approveNarrative(ctx, draft)).toThrow(InvalidProposal);
}
function adopt(ctx: StoryContext, draft: NarrativeProposal) {
  const checked = validateProposal(draft, ctx);
  return reduceEvents(ctx.state, approveNarrative(ctx, checked).events);
}

it("keeps the dated stage independent from each branch's last verified overnight log", () => {
  for (const [month, day, expected] of [[1, 30, 10], [2, 9, 10], [2, 10, 10], [2, 15, 15],
    [2, 16, 16], [2, 29, 16], [3, 1, 16]] as const) {
    const { state } = context();
    state.calendar!.clock = storyMoment(month, day);
    expect(storyStageFor(state)).toBe(expected);
    expect(closedDayFor(state)).toBe(9);
    state.host = { maps: [], notes: [], closed_day: 15 };
    expect(closedDayFor(state)).toBe(expected - 1);
  }
  const { state } = context();
  expect(storyEndingFor(state)).toBe("未定");
  for (const [outcome, value] of [[null, "未定"], ["OTHER", "未定"], ["UNNAMED", "无名"],
    ["BE", "BE"], ["NE", "NE"], ["HE", "HE"], ["PE", "PE"]] as const) {
    state.ending = { ...endingFor(state), outcome };
    expect(storyEndingFor(state)).toBe(value);
  }
});

it("recovers old evidence only after dawn, never infers more than a dated first sleep or a single undated dream", () => {
  const { state } = context(16, 6);
  state.host = { maps: [], notes: [], story_flags: ["first_dream_done"] };
  expect(closedDayFor(state)).toBe(10);
  delete state.host.story_flags;
  state.calendar!.milestones.player_first_sleep = storyMoment(2, 12, 22);
  expect(closedDayFor(state)).toBe(12);
  state.calendar!.clock = storyMoment(2, 13, 1);
  expect(closedDayFor(state)).toBe(9);
  state.calendar!.clock = storyMoment(2, 13, 6);
  state.response_point = { type: "npc_question_pending", question: "梦里要扶住粥碗吗？" };
  expect(closedDayFor(state)).toBe(9);
  state.response_point = { type: "free_action" };
  state.host.notes.push("【待办·扬州首梦】等知宥答话。");
  expect(closedDayFor(state)).toBe(9);
  state.host.notes.push("【已结·扬州首梦】已醒转。");
  expect(closedDayFor(state)).toBe(12);
  state.host.closed_day = 9;
  expect(closedDayFor(state)).toBe(9);
  delete state.host;
  state.calendar!.milestones.player_first_sleep = storyMoment(2, 14, 23);
  expect(closedDayFor(state)).toBe(9);
});

it("accepts the first dream, stores its facts in the same host record and replays with bounded progress", () => {
  const ctx = context();
  const checked = hostProposal(ctx, proposal().blocks, log);
  const approved = approveNarrative(ctx, checked);
  expect(approved.events).toEqual([{ type: "host_recorded", change: log },
    { type: "response_point_set", response_point: { type: "free_action" } }]);
  const state = reduceEvents(ctx.state, approved.events);
  expect(WorldStateSchema.parse(state).host?.closed_day).toBe(10);
  expect([storyStageFor(state), closedDayFor(state)]).toEqual([11, 10]);
  expect(state.facts).toContain(log.facts![0]);
  expect(recordHostChange(state, { closed_day: 9 }).host?.closed_day).toBe(10);
  expect(recordHostChange(state, { closed_day: 15 }).host?.closed_day).toBe(10);
  expect(recordHostChange(ctx.state, { minutes: 480 }).host?.closed_day).toBeUndefined();
  for (const closed_day of [8, 10.5, 16]) {
    expect(HostChangeSchema.safeParse({ closed_day }).success).toBe(false);
    expect(WorldStateSchema.safeParse({ ...state, host: { ...state.host, closed_day } }).success).toBe(false);
  }
});

it.each(["你打了个盹，旋即醒来。", "你准备睡下，窗外天已亮了。", "你熬过了这一夜。", "你没睡着，一直等到天明。",
  "她沉沉睡去，你等到了清晨。", "掌柜说「你睡着了，天亮才醒来。」", "你想睡到天亮。", "你睡着了，梦里还在方院。",
  "你看着她一觉睡到天亮。", "你听见掌柜说她睡着了，醒来时已在船上。", "你一宿未眠。守卫睡到天亮。",
  "你本想熄灯，一觉睡到天亮。", "你睡着了。掌柜也倚着柜台，醒来时吓了一跳。",
  "你看见她睡着了，她醒来已是清晨。", "你打了个盹，醒来时天刚亮。"])("rejects fabricated overnight closure despite elapsed time and markers: %s", text => {
  const ctx = context();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "准备去睡。" } };
  reject(ctx, proposal(log, text));
});

it("refuses reversal, future days, unfinished dreams and pending questions, decisions or fate", () => {
  const ctx = context();
  reject(ctx, proposal({ ...log, minutes: 30 }));
  reject(ctx, proposal({ ...log, closed_day: 11 }));
  reject(ctx, proposal({ ...log, story_flags: [] }));
  reject(ctx, proposal({ ...log, notes: ["【待办·扬州首梦】粥碗还在手里。"] }));
  reject(ctx, { ...proposal(), response_point: { type: "npc_question_pending", question: "可要留灯？" } });
  reject(ctx, { ...proposal(), response_point: { type: "continue_allowed" } });
  reject(ctx, { ...proposal(), decision: { kind: "ordinary", action_summary: "轻身翻墙", difficulty_dc: 11,
    specialty_key: null, success_stakes: "翻过去", failure_stakes: "惊动守卫" } });
  reject(ctx, proposal({ ...log, request_fate: true }));
  reject({ ...ctx, fate: { survived: true } }, proposal());
  reject({ ...ctx, decision: { decision_id: "roll", turn_id: "now", status: "awaiting_player_roll",
    action_summary: "翻墙", difficulty_dc: 11, specialty_key: null, bonus: 0, success_stakes: "翻过去",
    failure_stakes: "惊动守卫", allow_gm_roll: true, allow_player_self_roll: true, rule_ref: "ordinary",
    roll_source: null, raw_roll: null, total: null, succeeded: null } }, proposal());
  ctx.state.host = { notes: [], maps: [], fate_requested: true };
  reject(ctx, proposal());
  const later = context(15);
  later.state.host = { notes: [], maps: [], story_flags: ["first_dream_done"], closed_day: 14 };
  reject(later, proposal({ closed_day: 13, minutes: 480 }));
});

it("does not infer closure from newly recorded markers, crossing midnight or waiting for an old milestone to age", () => {
  const ctx = context();
  const waiting: StoryContext = { ...ctx, command: { ...ctx.command, command_type: "fast_forward", payload: { minutes: 480 } } };
  reject(waiting, proposal({ closed_day: 9, minutes: 480 }));
  reject(waiting, proposal({ ...log }));
  reject(waiting, proposal({ minutes: 480, story_flags: ["first_dream_done"] }));
  expect(() => approveNarrative(waiting, proposal({ minutes: 480 }, "你沉沉睡去，醒来已是次日清晨。")))
    .toThrow("Waiting did not authorize moving or sleeping");
  const empty = adopt(waiting, proposal({ minutes: 480 }, "你在客店等到天亮。"));
  expect([storyStageFor(empty), closedDayFor(empty)]).toEqual([11, 9]);
  const missing = adopt(ctx, proposal({ ...log, closed_day: undefined }));
  expect(missing.host?.closed_day).toBe(9);
  ctx.state.calendar!.milestones.player_first_sleep = storyMoment(2, 10, 21);
  const later = adopt(waiting, proposal({ minutes: 480 }, "你在客店等到天亮。"));
  expect([storyStageFor(later), closedDayFor(later)]).toEqual([11, 9]);
});

it("accepts a midnight bedtime followed by a real dawn awakening, not an afternoon nap", () => {
  const ctx = context(16, 1);
  ctx.state.host = { notes: [], maps: [], closed_day: 14, story_flags: ["first_dream_done"] };
  const next = { minutes: 300, closed_day: 15, notes: ["守夜的伙计已经换班。"] };
  reject(ctx, proposal(next, "你在灯下守了一夜。"));
  expect(closedDayFor(adopt(ctx, proposal(next, "你这一觉睡到了天亮。")))).toBe(15);
  expect(closedDayFor(adopt(ctx, proposal(next, "你掩好房门，和衣睡去。不知道睡了多久，你是被窗纸透进来的灰白天光照醒的。")))).toBe(15);
  expect(closedDayFor(adopt(ctx, proposal(next, "你不知不觉睡着了。一阵脚步声将你惊醒。")))).toBe(15);
  expect(closedDayFor(adopt(ctx, proposal(next, "你从睡梦中醒来，天色已经大亮。")))).toBe(15);
  expect(closedDayFor(adopt(ctx, proposal(next, "你睡得很沉。再睁眼时，外头的雪已停了。")))).toBe(15);
  expect(closedDayFor(adopt(ctx, proposal(next,
    "你躺下没多久，就沉沉睡过去了。这一夜睡得很实。没有梦，也没有半途醒来的时候。再睁眼，窗纸已经亮了。")))).toBe(15);
  reject(ctx, proposal(next, "你刚躺下要睡，天亮前又睁开眼。"));
  ctx.state.calendar!.clock = storyMoment(2, 15, 23);
  reject(ctx, proposal({ ...next, minutes: 75 }, "你睡着了，又醒来了。"));
  ctx.state.calendar!.clock = storyMoment(2, 16, 12);
  reject(ctx, proposal(next, "你睡着了，醒来时已过午。"));
});

it("keeps the dream open across turns and accepts its actual awakening", () => {
  const ctx = context();
  ctx.state = adopt(ctx, { ...proposal({ minutes: 120, milestones: ["player_first_sleep"], occurred_at: storyMoment(2, 10, 22),
    notes: ["【待办·扬州首梦】等知宥回答。"] }, "你睡着了。梦里，她在方院门口站定。"),
    response_point: { type: "npc_question_pending", question: "能留下灯吗？" } });
  expect(closedDayFor(ctx.state)).toBe(9);
  ctx.state = adopt(ctx, proposal({ minutes: 360, closed_day: 10, story_flags: ["first_dream_done"],
    notes: ["【已结·扬州首梦】记忆恢复。"] }, "你从梦中醒来。院里已是清晨。"));
  expect(closedDayFor(ctx.state)).toBe(10);
});

function overnight(text: string, day = 12, hour = 18) {
  const ctx = context(day, hour);
  ctx.state.host = { maps: [], notes: [], closed_day: 10, story_flags: ["first_dream_done"] };
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
  return ctx;
}

it.each([
  ["你下楼吃了碗热汤面。回来添了灯油，把稿子收进包袱，吹熄灯，和衣躺下。楼板响了两声，巷子里有人拖着步子走过去，声音远了。",
    "一夜无话。再睁眼时，窗纸已经泛白，巷子里有扫雪的声音，一下一下，刮过石板。二月十四，天亮了。"],
  ["晚饭是一碗稀粥，配一碟咸菜。吃罢，你把稿子收好，吹熄了灯，和衣躺下。巷子里静得很，只有远处偶尔一两声更鼓。",
    "天亮时你睁开眼，窗纸透进白蒙蒙的光。巷子里有人在大声扫雪，扫帚一下一下刮着石板。不知什么时候，又落了薄薄一层雪。"],
  ["吃罢，你把稿子理齐，添了油，吹熄灯，躺下便睡着了。",
    "再睁眼时，窗纸透着灰白的光。雪停了，檐上融水一滴一滴落在院里，落得比昨日更勤。二月十四了。楼下传来开门的声音，赵掌柜在堂里拾掇，隔着门板听见他咳了一声。"],
  ["你收好鱼竿，和衣躺下。", "一宿无事。再睁眼时，潮已经退了。"],
  ["你在船舱里躺下。", "翌日清晨，你睁开眼。"],
])("accepts an implied overnight only with a verified player bedtime and awakening %s", (evening, morning) => {
  const ctx = overnight("我吃过晚饭，夜里熄灯就寝，睡至二月十四日清晨天亮醒来。若有意外先停。", 13, 11);
  ctx.state.calendar!.clock.minute_of_day += 13;
  const draft = proposal({ minutes: 1127, closed_day: 13 }, evening);
  draft.blocks.push({ kind: "narration", text: morning });
  const after = adopt(ctx, draft);
  expect(after.calendar!.clock).toEqual(storyMoment(2, 14, 6));
  expect(closedDayFor(after)).toBe(13);
  reject(ctx, { ...draft, ruling: { minutes: 28, closed_day: 13 } });
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我只在房里写完这一页，写完就停。" } };
  reject(ctx, draft);
  reject(ctx, { ...draft, ruling: { minutes: 1127 } });
});

it.each([
  "你和衣躺下。再睁眼时才过去片刻。",
  "你把灯吹熄了，巷子里静得很。一夜无话。天亮时你睁开眼。",
  "你和衣躺下。楼下静得很。一夜无话。天亮了。",
  "你在窗边坐着。船家和衣躺下。一夜无话。再睁眼时天已亮。",
  "你吹熄灯。她和衣躺下。天亮时你睁开眼。",
  "你扶伤员躺下。一夜无话。天亮时你睁开眼。",
  "你和衣躺下，不久便起身读书。一夜无话。天亮时你睁开眼。",
  "你和衣躺下。天亮时船家睁开眼。",
  "你在床上躺下，一整夜都没睡着。天亮时你睁开眼。",
  "你和衣躺下，始终醒着。一夜无话。天亮时你睁开眼。",
  "你回想着昨夜躺下的情形。天亮时你睁开眼。",
])("does not infer an overnight from incomplete or competing evidence in %s", text => {
  reject(overnight("我打算在舱里睡到天亮。", 13, 22), proposal({ minutes: 480, closed_day: 13 }, text));
});

it.each([
  "我不睡觉，只是躺下。", "今晚我不打算入睡，只在船上休息。", "我合眼想一想明天的事。", "我不急着睡，先看会儿书。",
  "我只睡一刻。", "我躺下睡半个时辰。", "我想睡两刻钟再走。", "我先睡，最多一刻。", "我睡十五分钟。",
  "我把被子给熟睡的孩子盖好。", "我替睡着的旅人挡住风。", "我看见船夫睡着了。", "我让伤员休息。", "我问她睡得好不好。",
  "我扶他躺下。", "我去问问还有没有睡觉的地方。", "我可以在这里睡吗？", "我不是要睡觉。", "船夫睡觉，我守夜。",
  "我知道同伴睡下了。", "我扶伤员睡下。", "我给睡醒的同伴送饭。",
])("does not authorize a night from posture, a limit or someone else's sleep in %s", text => {
  const ctx = overnight(text, 12, 22);
  expect(requestsSleep(text)).toBe(false);
  expect(requestedWakeTarget(ctx)).toBeUndefined();
  const night = proposal({ minutes: 480 }, "你在床上睡着了。次日卯正，你醒来。");
  expect(sleepClosureError(ctx, night)).toBe("Unauthorized sleep closure");
  reject(ctx, night);
  reject(ctx, { ...night, ruling: { minutes: 480, closed_day: 12 } });
  reject(ctx, { ...night, ruling: undefined, events: [{ type: "story_time_advanced", minutes: 480 }] });
});

it("distinguishes a short duration from a quarter on a future clock, and a new request from a prior refusal", () => {
  const short = overnight("我只睡一刻。", 12, 22);
  expect(adopt(short, proposal({ minutes: 15 }, "你在榻上睡着了。一刻后你醒来。")).calendar!.clock.minute_of_day).toBe(1335);
  for (const input of ["我先不睡，等收好衣服再去睡。", "我掖好熟睡的旅人的被角，自己也睡下了。", "我躺下睡到天亮。",
    "我哄她入睡后自己睡到天亮。", "我看完书后睡。", "等船夫睡下我再睡到明晨卯正。"]) {
    const ctx = overnight(input, 12, 22);
    expect(requestsSleep(input)).toBe(true);
    expect(adopt(ctx, proposal({ minutes: 480, closed_day: 12 }, "你睡着了。次日卯正，你醒来。")).calendar!.clock)
      .toEqual(storyMoment(2, 13, 6));
  }
  const precise = overnight("我躺下睡到明日卯正一刻。", 12, 22);
  expect(requestedWakeTarget(precise)?.minutes).toBe(495);
  expect(adopt(precise, proposal({ minutes: 495, closed_day: 12 }, "你沉沉睡去。睁眼时天已亮。")).calendar!.clock.minute_of_day).toBe(375);
});

it("matches a requested wake time to the actual game minute and rejects clock drift with or without a closure", () => {
  const ctx = overnight("我收好行囊，熄灯睡觉，直睡到二月十三日辰初醒来起身。若有人敲门或有意外，便先停下。");
  ctx.state.calendar!.clock.minute_of_day += 19;
  expect(requestedWakeTarget(ctx)).toEqual({ target: storyMoment(2, 13, 7), minutes: 761 });
  const night = proposal({ minutes: 761, closed_day: 12 }, "你躺下不久便睡着了，一夜无梦。");
  night.blocks.push({ kind: "narration", text: "醒来时窗纸已经发白。没有人敲门。" });
  expect(adopt(ctx, night).calendar!.clock).toEqual(storyMoment(2, 13, 7));
  const omitted = "夜里睡得沉。醒来时窗纸已经泛白。";
  expect(adopt(ctx, proposal(night.ruling, omitted)).calendar!.clock).toEqual(storyMoment(2, 13, 7));
  reject(ctx, proposal(night.ruling, "船夫夜里睡得沉。醒来时窗纸已经泛白。"));
  reject(ctx, proposal(night.ruling, "夜里睡得沉。船夫醒来时窗纸已经泛白。"));
  for (const minutes of [760, 821]) {
    reject(ctx, { ...night, ruling: { minutes, closed_day: 12 } });
    reject(ctx, { ...night, ruling: { minutes } });
    reject(ctx, { ...night, ruling: undefined, events: [{ type: "time_elapsed", minutes }] });
  }
});

it.each([
  ["我睡到次日卯正二刻再起。", 12, 20, 13, 390, 630],
  ["我躺下睡觉，明晨巳初醒来。", 14, 21, 15, 540, 720],
  ["我歇息至翌日06：12。", 12, 22, 13, 372, 492],
  ["我睡到二月十三早上辰初起身，若有事叫醒我便先停。", 12, 17, 13, 420, 840],
  ["我一觉睡到二月十六日卯正天亮醒来。先停在醒来的时候。", 15, 23, 16, 360, 420],
  ["我睡到卯初一刻。", 13, 1, 13, 315, 255],
  ["我一觉睡到子正。", 14, 19, 15, 0, 300],
] as const)("uses the calendar for precise endpoints in %s", (text, day, hour, toDay, minute_of_day, minutes) => {
  expect(requestedWakeTarget(overnight(text, day, hour))).toEqual({
    target: { ...storyMoment(2, toDay), minute_of_day }, minutes,
  });
});

it("resolves month boundaries through the lunar clock", () => {
  const ctx = overnight("我睡到三月初一日寅正。", 30, 20);
  expect(requestedWakeTarget(ctx)).toEqual({ target: storyMoment(3, 1, 4), minutes: 480 });
});

it("keeps a precise wake time through a prior day's errands and an adverbial sleep clause", () => {
  const ctx = overnight("我付过船钱，在舱里写到天黑。我用过晚饭就寝，踏踏实实一觉睡到二月十四日卯正醒来，停在醒来的时候。", 13, 9);
  ctx.state.calendar!.clock.minute_of_day += 4;
  const target = storyMoment(2, 14, 6);
  expect(requestedWakeTarget(ctx)).toEqual({ target, minutes: 1256 });
  const draft = proposal({ minutes: 1256, closed_day: 13 }, "你吃罢，吹了灯，躺下不多时就睡实了。这一觉沉得很，风声也没把你惊醒。");
  draft.blocks.push({ kind: "narration", text: "再睁开眼，舷窗透光。二月十四，卯正。" });
  expect(adopt(ctx, draft).calendar!.clock).toEqual(target);
  reject(ctx, { ...draft, ruling: { minutes: 1440, closed_day: 13 } });
  reject(ctx, { ...draft, ruling: { minutes: 1440 } });
  expect(requestedWakeTarget(overnight("我熄灯躺下，安安稳稳地睡到次日寅正一刻再起。", 14, 21))?.minutes).toBe(435);
  expect(requestedWakeTarget(overnight("我已就寝，船家安安稳稳地睡到明早辰初。", 13, 20))).toBeUndefined();
  expect(requestsSleep("我不打算安安稳稳地睡到明早辰初。")).toBe(false);
  expect(requestsSleep("我让船家踏踏实实睡到天亮。")).toBe(false);
});

it.each([
  ["你吹熄了灯。被子是凉的，躺下去，脚底过了好一阵才暖和。", "梦里还是故园。她坐在床边。你伸手想拉她，手却怎么也伸不到她跟前。", "再睁眼时，窗纸已白。"],
  ["你吹熄了灯。被褥是冷的，躺下去过了一会儿，才渐渐有些暖意。", "雪后的夜又静又长，你听着自己的呼吸慢慢匀了，就这么睡着了。", "再睁开眼，窗纸已经亮透了。"],
  ["你熄灯就寝。", "梦中又是那条河。船夫正在撑篙。", "你醒来时天亮了。"],
])("accepts a requested night from a player-owned rest and a real awakening across narration blocks: %s", (start, middle, end) => {
  const ctx = overnight("我现在熄灯上床，踏踏实实睡完这一夜，一觉睡到二月十六日卯正天亮醒来。先停在醒来的时候。", 16, 0);
  ctx.state.host!.closed_day = 14;
  ctx.state.calendar!.clock.minute_of_day = 15;
  expect(requestedWakeTarget(ctx)).toEqual({ target: storyMoment(2, 16, 6), minutes: 345 });
  const draft = proposal({ minutes: 345, closed_day: 15 }, start);
  draft.blocks.push({ kind: "narration", text: middle }, { kind: "narration", text: end });
  const after = adopt(ctx, draft);
  expect(closedDayFor(after)).toBe(15);
  expect(after.calendar!.clock).toEqual(storyMoment(2, 16, 6));
  reject(ctx, { ...draft, ruling: { minutes: 360, closed_day: 15 } });
  reject(ctx, { ...draft, response_point: { type: "continue_allowed" } });
  reject(ctx, { ...draft, blocks: draft.blocks.slice(0, 2) });
  reject(overnight("我只是熄灯歇脚，不睡。", 15, 23), draft);
});

it.each([
  ["你睡得很沉，中间没听见叩门，也没人来扰。", "醒来时身上是暖的。"],
  ["你躺下时被褥还带着些凉意，过了一会儿，脚下才慢慢暖起来。", "这一夜没有人敲门，也没有别的声音把你惊动。", "再睁眼时，窗纸已经泛出一层青白。"],
  ["你在船舱和衣躺下。", "整整一宿都没有听到岸上的号子。", "醒来时船已抵岸。"],
])("distinguishes an uneventful night from a negated rest: %s", (...parts) => {
  const ctx = overnight("我熄灯上床，一觉睡到明日辰初醒来起身。若遇变故，便先停下。");
  ctx.state.calendar!.clock.minute_of_day = 1109;
  const draft = proposal({ minutes: 751, closed_day: 12 });
  draft.blocks = parts.map(text => ({ kind: "narration", text }));
  expect(sleepClosureError(ctx, draft)).toBeUndefined();
  expect(adopt(ctx, draft).calendar!.clock).toEqual(storyMoment(2, 13, 7));
  reject(ctx, { ...draft, ruling: { minutes: 752 } });
  reject(ctx, { ...draft, blocks: draft.blocks.slice(0, -1) });
  for (const text of ["我先躺下，不睡。", "我只睡一刻。", "我给睡着的孩子盖好被子。"]) {
    const limited = overnight(text);
    expect(sleepClosureError(limited, { ...draft, ruling: { minutes: 751 } })).toBe("Unauthorized sleep closure");
    reject(limited, draft);
  }
});

it.each([
  ["你吹了灯，上床睡下。", "一夜没有别的动静。再睁眼，窗纸已亮。"],
  ["你把棉衣搭在上头，翻了个身，很快便睡沉了。", "一夜无人惊动。再睁眼时，天色发白。"],
  ["你添了回灯油，后来吹熄了灯，脱衣上床。屋里黑透。被子不算厚，翻了两回身，便睡沉了。", "一夜过去。再睁眼，天已亮。"],
  ["你熄了烛火，解衣上床，很快就睡着了。", "醒来时船已靠岸。"],
])("keeps a continuous sequence of bedtime actions with its explicit subject: %s", (start, wake) => {
  const ctx = overnight("我写完文章，用过晚饭，熄灯上床睡觉，一觉睡到明日卯正醒来。", 13, 9);
  ctx.state.calendar!.clock.minute_of_day = 590;
  const draft = proposal({ minutes: 1210, closed_day: 13 }, start);
  draft.blocks.push({ kind: "narration", text: wake });
  expect(sleepClosureError(ctx, draft)).toBeUndefined();
  expect(adopt(ctx, draft).calendar!.clock).toEqual(storyMoment(2, 14, 6));
  reject(ctx, { ...draft, ruling: { minutes: 1211 } });
  reject(ctx, { ...draft, blocks: draft.blocks.slice(0, 1) });
  reject(overnight("我只吹灯，并不睡觉。", 13, 9), draft);
});

it.each([
  "你熄了灯。屋里一夜无人来扰。再睁眼时天亮了。",
  "你吹了灯，船夫上床睡下。再睁眼，天已亮。",
  "你吹了灯，船夫走来，脱衣上床，便睡沉了。再睁眼时天已亮。",
  "船夫向你点头，翻了个身，很快便睡沉了。再睁眼时船已靠岸。",
  "你让船夫早些休息，脱衣上床，便睡着了。再睁眼时天已亮。",
  "你给船夫递了毯子。他翻了个身，很快便睡沉了。再睁眼时已靠岸。",
  "你听见隔壁的人翻了个身，很快便睡沉了。再睁眼时天已亮。",
  "你熄了灯，若现在上床睡下，醒来时就是明日。",
  "你要是这时吹了灯，上床睡下，醒来时就是明日。",
  "你打算吹灯，脱衣上床，很快便睡着。再睁眼时天已亮。",
  "你熄了灯，脱衣上床，却没有睡着。再睁眼时天已亮。",
  "你躺下。这一夜没人睡着。再睁眼时已天亮。",
  "你躺下。这一夜没有人来扰，始终未曾入睡。再睁眼时天已亮。",
  "你躺下。这一夜没有人敲门，只打了个盹。再睁眼时已天亮。",
  "你躺下。这一夜没人来扰，你只眯了一会儿。再睁眼时已天亮。",
  "你躺下。这一夜没人来扰，你只睡了一刻。再睁眼时已天亮。",
  "你躺下。这一夜没人来扰，仍旧合不上眼。再睁眼时已天亮。",
  "你躺下。这一夜没有人叩门，睁着眼一直等到天明。再睁眼时已天亮。",
  "船夫躺下。这一夜没有人敲门。再睁眼时天色发白。",
  "你躺下。中间没有人来扰。再睁眼时天亮了。",
  "你睡得很沉，中间没听见隔壁船夫醒来。",
  "你睡得很沉，中间没听见雨声。她醒来时天已亮。",
  "你听着自己的呼吸渐渐匀了，船家就这么睡着了。再睁眼时天已经亮了。",
  "你听见孩子的呼吸渐渐匀了，就这么睡着了。再睁眼时天已经亮了。",
  "你听着自己的呼吸，始终没睡着。再睁眼时天已大亮。",
  "你躺下。梦里是江南。她睁开眼时天已大亮。",
  "你躺下。梦里还是船舱。她睡着了。再睁眼时天已亮。",
  "你躺下。梦里是旧屋。你只是想再睁开眼。",
  "你躺下，怎么也睡不着。梦里是故乡。再睁眼天已大亮。",
  "船家和衣躺下。梦里又见山河。再睁眼已是清晨。",
  "你躺下，想起昨夜梦里的旧事。再睁眼天已大亮。",
])("does not infer the player's sleep from a different subject, a memory or a negation: %s", text => {
  reject(overnight("我熄灯睡到明天清晨。", 12, 22), proposal({ minutes: 480, closed_day: 12 }, text));
});

it.each(["我等到明日辰初。", "我躺下歇着，等到卯正。", "我对船家说：「睡到明日辰初。」", "我等她睡到明日辰初。",
  "我睡到明日早晨。", "我睡到明天辰初前后。", "我就睡到天亮，明日辰初赴约。", "我先睡到明日辰初再赶去码头。",
  "我睡到明日辰初，起来后去药铺。", "我睡到二月十四日辰初。", "我睡到明日辰初或巳初。", "我不睡到明日辰初。"])(
  "does not fix an ambiguous or unrelated end time for %s", text => {
    const ctx = overnight(text);
    expect(requestedWakeTarget(ctx)).toBeUndefined();
  });

it("allows an actual early interruption, without moving the wake time for merely hypothetical interruptions", () => {
  const ctx = overnight("我睡到明早辰初。");
  for (const text of ["你睡着了。半夜，船家把你叫醒。", "你躺下没过多久就入睡了。你被外头的响声惊醒。", "你睡着了。你被伙计叫醒。"]) {
    expect(sleepClosureError(ctx, proposal({ minutes: 405, closed_day: 12 }, text))).toBeUndefined();
  }
  reject(ctx, proposal({ minutes: 405 }, "你不久就睡着了。没有人叫醒你。你醒来时天色已明。"));
  reject(ctx, proposal({ minutes: 405 }, "你躺下不久就睡着了。你醒来时天色已明。你把同伴叫醒。"));
  reject(ctx, proposal({ minutes: 780, closed_day: 12 }, "你躺下不久便发现自己睡不着，醒来时天已经亮了。"));
  ctx.state.host!.notes.push("【待办·扬州首梦】等知宥答话。");
  expect(requestedWakeTarget(ctx)).toBeUndefined();
});

it("keeps checking in and selecting pages separate from authority to sleep until morning", () => {
  const ctx = context(12, 17);
  ctx.state.host = { maps: [], notes: [], closed_day: 10, story_flags: ["first_dream_done"] };
  const next = { minutes: 870, closed_day: 12 };
  const night = "你把书搁在枕边，吹了灯。夜里睡得沉。醒来时窗纸发白，已是二月十三清晨。";
  for (const text of ["我去客店问价，有房就付钱住下来。用过晚饭，在灯下选好明日的两页稿子。", "我今晚不睡，只读稿子。",
    "我等她睡着再出去。", "我睡不着，去外边走走。", "我睡一刻钟就起来。", "我问店家能否留宿。", "我在船上点起一盏灯，拆信细读。", "我对船夫说：「你先睡吧。」我接替他守夜。"]) {
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    reject(ctx, proposal(next, night));
    reject(ctx, proposal({ minutes: 870 }, night));
    expect(() => adopt(ctx, proposal({minutes: 80}, "你到客店安顿下来，在灯下选好两页稿子。"))).not.toThrow();
  }
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我到客店住下，挑好稿子就歇息到天亮。" } };
  expect(closedDayFor(adopt(ctx, proposal(next, night)))).toBe(12);
});

it.each(["留下休息", "住下吧。", "投宿一晚", "等天黑就睡。", "读完信再歇息", "先不睡，写完这页就睡。"])("recognizes a final request for rest: %s", text => {
  const ctx = context();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: {text} };
  expect(closedDayFor(adopt(ctx, proposal()))).toBe(10);
});

it("does not turn an evening task into sleep and a completed appointment without a closure marker", () => {
  const ctx = context(12, 16);
  ctx.state.host = { maps: [], notes: [], closed_day: 10, story_flags: ["first_dream_done"] };
  const text = "「明日见。」我告辞，付清一晚房钱住下。晚饭后我翻开书，夹好手巾，等墨迹全干了才合上稿子。";
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
  expect(requestsSleep(text)).toBe(false);
  const draft = proposal({ minutes: 1020 });
  draft.blocks = [
    { kind: "narration", text: "掌柜领你上了楼。用过晚饭，你等墨迹干透，合上稿子，搁在枕边。" },
    { kind: "narration", text: "这一夜睡得踏实。醒来时窗纸发白，推窗一看，天上已经落起雪来。" },
    { kind: "narration", text: "你踩着新雪去赴约。她早已等在檐下。" },
  ];
  expect(sleepClosureError(ctx, draft)).toBe("Unauthorized sleep closure");
  reject(ctx, draft);
  reject(ctx, { ...draft, ruling: { minutes: 1020, closed_day: 12 } });
  const valid = { ...draft, ruling: { minutes: 200 }, blocks: draft.blocks.slice(0, 1) };
  expect(storyStageFor(adopt(ctx, valid))).toBe(12);
  ctx.command.payload.text = "我合上稿子，一觉睡到明早，再去赴约。";
  expect(closedDayFor(adopt(ctx, { ...draft, ruling: { minutes: 1020, closed_day: 12 } }))).toBe(12);
});

it.each([
  ["我登船，在船舱里拆信。", "你收起了信笺。这一宿睡得格外安稳。醒来的时候船已靠岸。"],
  ["我收拾好睡前要看的图纸。", "你在船舱里睡得香甜，天亮时才醒来。"],
  ["我没有睡觉，继续守着火炉。", "你和衣睡下，醒来时天已经亮了。"],
  ["我点起一盏灯。", "你这一晚睡得并不安稳。再睁眼时天已亮了。"],
  ["我收起棋盘。", "这一夜睡得很浅。你醒来时，院外已响起早市的叫卖声。"],
  ["我收起钓竿。", "你在木筏上睡得很沉。醒来时听见有人隔着水面喊你。"],
])("checks a voluntary sleep independently of clock representation for %s", (input, text) => {
  const ctx = context(12, 21);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: input } };
  expect(requestsSleep(input)).toBe(false);
  const draft = proposal({ minutes: 540 }, text);
  expect(sleepClosureError(ctx, draft)).toBe("Unauthorized sleep closure");
  reject(ctx, draft);
  reject(ctx, { ...draft, ruling: undefined, events: [{ type: "time_elapsed", minutes: 90 },
    { type: "time_elapsed", minutes: 450 }] });
});

it("does not let a missing clock or a short elapsed time hide an explicit overnight jump", () => {
  const ctx = context(12, 21);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我在院子里听雨。" } };
  for (const ruling of [{}, { minutes: 40 }]) {
    reject(ctx, proposal(ruling, "你一觉睡到天亮。"));
  }
  expect(() => adopt(ctx, proposal({ minutes: 40 }, "你坐在檐下听了半晌的雨。"))).not.toThrow();
});

it.each([
  "你守了一夜的灯，直到天亮也没有睡着。",
  "你靠着船舷整夜守望。船夫睡得安稳，醒来时天已大亮。",
  "你在火边守候。你旁边的客人睡得安稳。醒来时天已亮了。",
  "你听见隔壁的孩子睡得很沉。醒来时他又哭了。",
  "你在夜里失去意识。再次醒来时已是清晨。",
  "你被重物击昏，仿佛沉沉睡去。次日醒来时眼前一片模糊。",
  "你把信收起来。她笑道：「你昨晚睡得香，醒来时天亮了。」",
  "你记得自己那晚睡得安稳。那日醒来时天已大亮。",
])("does not infer the player's overnight sleep from elapsed time alone: %s", text => {
  const ctx = context(12, 21);
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我守在船上直到天明。" } };
  const draft = proposal({ minutes: 540 }, text);
  expect(sleepClosureError(ctx, draft)).toBeUndefined();
  expect(storyStageFor(adopt(ctx, draft))).toBe(13);
});

it.each(["掌柜叫醒了你。", "清晨，船夫把你喊醒。", "你醒来时掌柜正在敲门。"])(
  "distinguishes a third party waking the player from sleeping themselves: %s", ending => {
    const ctx = context(12, 21);
    ctx.state.host = { maps: [], notes: [], closed_day: 10, story_flags: ["first_dream_done"] };
    const draft = proposal({ minutes: 540, closed_day: 12 }, "你关好房门，和衣睡下。" + ending);
    expect(closedDayFor(adopt(ctx, draft))).toBe(12);
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我关好房门。" } };
    reject(ctx, { ...draft, ruling: { minutes: 540 } });
  });

const rejectedNights = JSON.parse(readFileSync(new URL("../fixtures/addendum097/10_歇到十四日_三份退稿.json", import.meta.url), "utf8"));
for (const attempt of rejectedNights.trace.repair_attempts) {
  it("accepts the complete original rest draft " + attempt.attempt, () => {
    const ctx = overnight(JSON.parse(rejectedNights.trace.raw_user).本轮输入);
    ctx.state.calendar!.clock = { ...storyMoment(2, 12), minute_of_day: rejectedNights.scene.minute_of_day };
    const { lunar_date, time_of_day, location_label } = rejectedNights.scene;
    ctx.state.scene = { lunar_date, time_of_day, location_label };
    ctx.state.identity_known = true;
    ctx.state.visibility = "offstage";
    const { blocks, ruling } = JSON.parse(attempt.raw_output);
    const draft = hostProposal(ctx, blocks, ruling);
    expect(sleepClosureError(ctx, draft)).toBeUndefined();
    expect(adopt(ctx, draft).calendar!.clock.date.day).toBe(14);
  });
}

it.each(["歇", "歇一会儿", "在门边歇歇脚", "别歇到十四日", "能否歇到十四日？", "她歇到十四日", "若歇到十四日", "歇到十二日", "歇至十一日", "歇到十四点", "能不能歇到十四日", "如果没事，我就歇到十四日"])("does not authorize %s", text => {
  const ctx = overnight(text);
  expect(requestsSleep(text, ctx.state)).toBe(false);
  expect(sleepClosureError(ctx, proposal({ minutes: 2160, closed_day: 13 }, "你睡了一宿。你醒来。"))).toBe("Unauthorized sleep closure");
});

it.each(["歇到二月十四", "在客店歇到十四日再动身", "歇至十四日，有人找就叫我", "歇至十四日，有事，先停下"])("honors the date and actual interruptions for %s", text => {
  const ctx = overnight(text);
  expect(requestedWakeTarget(ctx)).toMatchObject({ dateOnly: true, target: { date: { day: 14 } } });
  const early = { minutes: 780, closed_day: 12 };
  expect(sleepClosureError(ctx, proposal(early, "你睡去，醒来时天亮了。"))).toMatch(/Elapsed/);
  expect(sleepClosureError(ctx, proposal(early, "你睡去，有人把你叫醒。"))).toBeUndefined();
  expect(sleepClosureError(ctx, proposal({ minutes: 3300, sleep: { outcome: "overnight_completed" } }))).toMatch(/Elapsed/);
});

it.each(["听见她睡着了", "看着伙计睡去", "你小睡片刻", "你假寐", "你一夜未眠"])("requires real player rest for %s", text => {
  expect(sleepClosureError(overnight("歇至十四日"), proposal({ minutes: 2220, closed_day: 13 }, text + "。你睁开眼。"))).toMatch(/Missing narrated/);
});
it.each(["听着院里的水声，不知不觉又睡着了", "听着窗外风雪声渐渐睡去", "踏踏实实地睡了一宿", "这一夜倒睡得安稳"])("recognizes %s", text => {
  expect(sleepClosureError(overnight("歇至十四日"), proposal({ minutes: 2220, closed_day: 13 }, text + "。一睁眼，天亮了。"))).toBeUndefined();
});

it("unwraps the three original actions and filters private or malformed neighbors", () => {
  const raw = JSON.parse(readFileSync(new URL("../fixtures/addendum097/25_二月十四出城_建议格式.json", import.meta.url), "utf8")).辅助请求返回;
  const ctx = overnight("她娘亲病了，我们回去探病。");
  const check = (suggested_actions: unknown, warn?: (reason: string) => void) =>
    approveNarrative(ctx, { ...proposal({ minutes: 1 }, "车轮碾过积雪。"), suggested_actions }, warn).suggested_actions;
  expect(check(raw)).toEqual(raw.map((item: { text: string }) => item.text));
  const warnings: string[] = [];
  expect(check([{ text: "去触发隐藏结局" }, { text: "看看车外", extra: 1 }, null, { text: 0 }, { text: " " },
    { text: "  看看车外  " }, "  握紧她的手  "], reason => warnings.push(reason))).toEqual(["看看车外", "握紧她的手"]);
  expect(warnings.join("")).toContain("已过滤");
});

it("trusts protocol completion unless the prose contradicts it, and separates retry guidance", () => {
  const ctx = overnight("歇至十四日辰初");
  const ruling = { minutes: 2220, sleep: { outcome: "overnight_completed" as const } };
  expect(requestedWakeTarget(ctx)?.minutes).toBe(2220);
  expect(sleepClosureError(ctx, proposal(ruling, "天亮了。"))).toBeUndefined();
  expect(sleepClosureError(ctx, proposal({ ...ruling, minutes: 2221 }, "天亮了。"))).toMatch(/Elapsed/);
  for (const text of ["听见她睡着了。", "看着伙计睡去。", "你假寐。", "你小睡片刻。", "你一夜未眠。"])
    expect(sleepClosureError(ctx, proposal(ruling, text))).toBeTruthy();
  expect(sleepCorrection("Missing narrated sleep or awakening for closed_day")).toMatch(/已授权.*ruling.sleep/);
  expect(sleepCorrection("Unauthorized sleep closure")).toContain("未授权过夜");
});
