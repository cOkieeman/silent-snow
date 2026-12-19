// Compare complete phrases without rewriting the text that is saved or sent.
// Short fragments such as “桥头？” should not suppress every mention of a place.
export const unpunctuated = (text: string) => text.replace(/[\p{P}\p{Z}\s]/gu, "");

export function phraseMatcher(lines: readonly string[], disclosed = "") {
  const literal: string[] = [];
  const normalized = new Set<string>();
  for (const line of new Set(lines)) {
    if (!line || disclosed.includes(line)) continue;
    const body = unpunctuated(line);
    if (Array.from(body).length >= 5) normalized.add(body);
    else literal.push(line);
  }
  const visible = normalized.size && disclosed ? unpunctuated(disclosed) : "";
  const phrases = [...normalized].filter(line => !visible.includes(line));
  return (text: string) => {
    if (literal.some(line => text.includes(line))) return true;
    if (!phrases.length) return false;
    const body = unpunctuated(text);
    return phrases.some(phrase => body.includes(phrase));
  };
}
