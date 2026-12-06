// One navigator for sessions and live terminals.
import { esc } from './md.js';
import { agentMark } from './icons.js';
import { cardText } from './session-card.js';
import { hasDraft } from './draft.js';
import { treeMark } from './worktree.js';
import { compareProjects, compareSessions, inRecents, messageTime } from '../session-pins.mjs';

const api = window.olympus;
const $ = (sel, root = document) => root.querySelector(sel);
const icons = {
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  folder: '<path d="M2.5 18.5v-13A1.5 1.5 0 0 1 4 4h5.2l2.7 3H19a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 19 20H4a1.5 1.5 0 0 1-1.5-1.5ZM2.5 10h18"/>',
  folderOpen: '<path d="M2.2 18.7V5.5A1.5 1.5 0 0 1 3.7 4H9l2.8 3H18a1.5 1.5 0 0 1 1.5 1.5v2"/><path d="M2.3 18.4 5.4 11.6a1.9 1.9 0 0 1 1.8-1.1h14.2a1 1 0 0 1 .9 1.4L19.4 19a1.8 1.8 0 0 1-1.7 1H3.5a1.2 1.2 0 0 1-1.2-1.6Z" fill="currentColor" fill-opacity=".17"/>',
  pin: '<path d="m15 3 6 6-3 1-5 5-1 5-8-8 5-1 5-5Zm-7 13-5 5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  pencil: '<path d="m4 15 11.9-11.9a2.1 2.1 0 0 1 3 0l2 2a2.1 2.1 0 0 1 0 3L9 20l-6 1zM14 5l5 5"/>',
  grid: '<rect x="2.5" y="2.5" width="7.5" height="7.5" rx="1.5"/><rect x="14" y="2.5" width="7.5" height="7.5" rx="1.5"/><rect x="2.5" y="14" width="7.5" height="7.5" rx="1.5"/><rect x="14" y="14" width="7.5" height="7.5" rx="1.5"/>',
};
function icon(name) { return `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`; }

