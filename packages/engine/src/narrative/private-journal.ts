// A stable name is supplied by the host. Never identify a promise by
// extracting a place, matching a word in dialogue or comparing embeddings.
const update = /^【(待办|已结)·([\p{Script=Han}a-zA-Z0-9_-]{1,24})】(?=\s*\S)/u;

export function matter(note: string) {
  const match = update.exec(note);
  if (!match || /【(?:待办|已结)·/u.test(note.slice(match[0].length))) return;
  return { name: match[2]!, pending: match[1] === "待办", text: note.slice(match[0].length).trim() };
}

// Only the writer's copy is condensed. The complete ordered journal remains
// in the branch. Repeated names take their last position, including A→B→A.
export function privateJournal(all: readonly string[], raw: readonly string[], labeled: readonly string[], spare: number,
  onOmitted?: () => void) {
  const latest = new Map<string, number>();
  all.forEach((note, i) => {
    const entry = matter(note);
    if (entry) latest.set(entry.name, i);
  });
  const start = all.length - raw.length;
  const notes: string[] = [];
  const pending: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = matter(raw[i]!);
    if (entry) {
      if (latest.get(entry.name) !== start + i) continue;
      (entry.pending ? pending : notes).push(labeled[i]!);
      continue;
    }
    // Ordinary notes may be actual repeated actions. Only fold an adjacent
    // run of identical wording recorded on one day, retaining count and last
    // stamp. Never drop a return to a prior value across another entry.
    const first = i;
    const day = /^【([^ ]+月[^ ]+) /u.exec(labeled[i]!)?.[0];
    if (day && labeled[i] !== raw[i]) {
      while (raw[i + 1] === raw[first] && labeled[i + 1] !== raw[first] && labeled[i + 1]!.startsWith(day)) i++;
    }
    notes.push(i === first ? labeled[i]! : "【连续" + (i - first + 1) + "条同文，末条】" + labeled[i]);
  }
  // An explicitly pending matter can outlive the 9,000-character private
  // window. Take only whole entries within the reserved space.
  if (start > 0 && latest.size) {
    let remaining = Math.min(spare, 4000);
    for (let i = start - 1; i >= 0; i--) {
      const note = all[i]!;
      const entry = matter(note);
      if (!entry?.pending || latest.get(entry.name) !== i) continue;
      const cost = JSON.stringify(note).length + 1 + (pending.length ? 0 : JSON.stringify({ 待办事项: [] }).length);
      if (cost > remaining) { onOmitted?.(); continue; }
      pending.unshift(note);
      remaining -= cost;
    }
  }
  return pending.length ? { notes, 待办事项: pending } : { notes };
}
