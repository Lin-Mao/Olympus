// What a note links to besides Artifacts: other notes and sessions, down to one message. The note keeps
// only the id (artifact-ref.mjs). Titles, projects and times are looked up here each time it is drawn.
import { esc, fileName } from './md.js';
import { uiIcon, kindIcon } from './preview.js';
import { agentIcon } from './icons.js';
import { messageTime } from '../session-pins.mjs';
import { refURL } from './artifact-ref.mjs';

const KIND = { artifact: 'Artifact', note: 'Note', session: 'Session' };

// artifacts: artifact-library.js. openNote(id, body) and openSession(id, at): where the app opens them.
export function createNoteLinks({ state, artifacts, menu, toast, attempt, ago, project, openNote, openSession }) {
  const place = id => {
    const p = project(id);
    return `<span class="note-source" data-project-color="${esc(p?.color || '')}"><span>${esc(p?.name || 'No project')}</span></span>`;
  };
  const when = t => `<span>${esc(ago(t).replace(' ago', ''))}</span>`;
  const tile = (kind, inner) => `<span class="tile"><span class="kind k-${kind}">${inner}</span></span>`;

  // { name, meta, icon, tileHtml } or null when it is gone.
  function describe({ kind, id, at }) {
    if (kind === 'note') {
      const n = state.notes.get(id);
      return n && { name: n.title, icon: uiIcon('note'), tile: tile('note', uiIcon('note')), meta: place(n.projectId) + when(n.updatedAt) };
    }
    const t = state.tasks.get(id);
    if (!t) return null;
    const agent = t.agent === 'codex' ? 'Codex' : 'Claude';
    return {
      name: t.title || 'Untitled session', icon: uiIcon('chat'), tile: tile('session', agentIcon(t.agent) || uiIcon('chat')),
      meta: (at ? '<span>A message</span>' : '') + place(t.projectId) + `<span>${agent}</span>` + when(messageTime(t)) + (t.archived ? '<span>Archived</span>' : ''),
    };
  }

  function paint(box) {
    const kind = box.dataset.kind;
    if (kind === 'artifact') return box.querySelector('.ref-open') && artifacts.paintLink(box);
    const ref = { kind, id: box.dataset.ref, at: Number(box.dataset.at) || undefined };
    const it = describe(ref);
    const card = box.classList.contains('ref-card');
    const button = box.querySelector('.ref-open');
    if (!button) return;
    const gone = kind === 'note' ? 'Note unavailable' : 'Session unavailable';
    const name = it ? it.name : gone;
    const html = card
      ? `${it?.tile || tile(kind, uiIcon(kind === 'note' ? 'note' : 'chat'))}<span class="art-info"><span class="art-name">${esc(name)}</span>
          <span class="art-meta"><span class="ref-type">${KIND[kind]}</span>${it ? it.meta : `<span>${kind === 'note' ? 'Deleted' : 'Deleted or not on this Mac'}</span>`}</span></span>${it ? uiIcon('external') : ''}`
      : `${uiIcon(kind === 'note' ? 'note' : 'chat')}${esc(name)}${ref.at && it ? '<span class="ref-at"> · message</span>' : ''}`;
    button.title = it ? `${KIND[kind]} · ${name}` : gone;
    button.disabled = !it;
    box.classList.toggle('gone', !it);
    if (button.snapshot !== html) { button.innerHTML = html; button.snapshot = html; }
  }
  const paintAll = () => document.querySelectorAll('.note-ref').forEach(paint);

  function copy(ref) {
    return attempt(async () => {
      await navigator.clipboard.writeText(refURL(ref.kind, ref.id, ref.at));
      toast(`${ref.at ? 'Message' : KIND[ref.kind]} link copied`);
    });
  }
  function open(ref, body) {
    if (ref.kind === 'artifact') return artifacts.open(ref.id, body);
    if (!describe(ref)) return toast(ref.kind === 'note' ? 'This note was deleted.' : 'This session is no longer here.');
    if (ref.kind === 'note') openNote(ref.id, body); else openSession(ref.id, ref.at);
  }
  // body: the note the link is in, so that a note opens where that one is.
  function linkMenu(e, ref, remove, body) {
    if (ref.kind === 'artifact') return artifacts.linkMenu(e, ref.id, remove);
    const here = !!describe(ref);
    menu(e, [
      ...(here ? [[ref.kind === 'note' ? 'Open note' : 'Open session', () => open(ref, body)], ['Copy Link', () => copy(ref)]] : []),
      ['Remove link from note', remove],
    ]);
  }

  // ---------- the picker: [[ or Insert Link… ----------

  let picker = null;
  function candidates(query, self) {
    const q = query.trim().toLowerCase();
    const has = s => !q || String(s || '').toLowerCase().includes(q);
    const rows = [
      ...[...state.notes.values()].filter(n => n.id !== self && has(n.title)).map(n => ({ kind: 'note', id: n.id, name: n.title, t: n.updatedAt })),
      ...[...state.tasks.values()].filter(t => has(t.title)).map(t => ({ kind: 'session', id: t.id, name: t.title || 'Untitled session', t: messageTime(t) })),
      ...[...state.shelf.values()].filter(a => has(a.rel)).map(a => ({ kind: 'artifact', id: a.id, name: fileName(a.rel), t: a.updatedAt })),
    ];
    return rows.sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 40);
  }
  function rowHtml(r, i) {
    const it = r.kind === 'artifact' ? state.shelf.get(r.id) : describe(r);
    const icon = r.kind === 'artifact' ? `<span class="tile">${kindIcon(it.kind)}</span>` : it.tile;
    const meta = r.kind === 'artifact' ? place(it.projectId) + when(it.updatedAt) : it.meta;
    return `<button class="ref-row ref-${r.kind}" data-i="${i}" role="option">${icon}<span class="art-info"><span class="art-name">${esc(r.name)}</span>
      <span class="art-meta"><span class="ref-type">${KIND[r.kind]}</span>${meta}</span></span></button>`;
  }
  // range: what to replace, such as the [[ just typed. self: the note being written.
  function pick(view, range, self) {
    picker?.close(false);
    const box = document.createElement('div');
    box.className = 'ref-picker';
    box.innerHTML = `<label class="library-search">${uiIcon('search')}<input placeholder="Link to a note, session or artifact" aria-label="Search notes, sessions and artifacts" autocomplete="off"></label><div class="ref-rows" role="listbox"></div>`;
    const input = box.querySelector('input'), list = box.querySelector('.ref-rows');
    let rows = [], now = 0;
    const draw = () => {
      rows = candidates(input.value, self);
      now = Math.min(now, Math.max(0, rows.length - 1));
      list.innerHTML = rows.map(rowHtml).join('') || '<p class="art-message">Nothing found.</p>';
      list.children[now]?.setAttribute('aria-selected', 'true');
      list.children[now]?.scrollIntoView({ block: 'nearest' });
    };
    let listening = false;
    const close = (back = true) => {
      picker = null;
      listening = null;
      box.remove();
      document.removeEventListener('pointerdown', outside, true);
      if (back) view.focus();
    };
    const choose = r => {
      close(false);
      const line = view.state.doc.lineAt(range.from);
      const alone = (line.text.slice(0, range.from - line.from) + line.text.slice(range.to - line.from)).trim() === '';
      import('./note-editor.js').then(m => m.insertRef(view, r, { from: range.from, to: range.to, card: alone }));
    };
    const outside = e => { if (!box.contains(e.target)) close(false); };
    input.oninput = () => { now = 0; draw(); };
    input.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); now = (now + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(rows.length, 1); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (rows[now]) choose(rows[now]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    list.onmousedown = e => e.preventDefault();
    list.onclick = e => { const b = e.target.closest('[data-i]'); if (b) choose(rows[Number(b.dataset.i)]); };
    document.body.append(box);
    const at = view.coordsAtPos(range.to) || view.dom.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(at.left, innerWidth - box.offsetWidth - 8)) + 'px';
    const below = at.bottom + 6;
    box.style.top = (below + box.offsetHeight > innerHeight - 8 ? Math.max(8, at.top - box.offsetHeight - 6) : below) + 'px';
    draw();
    input.focus();
    setTimeout(() => { if (listening === false) { listening = true; document.addEventListener('pointerdown', outside, true); } });
    picker = { close };
  }

  return { paint, paintAll, open, menu: linkMenu, pick, copy, close: () => picker?.close(false) };
}
