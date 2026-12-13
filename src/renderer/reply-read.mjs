// A window gaining focus doesn't mean the user saw a reply. Check after the
// selected conversation has been painted, including its saved scroll position.
export function replyInView(thread, seq) {
  const list = thread.el;
  if (!list.isConnected || !list.clientHeight || !(thread.renderedThrough >= seq)) return false;
  // A result may repeat a text event, and artifacts may follow the last text.
  // Reaching the end also covers turns that only produced files.
  if (list.scrollHeight - list.scrollTop - list.clientHeight <= 2) return true;
  const reply = Array.from(list.querySelectorAll('.ev.text[data-event-seq]'))
    .findLast(node => Number(node.dataset.eventSeq) <= seq);
  if (!reply) return false;
  const rect = reply.getBoundingClientRect(), viewport = list.getBoundingClientRect();
  return Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top) >= Math.min(16, rect.height) && rect.height > 0;
}

export function replyReader({ thread, unread, viewing, read, frame = requestAnimationFrame }) {
  return function check(event) {
    const current = thread();
    if (!current) return;
    const seq = unread(current.id);
    if (!seq || current.readingSeq === seq || current.scheduledSeq === seq) return;
    // Restoring a tab or following background output also causes scroll events.
    if (event?.type === 'scrollend' && current.openedSeq !== seq) return;
    current.openedSeq = current.scheduledSeq = seq;
    frame(async () => {
      if (current.scheduledSeq === seq) delete current.scheduledSeq;
      if (current !== thread() || !viewing(current.id) || unread(current.id) !== seq || !replyInView(current, seq)) return;
      current.readingSeq = seq;
      try { await read(current.id, seq); }
      finally { if (current.readingSeq === seq) delete current.readingSeq; }
    });
  };
}
