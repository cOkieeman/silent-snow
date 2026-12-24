import { planPaused } from "../domain/calendar.js";
import { StoryDateSchema, type HostChange, type NarrativeProposal, type StoryContext, type StoryMoment } from "@xueluo/contracts/internal";
import { isTempleRearHall } from "../domain/calendar.js";
import { unpunctuated } from "../domain/phrase-match.js";
import { addStoryDays, compareStoryDates, compareStoryMoments as compare, describeStoryMoment,
  storyMinuteForLabel, storyMoment, traditionalTime } from "../domain/story-clock.js";
import { currentEntries, eventWindow, gateAfternoon, reviewEvents,
  type EventEntry, type TimedCheck } from "./event-review.js";
import { STORY_VERSION } from "@xueluo/contracts/public";
import type { ManifestSelection } from "./manifest-packs.js";
import { reviewManual } from "./manual-review.js";
import { adoptedMoments } from "./memory-order.js";
import { matter } from "./private-journal.js";
import { reviewPrefix } from "./recent-history.js";

// The world snapshot determines which notes exist. Resolve dates against exact,
// adopted note occurrences, from the tail so repeated text keeps its real date.
// A legacy note outside the dated window may still need attention, but cannot
// establish the date of a report, close a manuscript section or reveal a scene.
type Stamp = { candidate_id: string; clock: StoryMoment };
type Note = NonNullable<ReturnType<typeof matter>> & { stamp?: Stamp; since?: StoryMoment };
function storyMoments(ctx: StoryContext) {
  const history = reviewPrefix(ctx).filter(row => row.kind === "narration" || row.kind === "dialogue");
  return adoptedMoments({ ...ctx, history });
}

// recordHostChange stores only the last thousand private notes. Recover an
// older, named obligation only when the entire snapshot is an exact suffix
// of this parent chain. A name touched in the snapshot always takes priority.
// This result is for the request copy, never written back to the save.
export function archivedMatters(ctx: StoryContext): string[] {
  const saved = ctx.state.host?.notes;
  if (saved?.length !== 1000 || ctx.fact_edit ||
      !["player_action", "continue_narration", "fast_forward"].includes(ctx.command.command_type)) return [];
  const all = storyMoments(ctx).flatMap(m => m.records?.flatMap(r => r.notes ?? []) ?? []);
  const cut = all.length - saved.length;
  if (cut <= 0 || !saved.every((line, i) => line === all[cut + i])) return [];
  const seen = new Set<string>();
  const older: string[] = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const text = all[i]!;
    if (!text.startsWith("【")) continue;
    const row = matter(text);
    if (!row) {
      // An ambiguous update cannot prove an older commitment is still open.
      for (const match of text.matchAll(/【(?:待办|已结)·([^】]+)】/gu)) seen.add(match[1]!);
      continue;
    }
    if (seen.has(row.name)) continue;
    seen.add(row.name);
    if (i < cut && (row.pending || row.name === "扬州首梦" ||
      /^(?:府门传话\d+$|散戏再约)/u.test(row.name))) older.push(text);
  }
  return older.reverse();
}

function journal(ctx: StoryContext) {
  const notes = [...archivedMatters(ctx), ...ctx.state.host?.notes ?? []];
  const latest = new Map<string, Note>();
  if (!notes.length) return latest;
  const stamps = new Map<string, Stamp[]>();
  const moments = storyMoments(ctx);
  const ids = new Set(moments.map(m => m.candidate_id));
  const excluded = new Set(ctx.history_moments?.filter(m => !ids.has(m.candidate_id))
    .flatMap(m => m.records?.flatMap(r => r.notes ?? []) ?? []));
  const addressDates = new Map<string, StoryMoment>();
  for (const { clock, candidate_id, records } of moments) {
    for (const record of records ?? []) for (const text of record.notes ?? []) {
      if (!text.startsWith("【")) continue;
      const rows = stamps.get(text) ?? [];
      rows.push({ clock, candidate_id });
      stamps.set(text, rows);
      const row = matter(text);
      if (row?.name.startsWith("府门传话") && !invalidDispatch(row)) {
        if (!row.pending || /^仅留名[｜|]/u.test(row.text)) addressDates.delete(row.name);
        else if (/^已留址[｜|]/u.test(row.text)) addressDates.set(row.name, clock);
      }
    }
  }
  for (let i = notes.length - 1; i >= 0; i--) {
    const text = notes[i]!;
    const row = matter(text);
    if (!row) continue;
    const stamp = stamps.get(text)?.pop();
    if (!stamp && excluded.has(text)) continue;
    if (latest.has(row.name)) continue;
    // Only the address establishes the relevant daytime window. Reporting
    // a name on a prior day cannot fix the delivery date of a later errand.
    const since = row.name.startsWith("府门传话") ? stamp && addressDates.get(row.name) : stamp?.clock;
    latest.set(row.name, { ...row, stamp, since });
  }
  return latest;
}

