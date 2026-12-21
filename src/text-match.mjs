// The pattern of the query asked for last, or null when it is more than a pattern can hold. One query
// is looked for in every message of every conversation: made once, also when making it fails.
let last = { query: null, re: null };
function pattern(query) {
  if (last.query === query) return last.re;
  const words = query.trim().split(/\s+/).filter(Boolean);
  const plain = (w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  // A letter with a mark has two spellings, in one piece or as the letter and its mark (as the names of
  // files on a Mac are written, and so what a listing of them prints). What is typed finds both, and
  // itself as it was typed: a path can have one folder in one spelling and the next in the other.
  const either = (w) => {
    const forms = [...new Set([w, w.normalize('NFC'), w.normalize('NFD')])];
    return forms.length === 1 ? plain(w) : `(?:${forms.map(plain).join('|')})`;
  };
  let re = null;
  // A text of a thousand words pasted into the box is more than a pattern can hold: nothing is found.
  // Tried here, as it is only then that the pattern is really made: once for text of plain letters and
  // once for any other, which the engine makes separately (and the second is the one that fails for a
  // query with a curly quote or a Chinese word in it).
  try { if (words.length) { re = new RegExp(words.map(either).join('\\s+'), 'giu'); re.test(''); re.test(String.fromCodePoint(0x100)); re.lastIndex = 0; } } catch { re = null; }
  last = { query, re };
  return re;
}

// Where `query` is in `text`: [[start, end], …]. Case does not matter, and any space or line break
// in the text matches a space. The sidebar search and ⌘F use the same rule, so what one finds the
// other can show.
export function matches(text, query) {
  const re = pattern(query);
  if (!re) return [];
  try { return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]); } catch { return []; }
}
