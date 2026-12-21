// Where `query` is in `text`: [[start, end], …]. Case does not matter, and any space or line break
// in the text matches a space. The sidebar search and ⌘F use the same rule, so what one finds the
// other can show.
export function matches(text, query) {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const plain = (w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  // A letter with a mark has two spellings, in one piece or as the letter and its mark (as the names of
  // files on a Mac are written, and so what a listing of them prints). What is typed finds both.
  const either = (w) => {
    const one = w.normalize('NFC'), two = w.normalize('NFD');
    return one === two ? plain(w) : `(?:${plain(one)}|${plain(two)})`;
  };
  let re;
  // A text of a thousand words pasted into the box is more than a pattern can hold: nothing is found.
  try { re = new RegExp(words.map(either).join('\\s+'), 'giu'); } catch { return []; }
  try { return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]); } catch { return []; }
}
