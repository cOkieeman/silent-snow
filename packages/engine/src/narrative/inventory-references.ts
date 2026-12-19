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

// Only the last, balanced use note may be extra. Earlier qualifiers belong
// to the physical item, so a shortened or paraphrased name cannot match.
export function resolveGivenItem(item: string, items: readonly string[], refs?: ReadonlyMap<string, string>): string {
  const exact = refs?.get(item);
  if (exact || items.includes(item)) return exact ?? item;
  const note = /(?:（([^（）()\r\n]+)）|\(([^（）()\r\n]+)\))[ \t]*$/u.exec(item);
  if (!note || !(note[1] ?? note[2])?.trim() || itemToken.test(note[0])) return item;
  const name = item.slice(0, note.index).trimEnd();
  const keyed = refs?.get(name);
  if (keyed) return keyed;
  // A duplicate would be spent twice by the exact-string reducer. A key
  // absent from this branch must never fall back to a legacy literal.
  if (!name || itemToken.test(name)) return item;
  const index = items.indexOf(name);
  return index >= 0 && index === items.lastIndexOf(name) ? name : item;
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
