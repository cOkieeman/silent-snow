import type { StoryContext, StoryMoment } from "@xueluo/contracts/internal";
import { compareStoryDates, describeStoryMoment } from "../domain/story-clock.js";

const contact = {
  offstage: "不同场", face_to_face: "当面", behind_wall: "隔墙", unknown_voice: "未辨声源",
};

function clock(minute: number) {
  return Math.floor(minute / 60) + ":" + String(minute % 60).padStart(2, "0");
}

// A ruler for the narrator, not a schedule. Do not infer that a date in a
// conversation was agreed to, that someone will turn up, or that time passed.
export function nearbyTimes(now: StoryMoment) {
  const hour = Math.ceil(now.minute_of_day / 60);
  return [hour, hour + 1, hour + 2, hour + 3].map(h => {
    const branch = "子丑寅卯辰巳午未申酉戌亥"[Math.floor((h + 1) / 2) % 12];
    const day = h >= 24 ? "次日" : "";
    const delta = h * 60 - now.minute_of_day;
    return day + branch + (h % 2 ? "初" : "正") + clock(h % 24 * 60) + (delta ? "再过" + delta + "分" : "此刻");
  }).join("，");
}

// A candidate can contain a journey, a conversation and a farewell. Its final
// contact is a time marker, never a list of witnesses to individual sentences.
export function historyMarkers(ctx: StoryContext) {
  const labels = new Map<string, string>();
  if (ctx.command.command_type === "ooc_question" || !ctx.history_moments?.length) return labels;
  const now = ctx.state.calendar?.clock;
  const byId = new Map(ctx.history_moments.map(m => [m.candidate_id, m]));
  let previous: typeof ctx.history_moments[number] | undefined;
  for (const block of ctx.history) {
    if (block.kind === "ooc_question" || block.kind === "ooc_answer") continue;
    const end = byId.get(block.candidate_id);
    if (end && (!previous || previous.visibility !== end.visibility ||
        compareStoryDates(previous.clock.date, end.clock.date) !== 0)) {
      const days = now && compareStoryDates(now.date, end.clock.date);
      const date = describeStoryMoment(end.clock).lunar_date.replace(/^顺治六年/u, "");
      const label = days === 0 ? "今日" : days === 1 ? "昨日" : days === 2 ? "前日" : "";
      labels.set(end.candidate_id, label + date + " " + clock(end.clock.minute_of_day) + "·" + contact[end.visibility]);
    }
    previous = end;
  }
  // Only include the most recent changes even in a long journey through many scenes.
  return new Map([...labels].slice(-8));
}

// Retrieve only an attributed utterance already present in BOTH current
// memory windows. A narration, matching display name or private note alone
// cannot establish that she said something. The quote proves no agreement.
export function recalledLines(ctx: StoryContext, shared: string[], witnessed: string[]) {
  if (ctx.command.command_type === "ooc_question" || !ctx.state.identity_known ||
      ctx.state.visibility !== "face_to_face" || !shared.length || !witnessed.length) return [];
  const common = new Set(shared);
  const sources = witnessed.filter(s => common.has(s)).join("\n");
  if (!sources) return [];
  const lines = new Set<string>();
  for (let i = ctx.history.length - 1; i >= 0 && lines.size < 2; i--) {
    const b = ctx.history[i]!;
    if (b.kind !== "dialogue" || !b.speaker?.identity_confirmed || b.speaker.speaker_id !== "pianpian" ||
        b.text.length > 48 || b.text.includes("\n")) continue;
    const words = b.text.replace(/^[「“『\s]+|[。！？，…」”』\s]+$/gu, "");
    if (words.length >= 6 && sources.includes(words)) lines.add(b.text);
  }
  return [...lines].reverse();
}