function appointment(value: string): StoryMoment | undefined {
  // Accept an exact time only. Do not convert broad labels like 下午 to 14:00.
  const match = /^(\d{1,2})-(\d{1,2})\s+(\d{1,2}:\d{2}|[子丑寅卯辰巳午未申酉戌亥][初正](?:[一二三]刻)?)$/u.exec(value);
  if (!match) return;
  const date = StoryDateSchema.safeParse({ year: 1649, month: Number(match[1]), day: Number(match[2]) });
  const minute_of_day = storyMinuteForLabel(match[3]!);
  if (date.success && minute_of_day !== undefined) return { date: date.data, minute_of_day };
}

// Earlier prompts contained sample notes. Neither an empty example nor an
// explicit denial of leaving an address is evidence that an errand exists.
function invalidDispatch(row: Note) {
  if (!row.pending || !/^(?:府门传话|散戏再约)/u.test(row.name)) return false;
  const [stage, ...rest] = row.text.split(/[｜|]/u);
  const detail = rest.join("｜").trim().replace(/[。！]$/u, "");
  if (!rest.length) return false;
  if (/^(?:原报处与进展|未尽之问|待填|说明|结果)?$/u.test(detail)) return true;
  return stage?.trim() === "已留址" &&
    /(?:别无传话往来|未留址|未留(?:下|过)?(?:地址|住处|去处)|没有留(?:下|过)?(?:地址|住处|去处))$/u.test(detail);
}

// Dispatch identities belong to the gate and theatre separately. A stage
// must be an explicit field of the adopted private note, never player text,
// a quoted example, or a word merely found in a discussion about the errand.
function journalEntries(ctx: StoryContext, notes: Map<string, Note>): EventEntry[] {
  const entries: EventEntry[] = [];
  for (const row of notes.values()) {
    if (invalidDispatch(row)) continue;
    const { name, text, pending, stamp, since } = row;
    const [stage, value, detail] = text.split(/[｜|]/u).map(s => s.trim());
    if (!value) continue;
    const meta = { matter_id: name, since, candidate_id: stamp?.candidate_id, latest: stamp?.clock };
    if (/^约见/u.test(name) && pending && stage === "已约" && detail) {
      const at = appointment(value);
      if (at) entries.push({ ...meta, kind: "appointment", stage: "agreed", at });
    }
    if (name === "献舞" && pending && stamp && compare(stamp.clock, storyMoment(2, 15, 18)) >= 0) {
      if (stage === "已登台") entries.push({ ...meta, kind: "dance", stage: "onstage" });
      if (stage === "留看") entries.push({ ...meta, kind: "dance", stage: "watching" });
      if (stage === "中断") entries.push({ ...meta, kind: "dance", stage: "interrupted" });
    }
    const kind = name.startsWith("府门传话") ? "gate" : name.startsWith("散戏再约") ? "theatre" : undefined;
    if (!kind) continue;
    if (kind === "theatre" && stamp && compare(stamp.clock, storyMoment(2, 14)) < 0) continue;
    // Legacy typed reports use their array index. New journal-only errands
    // have Chinese suffixes so neither a second trip nor a relay reuses it.
    const report = /^府门传话(\d+)$/u.exec(name);
    if (report && ctx.state.mansion?.gate_reports?.[Number(report[1])]?.participant === "zhiyou") {
      meta.matter_id = "gate:" + Number(report[1]);
    }
    if (pending) {
      if (kind === "gate" && stage === "仅留名") entries.push({ ...meta, kind, stage: "name_only" });
      if (kind === "gate" && stage === "已留址") entries.push({ ...meta, kind, stage: "reported" });
      if (kind === "theatre" && stage === "回府再想") entries.push({ ...meta, kind, stage: "thinking" });
      if (stage === "已托出") entries.push({ ...meta, kind, stage: "entrusted" });
      if (stage === "代收") entries.push({ ...meta, kind, stage: "intermediary" });
    } else if (stamp) {
      if (stage === "已送达") entries.push({ ...meta, kind, stage: "delivered" });
      if (stage === "扑空") entries.push({ ...meta, kind, stage: "missed" });
      if (stage === "取消") entries.push({ ...meta, kind, stage: "cancelled" });
    }
  }
  return entries;
}

