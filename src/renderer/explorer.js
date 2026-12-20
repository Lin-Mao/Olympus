import { esc } from './md.js';
import { artifactMime } from './artifact-ref.mjs';
import { uiIcon, kindIcon, fileOnDisk } from './preview.js';

const VIEWS = ['files', 'changes', 'artifacts'];

export function createExplorer({ api, state, context, save, toggle, toast, menu, open, attach, projects, loadEvents, drag, shelf, ago }) {
  const el = document.querySelector('#explorer');
  const $ = s => el.querySelector(s);
  el.innerHTML = `
    <header class="tree-head">
      <button data-tab="files">Files</button><button data-tab="changes">Changes</button><button data-tab="artifacts" title="Documents you asked to keep, from every session in this project">Artifacts</button>
      <span class="spacer"></span>
      <button class="icon-btn" data-options title="File options">${uiIcon('more')}</button>
      <button class="icon-btn" data-ws="files" aria-controls="explorer">${uiIcon('panel')}</button>
    </header>
    <div class="tree-tools">
      <select class="input" aria-label="File browser folder"></select>
      <label class="pv-filter">${uiIcon('search')}<input type="search" placeholder="Find files" aria-label="Find files"></label>
    </div>
    <div id="side-files" class="side-files"></div>`;
  const box = $('#side-files'), field = $('input'), picker = $('select');
  let revision = 0, timer, last = '', signature, current;
  const note = text => `<p class="pv-none">${esc(text)}</p>`;
  const heading = label => `<h4>${esc(label)}</h4>`;

  function sources({ task, project }) {
    const options = [];
    if (task && !task.worktree?.removed) options.push({ id: task.id, name: 'Follow session', cwd: task.cwd });
    if (project?.cwd) options.push({ id: 'project-' + project.id, name: 'Project folder', cwd: project.cwd });
    if (project) {
      const unique = new Set();
      for (const t of state.tasks.values()) {
        if (t.projectId !== project.id || t.worktree?.removed || unique.has(t.cwd)) continue;
        unique.add(t.cwd);
        options.push({ id: t.id, name: t.worktreeBranch || t.title, cwd: t.cwd, fixed: true });
      }
    }
    return options;
  }

  function render(force = false) {
    const ctx = context();
    const { w, task, project } = ctx;
    const tree = w.tree;
    const opts = sources(ctx);
    const fixed = opts.find(o => (o.fixed || o.id.startsWith('project-')) && tree.root === o.id);
    const source = fixed || opts[0];
    const view = viewOf(tree, task);
    const changes = view === 'changes', kept = view === 'artifacts';
    const key = JSON.stringify([w.files, project?.id, task?.id, view, tree.root, tree.hidden, opts]);
    if (key === signature && !force) return;
    signature = key;
    revision++;
    clearTimeout(timer);
    if (!w.files) return;
    if (current !== w) { field.value = ''; box.scrollTop = 0; }
    current = w;
    for (const name of VIEWS) $(`[data-tab=${name}]`).classList.toggle('on', name === view);
    $('[data-tab=changes]').disabled = !task;
    picker.hidden = !source || changes || kept;
    picker.innerHTML = opts.map(o => `<option value="${o.fixed || o.id.startsWith('project-') ? o.id : ''}" ${o === source ? 'selected' : ''}>${esc(o.name)} · ${esc(o.cwd.split('/').pop())}</option>`).join('');
    picker.title = source?.cwd || '';
    field.parentElement.hidden = !source && !changes && !kept;
    if (!changes && !kept && !source) {
      last = '';
      box.innerHTML = note(project ? 'Choose a project folder to browse files before starting a chat.' : 'Select a project or open a session to browse its files.') +
        (project ? '<button class="btn small" data-pick-root>Choose folder…</button>' : '');
      if (project) $('[data-pick-root]').onclick = () => projects().folder(project);
      return;
    }
    box.replaceChildren();
    last = '';
    refresh();
  }

  async function refresh() {
    clearTimeout(timer);
    const token = ++revision;
    // Not while nobody can see it: a window left minimized for days would read folders every few seconds.
    if (el.hidden || state.view !== 'chat' || document.hidden) return;
    const ctx = context();
    const { task, w } = ctx;
    const tree = w.tree;
    const view = viewOf(tree, task);
    const changes = view === 'changes', kept = view === 'artifacts';
    const opts = sources(ctx);
    const source = opts.find(o => (o.fixed || o.id.startsWith('project-')) && tree.root === o.id) || opts[0];
    if (!source && !changes && !kept) return;
    const query = field.value.trim().toLowerCase();
    const files = [];
    const expanded = source && (tree.expanded[source.cwd] ||= []);
    function row(f, depth, scope, cwd) {
      const on = f.folder && expanded?.includes(f.rel);
      const name = f.name || f.rel.split('/').pop();
      const path = f.path || fileOnDisk({ cwd }, f.rel);
      const index = files.push({ ...f, path, name, scope, cwd }) - 1;
      return `<button class="tree-row ${f.folder ? 'tree-dir' : 'file'}" data-row="${index}" data-rel="${esc(f.rel)}"
        style="--depth:${depth}" title="${esc(path)}" ${f.folder ? 'aria-expanded="' + !!on + '"' : 'draggable="true"'}>
        <span class="tree-arrow">${f.folder ? uiIcon('chevron') : ''}</span>
        ${f.folder ? uiIcon('folder') : kindIcon(f.kind)}
        <span class="name">${esc(query && !f.upload ? f.rel : name)}</span></button>`;
    }
    async function branch(dir = '', depth = 0) {
      let result;
      try { result = await api.workspace.browse(source.id, { dir, query, hidden: tree.hidden }); }
      catch (e) { return note(e.message); }
      if (revision !== token) return '';
      let html = '';
      for (const f of result.rows) {
        html += row(f, depth, source.id, source.cwd);
        if (!query && f.folder && expanded.includes(f.rel)) html += await branch(f.rel, depth + 1);
        if (token !== revision) return '';
      }
      if (result.truncated) html += note('Search limit reached. Narrow your search or browse a folder.');
      if (result.more) html += note(`And ${result.more.toLocaleString()} more files. Use Find files to reach them.`);
      return html || note(query ? 'No matching files.' : 'Empty folder');
    }
    async function activity() {
      await loadEvents(task.id);
      const events = state.events.get(task.id) || [];
      const todo = events.findLast(e => e.kind === 'todo')?.items || [];
      const progress = todo.length ? `<h3>Progress <span>${todo.filter(i => i.done).length} of ${todo.length}</span></h3>
        <div class="pv-progress"><ul>${todo.map(i => `<li class="${i.done ? 'done' : ''}"><span class="mark">${i.done ? uiIcon('check') : ''}</span>${esc(i.text)}</li>`).join('')}</ul></div>` : '';
      const entries = await api.workspace.changes(task.id);
      const matches = entries.filter(f => f.rel.toLowerCase().includes(query));
      const group = (name, rows) => rows.length ? heading(name) + rows.map(f => row(f, 0, task.id, task.cwd)).join('') : '';
      return progress + (group('Made or changed here', matches.filter(f => !f.upload)) +
        group('Attached · read-only', matches.filter(f => f.upload)) || note('No changed files or attachments yet.'));
    }
    async function artifacts() {
      await shelf.load();
      const all = shelf.here();
      const list = all.filter(a => a.rel.toLowerCase().includes(query));
      return list.map(a => {
        const index = files.push({ ...a, scope: a.id, name: a.rel.split('/').pop(), artifact: a }) - 1;
        const from = state.tasks.get(a.sessionId);
        const about = a.missing ? 'File missing · saved copy' : a.notice ? (a.notice.by ? `Changed in “${a.notice.by}”` : 'Changed outside its session')
          : !from ? 'No session' : from.id === task?.id ? 'This session' : from.title;
        return `<button class="tree-row file kept-row" data-row="${index}" data-rel="${esc(a.rel)}" draggable="true" title="${esc(a.path)}${from ? `\nFrom “${esc(from.title)}”` : ''}">
          ${kindIcon(a.kind)}<span class="kept-text"><span class="name">${esc(a.rel.split('/').pop())}</span>
          <span class="kept-about"><span class="${a.missing || a.notice ? 'warn' : ''}">${esc(about)}</span><span>${esc(ago(a.updatedAt))}</span></span></span></button>`;
      }).join('') || note(all.length ? 'No matching files.' : 'Keep documents you will come back to here. Ask for it in a chat, or choose Add to Artifacts in a file’s menu.');
    }
    let html;
    try { html = kept ? await artifacts() : changes ? await activity() : await branch(); }
    catch (err) { html = note(err.message); }
    if (token !== revision) return;
    if (last !== html) { box.innerHTML = html; last = html; }
    const file = e => files[e.target.closest('[data-row]')?.dataset.row];
    box.onclick = e => {
      const f = file(e);
      if (!f) return;
      if (f.artifact) { shelf.open(f.artifact, { temporary: e.detail < 2 }); return; }
      if (f.folder) {
        if (query) {
          field.value = '';
          const parts = f.rel.split('/');
          for (let i = 1; i <= parts.length; i++) {
            const rel = parts.slice(0, i).join('/');
            if (!expanded.includes(rel)) expanded.push(rel);
          }
        } else if (expanded.includes(f.rel)) expanded.splice(expanded.indexOf(f.rel), 1);
        else expanded.push(f.rel);
        save(); refresh();
      } else open(f, { temporary: e.detail < 2, owner: changes ? task.id : null });
    };
    box.ondblclick = e => { const f = file(e); if (f && !f.folder && !f.artifact) open(f, { owner: changes ? task.id : null }); };
    box.oncontextmenu = e => {
      const f = file(e);
      if (!f) return;
      if (f.artifact) return menu(e, shelf.menu(f.artifact));
      menu(e, [
        ...(!f.folder ? [['Open', () => open(f)], ['Open to the side', () => open(f, { beside: true })],
          ['Add to chat', () => attach(f)], ['New chat with file', () => attach(f, true)],
          ...(changes && !f.upload ? [shelf.chatEntry(task.id, f.rel)] : []),
          ...(ctx.project && !f.upload ? [['Add to project knowledge…', async () => {
            try {
              const added = await api.workspace.import(f.scope, f.rel);
              if (context().project === ctx.project) projects().knowledge(ctx.project, added);
            } catch (err) { toast(err.message, true); }
          }]] : []),
          ...shelf.entry(f, changes ? task.id : null),
          ['Open in default app', () => api.openPath(f.path)]] : []),
        ['Copy path', () => navigator.clipboard.writeText(f.path)], ['Show in Finder', () => api.reveal(f.path)],
      ]);
    };
    box.ondragstart = e => {
      const f = file(e);
      if (!f || f.folder) return;
      if (f.artifact) e.dataTransfer.setData(artifactMime, f.artifact.id);
      drag(f); e.dataTransfer.setData('application/x-olympus-file', f.rel); e.dataTransfer.effectAllowed = 'copy';
    };
    if (!query && !changes) timer = setTimeout(refresh, 3500);
  }
  function schedule() { clearTimeout(timer); revision++; timer = setTimeout(refresh, 160); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
  picker.onchange = () => { context().w.tree.root = picker.value; save(); render(); };
  field.oninput = () => {
    // Never activate a stale result if Enter follows typing before IPC returns.
    last = ''; box.replaceChildren(); schedule();
  };
  field.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const query = field.value;
      refresh().then(() => { if (query === field.value && field === document.activeElement) box.querySelector('.file')?.click(); });
    }
    if (e.key === 'Escape') { e.stopPropagation(); field.value = ''; refresh(); }
  };
  function viewOf(tree, task) { return tree.kept ? 'artifacts' : tree.changes && task ? 'changes' : 'files'; }
  for (const name of VIEWS) {
    $(`[data-tab=${name}]`).onclick = () => {
      Object.assign(context().w.tree, { changes: name === 'changes', kept: name === 'artifacts' });
      field.value = ''; save(); render(true);
    };
  }
  $('[data-ws=files]').onclick = toggle;
  $('[data-options]').onclick = e => {
    const { w } = context();
    menu(e, [...(w.tree.kept ? [['All Artifacts', shelf.showAll]] : []), ['Refresh', refresh], [w.tree.hidden ? 'Hide hidden and build files' : 'Show hidden and build files', () => {
      w.tree.hidden = !w.tree.hidden; save(); render();
    }]]);
  };
  return { render, refresh: schedule, search() { $('[data-tab=files]').click(); field.focus(); field.select(); } };
}
