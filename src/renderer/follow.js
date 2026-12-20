// Where a conversation is scrolled to. Sending a message moves it to the top, with room left below
// for the work to fill. Once that no longer fits on screen the view follows the end instead, so the
// current step stays visible. A reply taller than the screen stops at its start. Scrolling up stops
// all of this; the round button, or scrolling back down, starts it again.
const END = 30;          // this close to the end counts as being there
export const TOP = 14;   // space above a message or reply that was scrolled to

// list: the timeline. button: goes back to the end. steps: see steps.js.
// view: kept by the caller because the conversation is drawn again whenever its state changes:
//   { pin: key of the message to keep at the top, reading: where you are when not following, news }
export function createFollow({ list, button, steps, view }) {
  const padding = parseFloat(getComputedStyle(list).paddingBottom) || 0;
  let last = list.scrollTop;   // to tell scrolling from content growing
  let ready = false;           // false while the conversation is being drawn
  let held = null;             // scroll position set here for view.reading, not by you

  const atEnd = () => list.scrollHeight - list.scrollTop - list.clientHeight < END;
  // What is looked for here is near the end: the message just sent, a request waiting. Looking from the
  // end keeps a conversation of tens of thousands of events from being searched at every change.
  const fromEnd = (test, most = 400) => {
    for (let n = list.lastElementChild, i = 0; n && i < most; n = n.previousElementSibling, i++) if (test(n)) return n;
    return undefined;
  };
  const find = (key) => key && (fromEnd((n) => n.dataset.key === key) ?? list.querySelector(`:scope > [data-key="${key}"]`));

  // Leave exactly enough room that the end of the list puts the pinned message at the top.
  function room() {
    const pin = find(view.pin);
    const end = list.lastElementChild;
    const used = pin ? end.getBoundingClientRect().bottom - pin.getBoundingClientRect().top + parseFloat(getComputedStyle(end).marginBottom) : 0;
    const space = pin ? Math.max(0, list.clientHeight - TOP - used - padding) : 0;
    list.style.paddingBottom = space ? `${padding + space}px` : '';
  }

  function paint() {
    button.hidden = !view.reading;
    button.classList.toggle('news', !!view.news);
    button.classList.toggle('needs', !!fromEnd((n) => n.classList.contains('req') && n.classList.contains('open')));
    button.title = button.ariaLabel = view.news ? 'New below · go to the end' : 'Go to the end';
  }

  function toEnd() {
    view.reading = null;
    view.news = false;
    held = null;
    room();
    list.scrollTop = list.scrollHeight;
    last = list.scrollTop;
    paint();
  }

  // After anything changed: stay at the end, or leave the view where you are reading.
  function sync() {
    if (!ready || !list.clientHeight) return;
    remember();   // you may have scrolled since the last scroll event
    if (view.reading) { room(); paint(); } else toEnd();
  }

  // Note where you are, unless it is where this file put you.
  function remember() {
    if (!ready || !list.clientHeight) return;
    const top = list.scrollTop;
    const moved = Math.abs(top - last) > 1;
    last = top;
    if (held !== null && Math.abs(top - held) < 2) return;
    held = null;
    if (atEnd()) { view.reading = null; view.news = false; } else if (view.reading || moved) view.reading = steps.anchor();
    paint();
  }

  // You went somewhere yourself, or opened a line that may push the end out of view.
  function moved() {
    room();
    held = null;
    view.reading = atEnd() ? null : steps.anchor();
    last = list.scrollTop;
    paint();
  }

  function hold() { held = last = list.scrollTop; paint(); }

  list.addEventListener('scroll', remember, { passive: true });
  // Show all on a long message too: what was opened is being read, not left for the end of the list.
  list.addEventListener('click', (e) => { if (e.target.closest('.fold-line, .figure-tools, .page-code, .bubble-more')) moved(); });
  button.onclick = toEnd;
  // The padding above is not a resize, so watch the outer box.
  new ResizeObserver(() => requestAnimationFrame(sync)).observe(list, { box: 'border-box' });

  // Something new in the list. Long text is shown from its start.
  function added(node) {
    if (view.reading) { view.news = true; return; }
    if (!node?.matches('.text') || node.offsetHeight + TOP + padding <= list.clientHeight) return;
    room();
    list.scrollTop += node.getBoundingClientRect().top - list.getBoundingClientRect().top - TOP;
    view.reading = { key: node.dataset.key, top: TOP };
    hold();
  }

  return {
    sync, remember, added,
    // A message you sent. `own`: just now, so go there even if you were reading further up.
    sent(node, own) {
      if (view.reading && !own) { view.news = true; return; }
      view.pin = node.dataset.key;
      toEnd();
    },
    // A diagram got its height (diagrams.js). Above what you are reading, that must not push it away;
    // in an answer that just came (`fresh`) it can make the text too long to show to its end.
    resize(node, change, fresh) {
      if (!ready || !list.clientHeight) { change(); return; }
      remember();
      const parent = node.parentElement;
      const next = node.nextElementSibling || parent.parentElement.nextElementSibling;
      const from = next?.getBoundingClientRect().top;
      const above = next && from <= list.getBoundingClientRect().top + 1;
      change();
      room();
      if (view.reading) {
        if (above) list.scrollTop += next.getBoundingClientRect().top - from;
        view.reading = above ? steps.anchor() : view.reading;
        hold();
        return;
      }
      if (fresh?.isConnected) added(fresh);
      sync();
    },
    // A match of find.js: bring it into view, clear of the `above` pixels its bar covers.
    show(range, above) {
      room();
      const box = list.getBoundingClientRect();
      const at = range.getBoundingClientRect();
      if (at.top < box.top + above || at.bottom > box.bottom - TOP) list.scrollTop += at.top - box.top - Math.max(above, list.clientHeight / 3);
      // Long lines of code scroll sideways on their own.
      for (let el = range.startContainer.parentElement; el !== list; el = el.parentElement) {
        if (el.scrollWidth <= el.clientWidth || getComputedStyle(el).overflowX === 'visible') continue;
        const side = el.getBoundingClientRect();
        if (at.left < side.left || at.right > side.right) el.scrollLeft += at.left - side.left - el.clientWidth / 3;
      }
      moved();
    },
    // Folding the steps of a turn moves everything: keep the line you are on in place.
    during(change) {
      change();
      room();
      if (view.reading && steps.restore(view.reading)) hold();
    },
    // Drawn again: back to where you were.
    restore() {
      ready = true;
      room();
      if (view.reading && steps.restore(view.reading)) hold(); else toEnd();
    },
  };
}
