import type { StoryContext, WorldEvent } from "@xueluo/contracts/internal";
import { describeStoryMoment } from "../domain/story-clock.js";
import { recordedTime } from "./continuity.js";

type Moment = NonNullable<StoryContext["history_moments"]>[number];

// The last view alone loses an encounter followed by a departure in the
// same turn. Require recorded contact, never a name or a quotation in prose.
export function earlierContact(events: readonly WorldEvent[], start: Moment["visibility"],
  end: Moment["visibility"]): Pick<Moment, "earlier_visibility"> {
  const modes = new Set([start]);
  for (const event of events) {
    if (event.type === "host_recorded" && event.change.visibility) modes.add(event.change.visibility);
    if (event.type === "scene_contact") modes.add(event.mode);
  }
  modes.delete(end);
  const earlier_visibility = [...modes].filter(mode => mode !== "offstage");
  return earlier_visibility.length ? { earlier_visibility } : {};
}

export function recentNotes(notes: readonly string[], limit: number) {
  const selected: string[] = [];
  for (let i = notes.length - 1; i >= 0 && limit > 0; i--) {
    const note = notes[i]!;
    if (note.length <= limit) selected.unshift(note);
    limit -= note.length;
  }
  return selected;
}

export function memoryWindows(state: StoryContext["state"], disclosed: readonly string[] = []) {
  return {
    shared: recentNotes([...disclosed, ...(state.shared_knowledge ?? [])], 3200),
    witnessed: recentNotes(state.knowledge.pianpian ?? [], 3500),
  };
}

// Preserve provenance. Two people knowing identical words does not prove
// that this was a shared memory, nor does a private note or a transfer.
export function recordedProgress(events: readonly WorldEvent[], recall = true): Pick<Moment, "progress" | "records"> {
  const progress: NonNullable<Moment["progress"]> = [];
  const records: NonNullable<Moment["records"]> = [];
  for (const event of events) {
    if (event.type === "player_observed") records.push({ facts: [event.fact] });
    if (event.type === "npc_learned") records.push({ memories: [{ npc: event.npc, fact: event.fact,
      shared: event.source === "heard_from_player" || event.publicly_known }] });
    if (event.type === "item_transferred") records.push(event.action === "given"
      ? { items_given: [event.item] } : { items_received: [event.item] });
    if (event.type !== "host_recorded") continue;
    const { facts, memories, notes, items_received, items_given, appointments, milestones, relationship } = event.change;
    if (facts?.length || memories?.length || notes?.length || items_received?.length || items_given?.length ||
        appointments?.length || milestones?.length || relationship) {
      records.push({ facts, memories, notes, ...(items_received?.length && { items_received }),
        ...(milestones?.length && { milestones }), ...(relationship && { relationship }),
        ...(appointments?.length && { appointments }), ...(items_given?.length && { items_given }) });
    }
    if (!recall) continue;
    const witnessed = event.change.memories?.filter(m => m.shared && m.npc === "pianpian").map(m => m.fact);
    if (witnessed?.length) progress.push({ witnessed });
  }
  return { ...(progress.length && { progress }), ...(records.length && { records }) };
}

// Two nearby, ordered pairs per clause. Names by themselves identify
// participants, not a topic. Index every occurrence, including a second
// mention in the same line. Only the lookup uses these keys.
function* fragments(text: string) {
  for (const clause of text.split(/林?翩翩|方?知宥|[^\p{L}\p{N}]+/u)) {
    for (let i = 0; i + 3 < clause.length; i++) {
      const pair = clause.slice(i, i + 2);
      for (let j = i + 2; j <= i + 8 && j + 1 < clause.length; j++) {
        const next = clause.slice(j, j + 2);
        if (pair !== next) yield pair + next;
      }
    }
  }
}

// Neither lookup may cross the two current memory windows or restore
// evicted knowledge. Matching words alone are never evidence of a listener.
export function distantFacts(state: StoryContext["state"], disclosed?: readonly string[]) {
  const { shared, witnessed } = memoryWindows(state, disclosed);
  const visible = new Set([...shared, ...witnessed]);
  const heard = new Set(state.knowledge.pianpian);
  const candidates = (state.shared_knowledge ?? []).filter(fact => !visible.has(fact) && heard.has(fact) &&
    fact.length <= 160 && !/[\r\n]/u.test(fact));
  return { candidates, visible };
}

export function matchingFacts({ command }: Pick<StoryContext, "command">, state: StoryContext["state"],
  disclosed?: readonly string[]) {
  if (command.command_type !== "player_action" || !state.identity_known || state.visibility !== "face_to_face") return [];
  const { candidates, visible } = distantFacts(state, disclosed);
  if (!candidates.length) return [];
  const cue = new Set(fragments(command.payload.text));
  if (!cue.size) return [];
  // An older appointment must not get extra emphasis when a change on the
  // same topic is already in view. Do not infer which promise is binding.
  const covered = new Set<string>();
  for (const fact of visible) {
    for (const key of fragments(fact)) if (cue.has(key)) covered.add(key);
  }
  return candidates.filter(fact => {
    let match = false;
    for (const key of fragments(fact)) {
      if (covered.has(key)) return false;
      if (cue.has(key)) match = true;
    }
    return match;
  });
}

export function progressExcerpts(ctx: StoryContext, matches: readonly string[], retained: ReadonlySet<string>, user: string) {
  const wanted = new Set(matches);
  const adopted = new Set(ctx.history.filter(b => b.kind !== "ooc_question" && b.kind !== "ooc_answer")
    .map(b => b.candidate_id));
  const rows = [...(ctx.earlier_witnesses ?? [])];
  for (const turn of ctx.history_moments ?? []) {
    if (!adopted.has(turn.candidate_id)) continue;
    for (const record of turn.progress ?? []) for (const fact of record.witnessed) {
      if (retained.has(turn.candidate_id)) wanted.delete(fact);
      else if (wanted.has(fact)) rows.push({ fact, clock: turn.clock });
    }
  }
  const lines: string[] = [];
  for (const { fact, clock } of rows.reverse()) {
    if (!wanted.delete(fact) || user.includes(JSON.stringify(fact).slice(1, -1))) continue;
    const date = describeStoryMoment(clock).lunar_date.replace(/^顺治六年/u, "");
    const line = date + " " + recordedTime(clock.minute_of_day) + " " + fact;
    if (JSON.stringify([line, ...lines]).length > 480) break;
    lines.unshift(line);
    if (lines.length === 2) break;
  }
  return lines;
}
