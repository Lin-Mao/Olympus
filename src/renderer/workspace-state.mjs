// A file's key names the physical document. Its tab and reading state belong to
// a chat, independently of the scope that authorizes access to the document.
export const chatKey = id => 'chat:' + id;
export const sessionOnly = rel => /^__(uploads|inline)\//.test(rel);
export const fileKey = (root, rel, source) => 'file:' + (sessionOnly(rel) ? source : root.replace(/\/+$/, '')) + '/' + rel;
const documentTab = t => !t.chat && !t.term && !t.note;
const normal = { rail: 256, files: 246 };
const wide = { rail: 300, files: 250 };

export class Workspace {
  constructor(saved = {}) {
    this.tabs = saved.tabs || [];
    this.active = saved.active || [null, null];
    this.focused = saved.focused || 0;
    this.chat = saved.chat || 'new';
    this.tree = saved.tree || { expanded: {} };
    this.left = saved.left ?? true;
    // Old layouts persisted the defaults too. Only store explicit overrides
    // from now on, even when a drag happens to end at an old default.
    this.railWidth = saved.railWidth ?? (saved.rail === normal.rail ? undefined : saved.rail);
    this.filesWidth = saved.filesWidth ?? (saved.width === normal.files ? undefined : saved.width);
    this.closed = [];
    this.replaced = [];   // recent previews another file took the place of, for where you were in them
    this.defaultFiles = saved.defaultFiles ?? saved.files ?? true;
    this.views = Object.assign(Object.create(null), saved.views);
    if (!saved.views && this.tabs.length) this.migrate(saved);
  }

  sidebarWidths(windowWidth) {
    // Round the combined width once so expanding the window never shrinks the workspace.
    const scale = Math.min(1, Math.max(0, (windowWidth - 1400) / 50));
    const interpolate = (from, to) => Math.round(from + scale * (to - from));
    const total = interpolate(normal.rail + normal.files, wide.rail + wide.files);
    const files = interpolate(normal.files, wide.files);
    return { rail: this.railWidth ?? total - files, files: this.filesWidth ?? files };
  }

  view(id = this.chat) {
    return this.views[id] ??= { files: this.defaultFiles, ratio: .5, zoom: null, selected: [null, null] };
  }
  get files() { return this.view().files; }
  set files(value) { this.view().files = value; }
  get ratio() { return this.view().ratio; }
  set ratio(value) { this.view().ratio = value; }
  get zoom() { return this.view().zoom; }
  set zoom(value) { this.view().zoom = value; }

  // Old workspaces saved one active pair and sometimes one followed file per chat.
  // Keep unowned tree tabs with the last chat, without turning them into pins.
  migrate(saved) {
    for (const t of this.tabs) {
      if (documentTab(t)) t.owner ||= this.chat;
      const view = this.view(t.chat || t.owner || this.chat);
      view.files = saved.files ?? this.defaultFiles;
      view.ratio = saved.ratio || .5;
    }
    for (const [id, key] of Object.entries(saved.follow || {})) {
      const t = this.tab(key, id);
      if (t?.owner === id) this.view(id).selected[t.group] = key;
    }
    for (const i of [0, 1]) {
      const t = this.current(i);
      if (t?.owner) this.view().selected[i] ||= t.key;
      if (!t || t.owner) this.active[i] = this.view().selected[i];
    }
  }

  // Project tabs are shared. A pinned document in another chat is only a
  // shortcut until the user chooses it, never a candidate for automatic focus.
  visible(t) { return !t.owner || t.owner === this.chat; }
  tab(key, id = this.chat) { return this.tabs.find(t => t.key === key && (!t.owner || t.owner === id)); }
  group(i) { return this.tabs.filter(t => t.group === i && this.visible(t)); }
  current(i = this.focused) { return this.tab(this.active[i]); }
  pinFor(t) { return this.tabs.find(x => x.pinned && x.key === t.key); }
  bar(i) {
    const tabs = this.group(i);
    for (const pin of this.tabs) {
      if (!pin.pinned || this.tab(pin.key)) continue;
      // A collapsed preview must not make its pins unreachable.
      const dest = this.zoom ?? (this.active[pin.group] ? pin.group : 1 - pin.group);
      if (dest === i) tabs.push(pin);
    }
    return tabs;
  }

  reconcile() {
    for (const i of [0, 1]) {
      if (this.current(i)?.group === i) continue;
      const previous = this.tab(this.view().selected[i]);
      this.active[i] = previous?.group === i ? previous.key : null;
    }
    if (!this.current()) this.focused = this.active[0] ? 0 : 1;
    if (!this.active.every(Boolean)) this.zoom = null;
    if (this.zoom != null) this.focused = this.zoom;
  }

  selectChat(id, group) {
    if (id === this.chat) return;
    const peer = this.current(1 - group);
    this.chat = id;
    // Keep a second live chat, note or terminal. A document, even a pin,
    // must yield to the incoming session's selection (including no preview).
    if (!peer || documentTab(peer)) this.active[1 - group] = this.view().selected[1 - group];
    else if (this.zoom !== group) this.zoom = null;
  }

  activate(t, focus = true) {
    if (!this.visible(t)) return this.openPin(t);
    if (t.chat) this.selectChat(t.chat, t.group);
    if (t.owner) {
      const previous = this.current(t.group);
      if (t.borrowed && previous?.owner && !previous.borrowed) t.returnTo = previous.key;
      this.view().selected[t.group] = t.key;
    }
    this.active[t.group] = t.key;
    if (focus) this.focused = t.group;
    this.reconcile();
  }

