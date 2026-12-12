import { STORY_MONTH_LENGTHS, StoryDateSchema, StoryMomentSchema } from "@xueluo/contracts/internal";
import type { StoryDate, StoryMoment, WorldState } from "@xueluo/contracts/internal";

const minutesPerDay = 1440;
const hourBranches = "子丑寅卯辰巳午未申酉戌亥";
const quarters = ["", "一刻", "二刻", "三刻"] as const;

// Display the quarter already reached. 子初 (23:00) and 子正 (00:00)
// straddle midnight, but only addStoryMinutes can advance the calendar.
export function traditionalTime(minuteOfDay: number): string {
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= minutesPerDay) {
    throw new RangeError("Invalid story minute");
  }
  const hour = Math.floor(minuteOfDay / 60);
  const branch = hourBranches[Math.floor((hour + 1) / 2) % 12]!;
  return branch + (hour % 2 ? "初" : "正") + quarters[Math.floor(minuteOfDay % 60 / 15)]!;
}

export function describeTraditionalMoment(moment: StoryMoment): string {
  return describeStoryMoment(moment).lunar_date + " " + traditionalTime(moment.minute_of_day);
}

const months = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
const digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
const days = Array.from({ length: 30 }, (_, index) => {
  const day = index + 1;
  if (day <= 10) return "初" + digits[day];
  if (day < 20) return "十" + digits[day - 10];
  if (day === 20) return "二十";
  if (day < 30) return "廿" + digits[day - 20];
  return "三十";
});
const startMinutes: Record<string, number> = {
  凌晨: 0, 夜半: 0, 清早: 360, 清晨: 360, 黎明: 360, 早晨: 420, 上午: 540, 白日: 540,
  近午: 660, 正午: 720, 中午: 720, 午后: 840, 下午: 840, 日斜: 960,
  黄昏: 1080, 傍晚: 1080, 日落: 1080, 晚上: 1200, 夜: 1200, 夜里: 1200, 夜间: 1200, 深夜: 1320,
};

// The workbench accepts only unambiguous quarter marks, using the same labels as play.
const traditionalMinutes = new Map(Array.from({ length: 96 }, (_, index) =>
  [traditionalTime(index * 15), index * 15] as const));

export function storyMinuteForLabel(label: string): number | undefined {
  if (Object.hasOwn(startMinutes, label)) return startMinutes[label];
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(label);
  if (time) return Number(time[1]) * 60 + Number(time[2]);
  return traditionalMinutes.get(label);
}

export const storyDate = (month: number, day: number): StoryDate => StoryDateSchema.parse({ year: 1649, month, day });
export const storyMoment = (month: number, day: number, hour = 0): StoryMoment =>
  StoryMomentSchema.parse({ date: storyDate(month, day), minute_of_day: hour * 60 });

function ordinal(date: StoryDate): number {
  const valid = StoryDateSchema.parse(date);
  return STORY_MONTH_LENGTHS.slice(0, valid.month - 1).reduce((sum: number, days) => sum + days, 0) + valid.day - 1;
}

function fromOrdinal(count: number): StoryDate {
  if (!Number.isInteger(count) || count < 0) throw new RangeError("Unsupported story date");
  for (const [index, available] of STORY_MONTH_LENGTHS.entries()) {
    if (count < available) return storyDate(index + 1, count + 1);
    count -= available;
  }
  throw new RangeError("Story time is outside the supported lunar year");
}

export const compareStoryDates = (left: StoryDate, right: StoryDate): number => ordinal(left) - ordinal(right);
export const compareStoryMoments = (left: StoryMoment, right: StoryMoment): number =>
  compareStoryDates(left.date, right.date) * minutesPerDay + left.minute_of_day - right.minute_of_day;
export const addStoryDays = (date: StoryDate, days: number): StoryDate => fromOrdinal(ordinal(date) + days);
export function addStoryMinutes(moment: StoryMoment, minutes: number): StoryMoment {
  if (!Number.isSafeInteger(minutes)) throw new RangeError("Invalid story duration");
  const total = moment.minute_of_day + minutes;
  const day = Math.floor(total / minutesPerDay);
  return { date: addStoryDays(moment.date, day), minute_of_day: total - day * minutesPerDay };
}

function parseDateLabel(label: string): StoryDate | undefined {
  const date = /^(?:顺治六年)?([正一二三四五六七八九十腊]+)月([初一二三四五六七八九十廿]+)$/u.exec(label);
  const month = date?.[1] === "一" ? 1 : date?.[1] === "腊" ? 12 : months.indexOf(date?.[1] ?? "") + 1;
  const dayText = date?.[2]?.replace(/^二十([一二三四五六七八九])$/u, "廿$1") ?? "";
  const day = days.indexOf(dayText) + 1;
  const parsed = StoryDateSchema.safeParse({ year: 1649, month, day });
  return parsed.success ? parsed.data : undefined;
}

function legacyMoment(state: WorldState): StoryMoment {
  const date = parseDateLabel(state.scene.lunar_date);
  const minute = storyMinuteForLabel(state.scene.time_of_day);
  if (!date || minute === undefined) throw new RangeError("Unrecognized saved lunar clock");
  return addStoryMinutes({ date, minute_of_day: minute }, state.elapsed_minutes);
}

/** Old reducers kept the scene label as their anchor and only accumulated elapsed minutes. */
export function getStoryMoment(state: WorldState): StoryMoment {
  return state.calendar?.clock ?? legacyMoment(state);
}

function timeLabel(minute: number): string {
  if (minute < 360) return "凌晨";
  if (minute < 480) return "清晨";
  if (minute < 720) return "上午";
  if (minute < 780) return "正午";
  if (minute < 1080) return "午后";
  if (minute < 1200) return "傍晚";
  if (minute < 1320) return "夜里";
  return "深夜";
}

export function describeStoryMoment(moment: StoryMoment) {
  return {
    lunar_date: `顺治六年${months[moment.date.month - 1]}月${days[moment.date.day - 1]}`,
    time_of_day: timeLabel(moment.minute_of_day),
  };
}
