import type { WorldState } from "@xueluo/contracts/internal";
import { compareStoryMoments, getStoryMoment, storyMoment } from "./calendar.js";

// Numeric limit of one recorded time interval, independent of the story calendar.
export const maxPlayerActionMinutes = 10_080;
const lastMinute = { ...storyMoment(12, 30), minute_of_day: 1439 };
function canAdvanceClock(state: WorldState): boolean {
  if (state.intro_pending || state.ending?.phase === "finished" || state.host?.fate_requested) return false;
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

export function fastForwardBudget(state: WorldState, requested: number): number {
  if (!Number.isSafeInteger(requested) || requested <= 0 || !canFastForward(state)) return 0;
  return Math.min(requested, maxPlayerActionMinutes, compareStoryMoments(lastMinute, getStoryMoment(state)));
}
