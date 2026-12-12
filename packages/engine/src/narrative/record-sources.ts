import type { StoryContext } from "@xueluo/contracts/internal";
import { compareStoryDates, compareStoryMoments, describeStoryMoment, getStoryMoment } from "../domain/story-clock.js";
import { recordedTime } from "./continuity.js";

// Some hosts echo (or estimate) the request's timestamp on a new note.
// Remove just that wire prefix. Only the committed clock can date the record.
const stamp = /^【[正一二三四五六七八九十冬腊]{1,2}月[初一二三四五六七八九十廿]{1,3} [子丑寅卯辰巳午未申酉戌亥](?:初|正)(?:[一二三]刻)?后?\(约?\d{1,2}:\d{2}\)轮末记(?:·已跨\d{1,3}日)?(?:·(?:主持私记|知宥与[\p{Script=Han}A-Za-z0-9_-]{1,128}|[\p{Script=Han}A-Za-z0-9_-]{1,128}所知))?】\s*(?=\S)/u;

export function withoutRecordStamp(text: string) {
  const labeled = text.replace(/^【连续\d{1,4}条同文，末条】/u, "");
  return stamp.test(labeled) ? labeled.replace(stamp, "") : text;
}

interface Windows {
  player: string[];
  shared: string[];
  witnessed: string[];
  guard: string[];
  others: string[];
  notes: string[];
}

// Label only exact entries already selected for this request. Notes can repeat,
// so consume their slots backwards. Knowledge lists keep the latest record of
// a string. Neither the end-of-turn location nor the wording proves a witness.
export function labelRecords(ctx: StoryContext, windows: Windows, budget: number) {
  const times = ctx.record_times !== false;
  const owners = ctx.witness_sources !== false;
  if (!ctx.history_moments?.length || !budget || (!times && !owners)) return;
  const adopted = new Set(ctx.history.filter(b => b.kind !== "ooc_answer" && b.kind !== "ooc_question")
    .map(b => b.candidate_id));
  const now = getStoryMoment(ctx.state);
  // Count calendar boundaries, not hours slept or how long a scene lasted.
  // A date is eligible only if this branch actually recorded a turn on it.
  let intervals: Record<string, number> | undefined;
  if (times) {
    const dates = new Map<string, number>();
    for (let i = ctx.history_moments.length - 1; i >= 0 && dates.size < 3; i--) {
      const { candidate_id, clock } = ctx.history_moments[i]!;
      const distance = compareStoryDates(now.date, clock.date);
      if (distance > 0 && adopted.has(candidate_id)) {
        dates.set(describeStoryMoment(clock).lunar_date.replace(/^顺治六年/u, ""), distance);
      }
    }
    const extra = Object.fromEntries(dates);
    const cost = JSON.stringify({ "至今跨夜数（以子正换日）": extra }).length - 1;
    if (dates.size && cost <= budget) {
      intervals = extra;
      budget -= cost;
    }
  }
  const positions = new Map<string[], Map<string, number[]>>();
  for (const lines of Object.values(windows) as string[][]) {
    const slots = new Map<string, number[]>();
    lines.forEach((line, i) => {
      if (!slots.has(line)) slots.set(line, []);
      slots.get(line)!.push(i);
    });
    positions.set(lines, slots);
  }
  for (let i = ctx.history_moments.length - 1; i >= 0 && budget > 0; i--) {
    const { candidate_id, records, clock } = ctx.history_moments[i]!;
    if (!records?.length || !adopted.has(candidate_id) || compareStoryMoments(clock, now) > 0) continue;
    const date = describeStoryMoment(clock).lunar_date.replace(/^顺治六年/u, "");
    const days = compareStoryDates(now.date, clock.date);
    const time = times ? date + " " + recordedTime(clock.minute_of_day) + "轮末记" + (days ? "·已跨" + days + "日" : "") : "";
    const mark = (lines: string[], text: string, owner: string) => {
      const slot = positions.get(lines)?.get(text)?.pop();
      if (slot === undefined) return;
      const prefix = "【" + [time, owners && owner].filter(Boolean).join("·") + "】";
      if (prefix.length > budget) return;
      lines[slot] = prefix + text;
      budget -= prefix.length;
    };
    for (let r = records.length - 1; r >= 0; r--) {
      const record = records[r]!;
      for (const { npc, fact, shared } of [...(record.memories ?? [])].reverse()) {
        const name = npc === "pianpian" ? "翩翩" : npc === "guard" ? "守卫" : npc;
        const owner = shared ? "知宥与" + name : name + "所知";
        if (npc === "pianpian") mark(windows.witnessed, fact, owner);
        else if (npc === "guard") mark(windows.guard, fact, owner);
        else mark(windows.others, npc + "：" + fact, owner);
        if (shared) mark(windows.shared, fact, owner);
      }
      for (const fact of record.facts ?? []) mark(windows.player, fact, "知宥所知");
      for (const note of record.notes ?? []) mark(windows.notes, note, "主持私记");
    }
  }
  return intervals;
}