// Dates in the third chapter are check windows. A missing milestone never
// creates a new event. D+n starts with the recorded onset, not the planned day.
function calendarChecks(ctx: StoryContext, now: StoryMoment, end: StoryMoment,
  entries: readonly EventEntry[]) {
  const checks: TimedCheck[] = [];
  const { state } = ctx;
  const flags = state.host?.story_flags;
  const query = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
  const inWard = isTempleRearHall(state.location, state.scene.location_label);
  const m = state.calendar?.milestones;
  const recorded = (at?: StoryMoment) => at && compare(at, now) <= 0 ? at : undefined;
  const add = (at: StoryMoment, kind: TimedCheck["check"]["kind"], source: string, window: string, choice = false) => {
    if (compare(at, end) <= 0) checks.push({ at, check: { kind, source, window, choice } });
  };
  const overlaps = (day: number, last = 23) => compare(storyMoment(2, day), end) <= 0 &&
    compare(now, last === 23 ? storyMoment(2, day + 1) : storyMoment(2, day, last + 1)) < 0;
  if (!flags?.includes("first_dream_done") && !recorded(m?.player_first_sleep) && ctx.command.command_type === "player_action" && /睡|歇下|就寝|合眼|安寝|安歇|躺下/u.test(query)) {
    add(now, "dream", "详本/10.md#first-sleep", "若首次睡实，依原稿接梦，明示跳梦才简述，停在梦醒。", true);
  }
  if (inWard) {
    const morning = { ...now, minute_of_day: 360 };
    const inspected = recorded(m?.observation_inspected);
    const next = now.minute_of_day >= 720 || (inspected && compareStoryDates(inspected.date, now.date) === 0);
    if (!next || compareStoryDates(end.date, now.date) > 0) {
      if (next) morning.date = addStoryDays(now.date, 1);
      add(morning, "ward", "常驻/2_世界与人物.md L40", "仍留观才查晨检。发现疹子先留行动机会，转送与取扇分查。", true);
    }
  }
  if (overlaps(12)) add(storyMoment(2, 12, 6), "calendar", "详本/12.md#fan-12",
    "十二日晨检后，按昨日是否丢扇、去向和约定核对取扇。");
  if (overlaps(12, 17) && state.location === "reception_shelter" && !recorded(m?.gu_fu_arranged)) {
    add(storyMoment(2, 12, 12), "calendar", "详本/12.md 十二日下午遇见顾福", "十二日下午仍在场院才核对顾福来访，答应与进城分记。", true);
  }
  const ritualDay = overlaps(13, 17) ? 13 : overlaps(14, 17) ? 14 : undefined;
  if (ritualDay) {
    add(storyMoment(2, ritualDay, 6), "calendar", "详本/14.md#ritual",
      "十三或十四白日，火德观法事只办一次。已办、取消或受阻依本局记录，已约照期，未定且无变故才在十四看戏前办。");
  }
  if (overlaps(14) && !entries.some(e => e.kind === "theatre")) {
    add(flags?.includes("theatre_done") ? now : storyMoment(2, 14, 16), "farewell", "常驻/4_春杏捎话.md#theatre-14",
      "若已散场，核对私谈停处、已有约及是否要回府再想。实际托出才有第二趟口信。");
  }
  if (flags?.includes("joint_deaths") || state.banquet_wine?.joint_deaths) return checks;
  if (overlaps(16) && recorded(m?.pianpian_cost_taken) && !recorded(m?.pianpian_illness_reported)) {
    add(storyMoment(2, 16, 6), "illness", "详本/16.md L7", "十六上午，按实际代价核对病情与报病，不从私召推定。");
  }
  if (overlaps(17) && !recorded(m?.laolintou_received_funds)) {
    add(storyMoment(2, 17), "calendar", "详本/16.md L8", "十七日，核对是否仍需托付香囊、是否碰面，盘缠与交付分记。");
  }
  if (overlaps(18) && recorded(m?.pianpian_illness_reported) && !recorded(m?.pianpian_courtyard_moved)) {
    add(storyMoment(2, 18, 6), "illness", "详本/16.md L9", "十八上午，迁院有实际交接才改墙缝去向。");
  }
  if (state.calendar && planPaused(state.calendar)) return checks;
  if (!m?.pianpian_original_action_completed && !m?.doduo_onset &&
      compare(end, storyMoment(2,15,20)) >= 0 && compare(now, storyMoment(2,17)) < 0)
    add(compare(now,storyMoment(2,15,20)) < 0 ? storyMoment(2,15,20) : now,"illness","原线十五夜","核实赴召是否完成，完成才记 pianpian_original_action_completed 和 onset_day。");
  const onset = recorded(m?.doduo_onset);
  if (!onset) {
    const day = state.host?.onset_day;
    if (day && overlaps(day)) add(storyMoment(2, day), "illness", "常驻/2_世界与人物.md L60", "原线预排起病日，核对病因和实际起病，未发生不得顺推。");
    if (!day && recorded(m?.pianpian_original_action_completed) && compare(now, storyMoment(2, 26)) < 0) {
      add(storyMoment(2, 18), "illness", "常驻/2_世界与人物.md L60", "若原线前提仍成立，先选定并记档二月十八至廿五间的起病日，实际起病才顺推。");
    }
    return checks;
  }
  for (const [offset, hour, line, label] of [
    [0, 0, 10, "核对调医与复诊"],
    [1, 0, 11, "核实已发生的情况，查发报与附报"],
    [4, 0, 12, "查实际得报及回令发出"],
    [7, 12, 13, "午后接令、傍晚传到和交接分记"],
    [8, 0, 14, "查新门规与春杏受讯，勿预填供词"],
    [10, 0, 15, "查供词、问话、加强看守与墙缝去向"],
    [12, 0, 16, "依病程查病亡、临丧及复核进度"],
  ] as const) {
    if (offset < compareStoryDates(now.date, onset.date) || offset > compareStoryDates(end.date, onset.date)) continue;
    const at = { date: addStoryDays(onset.date, offset), minute_of_day: hour * 60 };
    add(at, "illness", "详本/16.md L" + line, describeStoryMoment(at).lunar_date + "（实际起病后第" + offset + "日）" + label + "，以本局变化为准。");
  }
  return checks;
}

