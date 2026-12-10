import type { WorldState } from "@xueluo/contracts/internal";
import { compareStoryMoments, getStoryMoment, nextCalendarDeadline, storyMoment } from "./calendar.js";

// A long request is split at the next potential decision and at the supported duration.
const maxSegmentMinutes = 10_080;
export const maxPlayerActionMinutes = 1440;
const lastMinute = { ...storyMoment(12, 30), minute_of_day: 1439 };
const dawn = 6 * 60;

export function minutesUntilDawn(minuteOfDay: number): number {
  const minutes = dawn - minuteOfDay;
  return minutes > 0 ? minutes : minutes + 1440;
}

const explicitOvernight = /睡到(?:天亮|清晨|次日|次晨)|(?:睡|歇)(?:上|了)?一夜|过夜/u;
const sleepAction = /睡下|睡去|睡着|睡觉|入睡|安歇|歇下|入梦|就寝/u;
const briefSleep = /小睡|打个盹|睡(?:一|小)?会儿/u;
const deniesSleep = /(?:不|别|莫)(?:想|打算|急着|必|能)?(?:先)?(?:睡|歇|休息|安歇|过夜|住下)/u;
const asksAboutSleep = /[?？]|^(?:若|如果|倘若|假如)|(?:要不要|能否|能不能|可否|是否|可不可以|(?:哪[里儿]|何处)(?:有|可以|能))/u;
const lodgingAction = /投店|落脚|住下/u;
const lodgingPlace = /客[店栈]|旅店|找.{0,3}(?:店|住处)|投店/u;

export function playerSleepAuthorization(text: string, minuteOfDay: number): "sleep" | "overnight" | undefined {
  if (deniesSleep.test(text)) return;
  const clauses = text.split(/[，。；！\n]/u).map(part => part.trim()).filter(part => part && !asksAboutSleep.test(part));
  if (clauses.some(part => explicitOvernight.test(part))) return "overnight";
  if (clauses.some(part => briefSleep.test(part))) return "sleep";
  const settlingIn = clauses.some(part => lodgingAction.test(part)) &&
    (clauses.some(part => lodgingPlace.test(part)) || clauses.some(part => /投店|落脚(?:歇息|休息)/u.test(part)));
  const goingToSleep = clauses.some(part => sleepAction.test(part) ||
    /(?:回房|回客[栈店]|投店|落脚|住下)\s*(?:再|便|就)?(?:歇下|歇息|休息)/u.test(part));
  // Settling into lodgings authorizes night rest once the evening has begun, not a nap at any hour.
  if ((minuteOfDay >= 1080 || minuteOfDay < dawn) && (settlingIn || goingToSleep)) return "overnight";
  return goingToSleep ? "sleep" : undefined;
}

// Match only direct narration of the player actually going to sleep.
export function narratesPlayerSleep(text: string): boolean {
  return /(?:^|[。！？\n])\s*你(?:才|这才|便|于是|随后|终于|回房|和衣|合衣|吹灯|上床|倒头|躺下)*(?:睡下|睡去|睡着|睡到|沉沉睡去|入睡|歇下)(?![的前后时])/u.test(text);
}

function canAdvanceClock(state: WorldState): boolean {
  if (state.intro_pending || state.mansion?.chase?.status === "active" || state.ending?.outcome || state.ending?.zhiyou_alive === false ||
      state.ending?.health === "dead") return false;
  try { return compareStoryMoments(lastMinute, getStoryMoment(state)) > 0; }
  catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

function isFastForwardResponsePoint(state: WorldState): boolean {
  return state.response_point.type === "free_action" || state.response_point.type === "continue_allowed";
}

export function canFastForward(state: WorldState): boolean {
  return isFastForwardResponsePoint(state) && canAdvanceClock(state);
}

function minutesUntilStop(state: WorldState, requested: number): number {
  const clock = getStoryMoment(state);
  const deadline = nextCalendarDeadline(state);
  const minutesLeft = compareStoryMoments(lastMinute, clock);
  const toOpportunity = deadline ? compareStoryMoments(deadline.due, clock) : minutesLeft;
  return Math.min(requested, minutesLeft, toOpportunity);
}

export function fastForwardBudget(state: WorldState, requested: number): number {
  if (!Number.isSafeInteger(requested) || requested <= 0 || !canFastForward(state)) return 0;
  return minutesUntilStop(state, Math.min(requested, maxSegmentMinutes));
}
