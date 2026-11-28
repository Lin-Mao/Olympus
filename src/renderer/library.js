// One navigator for both conversation modes and live terminals.
import { esc } from './md.js';

const api = window.agora;
const $ = (sel, root = document) => root.querySelector(sel);
const icons = {
  chat: '<path d="M21 11.5a9 9 0 0 1-13 8L3 21l1.5-5A9 9 0 1 1 21 11.5Z"/>',
  task: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4Z"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  folder: '<path d="M2 7V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Zm0 3h20"/>',
  pin: '<path d="m15 3 6 6-3 1-5 5-1 5-8-8 5-1 5-5Zm-7 13-5 5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
};
function icon(name) { return `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`; }

export function createLibrary({ state, modal, attempt, toast, isBusy, ago, openSession, newSession, projectsChanged, renderTabs }) {
  const list = $('#session-list');
  const search = $('#session-search');
  const folded = new Set();
  const project = (id) => state.projects.find((p) => p.id === id);
  const pinnedFirst = (a, b) => Number(!!b.pinned) - Number(!!a.pinned);
  const projects = () => [...state.projects].sort((a, b) => pinnedFirst(a, b) || a.name.localeCompare(b.name));

  function options(selected) {
    return '<option value="">No project</option>' + projects().map((p) =>
      `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  }

  function reveal(id) {
    folded.delete(id);
    search.value = '';
    render();
    $('.session-row.selected', list)?.scrollIntoView({ block: 'nearest' });
  }

  function row(t) {
    const terminal = t.mode === 'terminal';
    const active = state.view === 'terminals' ? state.activeTerm : state.view === 'chat' ? state.chat.selected
      : state.view === 'tasks' ? state.selected : null;
    const agent = { claude: 'Claude', codex: 'Codex', shell: 'Shell' }[t.agent];
    const status = { waiting: 'Needs you', running: 'Working', queued: 'Queued', failed: 'Error', stopping: 'Stopping', stopped: 'Stopped', exited: 'Exited' }[t.status];
    const mode = { chat: 'Chat', task: 'Agent', terminal: 'Terminal' }[t.mode];
    return `<div class="session-row ${active === t.id ? 'selected' : ''}" data-session="${t.id}">
      <button class="session-open" data-action="open" title="${esc(mode + ' · ' + t.title)}">
        ${icon(t.mode)}
        <span class="session-label"><span class="session-title">${esc(t.title)}</span>
          <span class="session-meta"><span class="${t.agent}">${agent}</span> ·
          ${status ? `<span class="state-${t.status}">${status}</span>` : terminal ? 'Terminal' : ago(t.updatedAt || t.createdAt)}</span>
        </span>
        ${t.pinned ? icon('pin') : ''}
      </button>
      <button class="library-action" data-action="edit" title="Rename, pin or move session" aria-label="Edit session">•••</button>
    </div>`;
  }

  function render() {
    const q = search.value.toLowerCase().trim();
    const groups = new Map([[null, []]]);
    const sessions = [...state.tasks.values(), ...Array.from(state.terms.values(), ({ info }) =>
      ({ ...info, mode: 'terminal', agent: info.kind, status: info.exited ? 'exited' : 'live' }))];
    sessions.sort((a, b) => pinnedFirst(a, b) || (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    for (const t of sessions) {
      const p = project(t.projectId);
      if (q && ![t.title, t.agent, t.mode === 'task' ? 'agent' : t.mode, t.cwd, p?.name].some((v) => v?.toLowerCase().includes(q))) continue;
      const key = p?.id || null;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    let html = `<div class="library-section">Projects<button id="new-project" data-action="create" title="New project" aria-label="New project">${icon('plus')}</button></div>`;
    let shown = 0;
    for (const p of projects()) {
      const members = groups.get(p.id) || [];
      if (q && !members.length && !p.name.toLowerCase().includes(q)) continue;
      shown++;
      const expanded = !folded.has(p.id) || !!q;
      const waiting = members.filter((t) => t.status === 'waiting').length;
      html += `<div class="project-block" data-project="${p.id}">
        <div class="project-row">
          <button class="project-toggle" data-action="fold" aria-expanded="${expanded}" title="${esc(p.name)}">
            <span class="chevron">›</span>${icon('folder')}<span class="project-name">${esc(p.name)}</span>
            ${p.pinned ? icon('pin') : ''}${waiting ? `<span class="needs">${waiting}</span>` : ''}
          </button>
          <button class="library-action" data-action="new" title="New session in this project" aria-label="New session in project">${icon('plus')}</button>
          <button class="library-action" data-action="settings" title="Project settings" aria-label="Project settings">•••</button>
        </div>
        ${expanded ? `<div class="project-children">${members.map(row).join('') ||
          '<button class="empty-project" data-action="new">+ New session</button>'}</div>` : ''}
      </div>`;
    }
    if (!state.projects.length && !q) html += '<button class="add-project" data-action="create">Create a project</button>';
    const recent = groups.get(null);
    if (recent.length || !q) html += '<div class="library-section">Recents</div>' + (recent.map(row).join('') ||
      '<div class="empty-note">Sessions without a project appear here.</div>');
    if (q && !shown && !recent.length) html += '<div class="empty-note">No matching projects or sessions.</div>';
    list.innerHTML = html;
  }

  function editSession(t) {
    const terminal = state.terms.get(t.id);
    modal('Edit session', `
      <label class="field"><span>Title</span><input id="session-title" class="input" maxlength="200" value="${esc(t.title)}"></label>
      <label class="field"><span>Project</span><select id="session-project" ${isBusy(t) ? 'disabled' : ''}>${options(t.projectId)}</select>
        <div class="hint">${terminal ? 'Changes apply to this terminal until it closes. Its working directory stays the same.' : isBusy(t) ? 'You can move this session when the turn finishes.' : 'Moving keeps the conversation and its original folder. The new project context applies from the next message.'}</div></label>
      <label class="field check"><input type="checkbox" id="session-pin" ${t.pinned ? 'checked' : ''}><span>Pin to the top of this group</span></label>`, {
      okLabel: 'Save',
      onOk: async (m) => {
        const manager = terminal ? api.terms : api.tasks;
        const updated = await attempt(() => manager.update(t.id, {
          title: $('#session-title', m).value, pinned: $('#session-pin', m).checked, projectId: $('#session-project', m).value || null,
        }));
        if (!updated) return false;
        if (terminal) {
          terminal.info = updated;
          if (state.activeTerm === t.id) $('#term-project').value = updated.projectId || '';
          renderTabs();
        } else state.tasks.set(t.id, updated);
        reveal(updated.projectId);
      },
    });
  }

  function editProject(p = {}) {
    let sources = (p.sources || []).map((source) => ({ ...source }));
    const m = modal(p.id ? 'Project settings' : 'New project', `
      <label class="field"><span>Project name</span><input id="project-name" class="input" maxlength="100" placeholder="e.g. MoE research" value="${esc(p.name)}"></label>
      <div class="field"><label for="project-folder">Default folder <span class="muted">· optional</span></label>
        <div class="folder-pick"><input id="project-folder" class="input" value="${esc(p.cwd)}" placeholder="For new agents and terminals"><button class="btn" id="pick-project-folder">Choose…</button></div></div>
      <label class="field"><span>Instructions</span><textarea rows="3" maxlength="8000" id="project-instructions" placeholder="How should Claude and Codex work here?">${esc(p.instructions)}</textarea></label>
      <div class="field"><div class="knowledge-head"><label for="project-notes">Knowledge</label><span class="size" id="knowledge-size"></span><button class="btn small" id="import-sources">+ Add PDF or text</button></div>
        <textarea rows="3" id="project-notes" placeholder="Add notes, background or references…">${esc(p.notes)}</textarea>
        <div id="project-sources"></div>
        <p class="hint">Review and trim imported text below each filename. Notes and extracted text can total 64 KB. Agora sends them and your instructions to the selected model in each project chat and agent session. Edits apply on the next message.</p>
      </div>
      <label class="field check"><input type="checkbox" id="project-pin" ${p.pinned ? 'checked' : ''}><span>Pin project</span></label>`, {
      okLabel: p.id ? 'Save changes' : 'Create project',
      onOk: async (back) => {
        const saved = await attempt(() => api.projects.save({
          id: p.id, name: $('#project-name', back).value, cwd: $('#project-folder', back).value,
          instructions: $('#project-instructions', back).value, notes: $('#project-notes', back).value,
          pinned: $('#project-pin', back).checked, sources,
        }));
        if (!saved) return false;
        state.projects = [saved, ...state.projects.filter((item) => item.id !== saved.id)];
        projectsChanged();
        reveal(saved.id);
        if (!p.id) newSession('chat', saved.id);
        else toast('Project saved');
      },
    });
    $('.modal', m).classList.add('project-editor');
    $('#pick-project-folder', m).onclick = async () => {
      const input = $('#project-folder', m);
      const dir = await attempt(() => api.pickFolder(input.value || undefined));
      if (dir) input.value = dir;
    };
    const files = $('#project-sources', m);
    function renderSize() {
      const size = $('#knowledge-size', m);
      const bytes = new TextEncoder().encode($('#project-notes', m).value.trim() + sources.map((s) => s.name + s.text).join('')).length;
      size.classList.toggle('over', bytes > 65536);
      size.textContent = `${(bytes / 1024).toFixed(1)} / 64 KB`;
    }
    $('#project-notes', m).oninput = renderSize;
    function renderFiles() {
      renderSize();
      files.innerHTML = sources.map((s, i) => `<div class="source"><details><summary>${esc(s.name)}</summary><textarea rows="5" data-source="${i}" aria-label="Extracted text">${esc(s.text)}</textarea></details>
        <button data-index="${i}" title="Remove file" aria-label="Remove file">×</button></div>`).join('');
    }
    files.oninput = (e) => {
      sources[Number(e.target.dataset.source)].text = e.target.value;
      renderSize();
    };
    files.onclick = (e) => {
      if (e.target.dataset.index !== undefined) { sources.splice(Number(e.target.dataset.index), 1); renderFiles(); }
    };
    $('#import-sources', m).onclick = async () => {
      const add = $('#import-sources', m);
      add.disabled = true;
      add.textContent = 'Reading…';
      $('[data-ok]', m).disabled = true;
      const added = await attempt(() => api.projects.import());
      add.textContent = '+ Add PDF or text';
      add.disabled = false;
      $('[data-ok]', m).disabled = false;
      if (added?.length) {
        sources = [...sources.filter((s) => !added.some((a) => a.name === s.name)), ...added];
        renderFiles();
      }
    };
    renderFiles();
    if (p.id) {
      $('.foot', m).insertAdjacentHTML('afterbegin', '<button class="btn ghost danger" id="remove-project">Delete project</button>');
      $('#remove-project', m).onclick = () => modal('Delete project?', `<p>Delete “${esc(p.name)}” and its saved instructions and knowledge? Its sessions move to Recents. Files, worktrees and branches will stay on disk.</p>`, {
        okLabel: 'Delete project', danger: true,
        onOk: async () => {
          if (!await attempt(async () => { await api.projects.remove(p.id); return true; })) return false;
          state.projects = state.projects.filter((item) => item.id !== p.id);
          for (const { info } of state.terms.values()) if (info.projectId === p.id) info.projectId = null;
          m.remove();
          projectsChanged();
          reveal(null);
        },
      });
    }
  }

  function chooseMode(anchor, pid) {
    const pop = document.createElement('div');
    pop.popover = 'auto';
    pop.className = 'session-menu';
    pop.innerHTML = `<strong>${esc(project(pid)?.name || 'New session')}</strong>
      <button data-mode="chat">${icon('chat')} Chat</button>
      <button data-mode="tasks">${icon('task')} Agent</button>
      <button data-mode="terminals">${icon('terminal')} Terminal</button>`;
    document.body.appendChild(pop);
    pop.addEventListener('toggle', () => { if (!pop.matches(':popover-open')) pop.remove(); });
    pop.onclick = (e) => {
      const mode = e.target.closest('[data-mode]')?.dataset.mode;
      if (!mode) return;
      pop.hidePopover();
      newSession(mode, pid);
      reveal(pid);
    };
    const rect = anchor.getBoundingClientRect();
    pop.showPopover();
    pop.style.left = Math.max(8, rect.right - pop.offsetWidth) + 'px';
    pop.style.top = Math.min(rect.bottom + 4, window.innerHeight - pop.offsetHeight - 8) + 'px';
    $('button', pop).focus();
  }

  $('#new-session').onclick = (e) => chooseMode(e.currentTarget, null);
  list.onclick = (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    const id = e.target.closest('[data-session]')?.dataset.session;
    const pid = e.target.closest('[data-project]')?.dataset.project;
    switch (action) {
      case 'create': return editProject();
      case 'settings': return editProject(project(pid));
      case 'fold':
        if (search.value) { search.value = ''; folded.add(pid); }
        else if (folded.has(pid)) folded.delete(pid); else folded.add(pid);
        return render();
      case 'open': return openSession(id);
      case 'new': return chooseMode(e.target.closest('button'), pid);
      case 'edit': return editSession(state.tasks.get(id) || state.terms.get(id).info);
    }
  };
  search.oninput = render;
  return { render, reveal, project, options, editSession };
}
