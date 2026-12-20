// Find in a conversation (⌘F): your messages and the agent's replies, not the output of its steps,
// where one word can turn up hundreds of times. Marks are painted over the text (CSS highlights), so
// the conversation itself is not touched and can be drawn again underneath.
import { uiIcon } from './preview.js';
import { matches } from '../text-match.mjs';

// Text that runs on over bold, links and code is one piece; a new paragraph or table cell is not.
const BLOCKS = 'p, li, pre, h1, h2, h3, h4, h5, h6, td, th, blockquote, .file-chip, .bubble > div, .bubble, .md';
const APART = '\u0000';   // never typed, and not a space

function readText(root) {
  let text = '';
  let block = null;
  const parts = [];   // text nodes with where each starts in `text`
  // The code behind a diagram is there, but hidden.
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (n) => (n.hidden || n.matches?.('.figure-tools, .file-thumbs, .file-slot, .page-block > button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeName === 'BR') text += '\n';
    if (n.nodeType !== Node.TEXT_NODE) continue;
    const own = n.parentElement.closest(BLOCKS);
    if (block && own !== block) text += APART;
    block = own;
    parts.push({ node: n, start: text.length });
    text += n.data;
  }
  return { text, parts };
}

function rangeOf(parts, start, end) {
  const at = (i) => parts.findLast((p) => p.start <= i);
  const from = at(start);
  const to = at(end - 1);
  const range = document.createRange();
  range.setStart(from.node, start - from.start);
  range.setEnd(to.node, end - to.start);
  return range;
}

// main: the pane, drawn again whenever the session's state changes, so the bar sits beside it.
// name: of its highlights, see styles.css. thread(): the conversation showing now, if any.
// leave(): puts the keyboard back in the message box.
export function createFind({ main, name, thread, leave }) {
  const slot = document.createElement('div');
  slot.className = 'find-slot';
  slot.innerHTML = `<div class="find-bar" role="search" hidden>
    <input type="text" placeholder="Find in conversation" aria-label="Find in conversation" autocomplete="off" spellcheck="false">
    <span class="find-count" role="status"></span>
    <button class="icon-btn find-prev" title="Previous (⇧Enter)" aria-label="Previous match">${uiIcon('chevron')}</button>
    <button class="icon-btn find-next" title="Next (Enter)" aria-label="Next match">${uiIcon('chevron')}</button>
    <button class="icon-btn find-close" title="Close (Esc)" aria-label="Close">${uiIcon('close')}</button>
  </div>`;
  main.before(slot);
  const bar = slot.firstElementChild;
  const input = bar.querySelector('input');
  const count = bar.querySelector('.find-count');
  let found = [];       // { range, key: the message, at: where in it }
  let now = -1;
  let composing = false;
  const resized = new ResizeObserver(place);

  const isOpen = () => !bar.hidden;

  // In the top right corner of the conversation, below whatever is above it.
  function place() {
    const list = thread()?.el;
    if (list?.clientHeight) bar.style.top = `${list.getBoundingClientRect().top - slot.getBoundingClientRect().top + 8}px`;
  }

  function paint() {
    CSS.highlights.set(name, new Highlight(...found.map((f) => f.range)));
    const current = new Highlight(...(found[now] ? [found[now].range] : []));
    current.priority = 1;
    CSS.highlights.set(`${name}-now`, current);
    const none = !found.length;
    count.textContent = !input.value.trim() ? '' : none ? 'No matches' : `${now + 1} / ${found.length}`;
    for (const b of bar.querySelectorAll('.find-prev, .find-next')) b.disabled = none;
  }

  function search() {
    const list = thread()?.el;
    found = [];
    if (!list || !input.value.trim()) return;
    for (const root of list.querySelectorAll('.ev.user > .bubble, .ev.text > .md')) {
      const { text, parts } = readText(root);
      const { key } = root.parentElement.dataset;
      for (const [start, end] of matches(text, input.value)) found.push({ range: rangeOf(parts, start, end), key, at: start });
    }
  }

  // A match in a closed fold has no place of its own: take the line it is folded into.
  function topOf({ range }) {
    const box = range.getBoundingClientRect();
    if (box.height) return box.top;
    let fold = null;
    for (let up = range.startContainer.parentElement.closest('.work:not(.open)'); up; up = up.parentElement.closest('.work:not(.open)')) fold = up;
    return (fold || range.startContainer.parentElement).getBoundingClientRect().top;
  }

  function go(i) {
    now = i;
    paint();
    if (!found[now]) return;
    const { range } = found[now];
    const { steps, follow } = thread();
    steps.reveal(range.startContainer.parentElement);
    const folded = range.startContainer.parentElement.closest('.bubble.long:not(.open)');
    // As its own button does: it is remembered as open when the list is drawn again.
    if (folded) {
      const more = folded.nextElementSibling;
      if (more?.classList.contains('bubble-more')) more.click();
      else folded.classList.add('open');
    }
    follow.show(range, bar.offsetHeight + 24);
  }

  // What you typed changed: stay on this match if it still fits, else take the next one down.
  function typed() {
    const list = thread()?.el;
    if (!list) return;
    const from = found[now] ? topOf(found[now]) : list.getBoundingClientRect().top;
    const was = found[now];
    search();
    let i = was ? found.findIndex((f) => f.key === was.key && f.at === was.at) : -1;
    if (i < 0) i = found.findIndex((f) => topOf(f) >= from - 1);
    go(i < 0 ? found.length - 1 : i);
  }

  function step(by) {
    if (found.length) go((now + by + found.length) % found.length);
  }

  // The conversation grew or was drawn again: the same match, without moving the view.
  function refresh() {
    if (!isOpen()) return;
    const list = thread()?.el;
    if (!list) { close(false); return; }
    resized.disconnect();
    resized.observe(list);
    const was = found[now];
    search();
    const same = was ? found.findIndex((f) => f.key === was.key && f.at === was.at) : -1;
    now = same >= 0 ? same : Math.min(Math.max(now, 0), found.length - 1);
    paint();
    place();
  }

  function open() {
    if (!thread()) return;
    const first = !isOpen();
    bar.hidden = false;
    if (first) refresh();
    input.focus({ preventScroll: true });
    input.select();
  }

  // From the sidebar search: show this text in message `key`, without taking the keyboard.
  function show(query, key) {
    if (!thread()) return;
    bar.hidden = false;
    slot.classList.add('room');   // the first message would be under the bar
    input.value = query;
    refresh();
    if (!found.length) { close(false); return; }   // only in something that is not shown
    go(Math.max(0, found.findIndex((f) => f.key === key)));
  }

  function close(back = true) {
    if (!isOpen()) return;
    bar.hidden = true;
    slot.classList.remove('room');
    resized.disconnect();
    found = [];
    now = -1;
    CSS.highlights.delete(name);
    CSS.highlights.delete(`${name}-now`);
    if (back) leave();
  }

  // Half-typed Chinese or Japanese is not what you are looking for yet.
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; typed(); });
  input.addEventListener('input', () => { if (!composing) typed(); });
  bar.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  });
  bar.querySelector('.find-prev').onclick = () => step(-1);
  bar.querySelector('.find-next').onclick = () => step(1);
  bar.querySelector('.find-close').onclick = () => close();

  return { open, show, close, refresh, step, isOpen };
}
