// Notes: the page with all of them, and the same note as a tab in a project. Both show one document,
// so it does not matter where you write. Files and what is known about them: src/main/notes.js.
import { esc } from './md.js';
import { uiIcon } from './preview.js';
import { menu } from './workspace.js';

const SAVE_MS = 400;
const LAST = 'olympus.notes.last';
const pinLabel = pinned => pinned ? 'Unpin' : 'Pin to top';

export function createNotes({ api, state, el, toast, attempt, ago, projectName, beside, inTab, show, changed }) {
  const docs = new Map();      // id -> { id, title, state, base, dirty, saving, timer, view }
  const views = new Set();
  const pictures = new Map();  // path -> data: URL
  let editor = null;           // note-editor.js, once a note is opened
  let current = null;          // the note on the page

  // ---------- documents ----------

  async function image(path) {
    if (!pictures.has(path)) {
      const url = await api.notes.image(path).catch(() => null);
      if (!url) return null;
      pictures.set(path, url);
      if (pictures.size > 60) pictures.delete(pictures.keys().next().value);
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

  const loading = new Map();
  function load(id) {
    if (docs.has(id)) return Promise.resolve(docs.get(id));
    if (!loading.has(id)) loading.set(id, read(id).finally(() => loading.delete(id)));
    return loading.get(id);
  }
  async function read(id) {
    editor ||= await import('./note-editor.js');
    const note = await attempt(() => api.notes.read(id));
    if (!note) return null;
    const doc = { id, title: note.title, base: note.hash, dirty: false, saving: null, view: null };
    doc.state = editor.noteState(note.text, {
      image, pasted,
      change(view, next, typed) {
        if (view !== doc.view) return;   // a hidden view still has older text
        doc.state = next;
        if (!typed) return;
        doc.dirty = true;
        clearTimeout(doc.timer);
        doc.timer = setTimeout(() => save(doc), SAVE_MS);
      },
    });
    docs.set(id, doc);
    return doc;
  }

  // One write at a time per note; what was typed meanwhile follows.
  async function save(doc) {
    clearTimeout(doc.timer);
    if (doc.saving) { await doc.saving; return doc.dirty ? save(doc) : undefined; }
    if (!doc.dirty) return undefined;
    doc.dirty = false;
    const text = doc.state.doc.toString();
    doc.saving = api.notes.write(doc.id, text, doc.base).then((r) => {
      doc.base = r.hash;
      if (r.other) toast(`This note was also changed by another program. That version is in “${r.other}”.`);
    }, (err) => {
      doc.dirty = true;   // kept here, and tried again with the next change
      toast(`Could not save “${doc.title}”. ${err.message}`, true);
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
    const rows = await api.notes.list().catch(() => null);
    if (!rows || run !== fresh) return;
    state.notes = new Map(rows.map((r) => [r.id, r]));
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
    for (const v of views) v.paint();
    if (state.view === 'notes') await drawList();
    changed();
  }
  api.notes.onUpdate(refresh);
  window.addEventListener('focus', refresh);

  // A new note without a word in it is gone once you turn away from it.
  async function leave(id) {
    const doc = docs.get(id);
    if (!id || inTab(id) || (state.view === 'notes' && current === id)) return;
    if (doc) await save(doc);
    if (doc?.state.doc.length) return;
    if (await api.notes.leave(id).catch(() => false)) docs.delete(id);
  }

  // projectId: the project you are in, remembered for its page.
  async function create(projectId = null) {
    const id = await attempt(() => api.notes.create(projectId));
    if (id) await refresh();
    return id;
  }

  async function remove(id) {
    const doc = docs.get(id);
    if (doc) { await save(doc); clearTimeout(doc.timer); }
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
      ${page ? '<button class="btn small ghost" data-beside>Open beside chat</button>' : ''}
      <button class="icon-btn" data-pin>${uiIcon('pin')}</button>
      <button class="icon-btn" data-more title="More" aria-label="More">${uiIcon('more')}</button></div>
      <div class="note-paper"><input class="note-title" aria-label="Title" autocomplete="off" spellcheck="false"><div class="note-text"></div></div>`;
    const $ = (s) => box.querySelector(s);
    const title = $('.note-title');
    const pin = $('[data-pin]');
    let view = null, doc = null, wanted = null, focusNext = false;

    function paint() {
      const row = doc && state.notes.get(doc.id);
      if (!row) return;
      $('.note-project').textContent = projectName(row.projectId) || '';
      pin.setAttribute('aria-pressed', row.pinned);
      pin.title = pinLabel(row.pinned);
      pin.setAttribute('aria-label', pin.title);
      const untitled = /^Untitled( \d+)?$/.test(doc.title);
      title.placeholder = untitled ? doc.title : 'Untitled';
      if (document.activeElement !== title) title.value = untitled ? '' : doc.title;
    }
    async function showNote(id, focus) {
      if (wanted === id && doc?.id === id) {
        // It was open somewhere else meanwhile.
        if (doc.view !== view) { doc.view = view; view.setState(doc.state); }
        paint(); if (focus) focusText();
        return;
      }
      wanted = id;
      focusNext = !!focus;
      if (doc?.view === view) doc.view = null;
      if (document.activeElement === title) title.blur();   // saves the title of the note before
      doc = null;
      const next = id && await load(id);
      if (wanted !== id) return;
      $('.note-paper').hidden = $('.note-bar').hidden = !next;
      if (!next) return;
      doc = next;
      view ||= editor.noteView($('.note-text'));
      doc.view = view;
      view.setState(doc.state);
      $('.note-paper').scrollTop = 0;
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
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    };
    pin.onclick = () => attempt(() => api.notes.pin(doc.id, !state.notes.get(doc.id)?.pinned));
    if (page) $('[data-beside]').onclick = () => beside(doc.id);
    $('[data-more]').onclick = (e) => menu(e, entries(doc.id));
    const self = { show: showNote, paint, focus: focusText, get id() { return doc?.id; } };
    views.add(self);
    return self;
  }

  function entries(id) {
    const row = state.notes.get(id);
    return [
      [pinLabel(row.pinned), () => attempt(() => api.notes.pin(id, !row.pinned))],
      ['Show in Finder', () => api.reveal(row.path)],
      ['Open in default app', () => api.openPath(row.path)],
      ['Move to Trash', () => remove(id)],
    ];
  }

  // ---------- the page ----------

  el.innerHTML = `<aside class="notes-side"><header><label class="library-search">${uiIcon('search')}<input type="search" placeholder="Search notes" aria-label="Search notes" autocomplete="off"></label>
    <button class="icon-btn" data-new title="New note (⌘N)" aria-label="New note">${uiIcon('plus')}</button></header><div class="notes-list"></div></aside><main class="notes-main"></main>
    <div class="notes-empty" hidden><p>Ideas, to-dos, things to come back to.</p><p class="muted">Only for you: notes are never sent to an agent.</p><button class="btn primary" data-new>New note</button></div>`;
  const list = el.querySelector('.notes-list');
  const search = el.querySelector('input');
  const page = createView(el.querySelector('.notes-main'), { page: true });

  async function drawList() {
    const query = search.value;
    const rows = query.trim() ? await api.notes.list(query).catch(() => []) : [...state.notes.values()];
    if (query !== search.value) return;
    const html = rows.map((r) => {
      const about = [projectName(r.projectId), r.left && `${r.left} to do`, r.brief].filter(Boolean).map(esc).join(' · ');
      return `<button class="note-row ${r.id === current ? 'on' : ''}" data-note="${r.id}"><span class="note-top">${r.pinned ? uiIcon('pin') : ''}<b>${esc(r.title)}</b><span>${esc(ago(r.updatedAt).replace('just now', 'now').replace(' ago', ''))}</span></span>
        <span class="note-brief">${about || 'Nothing in it yet'}</span></button>`;
    }).join('') || `<p class="notes-none">${query.trim() ? 'No matching notes.' : ''}</p>`;
    if (list.drawn !== html) list.drawn = list.innerHTML = html;
    const none = !state.notes.size;
    el.querySelector('.notes-empty').hidden = !none;
    el.querySelector('.notes-main').hidden = none;
  }
  async function select(id, focus) {
    const before = current;
    current = id || null;
    if (id) localStorage.setItem(LAST, id);
    await page.show(current, focus);
    await drawList();
    if (before && before !== current) leave(before);
  }
  async function add() {
    search.value = '';
    const id = await create();
    if (id) await select(id, true);
  }
  list.onclick = (e) => { const id = e.target.closest('[data-note]')?.dataset.note; if (id) select(id, true); };
  list.oncontextmenu = (e) => {
    const id = e.target.closest('[data-note]')?.dataset.note;
    if (id) menu(e, [['Open beside chat', () => beside(id)], ...entries(id)]);
  };
  for (const b of el.querySelectorAll('[data-new]')) b.onclick = add;
  search.oninput = drawList;
  search.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; drawList(); }
    if (e.key === 'Enter') { e.preventDefault(); list.querySelector('[data-note]')?.click(); }
  };

  // The page came up: the note you had last, or the newest.
  async function enter() {
    await refresh();
    const id = [current, localStorage.getItem(LAST)].find((x) => state.notes.has(x)) || state.notes.keys().next().value;
    await select(id, true);
  }
  return {
    createView, create, refresh, enter, add, leave,
    exit: () => { const id = current; current = null; page.show(null); leave(id); },
    open: (id) => { current = id; localStorage.setItem(LAST, id); show(); },
    find: () => { search.focus(); search.select(); },
    entries,
  };
}
