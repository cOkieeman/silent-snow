// Local to one proposal. Old saves and replay still use the full inventory
// strings. Never infer identity by stripping qualifications from a handoff.
export function inventoryReferences(items: readonly string[]): Map<string, string> | undefined {
  if (!items.length || items.length > 16 || !items.some(item => /[（(]/u.test(item))) return;
  const names = items.map(item => item.split(/[（(]/u, 1)[0]!.trim());
  const entries = new Map<string, string>();
  for (const [index, item] of items.entries()) {
    const name = names[index]!;
    if (names.indexOf(name) === names.lastIndexOf(name)) continue;
    if (!name || name.length > 32) return;
    const ref = `物${index + 1}·${name}`;
    if (items.includes(ref)) return;
    entries.set(ref, item);
  }
  if (entries.size && JSON.stringify(Object.fromEntries(entries)).length <= 512) return entries;
}
