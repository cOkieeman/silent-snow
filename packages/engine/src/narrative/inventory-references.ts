// The reducer's identity is the entire inventory string. Derive the same key
// after a reorder, fork or reload, without changing any stored event. The hash
// is only a compact wire label. Never use it to search outside this inventory.
function itemKey(item: string) {
  let hash = 2166136261;
  for (let i = 0; i < item.length; i++) hash = Math.imul(hash ^ item.charCodeAt(i), 16777619);
  return "物#" + String((hash >>> 0) % 1_000_000).padStart(6, "0");
}

export const itemToken = /物#\d{6}(?!\d)/u;

export function inventoryReferences(items: readonly string[], stable = true): Map<string, string> | undefined {
  if (!stable) return legacyReferences(items);
  // Short unqualified names are already cheap to copy. Offer either one
  // complete keyed inventory or the unchanged list, never a partial map.
  if (!items.some(item => item.length > 8 || /[（(]/u.test(item))) return;
  const entries = new Map<string, string>();
  for (const item of items) {
    const ref = itemKey(item);
    if (entries.has(ref) || itemToken.test(item)) return;
    entries.set(ref, item);
  }
  return entries;
}

// Previous Beta wire format, retained solely for the disabled switch.
function legacyReferences(items: readonly string[]) {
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
