// Chats and open terminals share a sidebar. One sequence is enough because
// filtering it by project preserves the order in each group.
export class SessionPins {
  last = 0;

  restore(task) {
    task.pinned = !!task.pinned;
    if (!task.pinned) return;
    // Freeze the old newest-first order ahead of new pins. The next normal
    // save persists this value, so loading never needs to rewrite task files.
    if (!Number.isSafeInteger(task.pinOrder)) task.pinOrder = -(task.updatedAt || task.createdAt || 0);
    this.last = Math.max(this.last, task.pinOrder);
  }

  update(session, pinned = session.pinned, moved = false) {
    if (!pinned) delete session.pinOrder;
    else if (!session.pinned || moved) session.pinOrder = ++this.last;
    session.pinned = !!pinned;
  }
}

const busyStates = new Set(['running', 'queued', 'stopping', 'waiting']);
export const isBusy = task => busyStates.has(task?.status);

export function compareSessions(a, b) {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned) return a.pinOrder - b.pinOrder || a.id.localeCompare(b.id);
  // A completed turn should never push an unfinished conversation down the list.
  const busy = isBusy(a);
  if (busy !== isBusy(b)) return busy ? -1 : 1;
  return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
}

// Projects in the order you dragged them into; the ones never placed follow by name.
export function compareProjects(a, b) {
  const place = (p) => p.order ?? Number.MAX_SAFE_INTEGER;
  return Number(!!b.pinned) - Number(!!a.pinned) || place(a) - place(b) || a.name.localeCompare(b.name);
}

// The sidebar lists sessions under the projects you keep there. Those of other projects appear in
// Recents while they work or wait for you, when pinned, and for a week after they were last used.
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
export function inRecents(session, now = Date.now()) {
  return !!session.pinned || session.status === 'live' || isBusy(session) || now - (session.updatedAt || session.createdAt || 0) < RECENT_MS;
}
