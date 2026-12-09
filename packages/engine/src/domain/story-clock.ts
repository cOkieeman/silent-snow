import { STORY_MONTH_LENGTHS, StoryDateSchema, StoryMomentSchema } from "@xueluo/contracts/internal";
import type { StoryDate, StoryMoment, WorldState } from "@xueluo/contracts/internal";

const minutesPerDay = 1440;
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

export function storyMinuteForLabel(label: string): number | undefined {
  if (Object.hasOwn(startMinutes, label)) return startMinutes[label];
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(label);
  if (time) return Number(time[1]) * 60 + Number(time[2]);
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

const periods: Record<string, readonly [number, number]> = {
  凌晨: [0, 360], 天亮: [360, 480], 黎明: [360, 480], 清晨: [360, 480], 清早: [360, 480], 早晨: [360, 540], 早上: [360, 720],
  上午: [480, 720], 正午: [720, 780], 中午: [720, 780], 午后: [780, 1080], 下午: [780, 1080],
  傍晚: [1080, 1200], 黄昏: [1080, 1200], 夜里: [1200, 1440], 晚上: [1080, 1440], 入夜: [1200, 1440], 深夜: [1320, 1440],
};
const periodPattern = Object.keys(periods).join("|");
const explicitClock = new RegExp(
  "^\\s*(?:【|〔)?(?:这时已是|时候已到|到了|转眼已是|已是|已到|是)?((?:顺治六年)?[正一二三四五六七八九十腊]+月[初一二三四五六七八九十廿]+)日?的?[，、 ]*(" +
  periodPattern + ")?(?=$|[。！，、\\s】〕]|你|他|她)", "u",
);
const nextDay = /^(?:一夜(?:过去|过后)|过了(?:这)?一夜|翌日|次日|次晨|第二天|你(?:一觉)?睡到(?:天亮|次日|次晨)|你醒来时，天(?:已经|已)?亮)/u;
const dawnWaking = /^(?:不知(?:道)?睡了多久[，、]\s*)?你(?:是)?被.{0,18}(?:灰白(?:的)?天光|晨光|曙光).{0,5}照醒/u;
const changedPeriod = new RegExp("^(?:终于到了|等到|已经到了|不觉已是|天色已到|到了|已是)(" + periodPattern + ")(?=$|[，。！、]|了)", "u");
// Ordered by start time within a civil day: 丑 starts at 01:00, 子 at 23:00.
const hourNames = "丑寅卯辰巳午未申酉戌亥子";
const approachingHour = new RegExp(`^(?:约莫|约摸)?(?:将近([${hourNames}])时|([${hourNames}])时将到)(?=$|[，、\\s])`, "u");

/** Check explicit narration of the present clock, leaving dialogue, memories and intentions alone. */
export function storyTimeMismatch(blocks: readonly { kind: string; text: string }[], from: StoryMoment, to: StoryMoment) {
  let ahead = false;
  let finalNewPeriodEnd: StoryMoment | undefined;
  for (const block of blocks) {
    if (block.kind !== "narration") continue;
    for (const line of block.text.split(/[。！？\n]/u)) {
      const sentence = line.trim().replace(/^[-—–]+\s*/u, "");
      const explicit = explicitClock.exec(sentence);
      const advanced = changedPeriod.exec(sentence);
      const relativeDay = nextDay.exec(sentence);
      const dayPrefix = explicit?.[0] ?? relativeDay?.[0];
      const hourClause = dayPrefix ? sentence.slice(dayPrefix.length).replace(/^[，、\s]+/u, "") : sentence;
      const approaching = approachingHour.exec(hourClause);
      let date = from.date;
      let period = advanced?.[1];
      if (explicit) {
        const parsed = parseDateLabel(explicit[1]!);
        if (!parsed) continue;
        date = parsed;
        period = explicit[2];
      } else if (relativeDay || dawnWaking.test(sentence)) {
        if (/^(?:翌日|次日|第二天)(?:的|若|再|还|仍可|便可|要|可以|得|见|来|一早见)/u.test(sentence)) continue;
        date = addStoryDays(from.date, from.minute_of_day < 360 && !/^(?:次日|翌日|第二天)/u.test(sentence) ? 0 : 1);
        period = /午后|下午/u.test(sentence) ? "午后" : "清晨";
      } else if (!advanced && !approaching) continue;
      const hourStart = approaching ? 60 + hourNames.indexOf((approaching[1] ?? approaching[2])!) * 120 : 0;
      const [start, end] = approaching ? [hourStart - 30, hourStart + 1] : period ? periods[period]! : [0, 1440];
      if ((advanced || approaching) && !explicit && !relativeDay && end <= from.minute_of_day) {
        if (approaching) {
          // An undated hour could refer to either day. Choose the window closest to the recorded turn.
          const sinceEarlierWindow = from.minute_of_day - (end - 1);
          const untilNextWindow = minutesPerDay + compareStoryMoments({ date, minute_of_day: start }, to);
          if (sinceEarlierWindow <= untilNextWindow) return "backward";
        }
        date = addStoryDays(from.date, 1);
      }
      if (compareStoryMoments({ date, minute_of_day: end - 1 }, from) < 0) return "backward";
      const began = { date, minute_of_day: start };
      if (compareStoryMoments(began, to) > 0) ahead = true;
      if (compareStoryMoments(began, from) > 0) {
        finalNewPeriodEnd = period || approaching ? { date, minute_of_day: end - 1 } : undefined;
      }
    }
  }
  if (ahead) return "ahead";
  if (finalNewPeriodEnd && compareStoryMoments(to, finalNewPeriodEnd) > 0) return "overshot";
}
