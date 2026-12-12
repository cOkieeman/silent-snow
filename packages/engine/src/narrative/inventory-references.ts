// Local to one proposal. Old saves and replay still use the full inventory
// strings. Never infer identity by stripping qualifications from a handoff.
export function inventoryReferences(items: readonly string[]): Map<string, string> | undefined {
  if (!items.length || items.length > 16 || !items.some(item => /[（(]/u.test(item))) return;
  const entries = new Map<string, string>();
  for (const [index, item] of items.entries()) {
    const name = item.split(/[（(]/u, 1)[0]!.trim();
    if (!name || name.length > 32) return;
    const ref = `物${index + 1}·${name}`;
    if (items.includes(ref)) return;
    entries.set(ref, item);
  }
  // Use the complete list or keep the original long-form protocol.
  if (JSON.stringify(Object.fromEntries(entries)).length <= 512) return entries;
}
