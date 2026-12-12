import type { StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { describeStoryMoment } from "../domain/story-clock.js";
import { recordedTime } from "./continuity.js";

type Moment = NonNullable<StoryContext["history_moments"]>[number];

// Called while loading the adopted parent history. Memories in WorldState are
// deduplicated, so their array order alone cannot represent A -> B -> A.
export function recordedProgress(events: readonly WorldEvent[]): Pick<Moment, "progress"> {
  const progress: NonNullable<Moment["progress"]> = [];
  for (const event of events) {
    if (event.type !== "host_recorded") continue;
    const { notes, memories, items_given: given, items_received: received } = event.change;
    const witnessed = memories?.filter(m => m.shared && m.npc === "pianpian").map(m => m.fact);
    if (notes?.length || witnessed?.length || given?.length || received?.length) {
      progress.push({ notes, witnessed, given, received });
    }
  }
  return progress.length ? { progress } : {};
}

// Match only a concrete phrase, or two separate fragments in one record.
// No phrase is a trigger for accepting or blocking an action. A match can
// only surface the original line, never create a status or join two facts.
function related(text: string, cue: string) {
  // Keep both fragments close together and in order in both passages.
  // A common name at the start and a common verb at the end are insufficient.
  for (let i = 0; i + 3 < text.length; i++) {
    const pair = text.slice(i, i + 2);
    if (!/^[\p{L}\p{N}]{2}$/u.test(pair)) continue;
    const at = cue.indexOf(pair);
    if (at < 0) continue;
    const near = cue.slice(at + 2, at + 10);
    for (let j = i + 2; j <= i + 8 && j + 1 < text.length; j++) {
      const next = text.slice(j, j + 2);
      if (pair !== next && /^[\p{L}\p{N}]{2}$/u.test(next) && near.includes(next)) return true;
    }
  }
  return false;
}

type Source = "主持私记" | "两人共有见闻" | "知宥收付";
type Entry = { source: Source; text: string; at: string; turn: Moment };

export function progressExcerpts(ctx: StoryContext) {
  if (ctx.command.command_type === "ooc_question" || !ctx.history_moments?.length) return [];
  const adopted = new Set(ctx.history.filter(b => b.kind !== "ooc_question" && b.kind !== "ooc_answer")
    .map(b => b.candidate_id));
  const notes = new Set(ctx.state.host?.notes);
  const shared = new Set(ctx.state.shared_knowledge);
  const heard = new Set(ctx.state.knowledge.pianpian);
  const rows: Entry[] = [];
  const moments = ctx.history_moments.slice(-64).filter(m => adopted.has(m.candidate_id));
  const latest = moments.at(-1);
  for (const turn of moments) {
    if (!turn.progress?.length) continue;
    const { minute_of_day: m } = turn.clock;
    const at = describeStoryMoment(turn.clock).lunar_date.replace(/^顺治六年/u, "") +
      " " + recordedTime(m);
    const add = (source: Source, text: string) => {
      if (text.length <= 160 && !/[\r\n]/u.test(text)) rows.push({ source, text, at, turn });
    };
    for (const record of turn.progress) {
      // Do not resurface old private notes, inferred plans or guesses by
      // matching player words. Only the latest turn supplies private updates.
      if (turn === latest) {
        for (const note of record.notes ?? []) if (notes.has(note)) add("主持私记", note);
      }
      if (ctx.state.identity_known && ctx.state.visibility === "face_to_face") {
        for (const fact of record.witnessed ?? []) {
          if (shared.has(fact) && heard.has(fact)) add("两人共有见闻", fact);
        }
      }
      if (turn !== latest) continue;
      const transfer = [record.given?.length && "交出或耗用「" + record.given.join("」「") + "」",
        record.received?.length && "收到「" + record.received.join("」「") + "」"].filter(Boolean);
      if (transfer.length) add("知宥收付", transfer.join("，"));
    }
  }
  const payload = ctx.command.payload;
  const input = "text" in payload ? payload.text : "until" in payload ? payload.until ?? "" : "";
  const current = rows.filter(r => r.turn === latest);
  const direct = current.filter(r => r.source === "两人共有见闻");
  // When a direct account exists, do not give a possibly contradictory
  // private paraphrase equal prominence. It stays in the original notes.
  const updates = direct.length ? direct.slice(-2) : current.filter(r => r.source === "主持私记").slice(-2);
  const transfer = current.filter(r => r.source === "知宥收付").at(-1);
  if (transfer) updates.push(transfer);
  const earlier = rows.filter(r => r.turn !== latest && r.source === "两人共有见闻");
  const selected = new Set<Entry>();
  for (const cue of [input, ...current.map(r => r.text)]) {
    for (let i = earlier.length - 1; i >= 0 && selected.size < 2; i--) {
      const row = earlier[i]!;
      if (related(row.text, cue)) selected.add(row);
    }
    if (selected.size >= 2) break;
  }
  const show = new Set([...updates, ...selected]);
  // Keep private evidence, direct exchanges and transfers separate. Never
  // label an earlier note as the final outcome. More recent records win space.
  const lines: string[] = [];
  for (const r of rows.reverse()) {
    if (!show.has(r)) continue;
    const line = r.at + " " + r.source + " " + r.text;
    // A truncated negation can reverse the meaning of a record.
    if (JSON.stringify([line, ...lines]).length > 480) break;
    lines.unshift(line);
  }
  return lines;
}
