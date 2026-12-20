// Manual groups only organize the list. A pin changes where a row is shown,
// without changing its group or the project in which the note was created.
import { esc } from './md.js';
import { noteMime } from './artifact-ref.mjs';
import { uiIcon } from './preview.js';
import { menu } from './workspace.js';

const FOLDED = 'olympus.notes.folded';
const PINNED = { id: 'pinned', name: 'Pinned', icon: 'pin' };
const LOOSE = { id: 'ungrouped', name: 'Ungrouped', icon: 'inbox' };
const sectionId = row => row.pinned ? PINNED.id : row.groupId || LOOSE.id;

export function noteLabels(group, project) {
  const home = group ? `<span class="note-home" title="Group · ${esc(group)}">${uiIcon('folder')}<span>${esc(group)}</span></span>` : '';
  const source = project ? `<span class="note-source" title="Project · ${esc(project.name)}. Its sessions can read this note."
    data-project-color="${esc(project.color)}"><span>${esc(project.name)}</span></span>` : '';
  return home + source;
}

function anchor(e) {
  if (e.type === 'contextmenu') return e;
  const rect = e.target.closest('button').getBoundingClientRect();
  return { preventDefault() {}, clientX: rect.left, clientY: rect.bottom + 3 };
}

export function createNoteList({ api, state, el, modal, attempt, ago, project, beside, entries, add, select, tabs }) {
  const side = el.querySelector('.notes-side');
  side.innerHTML = `<header>
    <select class="note-filter" aria-label="Filter by group" hidden></select>
    <label class="library-search">${uiIcon('search')}<input type="search" placeholder="Search notes" aria-label="Search notes" autocomplete="off"></label>
    <button class="icon-btn" data-new-group title="New group" aria-label="New group">${uiIcon('folderPlus')}</button>
    <button class="icon-btn" data-new title="New note (⌘N)" aria-label="New note">${uiIcon('plus')}</button>
  </header><div class="notes-list"></div>`;
  const list = side.querySelector('.notes-list');
  const picker = side.querySelector('.note-filter');
  const search = side.querySelector('input');
  const empty = el.querySelector('.notes-empty');
  let folded = new Set();
  try { folded = new Set(JSON.parse(localStorage.getItem(FOLDED))); } catch { /* Start expanded. */ }
  let filter = '', editing = null, drag = null, revision = 0;
  const group = id => state.noteGroups.find(g => g.id === id);
  const scrollTo = id => list.querySelector(`[data-note="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  function fold(id, value) {
    if (value) folded.add(id); else folded.delete(id);
    localStorage.setItem(FOLDED, JSON.stringify([...folded]));
  }
  function reveal(row) {
    if (!row) return;
    const id = sectionId(row);
    if (filter) filter = id;
    if (folded.has(id)) fold(id, false);
    search.value = '';
  }
  function first(...preferred) {
    if (filter && filter !== PINNED.id && filter !== LOOSE.id && !group(filter)) filter = '';
    const rows = [...state.notes.values()].filter(r => !filter || sectionId(r) === filter);
    return preferred.find(id => rows.some(r => r.id === id)) || rows[0]?.id || null;
  }

  function noteRow(row, grouped) {
    const from = project(row.projectId);
    const home = grouped && row.pinned ? group(row.groupId)?.name || LOOSE.name : '';
    const title = [row.title, home && 'Group · ' + home, from && 'Project · ' + from.name,
      row.left && row.left + ' to do'].filter(Boolean).join(' — ');
    const time = ago(row.updatedAt).replace('just now', 'now').replace(' ago', '');
    return `<div class="note-item">
      <button class="note-row" data-note="${esc(row.id)}" title="${esc(title)}" draggable="${grouped}">
        <span class="note-top">${row.pinned && !grouped ? uiIcon('pin', 'note-pin') : ''}<b>${esc(row.title)}</b>${uiIcon('copy', 'note-in-tab')}<span>${esc(time)}</span></span>
        <span class="note-meta">${noteLabels(home, from)}</span>
      </button>
      <button class="icon-btn note-options" data-note-menu="${esc(row.id)}" title="Note options" aria-label="Options for ${esc(row.title)}">${uiIcon('more')}</button>
    </div>`;
  }

  function section(g, rows, searching) {
    const open = searching || !folded.has(g.id);
    const glyph = g.icon || (open ? 'folderOpen' : 'folder');
    return `<section class="note-group" data-group="${esc(g.id)}">
      <div class="note-group-head">
        <button class="note-fold" draggable="${!g.icon}" aria-expanded="${open}" title="${esc(g.name)}">
          ${uiIcon(glyph)}<span>${esc(g.name)}</span><small>${rows.length}</small>
        </button>
        ${g.icon ? '' : `<button class="icon-btn note-group-menu" aria-label="Options for ${esc(g.name)}" title="Group options">${uiIcon('more')}</button>`}
      </div>
      ${open ? rows.map(r => noteRow(r, true)).join('') : ''}
    </section>`;
  }

  async function draw() {
    const run = ++revision;
    if (editing || drag) return;
    const grouped = state.noteGroups.length > 0;
    const sections = grouped ? [PINNED, ...state.noteGroups, LOOSE] : [];
    if (!sections.some(g => g.id === filter)) filter = '';
    const options = '<option value="">All groups</option>' + sections.map(g =>
      `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('');
    if (picker.snapshot !== options) { picker.innerHTML = options; picker.snapshot = options; }
    picker.hidden = !grouped;
    picker.value = filter;
    picker.title = picker.selectedOptions[0].textContent;
    const q = search.value.trim().toLowerCase();
    let rows = [...state.notes.values()];
    if (q) {
      const matches = await api.notes.list(q).catch(() => []);
      if (run !== revision || editing || drag) return;
      const ids = new Set(matches.map(r => r.id));
      rows = rows.filter(r => ids.has(r.id) || project(r.projectId)?.name.toLowerCase().includes(q)
        || group(r.groupId)?.name.toLowerCase().includes(q));
    }
    let html = '';
    if (grouped) {
      const byGroup = new Map(sections.map(g => [g.id, []]));
      for (const row of rows) byGroup.get(sectionId(row))?.push(row);
      for (const g of sections) {
        if (filter && g.id !== filter) continue;
        const members = byGroup.get(g.id);
        if (!members.length && (q || g === PINNED)) continue;
        html += section(g, members, !!q);
      }
    } else html = rows.map(r => noteRow(r, false)).join('');
    if (!html && (q || filter)) html = `<p class="notes-none">${q ? 'No matching notes.' : 'No notes in this group.'}</p>`;
    if (list.snapshot !== html) {
      list.innerHTML = html;
      list.snapshot = html;
    }
    markTabs();
  }

  // Keep the original button alive for the second click of a double-click.
  function markTabs() {
    const open = tabs.openIds;
    for (const button of list.querySelectorAll('[data-note]')) {
      const selected = button.dataset.note === tabs.current;
      const background = !selected && open.has(button.dataset.note);
      button.classList.toggle('on', selected);
      button.classList.toggle('also-open', background);
      button.setAttribute('aria-current', selected);
      if (background) button.setAttribute('aria-description', 'Open in another tab');
      else button.removeAttribute('aria-description');
    }
  }

  // In-place naming keeps the group in context. A watcher refresh must not
  // replace the input while someone is typing or composing a name.
  function editGroup(g) {
    if (editing) return;
    const target = g && list.querySelector(`[data-group="${CSS.escape(g.id)}"] .note-group-head`);
    if (g && !target) return;
    const field = document.createElement('input');
    field.className = 'input note-group-name';
    field.placeholder = 'New group';
    field.setAttribute('aria-label', g ? 'Rename group' : 'New group name');
    field.value = g?.name || '';
    editing = field;
    if (target) target.replaceChildren(field); else list.prepend(field);
    field.focus();
    field.select();
    const finish = async save => {
      if (editing !== field || field.disabled) return;
      if (save && field.value.trim() && field.value.trim() !== g?.name) {
        field.disabled = true;
        const saved = await attempt(() => api.notes.saveGroup(g?.id ?? null, field.value));
        if (!saved) { field.disabled = false; field.focus(); return; }
        search.value = '';
        if (!g) filter = '';
      }
      editing = null;
      list.snapshot = null;
      draw();
    };
    field.onblur = () => finish(true);
    field.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      finish(e.key === 'Enter');
    };
  }

  function removeGroup(g) {
    modal('Delete group?', `<p>Notes in “${esc(g.name)}” will return to Ungrouped. Pinned notes stay pinned. No files will be deleted.</p>`, {
      okLabel: 'Delete group', danger: true,
      onOk: async () => {
        const ok = await attempt(() => api.notes.removeGroup(g.id).then(() => true));
        if (ok) fold(g.id, false);
        return !!ok;
      },
    });
  }

  function reorder(id, index) {
    const ids = state.noteGroups.map(g => g.id);
    const from = ids.indexOf(id);
    if (from < 0 || from === index || index < 0 || index >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(index, 0, id);
    attempt(() => api.notes.reorderGroups(ids));
  }
  function groupMenu(e, g) {
    const i = state.noteGroups.indexOf(g);
    menu(anchor(e), [
      ['New note in group', () => add(g.id)],
      ['Rename group…', () => editGroup(g)],
      ...(i > 0 ? [['Move up', () => reorder(g.id, i - 1)]] : []),
      ...(i < state.noteGroups.length - 1 ? [['Move down', () => reorder(g.id, i + 1)]] : []),
      ['Delete group…', () => removeGroup(g)],
    ]);
  }
  function moveNote(id, g) {
    const row = state.notes.get(id);
    const target = g === LOOSE ? null : g.id;
    if (!row || row.groupId === target) return;
    if (!row.pinned) fold(g.id, false);
    attempt(() => api.notes.moveToGroup(id, target));
  }
  function noteMenu(e, id, fromList, onPage = fromList, insertTable, insertArtifact, insertLink) {
    const row = state.notes.get(id);
    if (!row) return;
    const targets = state.noteGroups.length ? [...state.noteGroups, LOOSE] : [];
    const [pin, ...rest] = entries(id);
    menu(anchor(e), [pin,
      ...targets.map(g => [g.name, () => moveNote(id, g)]),
      ...(insertTable ? [['Insert table', insertTable]] : []),
      ...(insertLink ? [['Insert Link…', insertLink]] : []),
      ...(insertArtifact ? [['Insert Artifact…', insertArtifact]] : []),
      ...(onPage && !tabs.isKept(id) ? [['Keep Open', () => select(id, true, true)]] : []),
      ...(fromList ? [['Open beside chat', () => beside(id)]] : []), ...rest,
    ], box => {
      box.classList.add('note-menu');
      if (!targets.length) return;
      const buttons = [...box.children];
      const title = document.createElement('div');
      title.className = 'note-menu-label';
      title.textContent = 'Move to group';
      buttons[1].before(title);
      targets.forEach((g, i) => {
        const b = buttons[i + 1];
        b.classList.add('note-target');
        b.title = g.name;
        b.setAttribute('aria-pressed', String(g.id === (row.groupId || LOOSE.id)));
      });
    });
  }

  side.querySelector('[data-new-group]').onclick = () => editGroup(null);
  side.querySelector('[data-new]').onclick = () => add();
  empty.querySelector('[data-new]').onclick = () => add();
  picker.onchange = () => {
    filter = picker.value;
    search.value = '';
    if (filter) fold(filter, false);
    const id = first(tabs.current);
    if (id) select(id); else draw();
  };
  list.onclick = e => {
    const button = e.target.closest('button');
    if (!button) return;
    const { note, noteMenu: id } = button.dataset;
    if (note) return select(note, true);
    if (id) return noteMenu(e, id, true);
    const g = button.closest('[data-group]')?.dataset.group;
    if (button.matches('.note-group-menu')) return groupMenu(e, group(g));
    if (button.matches('.note-fold')) {
      const close = button.getAttribute('aria-expanded') === 'true';
      search.value = '';
      fold(g, close);
      draw().then(() => list.querySelector(`[data-group="${CSS.escape(g)}"] .note-fold`)?.focus({ preventScroll: true }));
    }
  };
  list.ondblclick = e => {
    const id = e.target.closest('[data-note]')?.dataset.note;
    if (id) select(id, true, true);
  };
  list.oncontextmenu = e => {
    const item = e.target.closest('.note-item');
    if (item) return noteMenu(e, item.querySelector('[data-note]').dataset.note, true);
    const g = group(e.target.closest('[data-group]')?.dataset.group);
    if (g && !editing) groupMenu(e, g);
  };
  search.oninput = draw;
  search.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; draw(); }
    if (e.key === 'Enter') { e.preventDefault(); list.querySelector('[data-note]')?.click(); }
  };

  // Notes drop into a group. Dragging a group instead inserts it before or
  // after the target section; neither gesture touches the Markdown files.
  function dropTarget(e) {
    // A drag given up after the list was drawn again never said so (its dragend is not heard here).
    if (drag && !e.dataTransfer?.types?.includes(noteMime)) drag = null;
    const section = e.target.closest('[data-group]');
    if (!drag || !section) return null;
    const id = section.dataset.group;
    if (drag.note) {
      const target = id === LOOSE.id ? LOOSE : group(id);
      return target && { section, target, mark: 'note-drop' };
    }
    if (drag.group === id || !group(id)) return null;
    const { top, height } = (e.target.closest('.note-group-head') || section).getBoundingClientRect();
    const after = e.clientY > top + height / 2;
    const ids = state.noteGroups.map(g => g.id).filter(k => k !== drag.group);
    return { section, index: ids.indexOf(id) + Number(after), mark: after ? 'note-after' : 'note-before' };
  }
  function unmark() {
    list.querySelectorAll('.note-drop,.note-before,.note-after').forEach(node =>
      node.classList.remove('note-drop', 'note-before', 'note-after'));
  }
  function finishDrag() {
    drag = null;
    unmark();
    draw();
  }
  list.ondragstart = e => {
    const button = e.target.closest('button[draggable=true]');
    if (!button) return;
    drag = button.dataset.note ? { note: button.dataset.note } : { group: button.closest('[data-group]').dataset.group };
    e.dataTransfer.setData(noteMime, drag.note || drag.group);
    e.dataTransfer.effectAllowed = 'move';
  };
  list.ondragover = e => {
    const at = dropTarget(e);
    unmark();
    if (!at) return;
    e.preventDefault();
    at.section.classList.add(at.mark);
  };
  list.ondragleave = e => { if (!list.contains(e.relatedTarget)) unmark(); };
  list.ondrop = e => {
    const at = dropTarget(e);
    if (!at) return;
    e.preventDefault();
    if (drag.note) moveNote(drag.note, at.target);
    else reorder(drag.group, at.index);
    finishDrag();
  };
  list.ondragend = finishDrag;
  return {
    first, draw, markTabs, reveal, scrollTo, noteMenu,
    selectedGroup: () => group(filter)?.id || null,
    find: () => { search.focus(); search.select(); },
  };
}