function previewMinutes(ctx: StoryContext) {
  if (ctx.command.command_type !== "player_action") return;
  // The horizon only chooses reminders. The proposal still has to supply
  // elapsed time, and a declared wait has its own hard budget.
  const text = ctx.command.payload.text;
  if (/后日|后天|两天后|隔两天/u.test(text)) return 48 * 60;
  if (/睡到|明日|明天|翌日|次日|天明|天亮|过夜/u.test(text)) return 24 * 60;
  return 120;
}

// At an already reached meeting place, a player can choose to keep waiting.
// This does not change the appointment, infer a no-show or authorize travel.
function chosenWait(ctx: StoryContext, now: StoryMoment, id: string): number {
  if (ctx.command.command_type !== "player_action" || ctx.fate || ctx.decision || ctx.fact_edit ||
      ctx.state.response_point.type !== "free_action") return 0;
  const plan = ctx.state.host?.appointments?.find(a => a.id === id);
  if (plan?.stage !== "agreed" || !plan.at || compare(plan.at, now) !== 0 ||
      !plan.place || plan.place !== ctx.state.scene.location_label) return 0;
  // The intent can be one beat in a longer action. Only a bounded pause
  // at the agreed place is allowed here, never a meeting or a no-show.
  const action = ctx.command.payload.text.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, " ");
  if (/不等|不再|不想|不愿|不打算|没等|未等|别等|无需|无须|放弃|离开|改约|取消|走开|若|假如|如果|是否|要不要|[?？]/u.test(action)) return 0;
  const waits = [...action.matchAll(/(?:等候|等待|等|候)(?:了|着)?(?:她|他|林?翩翩)?(?:了)?(一刻钟?|两刻钟?|半个时辰|[1-9]\d?分钟|一阵子?|一会儿?|片刻|一小会儿?)/gu)];
  const match = waits[0];
  if (waits.length !== 1 || !match) return 0;
  const before = action.slice(0, match.index).split(/[，,。！；\n]/u).at(-1)!;
  if (/不|没|未|别|让|叫|请|嘱|提醒|以为|听说|答应|已经|她在|他在|翩翩在/u.test(before) ||
      !/(?:^我?$|我|再|又|继续|原地|这里|这儿|留下|留在|仍|就地)/u.test(before)) return 0;
  const duration = match[1]!;
  if (duration.startsWith("半")) return 60;
  if (duration.startsWith("两")) return 30;
  if (duration.endsWith("分钟")) return Number.parseInt(duration, 10);
  return 15; // upper bound for 片刻 etc., not an automatic time advance
}

function appointmentBoundary(remaining: number) {
  const stop = remaining === 0
    ? "现在正是约定时刻。若约定尚无进展，只写当下可感的一瞬，ruling.minutes 必须为 0，停给玩家决定。"
    : "距约定还有 " + remaining + " 分钟。若约定尚无进展，正文最多写到约定时刻，ruling.minutes 不超过 " + remaining + "。";
  return stop + "实际会面才在 ruling.appointments 沿用原 id 记 met。玩家明确决定取消或双方改约时照实更新，不强迫赴约，不虚构失约。";
}

function privateInstructions(ctx: StoryContext, checks: ReturnType<typeof reviewEvents>) {
  const { state } = ctx;
  const rules: string[] = [];
  const has = (kind: TimedCheck["check"]["kind"]) => checks.some(c => c.kind === kind);
  if (checks.length) rules.push("只核对实际经过的节点。日程和原稿示例不作本局事实，前提未成立不建待办。未传到的事留在幕后。");
  if (ctx.command.command_type === "fast_forward" && checks.some(c => c.choice)) {
    rules.push("等候中遇到需要本人决定或答复的第一处就停下，不替玩家选择。");
  }
  if (has("gate") || state.location === "prince_residence_doorway") {
    rules.push("确在府门报名才记这趟差事，留名、留址、实际派人分开。");
  }
  if ((has("farewell") && state.host?.story_flags?.includes("theatre_done")) || checks.some(c => c.stage === "thinking")) {
    rules.push("散场已有约照原约。确有未尽私谈且她说要回府再想，才另记散戏再约，决定托出前不要派人。");
  }
  if (has("delivery") || has("relay")) {
    rules.push("只传这趟确实托付的内容。代收仍待转告，送达不等于应约，听到邀约后停等知宥作答。");
    if (has("delivery")) rules.push("从知宥本轮落座或停步之处接起，先核对来人从哪里走近。传话不另加赴约条件。只邀一人不代表要求他独自赴约，同行限制须有明嘱。");
    if (has("relay")) {
      rules.push("代收人在原报地点转告时，用其称谓单列对白，依本次代收原话，勿套用春杏亲自送话的示例。只打招呼、说有话相告，仍属代收。正文说出实质内容才在 dispatches 沿用核对栏的 matter_id 作 id，记 delivered。");
      if (checks.some(c => c.kind === "relay" && c.matter_id?.startsWith("gate:")) && state.mansion?.messages?.length) {
        rules.push("旧档府门差事的 kind 为 gate。按冒号后的序号找王府 messages 对应 report_index，掌柜在对白中逐字转告该条 word，不补来访时辰或知宥去向，不添两人的过往。");
      }
    }
  }
  if (has("dance")) rules.push("献辞与舞中往事仅给玩家看，知宥只知亲历或后来听说的部分。");
  return rules;
}

