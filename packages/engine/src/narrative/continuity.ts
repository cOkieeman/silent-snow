import type { StoryContext } from "@xueluo/contracts/internal";
import { compareStoryDates, compareStoryMoments, describeStoryMoment, getStoryMoment, traditionalTime } from "../domain/story-clock.js";

const contact = {
  offstage: "不同场", face_to_face: "当面", behind_wall: "隔墙", unknown_voice: "未辨声源",
};

function clock(minute: number) {
  return Math.floor(minute / 60) + ":" + String(minute % 60).padStart(2, "0");
}

// Keep the exact minute alongside the quarter: two exchanges can be just minutes apart.
export function recordedTime(minute: number) {
  return traditionalTime(minute) + "(" + clock(minute) + ")";
}

// A candidate can contain a journey, a conversation and a farewell. Its final
// contact is a time marker, never a list of witnesses to individual sentences.
export function historyMarkers(ctx: StoryContext) {
  const labels = new Map<string, string>();
  if (ctx.command.command_type === "ooc_question" || !ctx.history_moments?.length) return labels;
  const now = getStoryMoment(ctx.state);
  const byId = new Map(ctx.history_moments.filter(m => compareStoryMoments(m.clock, now) <= 0).map(m => [m.candidate_id, m]));
  let previous: typeof ctx.history_moments[number] | undefined;
  for (const block of ctx.history) {
    if (block.kind === "ooc_question" || block.kind === "ooc_answer") continue;
    const end = byId.get(block.candidate_id);
    if (end && (!previous || previous.visibility !== end.visibility ||
        compareStoryDates(previous.clock.date, end.clock.date) !== 0)) {
      const date = describeStoryMoment(end.clock).lunar_date.replace(/^顺治六年/u, "");
      labels.set(end.candidate_id, date + " " + recordedTime(end.clock.minute_of_day) + "·" + contact[end.visibility]);
    }
    previous = end;
  }
  // Only include the most recent changes even in a long journey through many scenes.
  return new Map([...labels].slice(-8));
}
