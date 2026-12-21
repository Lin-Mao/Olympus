// Notes: the page with all of them, and the same note as a tab in a project. Both show one document,
// so it does not matter where you write. Files and what is known about them: src/main/notes.js.
import { esc } from './md.js';
import { uiIcon } from './preview.js';
import { createNoteList, noteLabels } from './note-list.js';
import { createNoteTabs } from './note-tabs.js';
import { artifactMime, noteMime, sessionMime } from './artifact-ref.mjs';
import { createNoteLinks } from './note-links.js';

const SAVE_MS = 400;
const LAST = 'olympus.notes.last';
const pinLabel = pinned => pinned ? 'Unpin' : 'Pin to top';

export function createNotes({ api, state, el, toast, attempt, ago, project, modal, beside, inTab, show, changed, artifacts, menu, openSession, openTab }) {
  // A linked note opens on this page from a note on it, and as a tab from one in a project.
  const links = createNoteLinks({
    state, artifacts, menu, toast, attempt, ago, project, openSession,
    openNote: (id, body) => (body && el.contains(body) ? selectTab(id) : openTab(id)),
  });
  const editorLinks = { ...links, pick: (view, range) => links.pick(view, range, [...views].find(v => v.view === view)?.id) };
  const docs = new Map();      // id -> { id, title, state, base, dirty, saving, timer, view }
  const views = new Set();
  const pictures = new Map();  // path -> data: URL
  let editor = null;           // note-editor.js, once a note is opened

  // ---------- documents ----------

  // Pasted screenshots are megabytes each as data: URLs. Keep the recent ones, up to a size.
  let pictureChars = 0;
  async function image(path) {
    if (!pictures.has(path)) {
      const url = await api.notes.image(path).catch(() => null);
      if (!url) return null;
      if (!pictures.has(path)) { pictures.set(path, url); pictureChars += url.length; }
      while (pictures.size > 1 && (pictures.size > 60 || pictureChars > 48e6)) {
        const [old, value] = pictures.entries().next().value;
        pictures.delete(old);
        pictureChars -= value.length;
      }
    }
    return pictures.get(path);
  }
  async function pasted(file) {
    const data = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => resolve('');
      r.readAsDataURL(file);
    });
    return attempt(() => api.notes.addImage(file.type, data));
  }

  async function pasteImages(doc, files, from, to) {
    if (page.id === doc.id && state.view === 'notes') tabs.retain(doc.id);
    doc.pasting++;
    try {
      for (const file of files) {
        const path = await pasted(file);
        if (!path || docs.get(doc.id) !== doc) return;
        const text = doc.state.doc;
        from = Math.min(from, text.length);
        to = Math.min(to, text.length);
        const insert = `${from > text.lineAt(from).from ? '\n' : ''}![](${path})\n`;
        const change = { changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true };
        if (doc.view) doc.view.dispatch(change);
        else { doc.state = doc.state.update(change).state; doc.dirty = true; }
        from = to = from + insert.length;
      }
    } finally {
      doc.pasting--;
      if (!doc.view && docs.has(doc.id)) { await save(doc); leave(doc.id); }
    }
  }

  // Every note opened since launch would stay with its text, syntax tree and undo steps. Those not on
  // screen and saved are let go, looked at longest ago first, and read again when opened.
  const KEEP_DOCS = 20;
  function trimDocs() {
    // A pane keeps hold of its note while the Notes page shows it (and has its `view`). Let go here,
    // it would be read again as a second copy, and the pane would later save its old text over the new.
    const held = new Set([...views].map((v) => v.id));
    for (const doc of [...docs.values()]) {
      if (docs.size <= KEEP_DOCS) return;
      if (!doc.view && !doc.dirty && !doc.saving && !doc.pasting && !held.has(doc.id)) docs.delete(doc.id);
    }
  }
  const loading = new Map();
  function load(id) {
    if (docs.has(id)) {
      const doc = docs.get(id);
      docs.delete(id);
      docs.set(id, doc);   // most recent last
      return Promise.resolve(doc);
    }
    if (!loading.has(id)) loading.set(id, read(id).finally(() => loading.delete(id)));
    return loading.get(id);
  }
  async function read(id) {
    editor ||= await import('./note-editor.js');
    editor.tableMenu(menu);
    const note = await attempt(() => api.notes.read(id));
    if (!note) return null;
    const doc = { id, title: note.title, base: note.hash, dirty: false, saving: null, view: null, pasting: 0 };
    doc.state = editor.noteState(note.text, {
      image, artifacts: editorLinks, pasted: (files, from, to) => pasteImages(doc, files, from, to),
      refused: (message) => toast(message, true),
      change(view, next, typed, checkbox) {
        if (view !== doc.view) return;   // a hidden view still has older text
        doc.state = next;
        if (!typed) return;
        if (!checkbox && page.id === id && state.view === 'notes') tabs.retain(id);
        doc.dirty = true;
        doc.retries = 0;   // written in again: tried again by itself for as long as before
        clearTimeout(doc.timer);
        doc.timer = setTimeout(() => save(doc), SAVE_MS);
      },
    });
    docs.set(id, doc);
    trimDocs();
    return doc;
  }

  // One write at a time per note; what was typed meanwhile follows.
  // byItself: tried again after a save that failed, not because something was written.
  const RETRIES = 24;
  async function save(doc, byItself = false) {
    clearTimeout(doc.timer);
    clearTimeout(doc.retry);
    if (doc.saving) { await doc.saving; return doc.dirty ? save(doc, byItself) : undefined; }
    if (!doc.dirty) return undefined;
    doc.dirty = false;
    const text = doc.state.doc.toString();
    doc.saving = api.notes.write(doc.id, text, doc.base).then((r) => {
      doc.base = r.hash;
      if (doc.failed) { doc.failed = false; doc.retries = 0; toast(`“${doc.title}” is saved now.`); }
      if (r.other) toast(`This note was also changed by another program. That version is in “${r.other}”.`);
      if (r.restored) toast(`“${doc.title}” was removed by another program while you wrote in it. What you wrote is kept in it again.`);
    }, (err) => {
      doc.dirty = true;   // kept here
      // A folder that was away for a moment (a disk taken out, a sync) is back before you write again,
      // and what you wrote would wait for that: it is tried again by itself, after three seconds and
      // then less often, for some ten minutes. Only those tries count, not the ones your writing makes.
      const first = !doc.failed;
      doc.failed = true;
      if (byItself) doc.retries = (doc.retries || 0) + 1;
      const more = (doc.retries || 0) < RETRIES;
      // Said at the first failure, and again when it is no longer tried by itself: not at every try.
      if (first) toast(`Could not save “${doc.title}”. ${err.message}`, true);
      else if (!more) toast(`“${doc.title}” is still not saved. ${err.message} It is kept here, and saved when you write in it again or leave it.`, true);
      clearTimeout(doc.retry);
      if (more) doc.retry = setTimeout(() => { if (docs.get(doc.id) === doc && doc.dirty && !doc.saving) save(doc, true); }, Math.min(30000, 3000 * ((doc.retries || 0) + 1)));
    }).finally(() => { doc.saving = null; });
    return doc.saving;
  }
  window.addEventListener('pagehide', () => {
    for (const doc of docs.values()) if (doc.dirty) { doc.dirty = false; api.notes.flush(doc.id, doc.state.doc.toString(), doc.base); }
  });

  // The folder changed, here or in another program.
  let fresh = 0;
  async function refresh() {
    const run = ++fresh;
    const catalog = await api.notes.catalog().catch(() => null);
    if (!catalog || run !== fresh) return;
    const before = state.notes.get(tabs.current);
    state.noteGroups = catalog.groups;
    state.notes = new Map(catalog.rows.map((r) => [r.id, r]));
    for (const doc of [...docs.values()]) {
      const row = state.notes.get(doc.id);
      if (!row) { if (!doc.dirty) docs.delete(doc.id); continue; }
      doc.title = row.title;
      if (row.hash === doc.base || doc.dirty || doc.saving) continue;
      const now = await api.notes.read(doc.id).catch(() => null);
      if (!now || doc.dirty || doc.saving) continue;
      const change = editor.replaceText(doc.state, now.text);
      doc.base = now.hash;
      if (!change) continue;
      if (doc.view) doc.view.dispatch(change); else doc.state = doc.state.update(change).state;
    }
    if (run !== fresh) return;
    const previous = tabs.current;
    tabs.reconcile();
    const row = state.notes.get(tabs.current);
    const moved = state.view === 'notes' && row && before?.id === row.id
      && (before.groupId !== row.groupId || before.pinned !== row.pinned);
    if (moved) list.reveal(row);
    if (state.view === 'notes' && previous !== tabs.current) await select(tabs.current || list.first());
    links.paintAll();
    await projectsChanged();
    if (moved) list.scrollTo(row.id);
    changed();
  }
  function projectsChanged() {
    for (const v of views) v.paint();
    if (state.view === 'notes') { tabs.draw(); return list.draw(); }
  }
  api.notes.onUpdate(refresh);
  window.addEventListener('focus', refresh);

  // A new note without a word in it is gone once you turn away from it.
  async function leave(id) {
    const doc = docs.get(id);
    if (!id || inTab(id) || (state.view === 'notes' && tabs.current === id)) return;
    if (doc) await save(doc);
    if (doc?.pasting || doc?.state.doc.length) return;
    if (await api.notes.leave(id).catch(() => false)) docs.delete(id);
  }

  // projectId: the project you are in, remembered for its page.
  async function create(projectId = null, groupId = null) {
    const id = await attempt(() => api.notes.create(projectId, undefined, groupId));
    if (id) await refresh();
    return id;
  }

  async function remove(id) {
    const doc = docs.get(id);
    if (doc) { await save(doc); clearTimeout(doc.timer); clearTimeout(doc.retry); }
    if (!await attempt(() => api.notes.remove(id).then(() => true))) return;
    docs.delete(id);
    toast('Moved to the Trash.');
    await refresh();
  }

  // ---------- one note on screen ----------

  // page: on the page of all notes, where it can also be opened beside a chat.
  function createView(box, { page = false } = {}) {
    box.classList.add('note');
    box.innerHTML = `<div class="note-bar"><span class="note-project"></span><span class="spacer"></span>
      ${page ? `<button class="btn small ghost" data-beside title="Open beside chat" aria-label="Open beside chat">${uiIcon('panes')}<span>Open beside chat</span></button>` : ''}
      <button class="icon-btn" data-pin>${uiIcon('pin')}</button>
      <button class="icon-btn" data-more title="More" aria-label="More">${uiIcon('more')}</button></div>
      <div class="note-body"><div class="note-column"><div class="note-paper">
        <input class="note-title" aria-label="Title" autocomplete="off" spellcheck="false"><div class="note-text"></div>
      </div></div></div>`;
    const $ = (s) => box.querySelector(s);
    const title = $('.note-title');
    const paper = $('.note-paper');
    const body = $('.note-body');
    if (page) {
      paper.id = 'notes-paper';
      paper.onscroll = () => { if (doc && paper.clientHeight) doc.pageTop = paper.scrollTop; };
      title.oninput = () => { if (doc) tabs.retain(doc.id); };
    }
    const pin = $('[data-pin]');
    let view = null, doc = null, wanted = null, focusNext = false;

    function paint() {
      const row = doc && state.notes.get(doc.id);
      if (!row) return;
      const group = state.noteGroups.find(g => g.id === row.groupId);
      const meta = $('.note-project');
      const labels = noteLabels(group?.name, project(row.projectId));
      if (meta.snapshot !== labels) { meta.innerHTML = labels; meta.snapshot = labels; }
      pin.setAttribute('aria-pressed', row.pinned);
      pin.title = pinLabel(row.pinned);
      pin.setAttribute('aria-label', pin.title);
      const untitled = /^Untitled( \d+)?$/.test(doc.title);
      title.placeholder = untitled ? doc.title : 'Untitled';
      if (document.activeElement !== title) title.value = untitled ? '' : doc.title;
    }
    async function showNote(id, focus) {
      if (!page && id && state.view !== 'chat') return;
      if (wanted === id && doc?.id === id) {
        // It was open somewhere else meanwhile.
        if (doc.view !== view) { doc.view = view; view.setState(doc.state); }
        paint(); if (focus) focusText();
        return;
      }
      artifacts.close(body);
      wanted = id;
      focusNext = !!focus;
      if (doc?.view === view) doc.view = null;
      if (document.activeElement === title) title.blur();   // saves the title of the note before
      doc = null;
      const next = id && await load(id);
      if (wanted !== id || (!page && id && state.view !== 'chat')) return;
      $('.note-paper').hidden = $('.note-bar').hidden = !next;
      if (!next) return;
      doc = next;
      view ||= editor.noteView($('.note-text'));
      doc.view = view;
      view.setState(doc.state);
      paper.scrollTop = page ? doc.pageTop || 0 : 0;
      paint();
      if (focusNext) focusText();
    }
    function focusText() {
      if (!doc) { focusNext = true; return; }   // once it is loaded
      focusNext = false;
      // A note without a name or a word: start with its name.
      if (!title.value && !doc.state.doc.length) title.focus(); else view.focus();
    }
    async function rename() {
      const target = doc;
      const value = title.value.trim();
      if (!target || !value || value === target.title) { paint(); return; }
      const name = await attempt(() => api.notes.rename(target.id, value));
      if (name) target.title = name;
      paint();
    }
    title.onblur = rename;
    title.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); view.focus(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); title.value = ''; title.blur(); }
    };
    // A click below the last line goes on writing there.
    $('.note-paper').onmousedown = (e) => {
      if (e.target !== $('.note-paper') && e.target !== $('.note-text')) return;
      e.preventDefault();
      // Below a table that ends the note, a new line to write on.
      const end = view.state.doc.length;
      view.dispatch(editor.inTable(view.state, end) ? { changes: { from: end, insert: '\n' }, selection: { anchor: end + 1 } } : { selection: { anchor: end } });
      view.focus();
    };
    pin.onclick = () => attempt(() => api.notes.pin(doc.id, !state.notes.get(doc.id)?.pinned));
    if (page) $('[data-beside]').onclick = () => beside(doc.id);
    $('[data-more]').onclick = e => {
      const target = doc;
      if (!target) return;
      list.noteMenu(e, target.id, false, page, () => editor.insertTable(view), () => {
        if (doc !== target) return;
        artifacts.choose(body, state.notes.get(doc.id)?.projectId, id => {
          if (doc === target) editor.insertArtifact(view, id);
        });
      }, () => {
        if (doc !== target) return;
        const at = view.state.selection.main;
        links.pick(view, { from: at.from, to: at.to }, target.id);
      });
    };
    const dropped = [[artifactMime, 'artifact'], [noteMime, 'note'], [sessionMime, 'session']];
    paper.addEventListener('dragover', e => {
      if (!dropped.some(([mime]) => e.dataTransfer.types.includes(mime))) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    }, true);
    paper.addEventListener('drop', e => {
      const [, kind] = dropped.find(([mime]) => e.dataTransfer.types.includes(mime)) || [];
      const id = kind && e.dataTransfer.getData(dropped.find(([, k]) => k === kind)[0]);
      if (!id || !doc) return;
      e.preventDefault();
      e.stopPropagation();
      const known = { artifact: state.shelf, note: state.notes, session: state.tasks }[kind];
      // A group dragged from the list, or the note into itself.
      if (!known.has(id) || id === doc.id) return kind === 'artifact' ? toast('This document is no longer in Artifacts.') : undefined;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      artifacts.close(body);
      if (pos == null) view.dispatch({ selection: { anchor: view.state.doc.length } });
      editor.insertRef(view, { kind, id }, pos == null ? null : { from: pos, to: pos });
    }, true);
    const self = { show: showNote, paint, focus: focusText, get id() { return doc?.id; }, get view() { return view; } };
    views.add(self);
    return self;
  }

  // The project whose sessions may read the note.
  function link(id) {
    const row = state.notes.get(id);
    const now = project(row.projectId);
    const start = now?.id || (state.projects.some((p) => p.id === state.projectId) ? state.projectId : state.projects[0]?.id);
    modal('Link to project', `<p>AI sessions in that project can read this note. They cannot change it. Other sessions cannot read it.</p>
      <label class="field"><span>Project</span><select data-project><option value="">None, only for you</option>${
      state.projects.map((p) => `<option value="${esc(p.id)}" ${p.id === start ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`, {
      okLabel: 'Save', focus: '[data-project]',
      onOk: async (box) => !!await attempt(() => api.notes.link(id, box.querySelector('[data-project]').value || null).then(() => true)),
    });
  }

  function entries(id) {
    const row = state.notes.get(id);
    return [
      [pinLabel(row.pinned), () => attempt(() => api.notes.pin(id, !row.pinned))],
      [project(row.projectId) ? 'Change project…' : 'Link to project…', () => link(id)],
      ['Copy Link', () => links.copy({ kind: 'note', id })],
      ['Show in Finder', () => api.reveal(row.path)],
      ['Open in default app', () => api.openPath(row.path)],
      ['Move to Trash', () => remove(id)],
    ];
  }

  // ---------- the page ----------

  el.innerHTML = `<aside class="notes-side"></aside><main class="notes-main"></main>
    <div class="notes-empty" hidden><p>Ideas, to-dos, things to come back to.</p><p class="muted">Only for you. Link a note to a project to let its AI sessions read it.</p><button class="btn primary" data-new>New note</button></div>`;
  const page = createView(el.querySelector('.notes-main'), { page: true });
  const bar = document.createElement('div');
  bar.className = 'note-tabs';
  bar.hidden = true;
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', 'Open notes');
  el.querySelector('.note-bar').prepend(bar);
  const tabs = createNoteTabs({ bar, state, project, select: selectTab, close });
  const list = createNoteList({
    api, state, el, modal, attempt, ago, project, beside, entries, add, select, tabs,
  });

  async function select(id, focus, keep = false) {
    if (id && !state.notes.has(id)) return;
    const before = page.id;
    if (id) {
      tabs.open(id, keep);
      localStorage.setItem(LAST, id);
    } else tabs.draw();
    el.querySelector('.notes-empty').hidden = !!id;
    el.querySelector('.notes-main').hidden = !id;
    await page.show(id, focus);
    await list.draw();
    if (before && before !== id) leave(before);
  }
  async function selectTab(id, keep) {
    list.reveal(state.notes.get(id));
    await select(id, true, keep);
    if (id && id === tabs.current) list.scrollTo(id);
  }
  function close(id = tabs.current) {
    if (!id) return;
    const active = id === tabs.current;
    tabs.remove(id);
    if (active) selectTab(tabs.current);
    else { tabs.draw(); list.markTabs(); }
  }
  async function add(groupId = list.selectedGroup()) {
    const id = await create(null, groupId);
    if (!id) return;
    list.reveal(state.notes.get(id));
    await select(id, true);
    list.scrollTo(id);
  }

  // The page came up: the note you had last, or the newest.
  async function enter() {
    await refresh();
    if (state.view !== 'notes') return;
    const id = tabs.current || list.first(localStorage.getItem(LAST));
    await select(id, true);
  }
  return {
    createView, create, refresh, enter, add, leave, projectsChanged, close,
    exit: () => { const id = page.id; page.show(null); leave(id); },
    open: (id) => { list.reveal(state.notes.get(id)); tabs.open(id); show(); },
    find: list.find,
    entries, links,
  };
}
