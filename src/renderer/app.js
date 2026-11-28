import { createLibrary } from './library.js';
import { createLive } from './live.js';
import { esc, renderMarkdown } from './md.js';
import { createSide, previewBlocks, kindOf, kindIcon, kindLabel } from './preview.js';

const api = window.agora;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  view: 'chat',
  info: null,
  settings: null,
  tasks: new Map(),
  events: new Map(),          // conversation id -> events[]
  projects: [],
  conv: { selected: 'new' },
  newSessions: new Map(),
  newConv: null,              // agent, mode, permissions and folder for the next new conversation
  drafts: new Map(),          // conversation id (or 'new') -> unsent text
  attach: new Map(),          // conversation id (or 'new') -> files waiting to be sent
  usage: null,
  terms: new Map(),           // term id -> { info, term, fit, pane, lastData }
  activeTerm: null,
  hist: { sessions: [], agent: 'all', query: '', hits: null, selected: null, loading: false },
};

// ---------- utilities ----------

function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = ''; }, isErr ? 5000 : 2200);
}

async function attempt(fn) {
  try { return await fn(); } catch (err) { toast(err.message || String(err), true); return undefined; }
}

function ago(ms) {
  if (!ms) return '';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24); if (d < 30) return `${d}d ago`;
  return new Date(ms).toLocaleDateString();
}

function tilde(p) {
  if (!p) return '';
  const m = p.match(/^(\/Users\/[^/]+|\/home\/[^/]+)(\/.*)?$/);
  return m ? '~' + (m[2] || '') : p;
}
function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function agentLabel(a) { return a === 'codex' ? 'Codex' : 'Claude'; }
const isChat = (t) => t?.mode === 'chat';
const isBusy = (t) => !!t && ['running', 'queued', 'stopping', 'waiting'].includes(t.status);
const STATUS_LABEL = { running: 'working', waiting: 'needs you', queued: 'queued', stopping: 'stopping', done: 'idle', failed: 'error', stopped: 'stopped' };
const AUTONOMY = {
  ask: { label: 'Ask me', hint: 'The agent asks before it runs a command or changes a file. Approve or deny each step in the conversation.' },
  edits: { label: 'Edits allowed', hint: 'File edits in the work folder go ahead on their own; commands still ask first.' },
  auto: { label: 'Auto', hint: 'The agent’s own safety review approves or blocks each step. Needs a recent CLI and an account that has auto mode.' },
  full: { label: 'Full access', hint: 'No permission checks and no sandbox. Use only for work you trust in folders you can afford to lose.' },
};

function modal(title, bodyHtml, { okLabel = 'OK', onOk, danger = false } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><div class="mbody">${bodyHtml}</div>
    <div class="foot"><button class="btn ghost" data-x>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okLabel)}</button></div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  $('[data-x]', back).onclick = close;
  const ok = $('[data-ok]', back);
  ok.onclick = async () => {
    ok.disabled = true;
    try { if ((await onOk?.(back)) !== false) close(); }
    finally { ok.disabled = false; }
  };
  const first = $('textarea, input', back);
  if (first) setTimeout(() => first.focus(), 30);
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('[data-ok]', back).click();
  });
  return back;
}

// ---------- views ----------

const library = createLibrary({ state, modal, attempt, toast, isBusy, ago, openSession, newSession, projectsChanged, renderTabs });

function currentProject() {
  if (state.view === 'terminals') return $('#term-project').value || null;
  if (state.view !== 'chat') return null;
  return state.conv.selected === 'new' ? state.newConv?.projectId : state.tasks.get(state.conv.selected)?.projectId;
}

function refreshNav() {
  const mode = state.conv.selected === 'new' ? state.newConv?.mode : state.tasks.get(state.conv.selected)?.mode;
  const active = state.view === 'chat' && mode === 'task' ? 'tasks' : state.view;
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === active));
}

function setView(v) {
  if ((v === 'live') !== (state.view === 'live')) attempt(() => api.live.watch(v === 'live'));
  state.view = v;
  refreshNav();
  library.render();
  $$('.view').forEach((s) => s.classList.toggle('active', s.id === `view-${v}`));
  if (v === 'terminals') fitActiveTerm();
  if (v === 'history' && !state.hist.sessions.length) loadHistory();
  if (v === 'settings') renderSettings();
  live.render();
}

const live = createLive({
  el: $('#live-main'), badgeButton: $('.rail-btn[data-view="live"]'), tilde, agentLabel,
  isOpen: () => state.view === 'live',
  // Agora's own sessions open in place; others can only be read, so show their transcript.
  open: async (r) => {
    if (r.openId) { openSession(r.openId); return; }
    if (!r.file) { toast('This session has no messages yet.'); return; }
    await loadHistory();
    if (!state.hist.sessions.some((s) => s.file === r.file)) { toast('This session has no messages yet.'); return; }
    setView('history');
    selectSession(r.file);
  },
});
api.live.onUpdate(live.update);

function makeDraft(projectId) {
  const result = { ...loadNewDefaults(), projectId, cwd: library.project(projectId)?.cwd || '',
    customCwd: false, worktree: false, branch: '', addDirs: [], model: '', title: '' };
  state.newSessions.set(projectId, result);
  return result;
}

function newSession(view, projectId = currentProject()) {
  const pid = library.project(projectId)?.id || null;
  if (view === 'chat' || view === 'tasks') {
    state.newConv = state.newSessions.get(pid) || makeDraft(pid);
    state.newConv.mode = view === 'tasks' ? 'task' : 'chat';
    setView('chat');
    selectConv('new');
  } else {
    if (view === 'terminals') $('#term-project').value = pid || '';
    setView(view);
  }
}

function openSession(id) {
  if (state.tasks.has(id)) {
    setView('chat');
    selectConv(id);
  } else if (state.terms.has(id)) {
    setView('terminals');
    activateTerm(id);
  }
}

function projectsChanged() {
  const term = $('#term-project');
  term.innerHTML = library.options(term.value);
  for (const [pid, draft] of state.newSessions) {
    const p = library.project(pid);
    if (pid && !p) {
      state.newSessions.delete(pid);
      const key = draftKey(pid);
      for (const file of state.attach.get(key) || []) if (file.thumb) URL.revokeObjectURL(file.thumb);
      state.attach.delete(key);
      state.drafts.delete(key);
    }
    if (!draft.customCwd) draft.cwd = p?.cwd || '';
  }
  if (!state.newSessions.has(state.newConv?.projectId)) state.newConv = state.newSessions.get(null) || makeDraft(null);
  if (state.conv.selected === 'new') renderConvMain();
  else {
    const label = $('#chat-main .session-project');
    if (label) label.textContent = library.project(state.tasks.get(state.conv.selected)?.projectId)?.name || 'No project';
  }
}

// A project selected explicitly in the header can take the current draft with
// it. Switching from the sidebar always restores that project's own draft.
function chooseProject(pid) {
  const nc = state.newConv;
  const key = draftKey(nc.projectId);
  const next = draftKey(pid);
  const stored = state.newSessions.get(pid);
  if (stored && (state.drafts.get(next) || state.attach.get(next)?.length || stored.worktree || stored.customCwd || stored.addDirs.length || stored.title || stored.model)) {
    state.newConv = stored;
    toast('Restored the draft for this project.');
  } else {
    for (const map of [state.drafts, state.attach]) {
      if (map.has(key)) { map.set(next, map.get(key)); map.delete(key); }
    }
    state.newSessions.delete(nc.projectId);
    state.newSessions.set(pid, nc);
    nc.projectId = pid;
    if (!nc.customCwd) nc.cwd = library.project(pid)?.cwd || '';
  }
  renderConvMain();
}