  // After the window stopped twice in a row (workspace.js): the new session alone, and nothing beside
  // it. A file that was open beside the new session's page is part of what was shown, and would be put
  // back by reconcile() from what that page remembers: forgotten here too. Every tab stays in its bar.
  plain() {
    this.active = [null, null];
    Object.assign(this.view('new'), { selected: [null, null], zoom: null });
    const shown = this.openChat('new', 0);
    // A group with nothing shown in it is not drawn, its bar neither: the files of the new session's
    // page come into the bar that is, or their tabs could not be found again.
    for (const t of this.tabs) if (t.owner === 'new') t.group = shown.group;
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

  started(id) {
    const t = this.tab(chatKey('new'));
    if (!t) return;
    if (this.active[t.group] === t.key) this.active[t.group] = chatKey(id);
    t.chat = id;
    t.key = chatKey(id);
    for (const doc of [...this.tabs, ...this.closed, ...this.replaced]) if (doc.owner === 'new') doc.owner = id;
    if (this.views.new) this.views[id] = this.views.new;
    delete this.views.new;
    if (this.chat === 'new') this.chat = id;
    return t;
  }

  openFile(doc, { group, temporary, auto, background } = {}) {
    const existing = this.tab(doc.key);
    if (existing) {
      if (auto) return existing;
      if (!temporary) existing.temporary = false;
      this.activate(existing);
      return existing;
    }
    if (auto && !background && this.current(group)) return null;
    if (temporary) {
      // Do not activate an adjacent chat in between replacing two temporary tabs.
      const old = this.group(group).find(t => t.temporary && !this.pinFor(t));
      if (old) {
        this.tabs.splice(this.tabs.indexOf(old), 1);
        this.replaced = [...this.replaced, old].slice(-8);
      }
    }
    // Opened again: the same tab, so it is still where you were reading.
    const before = this.replaced.find(t => t.key === doc.key && t.owner === this.chat);
    this.replaced = this.replaced.filter(t => t !== before);
    const tab = Object.assign(before || {}, doc, { group, temporary: !!temporary && !this.pinFor(doc) });
    if (before) tab.v = null;
    if (documentTab(tab)) tab.owner = this.chat;
    this.tabs.push(tab);
    if (!background) this.activate(tab, !auto);
    return tab;
  }

  openPin(pin) {
    if (!pin.pinned) return;
    const chat = this.tab(chatKey(this.chat));
    const group = chat && this.current(chat.group) === chat ? 1 - chat.group : pin.group;
    const { key, scope, cwd, rel, kind, title, detached } = pin;
    return this.openFile({ key, scope, cwd, rel, kind, title, detached, borrowed: true }, { group });
  }

  pin(t) {
    const pin = this.pinFor(t);
    if (!pin) {
      t.pinned = true;
      t.temporary = false;
      return;
    }
    pin.pinned = false;
    for (const copy of [...this.tabs]) {
      if (copy.borrowed && copy.key === pin.key) this.close(copy, false);
    }
    this.closed = this.closed.filter(x => !x.borrowed || x.key !== pin.key);
  }

  close(t, remember = true) {
    if (!t || !this.tabs.includes(t)) return;
    if (t.pinned) this.pin(t);
    const i = t.group;
    // The files of a chat go out of sight with it, so they cannot take its place.
    const before = this.group(i).filter(x => !t.chat || x.owner !== t.chat);
    const at = before.indexOf(t);
    const active = this.current(i) === t;
    this.tabs.splice(this.tabs.indexOf(t), 1);
    if (remember) { this.closed.push(t); this.closed = this.closed.slice(-20); }
    const previous = t.returnTo && this.tab(t.returnTo, t.owner);
    const back = previous?.group === i ? previous : null;
    if (t.owner && this.views[t.owner]?.selected[i] === t.key) {
      const other = back || this.tabs.findLast(x => x.owner === t.owner && x.group === i);
      this.views[t.owner].selected[i] = other?.key || null;
    }
    if (active) {
      const next = back || before[at + 1] || before[at - 1];
      this.active[i] = next?.key || null;
      if (next?.owner) this.view().selected[i] = next.key;
      if (next?.chat) this.selectChat(next.chat, i);
    }
    if (t.chat === this.chat) {
      const next = this.current(1 - i)?.chat || this.tabs.find(x => x.chat)?.chat || 'new';
      this.selectChat(next, 1 - i);
    }
    this.reconcile();
  }

  move(t, group, before) {
    if (before === t || !this.tabs.includes(t)) return;
    if (before && !this.tabs.includes(before)) before = undefined;
    const old = t.group;
    const remaining = this.group(old).filter(x => x !== t);
    this.tabs.splice(this.tabs.indexOf(t), 1);
    t.group = group;
    t.temporary = false;
    this.tabs.splice(before ? this.tabs.indexOf(before) : this.tabs.length, 0, t);
    // What stays in front where it was. A conversation moved aside leaves the one beside it, so two can
    // be read side by side. A document moved aside leaves its own conversation or another document, but
    // not a different conversation: that would show one chat while the workspace follows another.
    if (old !== group && this.active[old] === t.key) {
      const next = t.chat ? remaining.at(-1)
        : remaining.find(x => x.chat && x.chat === this.chat) || remaining.findLast(x => !x.chat);
      this.active[old] = next?.key || null;
    }
    const view = t.owner && this.views[t.owner];
    if (old !== group && view?.selected[old] === t.key) {
      view.selected[old] = this.tabs.findLast(x => x !== t && x.group === old && x.owner === t.owner)?.key || null;
    }
    this.activate(t);
  }
}
