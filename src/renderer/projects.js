// Projects: the page of one project (where its new sessions start), the page that lists them all,
// and the small dialogs that edit one thing about a project at a time.
import { esc } from './md.js';
import { agentMark } from './icons.js';
import { cardText } from './session-card.js';
import { uiIcon } from './preview.js';
import { menu } from './workspace.js';
import { compareSessions, messageTime } from '../session-pins.mjs';
import { projectColors } from '../project-colors.mjs';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const SORT = 'olympus.projects.sort';
const STATUS = { waiting: 'Needs you', running: 'Working', queued: 'Queued', failed: 'Error', stopping: 'Stopping' };
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function createProjects({ api, state, el, modal, attempt, toast, ago, tilde, changed, colorChanged, openPage, openSession, openMemory, openArtifacts, openNote, sessionOptions }) {
  const get = (id) => state.projects.find((p) => p.id === id);
  const terminals = () => Array.from(state.terms.values(), ({ info }) => ({ ...info, terminal: true, agent: info.kind, status: info.exited ? 'exited' : 'live' }));
  const members = (id) => [...state.tasks.values(), ...terminals()].filter((t) => t.projectId === id);
  const artifacts = (id) => [...state.shelf.values()].filter((a) => (state.tasks.has(a.sessionId) ? state.tasks.get(a.sessionId).projectId : a.projectId) === id);

  // ---------- editing ----------

  // Saves over the latest copy, so that two edits never undo each other.
  async function save(id, patch, redraw = changed) {
    const saved = await attempt(() => api.projects.save({ ...get(id), ...patch }));
    if (!saved) return null;
    state.projects = [saved, ...state.projects.filter((p) => p.id !== saved.id)];
    redraw();
    return saved;
  }

  const folderField = (value = '') => `<div class="field"><label for="project-folder">Folder <span class="muted">· optional</span></label>
    <div class="folder-pick"><input id="project-folder" class="input" value="${esc(value)}" placeholder="For new sessions and terminals"><button class="btn" id="pick-project-folder">Choose…</button></div></div>`;
  function wireFolder(m) {
    $('#pick-project-folder', m).onclick = async () => {
      const input = $('#project-folder', m);
      const dir = await attempt(() => api.pickFolder(input.value || undefined));
      if (dir) input.value = dir;
    };
  }

  function create() {
    const m = modal('New project', `
      <label class="field"><span>Project name</span><input id="project-name" class="input" maxlength="100" placeholder="e.g. Research notes"></label>
      ${folderField()}`, {
      okLabel: 'Create project',
      onOk: async () => {
        const saved = await save(null, { name: $('#project-name', m).value, cwd: $('#project-folder', m).value, pinned: true });
        if (!saved) return false;
        openPage(saved.id);
      },
    });
    m.firstElementChild.classList.add('project-editor');
    wireFolder(m);
  }

  function rename(p) {
    const m = modal('Rename project', `<label class="field"><span>Project name</span><input id="project-name" class="input" maxlength="100" value="${esc(p.name)}"></label>`, {
      okLabel: 'Save', onOk: async () => !!await save(p.id, { name: $('#project-name', m).value }),
    });
  }

  function folder(p) {
    const m = modal('Project folder', `${folderField(p.cwd)}<p class="hint">New sessions and terminals start here. Existing ones keep their folder.</p>`, {
      okLabel: 'Save', onOk: async () => !!await save(p.id, { cwd: $('#project-folder', m).value }),
    });
    m.firstElementChild.classList.add('project-editor');
    wireFolder(m);
  }

  function instructions(p) {
    const m = modal('Instructions', `
      <label class="field"><textarea rows="9" maxlength="8000" id="project-instructions" aria-label="Instructions" placeholder="How should Claude and Codex work here?">${esc(p.instructions)}</textarea></label>
      <p class="hint">Sent with every session in this project, from its next message.</p>`, {
      okLabel: 'Save', onOk: async () => !!await save(p.id, { instructions: $('#project-instructions', m).value }),
    });
    m.firstElementChild.classList.add('project-editor');
  }

  // added: files to put in, read already. They replace ones with the same name.
  function knowledge(p, added = []) {
    const merge = (list, more) => [...list.filter((s) => !more.some((a) => a.name === s.name)), ...more];
    let sources = merge(p.sources || [], added).map((s) => ({ ...s }));
    const m = modal('Knowledge', `
      <div class="field"><div class="knowledge-head"><label for="project-notes">Background</label><span class="size" id="knowledge-size"></span><button class="btn small" id="import-sources">+ Add PDF or text</button></div>
        <textarea rows="5" id="project-notes" placeholder="What an agent should know about this project…">${esc(p.notes)}</textarea>
        <div id="project-sources"></div></div>
      <p class="hint">Review and trim imported text below each filename. Background and extracted text can total 64 KB. They are sent to the selected model in each session in this project, from its next message.</p>`, {
      okLabel: 'Save', onOk: async () => !!await save(p.id, { notes: $('#project-notes', m).value, sources }),
    });
    m.firstElementChild.classList.add('project-editor');
    const files = $('#project-sources', m);
    const size = () => {
      const bytes = new TextEncoder().encode($('#project-notes', m).value.trim() + sources.map((s) => s.name + s.text).join('')).length;
      $('#knowledge-size', m).classList.toggle('over', bytes > 65536);
      $('#knowledge-size', m).textContent = `${(bytes / 1024).toFixed(1)} / 64 KB`;
    };
    const draw = () => {
      size();
      files.innerHTML = sources.map((s, i) => `<div class="source"><details><summary>${esc(s.name)}</summary><textarea rows="5" data-source="${i}" aria-label="Extracted text">${esc(s.text)}</textarea></details>
        <button data-index="${i}" title="Remove file" aria-label="Remove file">×</button></div>`).join('');
    };
    $('#project-notes', m).oninput = size;
    files.oninput = (e) => { sources[Number(e.target.dataset.source)].text = e.target.value; size(); };
    files.onclick = (e) => { if (e.target.dataset.index !== undefined) { sources.splice(Number(e.target.dataset.index), 1); draw(); } };
    $('#import-sources', m).onclick = async () => {
      const add = $('#import-sources', m), ok = $('[data-ok]', m);
      add.disabled = ok.disabled = true;
      add.textContent = 'Reading…';
      const more = await attempt(() => api.projects.import());
      add.textContent = '+ Add PDF or text';
      add.disabled = ok.disabled = false;
      if (more?.length) { sources = merge(sources, more); draw(); }
    };
    draw();
  }

  function remove(p) {
    modal('Delete project?', `<p>Delete “${esc(p.name)}” and its saved instructions and knowledge? Saved project memories move to the Trash. Its sessions move to Recents. Files, worktrees and branches will stay on disk.</p>`, {
      okLabel: 'Delete project', danger: true,
      onOk: async () => {
        if (!await attempt(async () => { await api.projects.remove(p.id); return true; })) return false;
        state.projects = state.projects.filter((item) => item.id !== p.id);
        for (const { info } of state.terms.values()) if (info.projectId === p.id) info.projectId = null;
        changed();
      },
    });
  }

  async function togglePin(p) {
    const saved = await save(p.id, { pinned: !p.pinned });
    if (saved && !saved.pinned) toast('Removed from the sidebar. Click Projects to find it.');
  }

  // The workspace, including file-only tabs, belongs to the project even without a selected chat.
  let preview = null;
  function applyColor() {
    const app = $('#app');
    const p = state.view === 'chat' ? get(state.projectId) : null;
    const color = preview && preview.id === p?.id ? preview.color : p?.color;
    if ((app.dataset.projectColor || null) === (color || null)) return;
    if (color) app.dataset.projectColor = color;
    else delete app.dataset.projectColor;
  }

  function colorMenu(anchor, p) {
    const choices = [[null, 'Default'], ...Object.entries(projectColors)];
    const entries = choices.map(([color, name]) => [name, () => {
      // A color change only needs the sidebar and theme refreshed. Leave both editors mounted.
      const current = get(p.id);
      if (current && (current.color || null) !== color) save(p.id, { color }, colorChanged);
    }]);
    menu(anchor, entries, (box, close) => {
      box.classList.add('project-colors');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', 'Project color · ' + p.name);
      const buttons = [...box.children];
      const clear = () => { preview = null; applyColor(); };
      buttons.forEach((button, i) => {
        const [color] = choices[i];
        button.dataset.projectColor = color || '';
        button.setAttribute('aria-pressed', color === (p.color || null));
        button.onfocus = button.onpointermove = () => {
          if (preview?.color === color) return;
          preview = { id: p.id, color };
          applyColor();
        };
        button.onkeydown = e => {
          const last = buttons.length - 1;
          const next = {
            ArrowUp: Math.max(0, i - 2), ArrowDown: !i ? 1 : i + 2 > last ? i : i + 2,
            ArrowLeft: Math.max(0, i - 1), ArrowRight: Math.min(last, i + 1), Home: 0, End: last,
          }[e.key];
          if (next === undefined) return;
          e.preventDefault();
          buttons[next].focus();
        };
      });
      box.onpointerleave = clear;
      box.addEventListener('focusout', e => { if (e.relatedTarget && !box.contains(e.relatedTarget)) close(); });
      return clear;
    });
  }

  // at: the button that was clicked, with the menu under it, or a point { x, y }.
  function openMenu(at, id, more = []) {
    const p = get(id);
    const { left, bottom } = at instanceof Element ? at.getBoundingClientRect() : { left: at.x, bottom: at.y - 4 };
    const anchor = { preventDefault() {}, clientX: left, clientY: bottom + 4 };
    menu(anchor, [...more,
      ['Project color', () => colorMenu(anchor, p)],
      [p.pinned ? 'Remove from sidebar' : 'Keep in sidebar', () => togglePin(p)],
      ['Rename…', () => rename(p)], ['Delete project…', () => remove(p)]]);
  }

  // ---------- one project ----------

  const pinButton = (p) => `<button class="icon-btn project-pin" data-do="pin" aria-pressed="${!!p.pinned}" title="${p.pinned ? 'Remove from sidebar' : 'Keep in sidebar'}" aria-label="Keep ${esc(p.name)} in the sidebar">${uiIcon('pin')}</button>`;
  const headHtml = (p) => `<h1>${esc(p.name)}</h1>${pinButton(p)}<button class="btn small page-options" data-do="more" title="Color, name and other options" aria-haspopup="menu">${uiIcon('tune')}<span>Options</span></button>`;

  function aboutHtml(p) {
    const files = (p.sources || []).length;
    const kept = artifacts(p.id).length;
    const row = (what, icon, label, detail, action) => `<button data-do="${what}">${uiIcon(icon)}<span class="about-name">${label}</span><span class="about-detail">${esc(detail)}</span><span class="about-do">${action}</span></button>`;
    return row('instructions', 'text', 'Instructions', '', p.instructions ? 'Edit' : 'Add')
      + row('knowledge', 'markdown', 'Knowledge', [p.notes && 'Background', files && plural(files, 'file')].filter(Boolean).join(', '), p.notes || files ? 'Edit' : 'Add')
      + row('memory', 'memory', 'Memory', '', 'View')
      + row('artifacts', 'keep', 'Artifacts', kept ? String(kept) : '', 'View')
      + row('folder', 'folder', 'Folder', p.cwd ? p.cwd.split('/').filter(Boolean).pop() || p.cwd : '', p.cwd ? 'Change' : 'Add');
  }

  const unfolded = new Set();   // lists shown: project id, for archived sessions, or 'notes:' and the id
  function sessionsHtml(p) {
    const row = (t) => `<button data-do="open" data-id="${t.id}" title="${esc([t.title, cardText(t.card)].filter(Boolean).join('\n\n'))}">
      ${t.agent === 'shell' ? uiIcon('terminal') : agentMark(t.agent)}<span class="page-title">${esc(t.title)}</span>${t.pinned ? uiIcon('pin') : ''}
      ${STATUS[t.status] ? `<span class="page-state state-${t.status}">${STATUS[t.status]}</span>` : `<span class="page-when">${t.terminal ? (t.status === 'exited' ? 'Exited' : 'Terminal') : esc(ago(messageTime(t)))}</span>`}</button>`;
    const all = members(p.id).sort(compareSessions);
    const list = all.filter((t) => !t.archived), archived = all.filter((t) => t.archived);
    const open = unfolded.has(p.id);
    // Notes started in this project. They are all on the Notes page; this is where to find these again.
    const notes = [...state.notes.values()].filter((n) => n.projectId === p.id), shown = unfolded.has('notes:' + p.id);
    return (list.length ? `<h2>Sessions</h2><div class="page-list">${list.map(row).join('')}</div>` : '')
      + (notes.length ? `<button class="page-archived" data-do="notes" aria-expanded="${shown}"><span class="chevron">›</span>Notes<span class="about-detail">${notes.length}</span></button>` : '')
      + (notes.length && shown ? `<div class="page-list">${notes.map((n) => `<button data-do="note" data-id="${n.id}" title="${esc(n.title)}">${uiIcon('note')}<span class="page-title">${esc(n.title)}</span><span class="page-when">${esc(ago(n.updatedAt))}</span></button>`).join('')}</div>` : '')
      + (archived.length ? `<button class="page-archived" data-do="archived" aria-expanded="${open}"><span class="chevron">›</span>Archived<span class="about-detail">${archived.length}</span></button>` : '')
      + (archived.length && open ? `<div class="page-list">${archived.map((t) => `<div class="page-row">${row(t)}<button class="icon-btn" data-do="restore" data-id="${t.id}" title="Move back to the session list" aria-label="Move back to the session list · ${esc(t.title)}">${uiIcon('restore')}</button></div>`).join('')}</div>` : '');
  }
  async function restore(id) {
    const saved = await attempt(() => api.tasks.update(id, { archived: false }));
    if (saved) toast('Back in the session list.');
  }

  const pageHtml = (p, composer) => `<div class="project-page" data-page="${p.id}"><div class="page-grid">
    <header class="page-head"></header><div class="page-composer">${composer}</div>
    <div class="page-about"></div><div class="page-sessions"></div></div></div>`;

  // Only what changed is drawn again: the message box in the middle is never touched.
  function fill(node, html) { if (node.drawn !== html) { node.drawn = html; node.innerHTML = html; } }
  function paint(page) {
    const p = get(page.dataset.page);
    if (!p) return;
    fill($('.page-head', page), headHtml(p));
    fill($('.page-about', page), aboutHtml(p));
    $('[data-do=folder]', page).title = p.cwd ? tilde(p.cwd) : '';
    fill($('.page-sessions', page), sessionsHtml(p));
  }
  function mount(page) {
    page.onclick = (e) => {
      const button = e.target.closest('[data-do]');
      const p = get(page.dataset.page);
      if (!button || !p) return;
      ({
        pin: () => togglePin(p), more: () => openMenu(button, p.id, [['Session options…', sessionOptions]]),
        instructions: () => instructions(p), knowledge: () => knowledge(p), folder: () => folder(p),
        memory: () => openMemory(p.id), artifacts: () => openArtifacts(), open: () => openSession(button.dataset.id),
        restore: () => restore(button.dataset.id),
        notes() { if (!unfolded.delete('notes:' + p.id)) unfolded.add('notes:' + p.id); paint(page); }, note: () => openNote(button.dataset.id, p.id),
        archived() { if (!unfolded.delete(p.id)) unfolded.add(p.id); paint(page); },
      })[button.dataset.do]();
    };
    paint(page);
  }

  // ---------- all projects ----------

  let query = '';
  function showAll() {
    el.innerHTML = `<div class="projects-all"><header><h1>Projects</h1>
      <label class="library-search">${uiIcon('search')}<input type="search" placeholder="Search projects" aria-label="Search projects"></label>
      <select class="input" aria-label="Sort projects"><option value="recent">Recent activity</option><option value="name">Name</option></select>
      <button class="btn primary" data-do="create">New project</button></header><div class="project-cards"></div></div>`;
    const field = $('input', el), sort = $('select', el);
    field.value = query;
    sort.value = localStorage.getItem(SORT) === 'name' ? 'name' : 'recent';
    field.oninput = () => { query = field.value; paintAll(); };
    sort.onchange = () => { localStorage.setItem(SORT, sort.value); paintAll(); };
    el.onclick = (e) => {
      const what = e.target.closest('[data-do]')?.dataset.do;
      const id = e.target.closest('[data-card]')?.dataset.card;
      if (what === 'create') create();
      else if (what === 'pin') togglePin(get(id));
      else if (what === 'page') openPage(id);
    };
    paintAll();
  }
  function paintAll() {
    const box = $('.project-cards', el);
    if (!box) return;
    const q = query.trim().toLowerCase();
    const cards = state.projects.filter((p) => p.name.toLowerCase().includes(q)).map((p) => {
      const list = members(p.id);
      return { p, list, last: Math.max(0, ...list.map(messageTime)) };
    });
    const byName = (a, b) => a.p.name.localeCompare(b.p.name);
    cards.sort($('select', el).value === 'name' ? byName : (a, b) => b.last - a.last || byName(a, b));
    fill(box, cards.map(({ p, list, last }) => {
      const count = (status) => list.filter((t) => t.status === status).length;
      const waiting = count('waiting'), running = count('running');
      const about = waiting ? `<span class="state-waiting">${waiting} ${waiting === 1 ? 'needs' : 'need'} you</span>` : running ? `<span class="state-running">${running} working</span>` : last ? esc(ago(last)) : 'No sessions yet';
      return `<div class="project-card" data-card="${p.id}"${p.color ? ` data-project-color="${esc(p.color)}"` : ''}><button data-do="page"><span class="card-ico">${uiIcon('folder')}</span>
        <span class="card-text"><span class="page-title">${esc(p.name)}</span><span class="page-when">${about}</span></span></button>${pinButton(p)}</div>`;
    }).join('') || `<p class="muted">${q ? 'No matching projects.' : 'A project keeps related sessions together, with their own instructions, knowledge and folder.'}</p>`);
  }

  // Called whenever the sidebar is drawn: the same things changed.
  function refresh() {
    applyColor();
    for (const page of $$('.project-page')) paint(page);
    if (state.view === 'projects') paintAll();
  }

  return { create, folder, knowledge, openMenu, pageHtml, mount, showAll, refresh };
}