export async function trackEvents(ctx: StoryContext, manual: string, characters: string,
  selected: ManifestSelection["packs"] | ReturnType<typeof reviewManual> = reviewManual(ctx, manual, characters)) {
  const elapsed = previewMinutes(ctx);
  const window = eventWindow(ctx, elapsed);
  if (!window || ctx.story_version !== STORY_VERSION || ctx.state.ending?.outcome) {
    return { manual: selected, checks: [], guidance: [] };
  }
  // A hot edit may invalidate the slices but never the adopted calendar.
  const { now, end } = window;
  const entries = journalEntries(ctx, journal(ctx));
  const current = currentEntries(ctx, now, [], entries);
  const checks = reviewEvents(ctx, [], elapsed, {
    entries, checks: calendarChecks(ctx, now, end, [...current.values()]),
  });
  // Only for the wire budget. A stale, still-open entry may be helpful
  // context, but it must never hide an appointment the player can still keep.
  const pastMeetings = new Set([...current.values()].flatMap(e =>
    e.kind === "appointment" && e.stage !== "proposed" && compare(e.at, now) < 0 ? [e.matter_id] : []));
  const guidance = privateInstructions(ctx, checks);
  if (ctx.command.command_type === "player_action" && !ctx.decision && !ctx.fate) {
    const labels = [...new Set(ctx.command.payload.text.match(exactTime) ?? [])].slice(0, 4);
    if (labels.length) guidance.push("若需记录精确时刻，at.minute_of_day 换算为 " +
      labels.map(s => s + "=" + storyMinuteForLabel(s)).join("、") + "。仅供换算，不代表已约定或已到时。");
    const upcoming = [...current.values()].flatMap(e =>
      e.kind === "appointment" && e.stage === "agreed" && compare(e.at, now) >= 0 ? [e] : []);
    const remaining = Math.min(...upcoming.map(e => compare(e.at, now)));
    const wait = upcoming.length === 1 && remaining === 0 && chosenWait(ctx, now, upcoming[0]!.matter_id);
    if (wait) guidance.push("约定时刻已经到。玩家明确选择留在原地继续等候，若无新进展只写原地所见，ruling 只填 minutes，不超过 " + wait + "。不擅自判失约或会面。");
    else if (remaining <= 120) guidance.push(appointmentBoundary(remaining));
  }
  return { manual: selected, checks, guidance, pastMeetings };
}

type Blocks = Readonly<NarrativeProposal["blocks"]>;

const exactTime = /[子丑寅卯辰巳午未申酉戌亥](?:初|正)(?:[一二三]刻)?/gu;

// Correct a 初/正 conversion slip only. All three pieces of evidence must
// agree on one exact label. Never make an offer binding or change a date.
export function alignAppointmentMinute(ctx: StoryContext, blocks: Blocks, rule: HostChange) {
  const now = ctx.state.calendar?.clock;
  if (!now || ctx.command.command_type !== "player_action" || ctx.decision || ctx.fate || ctx.fact_edit ||
      rule.request_fate || rule.ending || rule.appointments?.length !== 1) return;
  const row = rule.appointments[0]!;
  if (row.stage !== "agreed" || !row.at || row.at_date ||
      compareStoryDates(row.at.date, now.date) !== 1) return;
  const speech = blocks.filter(b => b.kind === "dialogue");
  if (!speech.length || speech.some(b => b.speaker !== "pianpian")) return;
  const words = speech.map(b => b.text).join("。");
  const action = ctx.command.payload.text;
  const label = row.note.match(exactTime)?.[0];
  if (!label || label.startsWith("子") || !action.includes("明日" + label) || !words.includes(label) ||
      ![label+"便"+label, "好，明日"+label, "就定在"+label, "说定了，明日"+label].some(s => words.includes(s)) ||
      [action, words, row.note].some(s => (s.match(exactTime) ?? []).some(t => t !== label) ||
        /作罢|不行|改约|取消|推迟|提前|左右|前后|过后|之前|以后|大约|半刻|再议|未定|后日|[0-9]/u.test(s))) return;
  const minute = storyMinuteForLabel(label);
  if (minute === undefined || Math.abs(row.at.minute_of_day - minute) !== 60 ||
      traditionalTime(row.at.minute_of_day)[0] !== label[0]) return;
  row.at.minute_of_day = minute;
  return true;
}
const shortName = (item: EventEntry) => item.matter_id.replace(/^gate:/u, "府门传话");
const intermediary = /^(掌柜|店家|小二|店小二|门房)$/u;