function sessionOptions(nc) {
  const agent = nc.mode === 'task';
  const dirs = [...nc.addDirs];
  const m = modal('Session options', `
    <label class="field"><span>Title</span><input class="input" maxlength="200" id="c-title" value="${esc(nc.title)}" placeholder="Use the first message"></label>
    <label class="field"><span>Model</span><input class="input" id="c-model" value="${esc(nc.model)}" placeholder="CLI default"></label>
    ${agent ? `<label class="field"><span>Working folder</span>
      <div class="folder-pick"><input class="input" id="c-folder" value="${esc(nc.cwd)}" placeholder="New folder in ${esc(tilde(state.settings.taskRoot))}"><button class="btn" id="c-pick">Choose…</button></div>
      <div class="hint">Agents in the same working folder take turns.</div></label>
      <label class="field check"><input type="checkbox" id="c-worktree" ${nc.worktree ? 'checked' : ''}><span>Create an isolated Git worktree</span></label>
      <label class="field" id="branch-fields" ${nc.worktree ? '' : 'hidden'}><span>New branch</span>
        <input class="input" id="c-branch" value="${esc(nc.branch)}" placeholder="feat/search">
        <div class="hint">Choose the Git repository root above. The new worktree starts at HEAD, without uncommitted edits.</div>
      </label>
      <button class="btn small" id="c-add-dir">+ Add context folder</button><div class="chips" id="c-dirs"></div>` : ''}`, {
    okLabel: 'Save',
    onOk: () => {
      if (agent) {
        const cwd = $('#c-folder', m).value.trim();
        const branch = $('#c-branch', m).value.trim();
        const worktree = $('#c-worktree', m).checked;
        if (worktree && (!cwd || !branch)) { toast('Choose a repository and enter a branch name.', true); return false; }
        Object.assign(nc, { cwd, customCwd: cwd !== (library.project(nc.projectId)?.cwd || ''), branch, worktree, addDirs: dirs });
      }
      nc.title = $('#c-title', m).value.trim();
      nc.model = $('#c-model', m).value.trim();
      renderConvMain();
    },
  });
  if (!agent) return;
  $('#c-pick', m).onclick = async (e) => {
    e.preventDefault();
    const field = $('#c-folder', m);
    const path = await attempt(() => api.pickFolder(field.value || undefined));
    if (path) field.value = path;
  };
  $('#c-worktree', m).onchange = (e) => {
    $('#branch-fields', m).hidden = !e.target.checked;
    if (e.target.checked) $('#c-branch', m).focus();
  };
  const chips = $('#c-dirs', m);
  const paint = () => {
    chips.innerHTML = dirs.map((dir, i) => `<span class="chip">${esc(tilde(dir))}<button data-i="${i}">×</button></span>`).join('');
  };
  chips.onclick = (e) => { if (e.target.dataset.i !== undefined) { dirs.splice(+e.target.dataset.i, 1); paint(); } };
  $('#c-add-dir', m).onclick = async () => {
    const dir = await attempt(() => api.pickFolder());
    if (dir && !dirs.includes(dir)) { dirs.push(dir); paint(); }
  };
  paint();
}

$$('.rail-btn').forEach((b) => { b.onclick = () => newSession(b.dataset.view); });
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || $('.modal-back')) return;
  const view = { 1: 'chat', 2: 'tasks', 3: 'terminals', 4: 'history', 5: 'live', ',': 'settings' }[e.key];
  if (view) { e.preventDefault(); newSession(view); }
  if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
    e.preventDefault();
    newSession($('#new-task-btn').classList.contains('active') ? 'tasks' : 'chat');
  }
  if (e.key.toLowerCase() === 'k') { e.preventDefault(); $('#session-search').focus(); }
});

// =====================================================================
// Conversations: chat and Cowork in one thread, with the preview pane
// =====================================================================

const MODE = {
  chat: { label: 'Chat', hint: 'Talks, searches the web and reads attached files. Nothing on your computer changes.' },
  task: { label: 'Agent', hint: 'Works in the folder: makes and edits files, and runs what the permission level allows.' },
};

const SUGGESTIONS = [
  { mode: 'task', text: 'Summarize the attached PDF as a one-page brief, with the key numbers in a table.' },
  { mode: 'task', text: 'Build a single-page HTML report with charts from the attached CSV.' },
  { mode: 'chat', text: 'Draw a Mermaid diagram of how a request flows through a mixture-of-experts layer.' },
  { mode: 'chat', text: 'Explain the attention formula step by step, with the math.' },
];

function loadNewDefaults() {
  const s = state.settings || {};
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('agora.newConv') || '{}'); } catch { /* ignore */ }
  return {
    agent: saved.agent || s.defaultAgent || 'claude',
    mode: saved.mode === 'task' ? 'task' : 'chat',
    autonomy: AUTONOMY[saved.autonomy] ? saved.autonomy : (AUTONOMY[s.defaultAutonomy] ? s.defaultAutonomy : 'edits'),
    cwd: '',
  };
}
function saveNewDefaults() {
  const { agent, mode, autonomy } = state.newConv;
  localStorage.setItem('agora.newConv', JSON.stringify({ agent, mode, autonomy }));
}

const side = createSide({
  api, el: $('#side'), resizer: $('#side-resize'),
  getTask: (id) => state.tasks.get(id),
  getTodo: (id) => {
    const evs = state.events.get(id) || [];
    const todo = [...evs].reverse().find((e) => e.kind === 'todo');
    return todo ? todo.items : null;
  },
  onAsk: (text, item) => quoteIntoComposer(text, item),
  toast, attempt,
});
document.addEventListener('agora:side', (e) => { $('#c-side')?.classList.toggle('on', e.detail.open); });

// The conversation on screen.
let thread = null;
function makeThread(el, id) {
  return { el, id, toolEls: new Map(), requests: new Map(), lastText: null };   // lastText: { node, text }
}

// Show paths inside the conversation's folder relative to it.
function rel(th, p) {
  const t = state.tasks.get(th.id);
  if (!p || !t) return p || '';
  const root = t.cwd.endsWith('/') ? t.cwd : t.cwd + '/';
  // macOS CLIs report realpaths: /var, /tmp and /etc live under /private.
  return p.split('/private' + root).join('').split(root).join('');
}

async function selectConv(id) {
  state.conv.selected = id;
  library.render();
  if (id !== 'new') await loadEvents(id);
  if (state.conv.selected === id) renderConvMain();
}

async function loadEvents(id) {
  if (state.events.has(id)) return;
  // Collect live events that arrive while the saved ones load, then merge by sequence number.
  const live = [];
  state.events.set(id, live);
  const saved = (await attempt(() => api.tasks.events(id))) || [];
  const maxSeq = saved.reduce((m, e) => Math.max(m, e.seq || 0), 0);
  state.events.set(id, [...saved, ...live.filter((e) => (e.seq || 0) > maxSeq)]);
}

