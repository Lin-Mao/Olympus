// Tab identity is independent of the pane displaying it. A pin changes visibility,
// never the session used to look up snapshots or the file's physical location.
export const chatKey = id => 'chat:' + id;
export const sessionOnly = rel => /^__(uploads|inline)\//.test(rel);
export const fileKey = (root, rel, source) => 'file:' + (sessionOnly(rel) ? source : root.replace(/\/+$/, '')) + '/' + rel;

export class Workspace {
  constructor(saved = {}) {
    this.tabs = saved.tabs || [];
    this.active = saved.active || [null, null];
    this.focused = saved.focused || 0;
    this.chat = saved.chat || 'new';
    this.ratio = saved.ratio || .5;
    this.files = saved.files ?? true;
    this.tree = saved.tree || { expanded: {} };
    this.left = saved.left ?? true;
    this.width = saved.width || 246;
    this.rail = saved.rail || 256;
    this.follow = saved.follow || {};
    this.closed = [];
  }

  tab(key) { return this.tabs.find(t => t.key === key); }
  visible(t) { return !t.owner || t.pinned || t.owner === this.chat || this.follow[this.chat] === t.key; }
  group(i) { return this.tabs.filter(t => t.group === i && this.visible(t)); }
  current(i = this.focused) { return this.tab(this.active[i]); }

  // A user-selected document or another live chat always wins over an automatic preview.
  reconcile() {
    for (const i of [0, 1]) {
      const choices = this.group(i);
      const cur = this.current(i);
      if (choices.includes(cur)) continue;
      const previous = choices.find(t => t.key === this.follow[this.chat]);
      this.active[i] = (previous || choices.at(-1))?.key || null;
    }
    if (!this.current()) this.focused = this.active[0] ? 0 : 1;
  }

  activate(t, focus = true) {
    if (t.chat) this.chat = t.chat;
    if (t.owner && !t.pinned) this.follow[this.chat] = t.key;
    this.active[t.group] = t.key;
    if (focus) this.focused = t.group;
    this.reconcile();
  }

  openChat(id, group) {
    let t = this.tab(chatKey(id));
    if (!t) {
      const last = this.tab(chatKey(this.chat));
      const dest = group ?? last?.group ?? 0;
      t = { key: chatKey(id), chat: id, group: dest };
      this.tabs.push(t);
    }
    this.activate(t);
    return t;
  }

  openFile(doc, { group, temporary, auto, background } = {}) {
    const existing = this.tab(doc.key);
    if (existing) {
      if (auto) return existing;
      if (!existing.pinned && !doc.owner) existing.owner = null;
      else if (!this.visible(existing)) existing.owner = doc.owner;
      if (!temporary) existing.temporary = false;
      this.activate(existing);
      return existing;
    }
    if (auto && !background && this.current(group)) return null;
    if (temporary) {
      const old = this.group(group).find(t => t.temporary && !t.pinned);
      if (old) this.tabs.splice(this.tabs.indexOf(old), 1);
    }
    const tab = { ...doc, group, temporary: !!temporary };
    this.tabs.push(tab);
    if (!background) this.activate(tab, !auto);
    return tab;
  }

  pin(t) {
    t.pinned = !t.pinned;
    t.temporary = false;
    if (!t.pinned && t.owner && !this.visible(t)) this.reconcile();
  }

  close(t, remember = true) {
    if (!t || !this.tabs.includes(t)) return;
    const i = t.group;
    const before = this.group(i);
    const at = before.indexOf(t);
    this.tabs.splice(this.tabs.indexOf(t), 1);
    if (remember) { this.closed.push(t); this.closed = this.closed.slice(-20); }
    for (const id of Object.keys(this.follow)) if (this.follow[id] === t.key) delete this.follow[id];
    if (this.active[i] === t.key) {
      const next = before[at + 1] || before[at - 1];
      this.active[i] = next?.key || null;
      if (next?.chat) this.chat = next.chat;
    }
    if (t.chat === this.chat) this.chat = this.current(1 - i)?.chat || this.tabs.find(x => x.chat)?.chat || 'new';
    this.reconcile();
  }

  move(t, group, before) {
    if (before === t) return;
    const old = t.group;
    const remaining = this.group(old).filter(x => x !== t);
    this.tabs.splice(this.tabs.indexOf(t), 1);
    t.group = group;
    t.temporary = false;
    this.tabs.splice(before ? this.tabs.indexOf(before) : this.tabs.length, 0, t);
    if (old !== group && this.active[old] === t.key) this.active[old] = remaining.at(-1)?.key || null;
    this.activate(t);
  }
}