// Only the matching speaker at the registered address can release an
// entrusted message. A new fact or a different errand cannot release it.
export function witnessedRelays(ctx: StoryContext, changes: readonly HostChange[], { blocks, events }: NarrativeProposal) {
  const atAddress = (place: string) => ctx.state.scene.location_label.includes(place) ||
    changes.some(c => c.location_label?.includes(place));
  // One speaker may spread a sentence over several blocks. Never assemble
  // a witnessed message from a bystander's reply or the narrator's prose.
  const speech = new Map<string, string>();
  for (const b of blocks) {
    if (b.kind !== "dialogue" || !b.speaker || (b.speaker !== "春杏" && !intermediary.test(b.speaker))) continue;
    speech.set(b.speaker, (speech.get(b.speaker) ?? "") + unpunctuated(b.text));
  }
  const relayed = [...speech].flatMap(([speaker, line]) => intermediary.test(speaker) ? [line] : []);
  const heard = (stage: "intermediary" | "entrusted", message: string) => {
    const quote = unpunctuated(message);
    return !!quote && (stage === "intermediary" ? relayed.some(line => line.includes(quote))
      : !!speech.get("春杏")?.includes(quote));
  };
  // A paraphrase may settle an errand, but only a complete quotation can
  // release its exact text. Check each envelope separately, so a greeting
  // at the right inn cannot close every pending relay there.
  const retold = (message?: string) => {
    if (!message) return relayed.some(Boolean);
    if (heard("intermediary", message)) return true;
    // Do not let an address shared by every message to the same recipient
    // count as content. Match within phrases, not across removed words.
    const body = message.replace(/\p{Script=Han}?(?:公子|先生|小姐|姑娘|夫人|老爷|大人|少爷|官人|客官|掌柜|小哥)/gu, " ");
    for (const [, pair] of body.matchAll(/(?=([\p{L}\p{N}]{2}))/gu)) {
      if (relayed.some(line => line.includes(pair!))) return true;
    }
    return false;
  };
  const delivered = new Map(changes.flatMap(c => c.dispatches ?? []).map(d => [d.id, d]));
  // An unrelated remark elsewhere cannot close an intermediary's errand,
  // even when a paraphrase did not trip the verbatim disclosure check.
  for (const item of ctx.state.host?.dispatches ?? []) {
    const update = delivered.get(item.id);
    if (item.stage === "intermediary" && update?.kind === item.kind && update.stage === "delivered" &&
        (!retold(item.summary) || (item.place && !atAddress(item.place)))) return;
  }
  const relays = (ctx.state.host?.dispatches ?? []).flatMap(item => {
    const update = delivered.get(item.id);
    if (update?.stage !== "delivered" || update.kind !== item.kind || !item.summary ||
        (item.stage !== "intermediary" && item.stage !== "entrusted")) return [];
    if ((item.stage === "intermediary" && !item.place) || (item.place && !atAddress(item.place))) return [];
    return heard(item.stage, item.summary) ? [item.summary] : [];
  });
  const mansion = ctx.state.mansion;
  if (!mansion?.messages?.length) return relays;
  const window = eventWindow(ctx);
  if (!window) return relays;
  // The legacy event has no report id. Match it only to one pending errand.
  const legacy = new Set(events.flatMap(e => e.type === "mansion_message" && e.outcome === "delivered" ? [e.word] : []));
  const latest = [...new Map(mansion.messages.filter(m => compare(m.at, window.now) <= 0).map(m => [m.report_index, m])).values()];
  const pending = latest.filter(m => m.outcome === "entrusted" || m.outcome === "intermediary");
  if (!mansion.gate_reports?.length) {
    // Older addressless saves can pair a direct delivery with an exact
    // received fact. Never apply this fallback to a registered errand.
    return relays.concat(pending.filter(m => m.outcome === "entrusted" && changes.some(c => c.facts?.includes(m.word)) &&
      (heard("entrusted", m.word) || blocks.some(b => b.kind === "narration" &&
        /给你捎了话|向你转告/u.test(b.text) && b.text.includes(m.word)))).map(m => m.word));
  }
  const updates = new Map(changes.flatMap(c => c.notes ?? []).map(matter).filter(n => !!n).map(n => [n.name, n]));
  if (!pending.length || (!updates.size && !delivered.size && !legacy.size)) return relays;
  const active = currentEntries(ctx, window.now, [], journalEntries(ctx, journal(ctx)));
  for (const m of pending) {
    const report = mansion.gate_reports?.[m.report_index];
    const item = active.get("gate/gate:" + m.report_index);
    if (!item || (item.stage !== "entrusted" && item.stage !== "intermediary") || item.stage !== m.outcome ||
        !item.latest || compare(m.at, item.latest) !== 0 || !report?.address) continue;
    const update = updates.get(shortName(item));
    const dispatch = delivered.get(item.matter_id);
    const recorded = dispatch ? dispatch.kind === "gate" && dispatch.stage === "delivered"
      : update ? !update.pending && /^已送达[｜|]/u.test(update.text)
      : legacy.has(m.word) && pending.filter(other => other.word === m.word).length === 1;
    if (!recorded) continue;
    if (item.stage === "intermediary" && (!atAddress(report.address) || !retold(m.word))) return;
    if (atAddress(report.address) && heard(item.stage, m.word)) relays.push(m.word);
  }
  return relays;
}