function renderConvMain() {
  const id = state.conv.selected;
  const t = id === 'new' ? null : state.tasks.get(id);
  if (id !== 'new' && !t) return selectConv('new');
  const main = $('#chat-main');
  refreshNav();
  side.setConversation(t ? t.id : null);

  if (!t) {
    thread = null;
    main.innerHTML = `
      <div class="chat-head">
        <h1>${esc(state.newConv.title || 'New session')}</h1>
        <select id="ch-project" aria-label="Project">${library.options(state.newConv.projectId)}</select>
        <button class="btn small" id="session-options" title="Title, model, worktree and folders">Session options</button>
      </div>
      <div class="timeline chat-timeline">
        <div class="chat-empty">
          <h2>What should we work on?</h2>
          <p class="muted">${state.newConv.projectId ? `This session uses the instructions and knowledge in <strong>${esc(library.project(state.newConv.projectId)?.name)}</strong>. ` : ''}Use Chat for questions or Agent for files and code.
          What the agent makes opens in a live preview on the right. Drop files anywhere to attach them.</p>
          <div class="suggest">${SUGGESTIONS.map((s, i) => `<button data-sg="${i}"><span class="mode-tag">${MODE[s.mode].label}</span>${esc(s.text)}</button>`).join('')}</div>
        </div>
      </div>
      ${composerHtml(true)}`;
    $('#ch-project').onchange = (e) => chooseProject(e.target.value || null);
    $('#session-options').onclick = () => sessionOptions(state.newConv);
    $$('[data-sg]', main).forEach((b) => {
      b.onclick = () => {
        const s = SUGGESTIONS[+b.dataset.sg];
        state.newConv.mode = s.mode;
        state.drafts.set(composerKey(), s.text);
        renderConvMain();
      };
    });
    mountComposer(null);
    return;
  }

  const busy = isBusy(t);
  const cost = t.costUsd ? `$${t.costUsd.toFixed(2)}` : '';
  const tokens = (t.inputTokens || t.outputTokens) ? `${Math.round((t.inputTokens || 0) / 1000)}k in · ${Math.round((t.outputTokens || 0) / 1000)}k out` : '';
  const folderName = t.cwd.split('/').filter(Boolean).pop() || t.cwd;
  main.innerHTML = `
    <div class="chat-head">
      <h1 title="${esc(t.title)}">${esc(t.title)}</h1>
      ${t.status === 'waiting' ? '<span class="status-pill waiting">needs you</span>' : ''}
      ${busy ? '<button class="btn small danger" id="c-stop">Stop</button>' : ''}
      <button class="btn small ghost" id="c-term" ${t.sessionId && !busy ? '' : 'disabled'} title="Continue this conversation in a terminal">Terminal</button>
      <button class="btn small ghost" id="c-del" ${busy && t.status !== 'queued' ? 'disabled' : ''}>Delete</button>
      <button class="icon-btn side-btn ${side.isOpen() ? 'on' : ''}" id="c-side" title="Preview and files">◨</button>
    </div>
    <div class="chat-facts">
      <span class="badge ${t.agent}">${agentLabel(t.agent)}${t.model ? ' · ' + esc(t.model) : ''}</span>
      <button class="btn small ghost session-project" title="Edit session or move to a project">${esc(library.project(t.projectId)?.name || 'No project')}</button>
      ${t.worktreeBranch ? `<span class="branch">⑂ ${esc(t.worktreeBranch)}</span>` : ''}
      <span class="link" id="c-cwd" title="${esc(t.cwd)}">📁 ${esc(folderName)}</span>
      ${cost ? `<span>${cost}</span>` : ''}${tokens ? `<span>${tokens}</span>` : ''}
      <span title="${t.live ? 'The agent process is running' : 'Starts again on your next message'}">${t.live ? '● live' : '○ asleep'}</span>
    </div>
    <div class="timeline chat-timeline" id="chat-timeline"></div>
    ${composerHtml(false)}`;

  $('#chat-main .session-project').onclick = () => library.editSession(t);
  $('#c-cwd').onclick = () => attempt(() => api.openPath(t.cwd));
  $('#c-side').onclick = () => side.toggle();
  if ($('#c-stop')) $('#c-stop').onclick = () => attempt(() => api.tasks.stop(t.id));
  $('#c-term').onclick = async () => {
    const cwd = await attempt(() => api.tasks.release(t.id));
    if (cwd) openTerminal({ kind: t.agent, cwd, projectId: t.projectId, resumeId: t.sessionId, title: `${agentLabel(t.agent)} · ${t.title}` });
  };
  $('#c-del').onclick = () => modal('Delete conversation?', `<p class="muted">Removes "${esc(t.title)}" from Agora. Files in <code>${esc(tilde(t.cwd))}</code> are kept.</p>`, {
    okLabel: 'Delete', danger: true,
    onOk: async () => { await attempt(() => api.tasks.remove(t.id)); },
  });

  thread = makeThread($('#chat-timeline'), t.id);
  renderTimeline(thread);
  mountComposer(t);
}

// ---------- composer: message, attachments, mode, permissions ----------

function composerHtml(isNew) {
  const levels = Object.entries(AUTONOMY).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  return `
    <div class="composer2" id="composer">
      <div class="pending"></div>
      <div class="att-chips"></div>
      <textarea rows="1" data-input></textarea>
      <div class="tools">
        <button class="icon-btn" data-attach title="Attach files. You can also drop or paste them.">＋</button>
        ${isNew ? `<div class="seg" data-agent><button data-value="claude">Claude</button><button data-value="codex">Codex</button></div>` : ''}
        <div class="seg mode-seg" data-mode><button data-value="chat" title="${esc(MODE.chat.hint)}">Chat</button><button data-value="task" title="${esc(MODE.task.hint)}">Agent</button></div>
        <select class="level-select" data-level title="What the agent may do without asking">${levels}</select>
        ${isNew ? '<span class="folder-btn" data-folder></span>' : ''}
        <span class="spacer"></span>
        <span class="hint" data-hint></span>
        <button class="btn primary" data-send>Send</button>
      </div>
      <input type="file" multiple hidden data-file>
    </div>`;
}

function autosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(260, Math.max(44, ta.scrollHeight + 2))}px`;
}

function draftKey(pid) { return 'new:' + (pid || ''); }
function composerKey() { return state.conv.selected === 'new' ? draftKey(state.newConv.projectId) : state.conv.selected; }

function mountComposer(t) {
  const root = $('#composer');
  if (!root) return;
  const key = composerKey();
  const nc = state.newConv;
  const input = $('[data-input]', root);
  input.value = state.drafts.get(key) || '';
  input.oninput = () => { state.drafts.set(key, input.value); autosize(input); };
  requestAnimationFrame(() => autosize(input));

  const mode = () => (t ? state.tasks.get(t.id)?.mode || t.mode : nc.mode);
  const level = () => (t ? state.tasks.get(t.id)?.autonomy || t.autonomy : nc.autonomy);
  const paint = () => {
    $$('[data-mode] button', root).forEach((b) => b.classList.toggle('active', b.dataset.value === mode()));
    $$('[data-agent] button', root).forEach((b) => b.classList.toggle('active', b.dataset.value === nc.agent));
    const sel = $('[data-level]', root);
    sel.value = level();
    sel.hidden = mode() !== 'task';
    const fb = $('[data-folder]', root);
    if (fb) {
      fb.hidden = mode() !== 'task';
      const name = nc.worktree ? nc.branch : nc.cwd ? nc.cwd.split('/').filter(Boolean).pop() : 'New folder';
      fb.innerHTML = `<button class="btn small ghost" data-pick title="${esc(nc.cwd ? nc.cwd : `A fresh folder in ${tilde(state.settings?.taskRoot || '~/Agora')}`)}">📁 ${esc(name)}</button>${nc.cwd ? '<button class="x" data-clear title="Use a fresh folder instead">×</button>' : ''}`;
      $('[data-pick]', fb).onclick = async () => {
        const p = await attempt(() => api.pickFolder(nc.cwd || undefined));
        if (p) { nc.cwd = p; nc.customCwd = true; paint(); }
      };
      const clr = $('[data-clear]', fb);
      if (clr) clr.onclick = () => { nc.cwd = ''; nc.customCwd = true; nc.worktree = false; paint(); };
    }
    refreshNav();
    refreshComposer(key);
  };

  $$('[data-agent] button', root).forEach((b) => { b.onclick = () => { nc.agent = b.dataset.value; saveNewDefaults(); paint(); }; });
  $$('[data-mode] button', root).forEach((b) => {
    b.onclick = async () => {
      const m = b.dataset.value;
      if (!t) { nc.mode = m; saveNewDefaults(); paint(); return; }
      if (mode() === m) return;
      const r = await attempt(() => api.tasks.setMode(t.id, m));
      if (r) toast(m === 'task' ? 'Agent mode can work with files in this folder from the next message.' : 'Chat: from the next message the agent only reads and searches.');
    };
  });
  $('[data-level]', root).onchange = async (e) => {
    const lv = e.target.value;
    if (lv === 'full' && !confirm('Full access turns off all permission checks and the sandbox. Continue?')) { e.target.value = level(); return; }
    if (!t) { nc.autonomy = lv; saveNewDefaults(); return; }
    const r = await attempt(() => api.tasks.setAutonomy(t.id, lv));
    if (r) toast(`Permissions: ${AUTONOMY[lv].label}`); else e.target.value = level();
  };

  const fileInput = $('[data-file]', root);
  $('[data-attach]', root).onclick = () => fileInput.click();
  fileInput.onchange = () => { addFiles(key, [...fileInput.files]); fileInput.value = ''; };
  input.onpaste = (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(key, files); }
  };

  const sendBtn = $('[data-send]', root);
  const send = async () => {
    const text = input.value.trim();
    const atts = state.attach.get(key) || [];
    if (sendBtn.disabled || (!text && !atts.length)) return;
    if (!t && nc.mode === 'task' && nc.autonomy === 'full' && !confirm('Full access turns off all permission checks and the sandbox. Start anyway?')) return;
    const payload = atts.map(({ name, path, data }) => (path ? { name, path } : { name, data }));
    input.disabled = true; sendBtn.disabled = true;
    const r = t
      ? await attempt(() => api.tasks.send(t.id, text, payload))
      : await attempt(() => api.tasks.create({
        ...nc, cwd: nc.mode === 'task' ? nc.cwd : '', addDirs: nc.mode === 'task' ? nc.addDirs : [],
        worktree: nc.mode === 'task' && nc.worktree, prompt: text, attachments: payload,
      }));
    input.disabled = false; sendBtn.disabled = false;
    if (!r) { input.focus(); return; }
    state.drafts.delete(key);
    for (const a of atts) if (a.thumb) URL.revokeObjectURL(a.thumb);
    state.attach.delete(key);
    input.value = '';
    autosize(input);
    renderAttachChips(key);
    if (!t) {
      state.newSessions.delete(nc.projectId);
      state.tasks.set(r.id, r);
      if (nc === state.newConv) {
        state.newConv = makeDraft(nc.projectId);
        if (state.conv.selected === 'new') selectConv(r.id);
      }
      library.reveal(nc.projectId);
    } else input.focus();
  };
  sendBtn.onclick = send;
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };

  renderAttachChips(key);
  paint();
  if (state.view === 'chat' && !$('.modal-back') && document.activeElement !== $('#session-search')) input.focus();
}

// Update placeholder, hint and the queued messages without touching what is being typed.
function refreshComposer(key) {
  const root = $('#composer');
  if (!root || composerKey() !== key) return;
  const input = $('[data-input]', root);
  const t = state.tasks.get(key);
  const mode = t ? t.mode : state.newConv.mode;
  const who = agentLabel(t ? t.agent : state.newConv.agent);
  const busy = isBusy(t);
  input.placeholder = t?.status === 'waiting' ? `${who} is waiting for your answer above. Messages you send now are queued.`
    : busy ? `${who} is working. Your message goes out when this turn ends.`
    : mode === 'task' ? (t ? 'Ask for changes or the next step…' : `Describe what ${who} should make…`) : `Message ${who}…`;
  $('[data-send]', root).textContent = busy ? 'Queue' : 'Send';
  $('[data-hint]', root).textContent = busy ? 'Queued messages go out when the agent finishes' : '';
  const pend = $('.pending', root);
  const items = t?.pending || [];
  pend.innerHTML = items.length ? `<div class="pending-head">Queued (${items.length})</div>` + items.map((p) => `
    <div class="pending-item" data-pid="${p.id}">
      <span class="ptext">${esc(p.text || '')}${p.files?.length ? ` <span class="muted">+${p.files.length} file${p.files.length > 1 ? 's' : ''}</span>` : ''}</span>
      ${busy ? '' : '<button class="btn small" data-now>Send now</button>'}
      <button class="x" title="Remove from queue">×</button>
    </div>`).join('') : '';
  $$('.pending-item', pend).forEach((el) => {
    $('.x', el).onclick = () => attempt(() => api.tasks.removePending(key, el.dataset.pid));
    const now = $('[data-now]', el);
    if (now) now.onclick = () => attempt(() => api.tasks.sendPendingNow(key, el.dataset.pid));
  });
}

// ---------- attachments ----------

async function addFiles(key, files) {
  const list = state.attach.get(key) || [];
  for (const f of files) {
    const p = api.pathForFile(f);
    const item = { name: f.name || `pasted-${Date.now()}.png`, size: f.size, type: f.type };
    if (p) item.path = p;
    else {
      if (f.size > 25 * 1024 * 1024) { toast(`${item.name} is too large to paste. Drop it from Finder instead.`, true); continue; }
      item.data = await new Promise((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] || '');
        r.readAsDataURL(f);
      });
    }
    if (f.type.startsWith('image/')) item.thumb = URL.createObjectURL(f);
    list.push(item);
  }
  state.attach.set(key, list);
  renderAttachChips(key);
  $('#composer [data-input]')?.focus();
}

function renderAttachChips(key) {
  const box = $('#composer .att-chips');
  if (!box || composerKey() !== key) return;
  const list = state.attach.get(key) || [];
  box.innerHTML = list.map((a, i) => `
    <span class="att-chip" title="${esc(a.path || a.name)}">
      ${a.thumb ? `<img src="${a.thumb}" alt="">` : `<span class="ficon">${kindIcon(kindOf(a.name))}</span>`}
      <span class="nm">${esc(a.name)}</span><span class="muted">${bytes(a.size || 0)}</span>
      <button class="x" data-i="${i}" title="Remove">×</button>
    </span>`).join('');
  $$('.x', box).forEach((b) => {
    b.onclick = () => {
      const [gone] = list.splice(+b.dataset.i, 1);
      if (gone?.thumb) URL.revokeObjectURL(gone.thumb);
      renderAttachChips(key);
    };
  });
}

// Drop files anywhere on the conversation to attach them.
(function setupDrop() {
  const main = $('#chat-main');
  let depth = 0;
  main.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { depth++; main.classList.add('dropping'); } });
  main.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) main.classList.remove('dropping'); });
  main.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  main.addEventListener('drop', (e) => {
    depth = 0;
    main.classList.remove('dropping');
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addFiles(composerKey(), [...e.dataTransfer.files]);
  });
})();

// "Ask about this" from the preview: quote the selection into the message box.
function quoteIntoComposer(text, item) {
  const input = $('#composer [data-input]');
  if (!input) return;
  const where = item ? (item.rel.startsWith('__inline/') ? item.title : item.rel) : '';
  const quote = text.split('\n').map((l) => `> ${l}`).join('\n');
  input.value = `${where ? `In ${where}:\n` : ''}${quote}\n\n${input.value}`;
  state.drafts.set(composerKey(), input.value);
  autosize(input);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

// ---------- timeline ----------

function renderTimeline(th) {
  const el = th.el;
  el.innerHTML = '';
  for (const ev of state.events.get(th.id) || []) appendEvent(th, ev, false);
  updateWorking(th);
  el.scrollTop = el.scrollHeight;
}

function fileChip(th, f) {
  const k = kindOf(f);
  return `<button class="file-chip" data-file="${esc(f)}" data-kind="${k || ''}"><span class="ficon">${kindIcon(k)}</span>${esc(f.split('/').pop())}</button>`;
}

function openFileChip(th, btn) {
  const t = state.tasks.get(th.id);
  if (btn.dataset.kind) side.open({ rel: btn.dataset.file, kind: btn.dataset.kind, title: btn.dataset.file.split('/').pop() });
  else if (t) api.openPath(`${t.cwd}/${btn.dataset.file}`);
}

// Cards under a reply for HTML / SVG / Mermaid blocks it contains.
function blockCards(th, blocks) {
  const wrap = div('block-cards', blocks.map((b, i) => `
    <button class="artifact-card" data-b="${i}">
      <span class="art-ico">${kindIcon(b.kind)}</span>
      <span class="art-text"><span class="art-name">${esc(b.title)}</span><span class="art-meta">${kindLabel(b.kind)} · click to preview</span></span>
    </button>`).join(''));
  $$('[data-b]', wrap).forEach((btn) => { btn.onclick = () => openBlock(th.id, blocks[+btn.dataset.b]); });
  return wrap;
}

async function openBlock(id, b) {
  const r = await attempt(() => api.preview.inline(id, b.kind, b.code));
  if (r && thread?.id === id) side.open({ rel: r.rel, kind: b.kind, title: b.title });
}

function appendEvent(th, ev, live = true) {
  const el = th.el;
  if (!el?.isConnected) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  let node = null;
  switch (ev.kind) {
    case 'user':
      node = div('ev user', `<div class="bubble">${ev.text ? esc(ev.text) : ''}${ev.files?.length ? `<div class="bubble-files">${ev.files.map((f) => fileChip(th, f)).join('')}</div>` : ''}</div>`);
      $$('.file-chip', node).forEach((b) => { b.onclick = () => openFileChip(th, b); });
      break;
    case 'text': {
      node = div('ev text', `<div class="md">${renderMarkdown(ev.text)}</div>`);
      th.lastText = { node, text: ev.text.trim() };
      const blocks = previewBlocks(ev.text);
      if (blocks.length) {
        node.appendChild(blockCards(th, blocks));
        if (live) openBlock(th.id, blocks[blocks.length - 1]);
      }
      break;
    }
    case 'thinking':
      node = div('ev thinking', esc(ev.text));
      node.onclick = () => node.classList.toggle('open');
      break;
    case 'tool': {
      node = div('ev tool', `<div class="line"><span class="name">${esc(ev.name)}</span><span class="sum">${esc(rel(th, ev.summary || ''))}</span><span class="st">…</span></div><pre></pre>`);
      $('.line', node).onclick = () => node.classList.toggle('open');
      if (ev.detail && typeof ev.detail === 'object') $('pre', node).textContent = JSON.stringify(ev.detail, null, 2);
      if (ev.id) th.toolEls.set(ev.id, node);
      break;
    }
    case 'tool_result': {
      const tn = th.toolEls.get(ev.id);
      if (tn) {
        const st = $('.st', tn);
        st.textContent = ev.isError ? 'error' : 'done';
        st.className = 'st ' + (ev.isError ? 'err' : 'ok');
        const pre = $('pre', tn);
        pre.textContent = (pre.textContent ? pre.textContent + '\n\n── output ──\n' : '') + (ev.text || '(no output)');
      }
      return;
    }
    case 'file_change':
      node = div('ev files', ev.changes.map((c) => `${c.change === 'add' ? '+' : c.change === 'delete' ? '−' : '~'} ${esc(rel(th, c.path))}`).join('<br>'));
      if (live) side.refreshFiles();
      break;
    case 'artifact':
      node = div('ev', `
        <button class="artifact-card">
          <span class="art-ico">${kindIcon(ev.fileKind)}</span>
          <span class="art-text"><span class="art-name">${esc(ev.rel)}</span><span class="art-meta">${kindLabel(ev.fileKind)} · ${ev.version > 1 ? `version ${ev.version}` : 'new'}</span></span>
          <span class="art-open">Open</span>
        </button>`);
      $('.artifact-card', node).onclick = () => side.open({ rel: ev.rel, kind: ev.fileKind, title: ev.rel.split('/').pop() });
      if (live) side.open({ rel: ev.rel, kind: ev.fileKind, title: ev.rel.split('/').pop() }, { auto: true });
      break;
    case 'todo':
      if (live) side.refreshFiles();
      return;
    case 'usage':
      return;
    case 'result':
      if (!ev.text && !ev.isError) return;
      if (ev.isError) { node = div('ev error', esc(ev.text || 'The agent reported an error.')); break; }
      // Both CLIs repeat the final assistant message as the result; show it once.
      if (th.lastText && th.lastText.text === ev.text.trim()) return;
      node = div('ev text', `<div class="md">${renderMarkdown(ev.text)}</div>`);
      th.lastText = { node, text: ev.text.trim() };
      break;
    case 'request':
      node = requestCard(th, ev);
      break;
    case 'request_resolved': {
      const card = th.requests.get(ev.id);
      if (card) markResolved(card, ev);
      return;
    }
    case 'note':
      node = div('ev note', esc(ev.text)); break;
    case 'error':
      node = div('ev error', esc(ev.text)); break;
    case 'raw':
      node = div('ev raw', esc(ev.text)); break;
    default:
      return;
  }
  if (ev.imported) node.classList.add('imported');
  const working = $('.working', el);
  if (working) el.insertBefore(node, working); else el.appendChild(node);
  if (live && nearBottom) el.scrollTop = el.scrollHeight;
}

function div(cls, html) { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; return d; }

// A permission prompt or a question from the agent, answered in place.
function requestCard(th, ev) {
  const t = state.tasks.get(th.id);
  const who = agentLabel(t?.agent);
  const open = (t?.openRequests || []).includes(ev.id);
  let node;
  if (ev.requestKind === 'question') {
    node = div('ev req question', `
      <div class="req-head">${esc(who)} has a question</div>
      ${(ev.questions || []).map((q, qi) => `
        <div class="q" data-qid="${esc(q.id)}">
          ${q.header ? `<span class="chip-h">${esc(q.header)}</span>` : ''}
          <div class="q-text">${esc(q.question)}</div>
          ${(q.options || []).map((o) => `
            <label class="opt"><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${qi}-${ev.id}" value="${esc(o.label)}">
              <span><b>${esc(o.label)}</b>${o.description ? ` <span class="muted">${esc(o.description)}</span>` : ''}</span></label>`).join('')}
          <input class="input other" placeholder="Other answer (optional)">
        </div>`).join('')}
      <div class="req-actions"><button class="btn primary small" data-submit>Submit</button><button class="btn small ghost" data-skip>Skip</button></div>
      <div class="req-status"></div>`);
    $('[data-submit]', node).onclick = () => {
      const answers = {};
      for (const q of $$('.q', node)) {
        const picked = $$('input[type=radio]:checked, input[type=checkbox]:checked', q).map((i) => i.value);
        const other = $('.other', q).value.trim();
        if (other) picked.push(other);
        if (picked.length) answers[q.dataset.qid] = picked;
      }
      if (!Object.keys(answers).length) return toast('Pick an answer, or choose Skip.');
      answer(th, ev, node, { answers });
    };
    $('[data-skip]', node).onclick = () => answer(th, ev, node, { answers: {} });
  } else {
    node = div('ev req approval', `
      <div class="req-head">${esc(who)} wants to use <b>${esc(ev.tool)}</b></div>
      ${ev.summary ? `<pre class="req-sum">${esc(rel(th, ev.summary))}</pre>` : ''}
      ${ev.reason ? `<div class="req-reason">${esc(ev.reason)}</div>` : ''}
      ${ev.detail ? `<details><summary>Details</summary><pre>${esc(JSON.stringify(ev.detail, null, 2))}</pre></details>` : ''}
      <div class="req-actions">
        <button class="btn primary small" data-d="allow">Allow</button>
        ${ev.canAlways ? '<button class="btn small" data-d="always">Always allow in this conversation</button>' : ''}
        <button class="btn small danger" data-d="deny">Deny</button>
      </div>
      <div class="req-status"></div>`);
    $$('[data-d]', node).forEach((b) => { b.onclick = () => answer(th, ev, node, { decision: b.dataset.d }); });
  }
  node.classList.add(open ? 'open' : 'closed');
  if (!open) $('.req-status', node).textContent = 'No longer waiting';
  th.requests.set(ev.id, node);
  return node;
}

async function answer(th, ev, node, response) {
  $$('button', node).forEach((b) => { b.disabled = true; });
  const ok = await attempt(() => api.tasks.respond(th.id, ev.id, response));
  if (ok === undefined) $$('button', node).forEach((b) => { b.disabled = false; });
}

function markResolved(card, ev) {
  card.classList.remove('open');
  card.classList.add('closed');
  const label = { allow: 'Allowed', always: 'Always allowed in this conversation', deny: 'Denied', cancelled: 'Cancelled' }[ev.decision];
  let text = label || 'Answered';
  if (ev.answers) {
    const parts = Object.values(ev.answers).map((a) => (Array.isArray(a) ? a.join(', ') : a));
    text = parts.length ? `Answered: ${parts.join(' · ')}` : 'Skipped';
  }
  $('.req-status', card).textContent = text;
  card.dataset.decision = ev.decision || 'answered';
}

function refreshRequestCards(th) {
  if (!th) return;
  const t = state.tasks.get(th.id);
  for (const [id, card] of th.requests) {
    const open = (t?.openRequests || []).includes(id);
    if (open && card.classList.contains('closed') && !card.dataset.decision) {
      card.classList.replace('closed', 'open');
      $('.req-status', card).textContent = '';
      $$('button', card).forEach((b) => { b.disabled = false; });
    } else if (!open && card.classList.contains('open')) {
      card.classList.replace('open', 'closed');
    }
  }
}

function updateWorking(th) {
  const el = th?.el;
  if (!el?.isConnected) return;
  const t = state.tasks.get(th.id);
  const running = isBusy(t);
  let w = $('.working', el);
  if (running && !w) { w = div('working', ''); el.appendChild(w); }
  if (!running && w) w.remove();
  if (w) w.innerHTML = t.status === 'waiting'
    ? '<span class="dot waiting"></span>Waiting for you'
    : `<span class="dot running"></span>${t.status === 'queued' ? 'Waiting for the folder or a free slot…' : t.status === 'stopping' ? 'Stopping…' : `${agentLabel(t.agent)} is ${t.mode === 'task' ? 'working' : 'thinking'}…`}`;
}

api.tasks.onUpdate((t) => {
  const prev = state.tasks.get(t.id);
  state.tasks.set(t.id, t);
  // Re-render the header only when something it shows changes; otherwise patch the live parts.
  const changed = !prev || prev.status !== t.status || prev.sessionId !== t.sessionId || prev.title !== t.title || prev.projectId !== t.projectId
    || prev.autonomy !== t.autonomy || prev.live !== t.live || prev.model !== t.model || prev.mode !== t.mode;
  library.render();
  if (state.conv.selected === t.id) {
    if (changed) renderConvMain();
    else { updateWorking(thread); refreshComposer(t.id); refreshRequestCards(thread); }
  }
  renderAttention();
});
api.tasks.onEvent((id, ev) => {
  const list = state.events.get(id);
  if (!list) return;
  if (ev.seq && list.some((e) => e.seq === ev.seq)) return; // already have it
  list.push(ev);
  if (thread?.id === id) appendEvent(thread, ev);
});
api.tasks.onRemoved((id) => {
  state.tasks.delete(id);
  state.events.delete(id);
  state.attach.delete(id);
  state.drafts.delete(id);
  side.forget(id);
  if (state.conv.selected === id) selectConv('new'); else library.render();
  renderAttention();
});

// =====================================================================
// Terminals
// =====================================================================

const TERM_THEMES = {
  dark: {
    background: '#0f1115', foreground: '#e6e8ec', cursor: '#d97757', selectionBackground: '#3a3f4b',
    black: '#1b1e24', red: '#ef6b6b', green: '#5cc28a', yellow: '#e5b54a', blue: '#5fa8ff', magenta: '#c792ea', cyan: '#56c2d6', white: '#d7dae0',
    brightBlack: '#5c6370', brightRed: '#ff8080', brightGreen: '#7ee2a8', brightYellow: '#ffd479', brightBlue: '#82bcff', brightMagenta: '#dcb0ff', brightCyan: '#7fd8e8', brightWhite: '#ffffff',
  },
  light: {
    background: '#f4f5f7', foreground: '#1f2328', cursor: '#c9643f', selectionBackground: '#c8d3e6',
    black: '#1f2328', red: '#cf222e', green: '#116329', yellow: '#8a6100', blue: '#0550ae', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
    brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#9a6700', brightBlue: '#0969da', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
  },
};
// Follow the OS appearance; live-update open terminals when it changes.
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const termTheme = () => TERM_THEMES[darkQuery.matches ? 'dark' : 'light'];
darkQuery.addEventListener('change', () => {
  for (const t of state.terms.values()) t.term.options.theme = termTheme();
});

async function openTerminal({ kind, cwd, resumeId, title, projectId = null }) {
  if (!cwd) cwd = library.project(projectId)?.cwd;
  if (!cwd) {
    cwd = await attempt(() => api.pickFolder());
    if (!cwd) return;
  }
  setView('terminals');
  const info = await attempt(() => api.terms.create({ kind, cwd, resumeId, projectId, title, cols: 120, rows: 32 }));
  if (!info) return;
  const pane = document.createElement('div');
  pane.className = 'term-pane';
  $('#term-stage').appendChild(pane);
  const term = new window.Terminal({
    fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', fontSize: 13, lineHeight: 1.15,
    cursorBlink: true, allowProposedApi: true, scrollback: 10000, theme: termTheme(), macOptionIsMeta: true,
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(pane);
  term.onData((d) => api.terms.write(info.id, d));
  term.onResize(({ cols, rows }) => api.terms.resize(info.id, cols, rows));
  // Let Cmd+1/2/3 and Cmd+N reach the app instead of the terminal.
  term.attachCustomKeyEventHandler((e) => !((e.metaKey) && ['1', '2', '3', '4', '5', ',', 'n'].includes(e.key)));
  state.terms.set(info.id, { info, term, fit, pane, lastData: 0 });
  activateTerm(info.id);
  renderTabs();
}

function activateTerm(id) {
  state.activeTerm = id;
  $('#term-project').value = state.terms.get(id)?.info.projectId || '';
  library.reveal($('#term-project').value);
  for (const [tid, t] of state.terms) t.pane.classList.toggle('active', tid === id);
  $('#term-empty').style.display = state.terms.size ? 'none' : '';
  renderTabs();
  fitActiveTerm();
  const t = state.terms.get(id);
  if (t) setTimeout(() => t.term.focus(), 20);
}

function fitActiveTerm() {
  const t = state.terms.get(state.activeTerm);
  if (t && state.view === 'terminals') requestAnimationFrame(() => { try { t.fit.fit(); } catch { /* hidden */ } });
}
window.addEventListener('resize', fitActiveTerm);

function termStatus(t) {
  if (t.info.exited) return 'exited';
  return Date.now() - t.lastData < 1500 ? 'active' : 'idle';
}

function renderTabs() {
  const tabs = $('#term-tabs');
  tabs.innerHTML = [...state.terms.values()].map((t) => `
    <div class="tab ${t.info.id === state.activeTerm ? 'active' : ''}" data-id="${t.info.id}" title="${esc(t.info.cwd)}">
      <span class="dot ${termStatus(t)}"></span>
      <span class="badge ${t.info.kind === 'shell' ? '' : t.info.kind}">${t.info.kind === 'shell' ? 'sh' : agentLabel(t.info.kind)}</span>
      <span class="t">${esc(t.info.title.replace(/^(Claude|Codex|Shell) · /, ''))}</span>
      <button class="x" title="Close">×</button>
    </div>`).join('');
  $$('.tab', tabs).forEach((el) => {
    el.onclick = (e) => {
      if (e.target.classList.contains('x')) closeTerm(el.dataset.id);
      else activateTerm(el.dataset.id);
    };
  });
}

function closeTerm(id) {
  const t = state.terms.get(id);
  if (!t) return;
  const doClose = () => {
    api.terms.close(id);
    t.term.dispose();
    t.pane.remove();
    state.terms.delete(id);
    if (state.activeTerm === id) state.activeTerm = [...state.terms.keys()].pop() || null;
    activateTerm(state.activeTerm);
  };
  if (!t.info.exited && t.info.kind !== 'shell') {
    modal('Close terminal?', `<p class="muted">This ends the running ${agentLabel(t.info.kind)} session. Its conversation stays in History and can be resumed.</p>`, { okLabel: 'Close', danger: true, onOk: doClose });
  } else doClose();
}

$$('[data-new-term]').forEach((b) => { b.onclick = () => openTerminal({ kind: b.dataset.newTerm, projectId: $('#term-project').value || null }); });

api.terms.onData((id, data) => {
  const t = state.terms.get(id);
  if (!t) return;
  t.term.write(data);
  const wasIdle = Date.now() - t.lastData >= 1500;
  t.lastData = Date.now();
  if (wasIdle) renderTabs();
});
api.terms.onExit((id, code) => {
  const t = state.terms.get(id);
  if (!t) return;
  t.info.exited = true;
  library.render();
  t.term.write(`\r\n\x1b[2m[process exited with code ${code}]\x1b[0m\r\n`);
  renderTabs();
});
setInterval(() => { if (state.view === 'terminals' && state.terms.size) renderTabs(); }, 1500);

// =====================================================================
// History
// =====================================================================

async function loadHistory() {
  state.hist.loading = true;
  renderHistList();
  const r = await attempt(() => api.history.list());
  state.hist.loading = false;
  if (r) state.hist.sessions = r.sessions;
  renderHistList();
}

function filteredSessions() {
  const { sessions, agent, query, hits } = state.hist;
  const q = query.trim().toLowerCase();
  return sessions.filter((s) => {
    if (agent !== 'all' && s.agent !== agent) return false;
    if (hits) return hits.has(s.file);
    if (!q) return true;
    return (s.title || '').toLowerCase().includes(q) || (s.cwd || '').toLowerCase().includes(q) || (s.firstMessage || '').toLowerCase().includes(q);
  });
}

function renderHistList() {
  const list = $('#hist-list');
  if (state.hist.loading) { list.innerHTML = '<div class="empty-note">Scanning session files…</div>'; return; }
  const rows = filteredSessions();
  if (!state.hist.sessions.length) {
    const src = state.info?.sources;
    list.innerHTML = `<div class="empty-note">No sessions found.<br><br>Agora reads what the CLIs save on disk:<br><code>${esc(tilde(src?.claude || '~/.claude/projects'))}</code><br><code>${esc(tilde(src?.codex || '~/.codex/sessions'))}</code><br><br>Chats in the Claude or ChatGPT apps live on their servers, so they never appear here.</div>`;
    return;
  }
  if (!rows.length) { list.innerHTML = '<div class="empty-note">No matches.</div>'; return; }
  list.innerHTML = rows.slice(0, 500).map((s) => {
    const snip = state.hist.hits?.get(s.file);
    return `<div class="item ${state.hist.selected === s.file ? 'selected' : ''}" data-file="${esc(s.file)}">
      <div class="body">
        <div class="title">${esc(s.title)}</div>
        <div class="meta"><span class="badge ${s.agent}">${agentLabel(s.agent)}</span><span>${ago(s.updatedAt)}</span><span>·</span><span class="path">${esc(tilde(s.cwd || ''))}</span></div>
        ${snip ? `<div class="snippet">${highlight(snip, state.hist.query)}</div>` : ''}
      </div></div>`;
  }).join('');
  $$('.item', list).forEach((el) => { el.onclick = () => selectSession(el.dataset.file); });
}

function highlight(text, q) {
  const e = esc(text);
  if (!q) return e;
  const i = e.toLowerCase().indexOf(esc(q).toLowerCase());
  return i < 0 ? e : `${e.slice(0, i)}<mark>${e.slice(i, i + esc(q).length)}</mark>${e.slice(i + esc(q).length)}`;
}

async function selectSession(file) {
  state.hist.selected = file;
  renderHistList();
  const s = state.hist.sessions.find((x) => x.file === file);
  const main = $('#hist-main');
  main.innerHTML = `
    <div class="hist-head">
      <h1>${esc(s.title)}</h1>
      <div class="facts"><span class="badge ${s.agent}">${agentLabel(s.agent)}</span><span>${esc(tilde(s.cwd || 'unknown folder'))}</span>${s.gitBranch ? `<span>⎇ ${esc(s.gitBranch)}</span>` : ''}<span>${new Date(s.updatedAt).toLocaleString()}</span><span>${bytes(s.size)}</span></div>
      <div class="actions">
        <button class="btn primary small" id="h-resume" ${s.cwd ? '' : 'disabled'}>Resume in terminal</button>
        <button class="btn small" id="h-task" ${s.cwd ? '' : 'disabled'}>Continue in Agora</button>
        <button class="btn small ghost" id="h-file">Show session file</button>
      </div>
    </div>
    <div class="transcript" id="h-tr"><div class="muted">Loading…</div></div>`;
  $('#h-resume').onclick = () => openTerminal({ kind: s.agent, cwd: s.cwd, resumeId: s.sessionId, title: `${agentLabel(s.agent)} · ${s.title}` });
  $('#h-file').onclick = () => api.reveal(s.file);
  $('#h-task').onclick = () => modal('Continue in Agora', `
      <p class="muted" style="margin-top:0">Picks up this conversation in <code>${esc(tilde(s.cwd))}</code> and keeps it going in Agora. Close any terminal still running it first.</p>
      <label class="field"><span>Project</span><select id="m-project">${library.options(null)}</select></label>
      <textarea id="m-prompt" rows="5" placeholder="What should happen next?"></textarea>
      <label class="field" style="margin-top:10px"><span>Permissions</span><select id="m-aut">${Object.entries(AUTONOMY).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>`, {
    okLabel: 'Continue',
    onOk: async (m) => {
      const prompt = $('#m-prompt', m).value.trim();
      if (!prompt) { toast('Write what should happen next.'); return false; }
      const task = await attempt(() => api.tasks.continueSession({ file: s.file, projectId: $('#m-project', m).value || null, prompt, agent: s.agent, cwd: s.cwd, sessionId: s.sessionId, mode: 'task', autonomy: $('#m-aut', m).value, title: s.title }));
      if (!task) return false;
      state.tasks.set(task.id, task);
      setView('chat');
      selectConv(task.id);
      library.reveal(task.projectId);
      return true;
    },
  });

  const items = await attempt(() => api.history.transcript(file, s.agent));
  if (state.hist.selected !== file) return;
  const tr = $('#h-tr');
  if (!items || !items.length) { tr.innerHTML = '<div class="muted">No readable messages in this session.</div>'; return; }
  tr.innerHTML = items.map((it) => {
    if (it.role === 'user') return `<div class="tr user"><div class="bubble">${esc(it.text)}</div></div>`;
    if (it.role === 'assistant') return `<div class="tr assistant md">${renderMarkdown(it.text)}</div>`;
    if (it.role === 'tool') return `<div class="tr tool">▸ ${esc(it.text)}</div>`;
    return `<div class="tr note">${esc(it.text)}</div>`;
  }).join('');
  tr.scrollTop = tr.scrollHeight;
}

$$('#hist-filter button').forEach((b) => {
  b.onclick = () => {
    state.hist.agent = b.dataset.agent;
    $$('#hist-filter button').forEach((x) => x.classList.toggle('active', x === b));
    renderHistList();
  };
});
$('#hist-search').oninput = (e) => { state.hist.query = e.target.value; state.hist.hits = null; renderHistList(); };
$('#hist-search').onkeydown = (e) => { if (e.key === 'Enter') $('#hist-deep').click(); };
$('#hist-refresh').onclick = loadHistory;
$('#hist-deep').onclick = async () => {
  const q = state.hist.query.trim();
  if (!q) return toast('Type something to search for first.');
  const files = state.hist.sessions.filter((s) => state.hist.agent === 'all' || s.agent === state.hist.agent).map((s) => s.file);
  $('#hist-deep').disabled = true;
  $('#hist-deep').textContent = 'Searching…';
  const hits = await attempt(() => api.history.search(files, q));
  $('#hist-deep').disabled = false;
  $('#hist-deep').textContent = 'Search inside sessions';
  if (hits) {
    state.hist.hits = new Map(hits.map((h) => [h.file, h.snippet]));
    renderHistList();
    toast(`${hits.length} session${hits.length === 1 ? '' : 's'} mention "${q}"`);
  }
};

// =====================================================================
// Settings
// =====================================================================

async function renderSettings() {
  const s = state.settings = await api.settings.get();
  const info = state.info = { ...(state.info || {}), ...(await attempt(() => api.info()) || {}) };
  const main = $('#settings-main');
  const status = (name, p) => `<div class="agent-status"><span class="dot ${p ? 'done' : 'failed'}"></span><strong>${name}</strong> ${p ? `<code>${esc(p)}</code>` : '<span class="muted">not found on PATH</span>'}</div>`;
  main.innerHTML = `<div class="settings">
    <h1>Settings</h1>
    <h2>Agents</h2>
    ${status('Claude Code', info.agents?.claude)}
    ${status('Codex', info.agents?.codex)}
    <p class="hint">Install the Claude Code and Codex CLIs, then sign in once in a terminal (<code>claude</code>, <code>codex login</code>). Agora reuses that sign-in and your subscription.</p>
    <label class="field"><span>Claude CLI path <span class="muted">(terminals, and chats if the option below is on)</span></span><input class="input" data-k="claudePath" value="${esc(s.claudePath)}" placeholder="claude (from PATH)"></label>
    <label class="field"><span>Codex CLI path</span><input class="input" data-k="codexPath" value="${esc(s.codexPath)}" placeholder="codex (from PATH)"></label>
    <h2>Agent (Cowork)</h2>
    <label class="field"><span>Where new conversations get their folder</span><div class="folder-pick"><input class="input" data-k="taskRoot" value="${esc(s.taskRoot)}"><button class="btn" id="s-root">Choose…</button></div></label>
    <label class="field"><span>Parallel agent sessions</span><input class="input" type="number" min="1" max="16" data-k="maxParallel" value="${s.maxParallel}" style="width:100px"><div class="hint">Agents in the same folder take turns. Other agents work in parallel up to this limit.</div></label>
    <label class="field"><span>Default agent</span><select data-k="defaultAgent"><option value="claude" ${s.defaultAgent === 'claude' ? 'selected' : ''}>Claude</option><option value="codex" ${s.defaultAgent === 'codex' ? 'selected' : ''}>Codex</option></select></label>
    <label class="field"><span>Default permissions</span><select data-k="defaultAutonomy">${Object.entries(AUTONOMY).map(([k, v]) => `<option value="${k}" ${s.defaultAutonomy === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
    <label class="field"><span>Default Claude model</span><input class="input" data-k="claudeModel" value="${esc(s.claudeModel)}" placeholder="CLI default"></label>
    <label class="field"><span>Default Codex model</span><input class="input" data-k="codexModel" value="${esc(s.codexModel)}" placeholder="CLI default"></label>
    <h2>Conversations</h2>
    <label class="field"><span>Put an idle agent to sleep after (minutes)</span><input class="input" type="number" min="1" max="1440" data-k="idleMinutes" value="${s.idleMinutes}" style="width:100px"><div class="hint">The agent process stops to save memory; your next message wakes it with the full conversation.</div></label>
    <label class="field check"><input type="checkbox" data-k="notifications" ${s.notifications ? 'checked' : ''}> <span>Notify me when a conversation finishes or needs me (only while Agora is in the background)</span></label>
    <label class="field check"><input type="checkbox" data-k="claudeUseInstalled" ${s.claudeUseInstalled ? 'checked' : ''}> <span>Run Claude conversations on my installed <code>claude</code> instead of the runtime bundled with Agora</span></label>
    <h2>Usage</h2>
    <label class="field check"><input type="checkbox" data-k="claudeUsagePolling" ${s.claudeUsagePolling ? 'checked' : ''}> <span>Check Claude plan usage every 15 minutes with Claude Code's sign-in</span></label>
    <p class="hint">Reads the sign-in Claude Code saved (macOS may ask once to allow access to the Keychain item "Claude Code-credentials") and asks Anthropic's usage endpoint, the same one Claude Code and Orca use. It is not a documented API and may change. When off, Agora still shows the limits Claude reports during your conversations. Codex usage comes from <code>codex app-server</code> with Codex's own sign-in.</p>
    <h2>Session history sources</h2>
    <p class="hint"><code>${esc(info.sources?.claude || '')}</code><br><code>${esc(info.sources?.codex || '')}</code><br>Set <code>CLAUDE_CONFIG_DIR</code> or <code>CODEX_HOME</code> in your shell profile to change these.</p>
    <p class="hint">App data: <code>${esc(info.dataDir || '')}</code></p>
  </div>`;
  const save = async () => {
    const patch = {};
    $$('[data-k]', main).forEach((el) => { patch[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value; });
    state.settings = await attempt(() => api.settings.set(patch)) || state.settings;
  };
  $$('[data-k]', main).forEach((el) => { el.onchange = async () => { await save(); toast('Saved'); if (el.dataset.k.endsWith('Path')) renderSettings(); }; });
  $('#s-root').onclick = async () => {
    const p = await attempt(() => api.pickFolder(s.taskRoot));
    if (p) { $('[data-k="taskRoot"]', main).value = p; await save(); toast('Saved'); }
  };
}

// =====================================================================
// Usage status bar
// =====================================================================

function untilText(ms) {
  if (!ms) return '';
  const d = ms - Date.now();
  if (d <= 0) return 'now';
  const m = Math.round(d / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
function level(p) { return p >= 100 ? 'full' : p >= 80 ? 'high' : ''; }

function renderUsage() {
  const u = state.usage;
  const bar = $('#usage');
  if (!bar) return;
  const chip = (key, name) => {
    const p = u?.[key];
    if (!p || (!p.windows.length && !p.error)) return `<button class="u-chip" data-p="${key}"><b>${name}</b> <span class="muted">…</span></button>`;
    if (!p.windows.length) return `<button class="u-chip" data-p="${key}" title="${esc(p.error)}"><b>${name}</b> <span class="muted">unavailable</span></button>`;
    const ws = p.windows.slice(0, 2).map((w) => `<span class="u-win ${level(w.usedPercent)}" title="${esc(w.label)}: ${Math.round(w.usedPercent)}% used${w.resetsAt ? ', resets in ' + untilText(w.resetsAt) : ''}">${esc(w.label)} <i class="u-bar"><i style="width:${Math.min(100, w.usedPercent)}%"></i></i> ${Math.round(w.usedPercent)}%</span>`).join('');
    return `<button class="u-chip ${p.blocked ? 'blocked' : ''}" data-p="${key}"><b>${name}</b>${ws}</button>`;
  };
  bar.innerHTML = chip('claude', 'Claude') + chip('codex', 'Codex');
  $$('.u-chip', bar).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); toggleUsagePopover(); }; });
  if ($('#usage-pop')) fillUsagePopover();
}

function toggleUsagePopover() {
  const existing = $('#usage-pop');
  if (existing) { existing.remove(); return; }
  const pop = document.createElement('div');
  pop.id = 'usage-pop';
  document.body.appendChild(pop);
  pop.onclick = (e) => e.stopPropagation();
  fillUsagePopover();
  setTimeout(() => document.addEventListener('click', () => pop.remove(), { once: true }), 0);
}

function fillUsagePopover() {
  const pop = $('#usage-pop');
  const u = state.usage || {};
  const section = (key, name) => {
    const p = u[key] || { windows: [] };
    const rows = p.windows.map((w) => `
      <div class="u-row">
        <span class="u-label">${esc(w.label)}</span>
        <i class="u-bar wide ${level(w.usedPercent)}"><i style="width:${Math.min(100, w.usedPercent)}%"></i></i>
        <span class="u-pct">${Math.round(w.usedPercent)}% used · ${Math.max(0, 100 - Math.round(w.usedPercent))}% left</span>
        <span class="u-reset">${w.resetsAt ? `resets in ${untilText(w.resetsAt)} <span class="muted">(${new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })})</span>` : ''}</span>
      </div>`).join('');
    const credits = p.credits ? `<div class="u-note">${p.credits.balance != null ? `Credits: ${esc(String(p.credits.balance))}` : `Extra usage: ${esc(String(p.credits.used ?? '?'))} of ${esc(String(p.credits.limit ?? '?'))}`}</div>` : '';
    return `<div class="u-sec">
      <div class="u-title"><b>${name}</b>${p.plan ? ` <span class="badge">${esc(p.plan)}</span>` : ''}${p.blocked ? ' <span class="badge err">limit reached</span>' : ''}</div>
      ${rows || `<div class="u-note">${esc(p.error || 'No reading yet.')}</div>`}
      ${p.windows.length && p.error ? `<div class="u-note">${esc(p.error)}</div>` : ''}
      ${credits}
      <div class="u-note muted">${p.updatedAt ? `Updated ${ago(p.updatedAt)} · from ${p.source === 'chat' ? 'a live conversation' : 'your account'}` : ''}</div>
    </div>`;
  };
  pop.innerHTML = `${section('claude', 'Claude')}${section('codex', 'Codex (ChatGPT plan)')}
    <div class="u-foot"><span class="muted">Shared by every chat, task and terminal on this account.</span><button class="btn small" id="u-refresh">Refresh</button></div>`;
  $('#u-refresh').onclick = async () => {
    $('#u-refresh').disabled = true;
    const r = await attempt(() => api.usage.refresh());
    if (r) { state.usage = r; renderUsage(); }
    if ($('#u-refresh')) $('#u-refresh').disabled = false;
  };
}

api.usage.onUpdate((u) => { state.usage = u; renderUsage(); });

// Rail badges: conversations waiting for you.
function renderAttention() {
  let chats = 0; let tasks = 0;
  for (const t of state.tasks.values()) if (t.status === 'waiting') { if (isChat(t)) chats++; else tasks++; }
  for (const [view, n] of [['chat', chats], ['tasks', tasks]]) {
    const btn = $(`.rail-btn[data-view="${view}"]`);
    let b = $('.rail-badge', btn);
    if (n && !b) { b = document.createElement('span'); b.className = 'rail-badge'; btn.appendChild(b); }
    if (b) { if (n) b.textContent = n; else b.remove(); }
  }
  const sb = $('#sb-waiting');
  if (sb) sb.textContent = chats + tasks ? `${chats + tasks} waiting for you` : '';
}

// Clicking a system notification opens that conversation.
api.onOpen(({ id }) => {
  openSession(id);
  library.reveal(state.tasks.get(id)?.projectId);
});

// =====================================================================
// Boot
// =====================================================================

(async function boot() {
  state.settings = await attempt(() => api.settings.get()) || {};
  state.info = await attempt(() => api.info()) || {};
  const tasks = await attempt(() => api.tasks.list()) || [];
  for (const t of tasks) state.tasks.set(t.id, t);
  state.projects = await attempt(() => api.projects.list()) || [];
  state.newConv = makeDraft(null);
  $('#term-project').innerHTML = library.options(null);
  renderAttention();
  state.usage = await attempt(() => api.usage.get()) || null;
  renderUsage();
  selectConv('new');
  if (!state.info.agents?.claude && !state.info.agents?.codex) {
    toast('Neither claude nor codex was found. Check Settings.', true);
  }
  setInterval(library.render, 30000);
})();
