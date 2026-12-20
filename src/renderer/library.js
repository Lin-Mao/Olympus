// One navigator for sessions and live terminals.
import { esc } from './md.js';
import { agentMark } from './icons.js';
import { cardText } from './session-card.js';
import { hasDraft } from './draft.js';
import { createSessionSearch } from './session-search.js';
import { treeMark } from './worktree.js';
import { sessionMime } from './artifact-ref.mjs';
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

export function createLibrary({ state, modal, attempt, toast, isBusy, ago, openSession, newSession, termsChanged, openProject, projects: pages, showProjects, activeChat, projectOf, outside, stopsWork }) {
  const list = $('#session-list');
  const folded = new Set();
  const updating = new Set();
  const project = (id) => state.projects.find((p) => p.id === id);
  const projects = () => [...state.projects].sort(compareProjects);
  let dragged = null;   // the project being moved
  const input = $('#session-search');
  const search = createSessionSearch({ api, state, box: input.closest('.library-search'), input, ago, attempt, projects, projectOf, changed: render });

  function options(selected) {
    return '<option value="">No project</option>' + projects().map((p) =>
      `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  }

  const selectedId = () => (state.view === 'chat' ? state.activeTerm || state.conv.selected : state.view === 'outside' ? outside().current() : null);

  function reveal(id) {
    folded.delete(id);
    search.clear();
    render();
    $('.session-row.selected', list)?.scrollIntoView({ block: 'nearest' });
  }

  const pencil = `<span class="session-draft" role="img" aria-label="Unsent draft" title="Unsent draft">${icon('pencil')}</span>`;
  const editing = id => state.view === 'chat' && activeChat() === id;
  const unsent = id => state.draftIds.has(id) || hasDraft(state.drafts.get(id), state.attach.get(id));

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
      <button class="session-open" data-action="open" title="${esc(tip)}"${terminal ? '' : ' draggable="true"'}>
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
    if (search.active()) { draw(search.html(selectedId())); return; }
    const groups = new Map([[null, []]]);
    const sessions = [...state.tasks.values(), ...Array.from(state.terms.values(), ({ info }) =>
      ({ ...info, terminal: true, agent: info.kind, status: info.exited ? 'exited' : 'live' }))];
    sessions.sort(compareSessions);
    for (const t of sessions) {
      const p = project(t.projectId);
      if (t.archived) continue;   // on the page of its project, and in search
      const key = p?.pinned ? p.id : null;
      if (p && !key && !inRecents(t) && t.id !== selectedId()) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    // One string per element at the top of the list, so that only what changed is drawn again.
    const blocks = [`<div class="library-section">
      <button class="all-projects" data-action="projects" aria-current="${state.view === 'projects'}" title="All projects">Projects${icon('grid')}</button>
      <button id="new-project" data-action="create" title="New project" aria-label="New project">${icon('plus')}</button>
    </div>`];
    let shown = 0;
    for (const p of projects()) {
      if (!p.pinned) continue;
      const members = groups.get(p.id) || [];
      shown++;
      const expanded = !folded.has(p.id);
      const foldLabel = expanded ? 'Collapse sessions' : 'Expand sessions';
      const waiting = members.filter((t) => t.status === 'waiting').length;
      blocks.push(`<div class="project-block" data-project="${p.id}">
        <div class="project-row" draggable="true"${p.color ? ` data-project-color="${esc(p.color)}"` : ''}>
          <button class="project-fold" data-action="fold" aria-expanded="${expanded}" title="${foldLabel}" aria-label="${foldLabel} in ${esc(p.name)}">${icon(expanded ? 'folderOpen' : 'folder')}</button>
          <button class="project-toggle" data-action="workspace" aria-current="${state.projectId === p.id && state.view === 'chat'}" title="Open ${esc(p.name)}">
            <span class="project-name">${esc(p.name)}</span>
            ${waiting ? `<span class="needs">${waiting}</span>` : ''}
          </button>
          <button class="library-action" data-action="menu" title="Project options" aria-label="Project options · ${esc(p.name)}" aria-haspopup="menu">•••</button>
        </div>
        ${expanded ? `<div class="project-children">${members.map((t) => row(t)).join('') ||
          '<button class="empty-project" data-action="new">+ New session</button>'}</div>` : ''}
      </div>`);
    }
    if (!state.projects.length) blocks.push('<button class="add-project" data-action="create">Create a project</button>');
    else if (!shown) blocks.push('<button class="empty-project" data-action="projects">Pin a project to keep it here</button>');
    const recent = groups.get(null);
    blocks.push('<div class="library-section">Recents</div>');
    if (recent.length) blocks.push(...recent.map((t) => row(t, project(t.projectId))));
    else blocks.push('<div class="empty-note">Sessions outside these projects appear here.</div>');
    draw(blocks);
  }

  function draw(content) {
    const blocks = Array.isArray(content) ? content : null;
    const html = blocks ? blocks.join('') : content;
    // Sessions at work report several times a second. A row replaced between press and release loses
    // the click, so the list is only drawn again when it would look different.
    if (list.drawn === html) return;
    const before = list.blocks;
    list.drawn = html;
    list.blocks = blocks;
    const focused = document.activeElement;
    const fold = focused?.matches('.project-fold') && focused.closest('[data-project]').dataset.project;
    // The button that has the keyboard, to give it back when its row is drawn again. Left on nothing,
    // the next Tab would begin at the top of the window: every time a session at work reports.
    const held = focused && list.contains(focused) && focused.dataset.action
      ? { action: focused.dataset.action, session: focused.closest('[data-session]')?.dataset.session, project: focused.closest('[data-project]')?.dataset.project } : null;
    // And then only the blocks that changed (a project, a row of Recents): with thousands of sessions,
    // drawing it all again for one row took 150 ms each time a session started or finished.
    if (blocks && before?.length === blocks.length && list.children.length === blocks.length) {
      const one = document.createElement('template');
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i] === before[i]) continue;
        one.innerHTML = blocks[i];
        if (one.content.childElementCount !== 1 || one.content.childNodes.length !== 1) { list.innerHTML = html; break; }
        list.children[i].replaceWith(one.content.firstElementChild);
      }
    } else list.innerHTML = html;
    if (fold) $(`[data-project="${CSS.escape(fold)}"] .project-fold`, list)?.focus({ preventScroll: true });
    if (focused?.matches('.all-projects')) $('.all-projects', list).focus({ preventScroll: true });
    if (held && !focused.isConnected) {
      const row = held.session ? $(`[data-session="${CSS.escape(held.session)}"]`, list)
        : held.project ? $(`[data-project="${CSS.escape(held.project)}"]`, list) : list;
      row?.querySelector(`button[data-action="${CSS.escape(held.action)}"]`)?.focus({ preventScroll: true });
    }
  }

  async function updateSession(t, patch) {
    const terminal = state.terms.get(t.id);
    const updated = await attempt(() => terminal
      ? api.terms.update(t.id, { title: t.title, projectId: t.projectId, ...patch })
      : api.tasks.update(t.id, patch));
    if (!updated) return null;
    if (terminal) {
      terminal.info = updated;
      termsChanged();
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
    const fixed = !terminal && (t.projectId || t.hadProject);
    const dialog = modal('Edit session', `
      <label class="field"><span>Title</span><input id="session-title" class="input" maxlength="200" value="${esc(t.title)}"></label>
      <label class="field"><span>Project</span><select id="session-project" ${fixed || isBusy(t) ? 'disabled' : ''}>${options(t.projectId)}</select>
        <div class="hint">${terminal ? 'Changes apply to this terminal until it closes. Its working directory stays the same.'
          : t.projectId ? 'A session stays in its project. For another project, start a new session there.'
          : fixed ? 'Its project was deleted. What was said there stays out of other projects.'
          : isBusy(t) ? 'You can put this session in a project when the turn finishes.'
          : 'You can put it in a project once. Its folder stays the same, and the project’s context applies from the next message.'}</div></label>
      <label class="field check"><input type="checkbox" id="session-pin" ${t.pinned ? 'checked' : ''}><span>Pin to the top of this group</span></label>`, {
      okLabel: 'Save',
      onOk: async (m) => {
        // A card may rename the session while this dialog is open. Saving only
        // a pin or project change must not turn the old label into a manual title.
        const title = $('#session-title', m).value.trim();
        const projectId = $('#session-project', m).value || null;
        if (projectId !== (t.projectId || null) && !terminal && !stopsWork(state.tasks.get(t.id))) return false;
        const updated = await updateSession(t, {
          ...(title !== t.title ? { title } : {}), pinned: $('#session-pin', m).checked, projectId,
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
  const projectMime = 'application/x-olympus-project';
  const blockAt = (e) => {
    // A drag given up after its block was drawn again never said so: that dragend goes to a block no longer
    // in the list. What comes over the list now says by its types whether it is a project of this window.
    if (dragged && !e.dataTransfer?.types?.includes(projectMime)) dragged = null;
    const block = e.target.closest?.('.project-block');
    if (!dragged || !block || block.dataset.project === dragged) return null;
    const { top, height } = block.getBoundingClientRect();
    return { block, after: e.clientY > top + height / 2 };
  };
  const unmark = () => { for (const b of list.querySelectorAll('.drop-before, .drop-after')) b.classList.remove('drop-before', 'drop-after'); };
  list.ondragstart = (e) => {
    // A session, into a note.
    const session = e.target.closest?.('.session-open[draggable=true]')?.closest('[data-session]')?.dataset.session;
    if (session) { e.dataTransfer.setData(sessionMime, session); e.dataTransfer.effectAllowed = 'copy'; return; }
    const row = e.target.closest?.('.project-row');
    if (!row) return;
    dragged = row.closest('.project-block').dataset.project;
    e.dataTransfer.setData(projectMime, dragged);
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
    // The block that was dragged is drawn anew and its dragend is never heard: take the line away here.
    unmark();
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
      case 'menu': return projectMenu(e.target, pid);
      case 'workspace': folded.delete(pid); return openProject(pid);
      case 'fold':
        if (folded.has(pid)) folded.delete(pid); else folded.add(pid);
        return render();
      case 'open': return openSession(id, search.target(id));
      case 'outside': return outside().open(search.other(e.target.closest('[data-file]').dataset.file));
      case 'new': return newSession(pid);
      case 'pin': return togglePin(state.tasks.get(id) || state.terms.get(id).info, e.detail === 0);
      case 'edit': return editSession(state.tasks.get(id) || state.terms.get(id).info);
    }
  };
  // The same from the dots and from a right-click. New sessions start on the project's page, so both
  // lead there: one for what you want to do, one for where you want to go.
  const projectMenu = (at, pid) => pages().openMenu(at, pid, [['New session', () => newSession(pid)], ['Project page', () => newSession(pid)]]);
  list.oncontextmenu = (e) => {
    const pid = e.target.closest('.project-row')?.closest('[data-project]').dataset.project;
    if (!pid) return;
    e.preventDefault();
    projectMenu({ x: e.clientX, y: e.clientY }, pid);
  };
  return { render, reveal, draftChanged, project, options, editSession, summaryLabel, refreshSummary };
}