// Only the manuscript's extra clause about a personal visit is a hard
// boundary. A paraphrase or a question following the invitation is fine.
function checkRetelling(ctx: StoryContext, current: Map<string, EventEntry>, updates: Map<string, Note>,
  dispatches: Map<string, NonNullable<HostChange["dispatches"]>[number]>, blocks: Blocks) {
  const sample = /(?:当年|以前|从前|江南|扬州).{0,14}(?:听过|看过|同看|同听)/u;
  const spoken = blocks.filter(b => b.kind === "dialogue" && (!b.speaker || intermediary.test(b.speaker)) &&
    /唱|戏|转告|捎话|鸣玉园|荆轲|江南/u.test(b.text) && sample.test(b.text));
  if (!spoken.length) return;
  const pending = [...current.values()].filter(item => item.stage === "intermediary");
  const deliveries = pending.filter(item => {
    const dispatch = dispatches.get(item.kind + "/" + item.matter_id);
    if (dispatch) return dispatch.stage === "delivered";
    const note = updates.get(shortName(item));
    return note && !note.pending && /^已送达[｜|]/u.test(note.text);
  });
  // A missing or mis-keyed update must not license the sample either.
  // Require a uniquely attributable relay at the address, with the play's
  // actual title in both the adopted message and the reported speech.
  const candidates = (deliveries.length ? deliveries : pending).flatMap(item => {
    const saved = ctx.state.host?.dispatches?.find(d => d.id === item.matter_id && d.kind === item.kind);
    const old = ctx.state.mansion?.messages?.find(m => item.matter_id === "gate:" + m.report_index &&
      m.outcome === "intermediary" && item.latest && compare(m.at, item.latest) === 0);
    const source = saved?.summary ?? old?.word;
    if (!source) return [];
    if (deliveries.length === 1) return [source];
    const place = saved?.place ?? (old && ctx.state.mansion?.gate_reports?.[old.report_index]?.address);
    const title = /《([^》]+)》/u.exec(source)?.[1];
    return place && ctx.state.scene.location_label.includes(place) && title &&
      spoken.some(b => b.text.includes(title) && /她说|姑娘说|捎话|转告|原话|托我|请您|请你/u.test(b.text)) ? [source] : [];
  });
  if (candidates.length === 1 && !sample.test(candidates[0]!)) {
    return "代收的口信里没有当年一起看戏的内容。照这趟代收原话传达，勿套用原稿示例。";
  }
}

/** Check proposed elapsed time before approval. Neither crossing a date nor
 *  receiving a note counts as accepting, attending or failing an invitation.
 *  The host may shorten the turn or report a still-open, obstructed errand. */
