// Where a quoted passage is in the conversation. Its chip in the message box marks it there while the
// pointer is on the chip, so that several replies, each a short "yes", can be told apart.
// A quote is the text of a selection: its blocks are apart by line breaks that are not in the page.
// So the two are compared without their white space.

const squeeze = (s) => s.replace(/\s+/g, '');

// The text under `root` without white space, and where each of its text nodes begins in it.
function read(root) {
  let text = '';
  const parts = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (n) => (n.hidden ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeType !== Node.TEXT_NODE) continue;
    const own = squeeze(n.data);
    if (!own) continue;
    parts.push({ node: n, start: text.length });
    text += own;
  }
  return { text, parts };
}

// In a text node, where its i-th character that is not white space is; `after`: behind it.
function offset(node, i, after) {
  const s = node.data;
  for (let k = 0, seen = 0; k < s.length; k++) {
    if (/\s/.test(s[k])) continue;
    if (seen++ === i) return after ? k + 1 : k;
  }
  return s.length;
}

function rangeOf(parts, start, end) {
  const part = (i) => {
    let lo = 0, hi = parts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (parts[mid].start <= i) lo = mid; else hi = mid - 1; }
    return parts[lo];
  };
  const from = part(start), to = part(end - 1);
  const range = document.createRange();
  range.setStart(from.node, offset(from.node, start - from.start, false));
  range.setEnd(to.node, offset(to.node, end - 1 - to.start, true));
  return range;
}

const messageOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('[data-event-seq]');

// Kept with the chip: the message a selection began in, and which of the places its text is in there
// the selection was. Null when it runs over more than one message, or the message has no number yet.
// Counted, not looked for place by place: in a long log a common word is there thousands of times,
// and the one that was selected is as likely the last of them as the first.
export function anchor(range, quote) {
  const el = messageOf(range.startContainer);
  const q = squeeze(quote);
  if (!el || !q) return null;
  const { text, parts } = read(el);
  let start;
  try {
    // Where the selection begins, in the text without white space.
    const own = parts.find((p) => p.node === range.startContainer);
    if (own) start = own.start + squeeze(own.node.data.slice(0, range.startOffset)).length;
    else {
      // It begins between elements, or in white space only: at the first text that is not before it.
      const next = parts.find((p) => range.comparePoint(p.node, 0) >= 0);
      if (!next) return null;
      start = next.start;
    }
  } catch { return null; /* a selection that is no longer in the page */ }
  // The first place that does not begin before the selection does.
  if (text.indexOf(q, start) < 0) return null;
  let n = 0;
  for (let i = text.indexOf(q); i >= 0 && i < start; i = text.indexOf(q, i + 1)) n++;
  return { seq: Number(el.dataset.eventSeq), n };
}

// list: the conversation. at: from `anchor`. Without it, the last place the text is in: what was
// said most lately is what is replied to. Null when it is not there, as in a message not shown now.
export function findQuote(list, quote, at) {
  const q = squeeze(quote || '');
  if (!list || !q) return null;
  const root = at ? [...list.querySelectorAll('[data-event-seq]')].find((el) => el.dataset.eventSeq === String(at.seq)) : list;
  if (!root) return null;
  const { text, parts } = read(root);
  let i = at ? text.indexOf(q) : text.lastIndexOf(q);
  if (i < 0) return null;
  // The place it was, or the last one when the message has fewer of them now.
  for (let k = 0; at && k < at.n; k++) {
    const next = text.indexOf(q, i + 1);
    if (next < 0) break;
    i = next;
  }
  return rangeOf(parts, i, i + q.length);
}
