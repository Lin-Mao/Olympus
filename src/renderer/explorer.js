import { esc } from './md.js';
import { uiIcon, kindIcon, fileOnDisk } from './preview.js';

export function createExplorer({ api, state, context, save, toggle, toast, menu, open, attach, editProject, loadEvents, drag }) {
  const el = document.querySelector('#explorer');
  const $ = s => el.querySelector(s);
  el.innerHTML = `
    <header class="tree-head">
      <button data-tab="files">Files</button><button data-tab="changes">Changes</button>
      <span class="spacer"></span>
      <button class="icon-btn" data-refresh title="Refresh files">${uiIcon('reload')}</button>
      <button class="icon-btn" data-options title="File options">${uiIcon('more')}</button>
      <button class="icon-btn" data-hide title="Hide file browser">${uiIcon('close')}</button>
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
    const changes = tree.changes && !!task;
    el.hidden = !w.files;
    const key = JSON.stringify([w.files, project?.id, task?.id, changes, tree.root, tree.hidden, opts]);
    if (key === signature && !force) return;
    signature = key;
    revision++;
    clearTimeout(timer);
    if (!w.files) return;
    if (current !== w) { field.value = ''; box.scrollTop = 0; }
    current = w;
    $('[data-tab=files]').classList.toggle('on', !changes);
    $('[data-tab=changes]').classList.toggle('on', !!changes);
    $('[data-tab=changes]').disabled = !task;
    picker.hidden = !source || !!changes;
    picker.innerHTML = opts.map(o => `<option value="${o.fixed || o.id.startsWith('project-') ? o.id : ''}" ${o === source ? 'selected' : ''}>${esc(o.name)} · ${esc(o.cwd.split('/').pop())}</option>`).join('');
    picker.title = source?.cwd || '';
    field.parentElement.hidden = !source && !changes;
    if (!changes && !source) {
      last = '';
      box.innerHTML = note(project ? 'Choose a project folder to browse files before starting a chat.' : 'Select a project or open a session to browse its files.') +
        (project ? '<button class="btn small" data-pick-root>Choose folder…</button>' : '');
      if (project) $('[data-pick-root]').onclick = () => editProject(project);
      return;
    }
    box.replaceChildren();
    last = '';
    refresh();
  }

  async function refresh() {
    clearTimeout(timer);
    const token = ++revision;
    if (el.hidden || state.view !== 'chat') return;
    const ctx = context();
    const { task, w } = ctx;
    const tree = w.tree;
    const changes = task && tree.changes;
    const opts = sources(ctx);
    const source = opts.find(o => (o.fixed || o.id.startsWith('project-')) && tree.root === o.id) || opts[0];
    if (!source && !changes) return;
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
    let html;
    try { html = changes ? await activity() : await branch(); }
    catch (err) { html = note(err.message); }
    if (token !== revision) return;
    if (last !== html) { box.innerHTML = html; last = html; }
    const file = e => files[e.target.closest('[data-row]')?.dataset.row];
    box.onclick = e => {
      const f = file(e);
      if (!f) return;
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
    box.ondblclick = e => { const f = file(e); if (f && !f.folder) open(f, { owner: changes ? task.id : null }); };
    box.oncontextmenu = e => {
      const f = file(e);
      if (!f) return;
      menu(e, [
        ...(!f.folder ? [['Open', () => open(f)], ['Open to the side', () => open(f, { beside: true })],
          ['Add to chat', () => attach(f)], ['New chat with file', () => attach(f, true)],
          ...(ctx.project && !f.upload ? [['Add to project knowledge…', async () => {
            try {
              const added = await api.workspace.import(f.scope, f.rel);
              if (context().project === ctx.project) editProject(ctx.project, added);
            } catch (err) { toast(err.message, true); }
          }]] : []),
          ['Open in default app', () => api.openPath(f.path)]] : []),
        ['Copy path', () => navigator.clipboard.writeText(f.path)], ['Show in Finder', () => api.reveal(f.path)],
      ]);
    };
    box.ondragstart = e => {
      const f = file(e);
      if (!f || f.folder) return;
      drag(f); e.dataTransfer.setData('application/x-olympus-file', f.rel); e.dataTransfer.effectAllowed = 'copy';
    };
    if (!query && !changes) timer = setTimeout(refresh, 3500);
  }
  function schedule() { clearTimeout(timer); revision++; timer = setTimeout(refresh, 160); }
  picker.onchange = () => { context().w.tree.root = picker.value; save(); render(); };
  field.oninput = () => {
    // Never activate a stale result if Enter follows typing before IPC returns.
    last = ''; box.replaceChildren(); schedule();
  };
  field.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const query = field.value;
      refresh().then(() => { if (query === field.value && field === document.activeElement) box.querySelector('.file')?.click(); });
    }
    if (e.key === 'Escape') { e.stopPropagation(); field.value = ''; refresh(); }
  };
  $('[data-tab=files]').onclick = () => { context().w.tree.changes = false; field.value = ''; save(); render(true); };
  $('[data-tab=changes]').onclick = () => { context().w.tree.changes = true; field.value = ''; save(); render(true); };
  $('[data-hide]').onclick = toggle;
  $('[data-refresh]').onclick = refresh;
  $('[data-options]').onclick = e => {
    const { w, project } = context();
    menu(e, [[w.tree.hidden ? 'Hide hidden and build files' : 'Show hidden and build files', () => {
      w.tree.hidden = !w.tree.hidden; save(); render();
    }], ...(project ? [['Project settings…', () => editProject(project)]] : [])]);
  };
  return { render, refresh: schedule, search() { $('[data-tab=files]').click(); field.focus(); field.select(); } };
}
