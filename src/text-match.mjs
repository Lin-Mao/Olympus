// Where `query` is in `text`: [[start, end], …]. Case does not matter, and any space or line break
// in the text matches a space. The sidebar search and ⌘F use the same rule, so what one finds the
// other can show.
export function matches(text, query) {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const re = new RegExp(words.map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('\\s+'), 'giu');
  return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);
}
