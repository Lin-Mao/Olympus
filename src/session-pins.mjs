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

export function compareSessions(a, b) {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned) return a.pinOrder - b.pinOrder || a.id.localeCompare(b.id);
  return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
}