export function checkEventAdvance(ctx: StoryContext, elapsedMinutes: number, notes: readonly string[] = [],
  blocks: Blocks = [], changes: Pick<HostChange, "appointments" | "dispatches"> & { timeOnly?: boolean } = {}) {
  if (ctx.story_version !== STORY_VERSION || ctx.state.ending?.outcome) return;
  if (!elapsedMinutes && !changes.appointments?.length && !notes.length && !changes.dispatches?.length &&
      !ctx.state.mansion?.messages?.length && !ctx.state.host?.dispatches?.some(d => d.stage === "intermediary")) return;
  const window = eventWindow(ctx, elapsedMinutes);
  if (!window) return;
  const { now, end } = window;
  for (const entry of changes.appointments ?? []) {
    if (entry.stage !== "met") continue;
    const prior = ctx.state.host?.appointments?.find(a => a.id === entry.id);
    let date = prior?.at?.date ?? prior?.at_date ?? entry.at?.date ?? entry.at_date;
    if (!date && prior) {
      if (/次日|明日/u.test(prior.note)) date = addStoryDays(prior.updated_clock.date, 1);
      else {
        const days = "一二三四五六七八九";
        const m = /([二三23])月(初十|三十|[二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九]|\d{1,2})/u.exec(prior.note);
        if (m) {
          const day = Number(m[2]) || (/^三十/u.test(m[2]!) ? 30 : /^(二十|廿)/u.test(m[2]!) ? 20 : /^初?十/u.test(m[2]!) ? 10 : 0) + days.indexOf(m[2]!.at(-1)!) + 1;
          const parsed = StoryDateSchema.safeParse({ year: 1649, month: /二|2/u.test(m[1]!) ? 2 : 3, day });
          if (parsed.success) date = parsed.data;
        }
      }
    }
    const scene = [entry.note,...blocks.map(b => b.text)].join("");
    if (/未见到|没见到|尚未见面|未碰面|未赴约|尚未见到|未见其人|人还没来|未见人/u.test(scene)) return "尚未见到人，撤回 met。";
    if (date && compareStoryDates(end.date,date) < 0 &&
        !/提前|改约|改到今|先去见|不等到/u.test(scene + (ctx.command.command_type === "player_action" ? ctx.command.payload.text : "")))
      return "约定日未到，请同步校正 minutes 或撤回 met。";
  }
  const saved = journal(ctx);
  const updates = new Map<string, Note>();
  for (const note of notes) {
    const row = matter(note);
    if (row && /^(?:府门传话|散戏再约)/u.test(row.name) &&
        (row.pending ? /^已送达[｜|]/u : /^(?:代收|已托出)[｜|]/u).test(row.text)) {
      return "传话状态和私记标记不一致。用 dispatches 记录实际进展，托出、代收、送达及接受邀约分开。";
    }
    if (row && invalidDispatch(row)) {
      return "私记里的传话前提未成立或仍是占位文字。请撤掉空待办，只保留本局实际发生的事，不为补齐记录添加剧情。";
    }
    if (row) updates.set(row.name, row);
  }
  // Only a new exact time at or after the turn's start can supersede an
  // appointment during this advance. Apply the last revision for each id.
  const revised = new Map(journalEntries(ctx, updates)
    .flatMap(e => e.kind === "appointment" ? [[e.matter_id, e.at] as const] : []));
  const current = currentEntries(ctx, now, [], journalEntries(ctx, saved));
  const appointments = new Map(changes.appointments?.map(a => [a.id, a]));
  for (const { id, stage, at } of appointments.values()) {
    if (stage === "agreed" && at && compare(at, now) >= 0) {
      current.set("appointment/" + id, { kind: "appointment", matter_id: id, stage, at });
    }
  }
  const dispatches = new Map(changes.dispatches?.map(d => [d.kind + "/" + d.id, d]));
  if (blocks.length) {
    const issue = checkRetelling(ctx, current, updates, dispatches, blocks);
    if (issue) return issue;
  }
  for (const item of current.values()) {
    const name = shortName(item);
    const update = updates.get(name);
    if (item.kind === "appointment" && item.stage === "agreed") {
      const change = appointments.get(item.matter_id);
      if (change && change.stage !== "agreed") continue;
      const structured = ctx.state.host?.appointments?.some(a => a.id === item.matter_id);
      const revision = !structured && !change && update ? revised.get(name) : item.at;
      const at = revision && compare(revision, now) < 0 ? item.at : revision;
      if (at && compare(now, at) <= 0 && compare(end, at) > 0) {
        const wait = chosenWait(ctx, now, item.matter_id);
        if (changes.timeOnly && !change && !update && wait > 0 && elapsedMinutes <= wait && compare(at, now) === 0 &&
            blocks.length && blocks.every(b => b.kind === "narration") && !notes.length &&
            !changes.dispatches?.length && !changes.appointments?.length &&
            ![...current.values()].some(e => e !== item && e.kind === "appointment" && e.stage === "agreed" && compare(e.at,now) === 0)) continue;
        return "将越过已约时辰。" + appointmentBoundary(compare(at, now)) +
          "请停在决定点，或在 appointments 同名更新「" + item.matter_id + "」的实际进展，不替玩家赴约或判失约。" + JSON.stringify({ id: item.matter_id, stage:item.stage, now, at, appointments:changes.appointments ?? [] });
      }
      continue;
    }
    if (item.stage !== "entrusted") continue;
    const delivery = dispatches.get(item.kind + "/" + item.matter_id);
    if (delivery && ["intermediary", "delivered", "missed", "cancelled"].includes(delivery.stage)) continue;
    const structured = ctx.state.host?.dispatches?.some(d => d.id === item.matter_id);
    if (!structured && !delivery && update && (!update.pending || update.text !== saved.get(name)?.text)) continue;
    const day = item.kind === "theatre" ? 14 : gateAfternoon(item);
    if (!day || !item.since || compareStoryDates(now.date, storyMoment(2, day).date) !== 0 ||
        compareStoryDates(end.date, now.date) <= 0) continue;
    return "次日前先查受托口信「" + item.matter_id + "」。需要本人作答即停，否则在 dispatches 同名更新这趟进展，代收不等同送达。";
  }
}