export function createLibrary({ state, modal, attempt, toast, isBusy, ago, openSession, newSession, renderTabs, openProject, projects: pages, showProjects, activeChat }) {
  const list = $('#session-list');
  const search = $('#session-search');
  const folded = new Set();
  const updating = new Set();
  const project = (id) => state.projects.find((p) => p.id === id);
  const projects = () => [...state.projects].sort(compareProjects);
  let dragged = null;   // the project being moved

  function options(selected) {
    return '<option value="">No project</option>' + projects().map((p) =>
      `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  }

  const selectedId = () => (state.view === 'terminals' ? state.activeTerm : state.view === 'chat' ? state.conv.selected : null);

  function reveal(id) {
    folded.delete(id);
    search.value = '';
    render();
    $('.session-row.selected', list)?.scrollIntoView({ block: 'nearest' });
  }

  const pencil = `<span class="session-draft" role="img" aria-label="Unsent draft" title="Unsent draft">${icon('pencil')}</span>`;
  const editing = id => state.view === 'chat' && activeChat() === id;
  const unsent = id => hasDraft(state.drafts.get(id), state.attach.get(id));

  // Attachments and send acknowledgments can arrive after switching panes.
  // Keep the sidebar in place, and skip DOM work while typing in the active chat.
  function draftChanged(id) {
    if (!state.tasks.has(id) || editing(id)) return;
    const line = $(`[data-session="${CSS.escape(id)}"] .session-name`, list);
    if (!line) return;
    const mark = $('.session-draft', line);
    if (!unsent(id)) mark?.remove();
    else if (!mark) line.insertAdjacentHTML('beforeend', pencil);
  }

  // One line per session: provider, title, then the time. A colored dot replaces the time while
  // the session is active or has failed. The card and the full title are in the tooltip.
  // from: the project to name under a session that is not listed inside it.
  function row(t, from) {
    const terminal = t.terminal;
    const active = selectedId();
    const mark = !terminal && unsent(t.id) && !editing(t.id) ? pencil : '';
    const status = { waiting: 'Needs you', running: 'Working', queued: 'Queued', failed: 'Error', stopping: 'Stopping' }[t.status];
    const when = ago(messageTime(t));
    const end = status ? `<span class="session-dot state-${t.status}" role="img" title="${status}" aria-label="${status}"></span>`
      : !terminal ? esc(when.replace('just now', 'now').replace(' ago', ''))
      : t.status === 'exited' ? 'Exited' : t.agent === 'shell' ? '' : icon('terminal');
    const tip = [t.title, from && `In ${from.name}`, cardText(t.card), status || (terminal ? 'Terminal' : when)].filter(Boolean).join('\n\n');
    const pin = t.pinned ? 'Unpin' : 'Pin to top';
    return `<div class="session-row${t.pinned ? ' pinned' : ''}${active === t.id ? ' selected' : ''}" data-session="${t.id}">
      <button class="session-open" data-action="open" title="${esc(tip)}">
        ${t.agent === 'shell' ? icon('terminal') : agentMark(t.agent)}
        <span class="session-title"><span class="session-name"><span>${esc(t.title)}</span>${mark}</span>${from ? `<small>${esc(from.name)}</small>` : ''}</span>
        ${treeMark(state.trees.get(t.id))}
      </button>
      <button class="library-action" data-action="pin" title="${pin}" aria-label="${pin} · ${esc(t.title)}" aria-pressed="${!!t.pinned}">${icon('pin')}</button>
      <span class="session-end" data-action="open">${end}</span>
      <button class="library-action" data-action="edit" title="${terminal ? 'Edit terminal' : 'Edit session or update summary'}" aria-label="Edit session">•••</button>
    </div>`;
  }

  function render() {
    syncSummaryButton();
    pages().refresh();
    if (dragged) return;   // drawing the list again would end the drag; it is drawn when that ends
    const q = search.value.toLowerCase().trim();
    const groups = new Map([[null, []]]);
    const archived = [];
    const sessions = [...state.tasks.values(), ...Array.from(state.terms.values(), ({ info }) =>
      ({ ...info, terminal: true, agent: info.kind, status: info.exited ? 'exited' : 'live' }))];
    sessions.sort(compareSessions);
    for (const t of sessions) {
      const p = project(t.projectId);
      if (q && ![t.title, ...(t.titleAliases || []), t.agent, t.terminal ? 'terminal' : 'session', t.cwd, ...(t.addDirs || []), p?.name, t.card?.goal, t.card?.progress].some((v) => v?.toLowerCase().includes(q))) continue;
      if (t.archived) { archived.push(t); continue; }
      // While searching, every match is listed under its project.
      const key = p && (p.pinned || q) ? p.id : null;
      if (p && !key && !inRecents(t) && t.id !== selectedId()) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    let html = `<div class="library-section">
      <button class="all-projects" data-action="projects" aria-current="${state.view === 'projects'}" title="All projects">Projects${icon('grid')}</button>
      <button id="new-project" data-action="create" title="New project" aria-label="New project">${icon('plus')}</button>
    </div>`;
    let shown = 0;
    for (const p of projects()) {
      if (!p.pinned && !q) continue;
      const members = groups.get(p.id) || [];
      if (q && !members.length && !p.name.toLowerCase().includes(q)) continue;
      shown++;
      const expanded = !folded.has(p.id) || !!q;
      const foldLabel = expanded ? 'Collapse sessions' : 'Expand sessions';
      const waiting = members.filter((t) => t.status === 'waiting').length;
      html += `<div class="project-block" data-project="${p.id}">
        <div class="project-row" draggable="${!q}"${p.color ? ` data-project-color="${esc(p.color)}"` : ''}>
          <button class="project-fold" data-action="fold" aria-expanded="${expanded}" title="${foldLabel}" aria-label="${foldLabel} in ${esc(p.name)}">${icon(expanded ? 'folderOpen' : 'folder')}</button>
          <button class="project-toggle" data-action="workspace" aria-current="${state.projectId === p.id && state.view === 'chat'}" title="Open ${esc(p.name)}">
            <span class="project-name">${esc(p.name)}</span>
            ${waiting ? `<span class="needs">${waiting}</span>` : ''}
          </button>
          <button class="library-action" data-action="new" title="New session in this project" aria-label="New session in project">${icon('plus')}</button>
          <button class="library-action" data-action="settings" title="Project options" aria-label="Project options">•••</button>
        </div>
        ${expanded ? `<div class="project-children">${members.map((t) => row(t)).join('') ||
          '<button class="empty-project" data-action="new">+ New session</button>'}</div>` : ''}
      </div>`;
    }
    if (!state.projects.length && !q) html += '<button class="add-project" data-action="create">Create a project</button>';
    else if (!shown && !q) html += '<button class="empty-project" data-action="projects">Pin a project to keep it here</button>';
    const recent = groups.get(null);
    if (recent.length || !q) html += '<div class="library-section">Recents</div>' + (recent.map((t) => row(t, project(t.projectId))).join('') ||
      '<div class="empty-note">Sessions outside these projects appear here.</div>');
    // Archived sessions are on their project's page. Here only a search brings them up.
    if (q && archived.length) html += '<div class="library-section">Archived</div>' + archived.map((t) => row(t, project(t.projectId))).join('');
    if (q && !shown && !recent.length && !archived.length) html += '<div class="empty-note">No matching projects or sessions.</div>';
    // Sessions at work report several times a second. A row replaced between press and release loses
    // the click, so the list is only drawn again when it would look different.
    if (list.drawn === html) return;
    list.drawn = html;
    const focused = document.activeElement;
    const fold = focused?.matches('.project-fold') && focused.closest('[data-project]').dataset.project;
    list.innerHTML = html;
    if (fold) $(`[data-project="${CSS.escape(fold)}"] .project-fold`, list)?.focus({ preventScroll: true });
    if (focused?.matches('.all-projects')) $('.all-projects', list).focus({ preventScroll: true });
  }

  async function updateSession(t, patch) {
    const terminal = state.terms.get(t.id);
    const updated = await attempt(() => terminal
      ? api.terms.update(t.id, { title: t.title, projectId: t.projectId, ...patch })
      : api.tasks.update(t.id, patch));
    if (!updated) return null;
    if (terminal) {
      terminal.info = updated;
      if (state.activeTerm === t.id) $('#term-project').value = updated.projectId || '';
      renderTabs();
    } else state.tasks.set(t.id, updated);
    return updated;
  }

  async function togglePin(t, keyboard) {
    if (!await updateSession(t, { pinned: !t.pinned })) return;
    render();
    if (keyboard) $(`[data-session="${t.id}"] [data-action="pin"]`, list)?.focus();
  }

  function summaryLabel(id) {
    const t = state.tasks.get(id);
    if (!t?.turns || isBusy(t) || updating.has(id)) return '';
    return t.card ? 'Update summary' : 'Summarize session';
  }

  // The dialog can stay open while a turn finishes or an automatic summary arrives.
  function syncSummaryButton() {
    const button = $('[data-card-refresh]');
    if (!button) return;
    const id = button.dataset.cardRefresh;
    const label = summaryLabel(id);
    button.disabled = !label;
    button.hidden = !label && !updating.has(id);
    button.textContent = label || 'Updating…';
  }

  async function refreshSummary(id) {
    if (!summaryLabel(id)) return;
    updating.add(id);
    syncSummaryButton();
    try {
      const saved = await attempt(() => api.tasks.refreshCard(id));
      if (saved) toast('Session summary updated.');
      else if (saved === null) toast('No new summary available.');
    } finally {
      updating.delete(id);
      syncSummaryButton();
    }
  }

  function editSession(t) {
    const terminal = state.terms.get(t.id);
    const dialog = modal('Edit session', `
      <label class="field"><span>Title</span><input id="session-title" class="input" maxlength="200" value="${esc(t.title)}"></label>
      <label class="field"><span>Project</span><select id="session-project" ${isBusy(t) ? 'disabled' : ''}>${options(t.projectId)}</select>
        <div class="hint">${terminal ? 'Changes apply to this terminal until it closes. Its working directory stays the same.' : isBusy(t) ? 'You can move this session when the turn finishes.' : 'Moving keeps the conversation and its original folder. The new project context applies from the next message.'}</div></label>
      <label class="field check"><input type="checkbox" id="session-pin" ${t.pinned ? 'checked' : ''}><span>Pin to the top of this group</span></label>`, {
      okLabel: 'Save',
      onOk: async (m) => {
        // A card may rename the session while this dialog is open. Saving only
        // a pin or project change must not turn the old label into a manual title.
        const title = $('#session-title', m).value.trim();
        const updated = await updateSession(t, {
          ...(title !== t.title ? { title } : {}), pinned: $('#session-pin', m).checked, projectId: $('#session-project', m).value || null,
        });
        if (!updated) return false;
        reveal(updated.projectId);
      },
    });
    if (!terminal) {
      const button = document.createElement('button');
      button.className = 'btn ghost';
      button.dataset.cardRefresh = t.id;
      button.onclick = () => refreshSummary(t.id);
      $('.foot', dialog).prepend(button);
      syncSummaryButton();
    }
  }

  // Drag a project by its name to move it, with its sessions, above or below another.
  const blockAt = (e) => {
    const block = e.target.closest?.('.project-block');
    if (!dragged || !block || block.dataset.project === dragged) return null;
    const { top, height } = block.getBoundingClientRect();
    return { block, after: e.clientY > top + height / 2 };
  };
  const unmark = () => { for (const b of list.querySelectorAll('.drop-before, .drop-after')) b.classList.remove('drop-before', 'drop-after'); };
  list.ondragstart = (e) => {
    const row = e.target.closest?.('.project-row');
    if (!row) return;
    dragged = row.closest('.project-block').dataset.project;
    e.dataTransfer.setData('application/x-olympus-project', dragged);
    e.dataTransfer.effectAllowed = 'move';
    row.closest('.project-block').classList.add('dragging');
  };
  list.ondragover = (e) => {
    if (!dragged) return;
    const at = blockAt(e);
    unmark();
    if (!at) return;
    e.preventDefault();
    at.block.classList.add(at.after ? 'drop-after' : 'drop-before');
  };
  list.ondragleave = (e) => { if (!list.contains(e.relatedTarget)) unmark(); };
  list.ondrop = async (e) => {
    const at = blockAt(e);
    if (!at) return;
    e.preventDefault();
    const ids = projects().map((p) => p.id).filter((id) => id !== dragged);
    ids.splice(ids.indexOf(at.block.dataset.project) + (at.after ? 1 : 0), 0, dragged);
    // Show it in place at once, then keep it.
    for (const p of state.projects) p.order = ids.indexOf(p.id);
    dragged = null;
    render();
    const saved = await attempt(() => api.projects.reorder(ids));
    if (saved) state.projects = saved;
  };
  list.ondragend = () => {
    dragged = null;
    unmark();
    $('.project-block.dragging', list)?.classList.remove('dragging');
    render();
  };

  $('#new-session').onclick = () => newSession();
  list.onclick = (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    const id = e.target.closest('[data-session]')?.dataset.session;
    const pid = e.target.closest('[data-project]')?.dataset.project;
    switch (action) {
      case 'create': return pages().create();
      case 'projects': return showProjects();
      case 'settings': return pages().openMenu(e.target, pid, [['Project page', () => newSession(pid)]]);
      case 'workspace': folded.delete(pid); return openProject(pid);
      case 'fold':
        if (search.value) { search.value = ''; folded.add(pid); }
        else if (folded.has(pid)) folded.delete(pid); else folded.add(pid);
        return render();
      case 'open': return openSession(id);
      case 'new': return newSession(pid);
      case 'pin': return togglePin(state.tasks.get(id) || state.terms.get(id).info, e.detail === 0);
      case 'edit': return editSession(state.tasks.get(id) || state.terms.get(id).info);
    }
  };
  search.oninput = render;
  return { render, reveal, draftChanged, project, options, editSession, summaryLabel, refreshSummary };
}
