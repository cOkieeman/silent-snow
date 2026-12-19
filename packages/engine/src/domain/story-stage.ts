import type { StoryDate, WorldState } from "@xueluo/contracts/internal";
import { matter } from "../narrative/private-journal.js";
import { compareStoryMoments, getStoryMoment } from "./story-clock.js";

export function stageForDate({ month, day }: StoryDate): number {
  if (month !== 2) return month > 2 ? 16 : 10;
  return Math.min(16, Math.max(10, day));
}

export function storyStageFor(state: WorldState): number {
  return stageForDate(getStoryMoment(state).date);
}

export function storyEndingFor(state: WorldState) {
  const outcome = state.ending?.outcome;
  if (!outcome || outcome === "OTHER") return "未定";
  return outcome === "UNNAMED" ? "无名" : outcome;
}

// A later record supersedes an earlier one, including a reopened dream.
export function firstDreamRecord(notes: readonly string[] = []) {
  for (let i = notes.length - 1; i >= 0; i--) {
    const entry = matter(notes[i]!);
    if (entry?.name === "扬州首梦") return entry.pending ? "pending" : "done";
  }
}

export function pendingFirstDream(state: WorldState) {
  const point = state.response_point;
  return firstDreamRecord(state.host?.notes) === "pending" ||
    (point.type === "npc_question_pending" &&
      /梦中|梦里|首梦|扬州旧梦|方院|夺酒坛|粥碗/u.test(state.scene.location_label + "\n" + point.question));
}

/** Only old snapshots lack an explicit counter. An undated first dream
 * proves at most the first night, never every day since the opening. */
export function closedDayFor(state: WorldState, stage = storyStageFor(state)): number {
  const clamp = (day: number) => Math.max(9, Math.min(15, stage - 1, day));
  if (state.host?.closed_day !== undefined) return clamp(state.host.closed_day);
  if (stage < 11 || pendingFirstDream(state)) return 9;
  const sleep = state.calendar?.milestones.player_first_sleep;
  if (sleep && sleep.date.month === 2 && sleep.date.day >= 10) {
    // Require the following dawn, not a date change in the middle of the dream.
    if (compareStoryMoments(getStoryMoment(state), sleep) >= 1440 - sleep.minute_of_day + 360) {
      return clamp(sleep.date.day);
    }
  }
  return state.host?.story_flags?.includes("first_dream_done") || firstDreamRecord(state.host?.notes) === "done" ? 10 : 9;
}
