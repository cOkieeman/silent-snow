// Case-sensitive BERT WordPiece for the pinned BGE Chinese vocabulary.
// Chinese characters and punctuation are individual tokens. Match the
// other words greedily; one unresolved suffix makes the whole word [UNK].
const boundary = /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2a6df}\u{2a700}-\u{2b73f}\u{2b740}-\u{2b81f}\u{2b820}-\u{2ceaf}\u{2f800}-\u{2fa1f}\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\p{P}])/u;
const special = /(\[(?:PAD|CLS|SEP|MASK|UNK)\])/u;

export function createTokenizer(vocabulary) {
  const vocab = new Map(vocabulary.split(/\r?\n/u).map((word, i) => [word, i]));
  const [pad, unk, cls, sep] = ['[PAD]', '[UNK]', '[CLS]', '[SEP]'].map(token => vocab.get(token));
  if (pad !== 0 || unk !== 100 || cls !== 101 || sep !== 102) throw new Error('Unexpected BGE vocabulary');

  function pieces(word) {
    if (vocab.has(word)) return [vocab.get(word)];
    const chars = Array.from(word);
    if (chars.length > 100) return [unk];
    const ids = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      while (end > start) {
        const key = (start ? '##' : '') + chars.slice(start, end).join('');
        if (vocab.has(key)) {
          ids.push(vocab.get(key));
          break;
        }
        end--;
      }
      if (end === start) return [unk];
      start = end;
    }
    return ids;
  }

  return text => {
    const ids = [cls];
    for (const segment of text.split(special)) {
      if (special.test(segment)) ids.push(vocab.get(segment));
      else {
        const clean = segment.replace(/[\t\n\r]/gu, ' ').replace(/[\p{C}\ufffd]/gu, '');
        for (const part of clean.split(boundary)) {
          for (const word of part.split(/\s+/u)) if (word) ids.push(...pieces(word));
          if (ids.length >= 511) break;
        }
      }
      if (ids.length >= 511) break;
    }
    return [...ids.slice(0, 511), sep];
  };
}
