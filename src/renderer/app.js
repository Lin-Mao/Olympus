import { esc, renderMarkdown } from './md.js';
import { createLibrary } from './library.js';

const api = window.agora;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  view: 'chat',
  info: null,
  settings: null,
  projects: [],
  tasks: new Map(),
  newAgents: new Map(),       // one unsent agent form per project
  newChats: new Map(),        // one unsent chat per project
  selected: 'new',            // task id or 'new'
  events: new Map(),          // task id -> events[]
  draft: null,                // new-task form state
  chat: { selected: 'new', agent: null, projectId: null },
  drafts: new Map(),          // conversation id -> unsent text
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

function setView(v) {
  state.view = v;
  library.render();
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  $$('.view').forEach((s) => s.classList.toggle('active', s.id === `view-${v}`));
  if (v === 'terminals') fitActiveTerm();
  if (v === 'history' && !state.hist.sessions.length) loadHistory();
  if (v === 'settings') renderSettings();
  if (v === 'chat') $('#chat-main [data-input]')?.focus();
}

const library = createLibrary({ state, modal, attempt, toast, isBusy, ago, openSession, newSession, projectsChanged, renderTabs });

function currentProject() {
  if (state.view === 'chat') return state.chat.selected === 'new' ? state.chat.projectId : state.tasks.get(state.chat.selected)?.projectId;
  if (state.view === 'tasks') return state.selected === 'new' ? state.draft?.projectId : state.tasks.get(state.selected)?.projectId;
  if (state.view === 'terminals') return $('#term-project').value || null;
  return null;
}

function newSession(view, projectId = currentProject()) {
  const pid = library.project(projectId)?.id || null;
  if (view === 'chat') {
    state.chat.projectId = pid;
    setView(view);
    selectChat('new');
  } else if (view === 'tasks') {
    state.draft = state.newAgents.get(pid) || freshDraft(pid);
    state.newAgents.set(pid, state.draft);
    setView(view);
    selectTask('new');
  } else {
    if (view === 'terminals') $('#term-project').value = pid || '';
    setView(view);
  }
}

function openSession(id) {
  const t = state.tasks.get(id);
  if (t) {
    setView(isChat(t) ? 'chat' : 'tasks');
    if (isChat(t)) selectChat(id); else selectTask(id);
  } else if (state.terms.has(id)) {
    setView('terminals');
    activateTerm(id);
  }
}

function projectsChanged() {
  const term = $('#term-project');
  term.innerHTML = library.options(term.value);
  for (const [pid, draft] of state.newAgents) {
    const project = library.project(pid);
    if (pid && !project) state.newAgents.delete(pid);
    if (!draft.customCwd) draft.cwd = project?.cwd || '';
  }
  if (!library.project(state.chat.projectId)) state.chat.projectId = null;
  if (state.draft?.projectId && !library.project(state.draft.projectId)) state.draft = freshDraft();
  if (state.selected === 'new') renderComposer();
  if (state.chat.selected === 'new') renderChatMain();
  for (const label of $$('[data-project-name]')) label.textContent = library.project(label.dataset.projectName)?.name || 'No project';
}

function projectButton(t) {
  return `<button class="btn small ghost session-project" data-project-name="${t.projectId || ''}" title="Edit session or move to project">${esc(library.project(t.projectId)?.name || 'No project')}</button>`;
}

$$('.rail-btn').forEach((b) => { b.onclick = () => newSession(b.dataset.view); });

document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || $('.modal-back')) return;
  const view = { 1: 'chat', 2: 'tasks', 3: 'terminals', 4: 'history', ',': 'settings' }[e.key];
  if (view) { e.preventDefault(); newSession(view); }
  if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
    e.preventDefault();
    newSession(state.view === 'tasks' ? 'tasks' : 'chat');
  }
  if (e.key.toLowerCase() === 'k') { e.preventDefault(); $('#session-search').focus(); }
});

// =====================================================================
// Tasks
// =====================================================================

function freshDraft(projectId = null) {
  const s = state.settings || {};
  return { prompt: '', title: '', agent: s.defaultAgent || 'claude', autonomy: s.defaultAutonomy || 'edits', projectId, cwd: library.project(projectId)?.cwd || '', addDirs: [], model: '', worktree: false, branch: '' };
}

async function selectTask(id) {
  state.selected = id;
  library.render();
  if (id === 'new') {
    taskThread = null;
    clearInterval(filesTimer);
    return renderComposer();
  }
  await loadEvents(id);
  if (state.selected === id) renderTaskDetail();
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

// ---------- new task composer ----------

const EXAMPLES = [
  'Read the PDFs in my context folder and write a one-page summary of each as summaries.md, with the key numbers in a table.',
  'Search the web for the latest MoE inference serving papers from the last 3 months and write a reading list with one-line takeaways.',
  'Turn notes.md in the context folder into a clean LaTeX section, compile-ready, saved as section.tex.',
];

function renderComposer() {
  if (!state.draft) state.draft = freshDraft();
  const d = state.draft;
  state.newAgents.set(d.projectId, d);
  const main = $('#task-main');
  main.innerHTML = `
    <div class="composer-wrap"><div class="composer">
      <div class="session-heading"><h1>New agent session</h1>
        <select id="c-project" aria-label="Project">${library.options(d.projectId)}</select></div>
      <p class="sub">Give the agent a goal and a folder to work in.</p>
      <textarea class="goal" id="c-prompt" placeholder="What should get done?">${esc(d.prompt)}</textarea>
      <div class="opts">
        <label class="field"><span>Agent</span>
          <div class="seg" id="c-agent">
            <button data-value="claude" class="${d.agent === 'claude' ? 'active' : ''}">Claude</button>
            <button data-value="codex" class="${d.agent === 'codex' ? 'active' : ''}">Codex</button>
          </div>
        </label>
        <label class="field"><span>Permissions</span>
          <select id="c-autonomy">${Object.entries(AUTONOMY).map(([k, v]) => `<option value="${k}" ${d.autonomy === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
          <div class="hint" id="c-autonomy-hint">${esc(AUTONOMY[d.autonomy].hint)}</div>
        </label>
        <label class="field full"><span>Work folder</span>
          <div class="folder-pick">
            <input class="input" id="c-cwd" placeholder="New folder in ${esc(tilde(state.settings?.taskRoot || '~/Agora'))}" value="${esc(d.cwd)}">
            <button class="btn" id="c-cwd-pick">Choose…</button>
          </div>
          <div class="hint">Leave blank for a new folder. Agents using the same folder take turns.</div>
        </label>
        <div class="full workspace-option">
          <label class="field check"><input type="checkbox" id="c-worktree" ${d.worktree ? 'checked' : ''}><span>Create an isolated Git worktree</span></label>
          <div id="branch-fields" ${d.worktree ? '' : 'hidden'}>
            <input class="input" id="c-branch" aria-label="New branch" placeholder="New branch, e.g. feat/search" value="${esc(d.branch)}">
            <div class="hint">Choose a Git repo above. Agora creates a sibling worktree from HEAD. Uncommitted edits stay in the original folder.</div>
          </div>
        </div>
        <label class="field full"><span>Context folders <span class="muted">(optional, the agent can read and use these)</span></span>
          <div><button class="btn small" id="c-add-dir">+ Add folder</button></div>
          <div class="chips" id="c-dirs">${d.addDirs.map((p, i) => `<span class="chip">${esc(tilde(p))}<button data-i="${i}">×</button></span>`).join('')}</div>
        </label>
        <label class="field"><span>Title <span class="muted">(optional)</span></span>
          <input class="input" id="c-title" value="${esc(d.title)}" placeholder="From the first line of the task">
        </label>
        <label class="field"><span>Model <span class="muted">(optional)</span></span>
          <input class="input" id="c-model" value="${esc(d.model)}" placeholder="CLI default">
        </label>
      </div>
      <div class="composer-foot">
        <span class="muted">${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+Enter to start</span>
        <button class="btn primary" id="c-start">Start agent</button>
      </div>
      <div class="examples"><h4>Examples</h4>${EXAMPLES.map((x) => `<button data-ex>${esc(x)}</button>`).join('')}</div>
    </div></div>`;

  const prompt = $('#c-prompt');
  prompt.oninput = () => { d.prompt = prompt.value; };
  prompt.focus();
  $$('#c-agent button').forEach((b) => { b.onclick = (e) => { e.preventDefault(); d.agent = b.dataset.value; $$('#c-agent button').forEach((x) => x.classList.toggle('active', x === b)); }; });
  $('#c-autonomy').onchange = (e) => { d.autonomy = e.target.value; $('#c-autonomy-hint').textContent = AUTONOMY[d.autonomy].hint; };
  $('#c-project').onchange = (e) => {
    const pid = e.target.value || null;
    const existing = state.newAgents.get(pid);
    if (existing?.prompt || existing?.title || existing?.customCwd || existing?.worktree || existing?.addDirs.length) {
      state.draft = existing;
      toast('Restored the draft for this project.');
    } else {
      state.newAgents.delete(d.projectId);
      d.projectId = pid;
      if (!d.customCwd) d.cwd = library.project(pid)?.cwd || '';
    }
    renderComposer();
  };
  $('#c-worktree').onchange = (e) => {
    d.worktree = e.target.checked;
    $('#branch-fields').hidden = !d.worktree;
    if (d.worktree) $('#c-branch').focus();
  };
  $('#c-branch').oninput = (e) => { d.branch = e.target.value; };
  $('#c-cwd').oninput = (e) => { d.cwd = e.target.value; d.customCwd = true; };
  $('#c-title').oninput = (e) => { d.title = e.target.value; };
  $('#c-model').oninput = (e) => { d.model = e.target.value; };
  $('#c-cwd-pick').onclick = async (e) => {
    e.preventDefault();
    const p = await attempt(() => api.pickFolder(d.cwd || undefined));
    if (p) { d.cwd = p; d.customCwd = true; $('#c-cwd').value = p; }
  };
  $('#c-add-dir').onclick = async (e) => {
    e.preventDefault();
    const p = await attempt(() => api.pickFolder());
    if (p && !d.addDirs.includes(p)) { d.addDirs.push(p); renderComposer(); }
  };
  $$('#c-dirs button').forEach((b) => { b.onclick = (e) => { e.preventDefault(); d.addDirs.splice(+b.dataset.i, 1); renderComposer(); }; });
  $$('[data-ex]').forEach((b) => { b.onclick = () => { d.prompt = b.textContent; prompt.value = d.prompt; prompt.focus(); }; });
  const start = async () => {
    if (!d.prompt.trim()) { prompt.focus(); return toast('Describe the task first.'); }
    if (d.autonomy === 'full' && !confirm('Full access turns off all permission checks and the sandbox. Start anyway?')) return;
    if (!d.autonomy) d.autonomy = 'ask';
    const button = $('#c-start');
    if (!button || button.disabled) return;
    button.disabled = true;
    const task = await attempt(() => api.tasks.create({ ...d }));
    button.disabled = false;
    if (task) {
      state.tasks.set(task.id, task);
      state.newAgents.delete(d.projectId);
      if (state.draft === d) {
        state.draft = freshDraft(d.projectId);
        if (state.selected === 'new') selectTask(task.id);
      }
      library.reveal(task.projectId);
    }
  };
  $('#c-start').onclick = start;
  main.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } };
}

// ---------- task detail ----------

// A rendered conversation: the timeline element and the task or chat it shows.
// The task view and the chat view each keep one.
function makeThread(el, id, chat = false) {
  return { el, id, chat, toolEls: new Map(), requests: new Map(), lastText: null };   // lastText: { node, text }
}
let taskThread = null;
let chatThread = null;
let filesTimer = null;

// Show paths inside the task folder relative to it.
function rel(th, p) {
  const t = state.tasks.get(th.id);
  if (!p || !t) return p || '';
  const root = t.cwd.endsWith('/') ? t.cwd : t.cwd + '/';
  // macOS CLIs report realpaths: /var, /tmp and /etc live under /private.
  return p.split('/private' + root).join('').split(root).join('');
}

function renderTaskDetail() {
  const t = state.tasks.get(state.selected);
  const main = $('#task-main');
  main.onkeydown = null;
  if (!t) { state.selected = 'new'; return renderComposer(); }
  const busy = isBusy(t);
  const cost = t.costUsd ? `$${t.costUsd.toFixed(2)}` : '';
  const tokens = (t.inputTokens || t.outputTokens) ? `${Math.round((t.inputTokens || 0) / 1000)}k in · ${Math.round((t.outputTokens || 0) / 1000)}k out` : '';
  main.innerHTML = `
    <div class="task-head">
      <div class="top">
        <span class="dot ${t.status}"></span>
        <h1 title="${esc(t.title)}">${esc(t.title)}</h1>
        <span class="status-pill ${t.status}">${esc(STATUS_LABEL[t.status] || t.status)}</span>
        ${busy ? '<button class="btn small danger" id="t-stop">Stop</button>' : ''}
        <button class="btn small" id="t-term" ${t.sessionId && !busy ? '' : 'disabled'} title="Continue this conversation interactively in a terminal">Open in terminal</button>
        <button class="btn small ghost" id="t-del" ${busy ? 'disabled' : ''}>Delete</button>
      </div>
      <div class="facts">
        <span class="badge ${t.agent}">${agentLabel(t.agent)}${t.model ? ' · ' + esc(t.model) : ''}</span>
        ${projectButton(t)}
        ${t.worktreeBranch ? `<span class="branch">⑂ ${esc(t.worktreeBranch)}</span>` : ''}
        <select id="t-level" class="level-select" title="Permissions for this conversation; changes apply right away">${Object.entries(AUTONOMY).map(([k, v]) => `<option value="${k}" ${t.autonomy === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
        <span class="link" id="t-cwd" title="Show in Finder">${esc(tilde(t.cwd))}</span>
        ${cost ? `<span>${cost}</span>` : ''}${tokens ? `<span>${tokens}</span>` : ''}
        <span title="${t.live ? 'The agent process is running' : 'Starts again on your next message'}">${t.live ? '● live' : '○ asleep'}</span>
      </div>
    </div>
    <div class="task-body">
      <div class="timeline-col">
        <div class="timeline" id="timeline"></div>
        ${composerHtml('t')}
      </div>
      <div class="side-col">
        <section id="t-progress"></section>
        <section>
          <h3>Files <button class="btn small ghost" id="t-open-folder">Open folder</button></h3>
          <div id="t-files"><div class="muted">…</div></div>
        </section>
        ${t.addDirs?.length ? `<section><h3>Context folders</h3>${t.addDirs.map((p) => `<div class="file" data-reveal="${esc(p)}"><span class="name">${esc(tilde(p))}</span></div>`).join('')}</section>` : ''}
      </div>
    </div>`;

  $('#task-main .session-project').onclick = () => library.editSession(t);
  $('#t-cwd').onclick = () => api.openPath(t.cwd);
  $('#t-open-folder').onclick = () => api.openPath(t.cwd);
  $$('[data-reveal]').forEach((el) => { el.onclick = () => api.openPath(el.dataset.reveal); });
  if ($('#t-stop')) $('#t-stop').onclick = () => attempt(() => api.tasks.stop(t.id));
  $('#t-term').onclick = async () => {
    await attempt(() => api.tasks.release(t.id));
    openTerminal({ kind: t.agent, cwd: t.cwd, projectId: t.projectId, resumeId: t.sessionId, title: `${agentLabel(t.agent)} · ${t.title}` });
  };
  $('#t-del').onclick = () => modal('Delete agent session?', `<p class="muted">Removes "${esc(t.title)}" from Agora. Files in <code>${esc(tilde(t.cwd))}</code> are kept.</p>`, {
    okLabel: 'Delete', danger: true,
    onOk: async () => { await attempt(() => api.tasks.remove(t.id)); },
  });
  $('#t-level').onchange = async (e) => {
    const level = e.target.value;
    if (level === 'full' && !confirm('Full access turns off all permission checks and the sandbox for this conversation. Continue?')) { e.target.value = t.autonomy; return; }
    const r = await attempt(() => api.tasks.setAutonomy(t.id, level));
    if (r) toast(`Permissions: ${AUTONOMY[level].label}`);
    else e.target.value = t.autonomy;
  };

  taskThread = makeThread($('#timeline'), t.id);
  renderTimeline(taskThread);
  mountComposer($('#task-main .followup'), t.id, 't');
  refreshFiles();
  clearInterval(filesTimer);
  filesTimer = setInterval(() => {
    const cur = state.tasks.get(state.selected);
    if (cur && isBusy(cur) && state.view === 'tasks') refreshFiles();
  }, 3000);
}

// ---------- shared message box: always open, queues while the agent works ----------

function composerHtml(scope, extraClass = '') {
  return `
    <div class="followup ${extraClass}" data-scope="${scope}">
      <div class="pending"></div>
      <div class="box">
        <textarea rows="2" data-input></textarea>
        <button class="btn primary" data-send>Send</button>
      </div>
      <div class="hint" data-hint></div>
    </div>`;
}

function composerPlaceholder(t) {
  if (!t) return '';
  const who = agentLabel(t.agent);
  if (t.status === 'waiting') return `${who} is waiting for your answer above. Messages you send now are queued.`;
  if (isBusy(t)) return `${who} is working. Your message will be sent when this turn ends.`;
  return isChat(t) ? `Message ${who}…` : 'Ask for changes or the next step…';
}

function mountComposer(root, id, scope) {
  if (!root) return;
  const input = $('[data-input]', root);
  input.value = state.drafts.get(id) || '';
  input.oninput = () => state.drafts.set(id, input.value);
  const send = async () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    state.drafts.delete(id);
    const r = await attempt(() => api.tasks.send(id, text));
    if (!r) { input.value = text; state.drafts.set(id, text); }
    input.focus();
  };
  $('[data-send]', root).onclick = send;
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
  refreshComposer(id);
}

// Update placeholder, hint and the queued messages without touching what is being typed.
function refreshComposer(id) {
  const t = state.tasks.get(id);
  for (const root of $$('.followup[data-scope]')) {
    const th = root.dataset.scope === 't' ? taskThread : chatThread;
    if (!th || th.id !== id || !t) continue;
    const input = $('[data-input]', root);
    input.placeholder = composerPlaceholder(t);
    $('[data-send]', root).textContent = isBusy(t) ? 'Queue' : 'Send';
    $('[data-hint]', root).textContent = isBusy(t)
      ? 'Enter queues the message · it goes out when the agent finishes'
      : 'Enter to send · Shift+Enter for a new line';
    const pend = $('.pending', root);
    const items = t.pending || [];
    pend.innerHTML = items.length ? `<div class="pending-head">Queued (${items.length})</div>` + items.map((p) => `
      <div class="pending-item" data-pid="${p.id}">
        <span class="ptext">${esc(p.text)}</span>
        ${isBusy(t) ? '' : '<button class="btn small" data-now>Send now</button>'}
        <button class="x" title="Remove from queue">×</button>
      </div>`).join('') : '';
    $$('.pending-item', pend).forEach((el) => {
      $('.x', el).onclick = () => attempt(() => api.tasks.removePending(id, el.dataset.pid));
      const now = $('[data-now]', el);
      if (now) now.onclick = () => attempt(() => api.tasks.sendPendingNow(id, el.dataset.pid));
    });
  }
}

function renderTimeline(th) {
  const el = th.el;
  el.innerHTML = '';
  for (const ev of state.events.get(th.id) || []) appendEvent(th, ev, false);
  updateWorking(th);
  if (!th.chat) renderProgress();
  el.scrollTop = el.scrollHeight;
}

function appendEvent(th, ev, scroll = true) {
  const el = th.el;
  if (!el?.isConnected) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  let node = null;
  switch (ev.kind) {
    case 'user':
      node = div('ev user', `<div class="bubble">${esc(ev.text)}</div>`); break;
    case 'text':
      node = div('ev text', `<div class="md">${renderMarkdown(ev.text)}</div>`);
      th.lastText = { node, text: ev.text.trim() };
      break;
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
        return;
      }
      return;
    }
    case 'file_change':
      node = div('ev files', ev.changes.map((c) => `${c.change === 'add' ? '+' : c.change === 'delete' ? '−' : '~'} ${esc(rel(th, c.path))}`).join('<br>'));
      if (scroll && !th.chat) refreshFiles();
      break;
    case 'todo':
      if (!th.chat) renderProgress();
      return;
    case 'usage':
      return;
    case 'result':
      if (!ev.text && !ev.isError) return;
      if (th.chat) {
        // In a chat the result is just the reply, which usually arrived already as text.
        if (ev.isError) { node = div('ev error', esc(ev.text || 'The agent reported an error.')); break; }
        if (th.lastText && th.lastText.text === ev.text.trim()) return;
        node = div('ev text', `<div class="md">${renderMarkdown(ev.text)}</div>`);
        th.lastText = { node, text: ev.text.trim() };
        break;
      }
      // Both CLIs repeat the final assistant message as the result; show it once.
      if (th.lastText && ev.text && th.lastText.text === ev.text.trim()) th.lastText.node.remove();
      node = div(`ev result ${ev.isError ? 'err' : ''}`, `<div class="label">${ev.isError ? 'Stopped' : 'Finished'}</div><div class="md">${renderMarkdown(ev.text || '')}</div>`);
      if (scroll) refreshFiles();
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
  if (scroll && nearBottom) el.scrollTop = el.scrollHeight;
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
          ${(q.options || []).map((o, oi) => `
            <label class="opt"><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${qi}-${ev.id}" value="${esc(o.label)}" ${!q.multiSelect && oi === 0 ? '' : ''}>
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
    ? `<span class="dot waiting"></span>Waiting for you`
    : `<span class="dot running"></span>${t.status === 'queued' ? 'Waiting for a free slot…' : t.status === 'stopping' ? 'Stopping…' : `${agentLabel(t.agent)} is ${th.chat ? 'thinking' : 'working'}…`}`;
}

function renderProgress() {
  const box = $('#t-progress');
  if (!box) return;
  const evs = state.events.get(state.selected) || [];
  const todo = [...evs].reverse().find((e) => e.kind === 'todo');
  if (!todo || !todo.items.length) { box.innerHTML = ''; return; }
  const done = todo.items.filter((i) => i.done).length;
  box.innerHTML = `<h3>Progress <span class="muted">${done}/${todo.items.length}</span></h3><ul class="todo">${todo.items.map((i) => `<li class="${i.done ? 'done' : i.active ? 'active' : ''}">${esc(i.text)}</li>`).join('')}</ul>`;
}

async function refreshFiles() {
  const id = state.selected;
  const box = $('#t-files');
  if (!box || id === 'new') return;
  const files = await api.tasks.files(id).catch(() => []);
  if (state.selected !== id || !$('#t-files')) return;
  if (!files.length) { box.innerHTML = '<div class="muted" style="font-size:12px">No files yet.</div>'; return; }
  box.innerHTML = files.slice(0, 200).map((f) => `
    <div class="file" data-path="${esc(f.path)}" title="${esc(f.rel)}">
      <span class="${f.newer ? 'new' : 'old'}" title="${f.newer ? 'Created or changed during this task' : ''}"></span>
      <span class="name">${esc(f.rel)}</span><span class="size">${bytes(f.size)}</span>
      <button class="reveal" title="Show in Finder">↗</button>
    </div>`).join('');
  $$('.file', box).forEach((el) => {
    el.onclick = (e) => {
      if (e.target.classList.contains('reveal')) api.reveal(el.dataset.path);
      else api.openPath(el.dataset.path);
    };
  });
}

api.tasks.onUpdate((t) => {
  const prev = state.tasks.get(t.id);
  state.tasks.set(t.id, t);
  // Re-render the header only when something it shows changes; otherwise patch the live parts.
  const changed = !prev || prev.status !== t.status || prev.sessionId !== t.sessionId || prev.title !== t.title || prev.projectId !== t.projectId
    || prev.autonomy !== t.autonomy || prev.live !== t.live || prev.model !== t.model;
  const th = isChat(t) ? chatThread : taskThread;
  library.render();
  if (isChat(t)) {
    if (state.chat.selected === t.id) { if (changed) renderChatMain(); else { updateWorking(chatThread); refreshComposer(t.id); refreshRequestCards(chatThread); } }
  } else {
    if (state.selected === t.id) {
      if (changed) renderTaskDetail(); else { updateWorking(taskThread); refreshComposer(t.id); refreshRequestCards(taskThread); }
    }
  }
  if (th && th.id === t.id && changed) refreshRequestCards(th);
  renderAttention();
});
api.tasks.onEvent((id, ev) => {
  const list = state.events.get(id);
  if (!list) return;
  if (ev.seq && list.some((e) => e.seq === ev.seq)) return; // already have it
  list.push(ev);
  for (const th of [taskThread, chatThread]) if (th?.id === id) appendEvent(th, ev);
});
api.tasks.onRemoved((id) => {
  const wasChat = isChat(state.tasks.get(id));
  state.tasks.delete(id);
  state.events.delete(id);
  state.drafts.delete(id);
  renderAttention();
  if (wasChat) { if (state.chat.selected === id) selectChat('new'); else library.render(); return; }
  if (state.selected === id) selectTask('new'); else library.render();
});

// =====================================================================
// Chat
// =====================================================================

async function selectChat(id) {
  state.chat.selected = id;
  library.render();
  if (id !== 'new') await loadEvents(id);
  if (state.chat.selected === id) renderChatMain();
}

function renderChatMain() {
  const id = state.chat.selected;
  const c = id === 'new' ? null : state.tasks.get(id);
  if (id !== 'new' && !c) return selectChat('new');
  if (!state.chat.agent) state.chat.agent = state.settings?.defaultAgent || 'claude';
  const agent = c ? c.agent : state.chat.agent;
  const busy = isBusy(c);
  const main = $('#chat-main');
  main.innerHTML = `
    <div class="chat-head">
      ${c ? `<h1 title="${esc(c.title)}">${esc(c.title)}</h1>
        <span class="badge ${c.agent}">${agentLabel(c.agent)}${c.model ? ' · ' + esc(c.model) : ''}</span>
        ${projectButton(c)}
        ${c.status === 'waiting' ? '<span class="status-pill waiting">needs you</span>' : ''}
        ${busy ? '<button class="btn small danger" id="ch-stop">Stop</button>' : ''}
        <button class="btn small ghost" id="ch-del" ${busy ? 'disabled' : ''}>Delete</button>`
      : `<h1>New chat</h1>
        <select id="ch-project" aria-label="Project">${library.options(state.chat.projectId)}</select>
        <div class="seg" id="ch-agent">
          <button data-value="claude" class="${agent === 'claude' ? 'active' : ''}">Claude</button>
          <button data-value="codex" class="${agent === 'codex' ? 'active' : ''}">Codex</button>
        </div>`}
    </div>
    <div class="timeline chat-timeline" id="chat-timeline">${c ? '' : `
      <div class="chat-empty">
        <h2>What's on your mind?</h2>
        <p class="muted">${state.chat.projectId ? `This chat uses the instructions and knowledge in <strong>${esc(library.project(state.chat.projectId)?.name)}</strong>.` : 'Ask a question or explore an idea.'}
          ${agentLabel(agent)} can search the web. Use Agent to work with files.</p>
      </div>`}</div>
    ${composerHtml('c', 'chat-input')}`;

  chatThread = c ? makeThread($('#chat-timeline'), c.id, true) : null;
  if (chatThread) renderTimeline(chatThread);

  $$('#ch-agent button').forEach((b) => {
    b.onclick = () => { state.chat.agent = b.dataset.value; renderChatMain(); };
  });
  if (c) $('#chat-main .session-project').onclick = () => library.editSession(c);
  if ($('#ch-stop')) $('#ch-stop').onclick = () => attempt(() => api.tasks.stop(c.id));
  if ($('#ch-del')) $('#ch-del').onclick = () => modal('Delete chat?', `<p class="muted">Removes "${esc(c.title)}" from Agora.</p>`, {
    okLabel: 'Delete', danger: true,
    onOk: async () => { await attempt(() => api.tasks.remove(c.id)); },
  });

  const root = $('#chat-main .followup');
  if (c) {
    mountComposer(root, c.id, 'c');
  } else {
    // First message of a new chat creates it.
    const input = $('[data-input]', root);
    input.placeholder = `Message ${agentLabel(agent)}…`;
    $('[data-hint]', root).textContent = 'Enter to send · Shift+Enter for a new line';
    const projectId = state.chat.projectId;
    input.value = state.newChats.get(projectId) || '';
    input.oninput = () => { state.newChats.set(projectId, input.value); };
    $('#ch-project').onchange = (e) => {
      state.chat.projectId = e.target.value || null;
      if (input.value && !state.newChats.has(state.chat.projectId)) {
        state.newChats.set(state.chat.projectId, input.value);
        state.newChats.delete(projectId);
      }
      renderChatMain();
    };
    const send = async () => {
      const text = input.value.trim();
      if (!text || input.disabled) return;
      input.disabled = true;
      const r = await attempt(() => api.tasks.create({ mode: 'chat', projectId, agent: state.chat.agent, prompt: text }));
      input.disabled = false;
      if (!r) return input.focus();
      state.newChats.delete(projectId);
      state.tasks.set(r.id, r);
      if (input.isConnected) selectChat(r.id);
      library.reveal(projectId);
    };
    $('[data-send]', root).onclick = send;
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
  }
  if (state.view === 'chat' && !$('.modal-back') && document.activeElement !== $('#session-search')) $('[data-input]', root).focus();
}

// =====================================================================
// Terminals
// =====================================================================

const TERM_THEME = {
  background: '#0f1115', foreground: '#e6e8ec', cursor: '#d97757', selectionBackground: '#3a3f4b',
  black: '#1b1e24', red: '#ef6b6b', green: '#5cc28a', yellow: '#e5b54a', blue: '#5fa8ff', magenta: '#c792ea', cyan: '#56c2d6', white: '#d7dae0',
  brightBlack: '#5c6370', brightRed: '#ff8080', brightGreen: '#7ee2a8', brightYellow: '#ffd479', brightBlue: '#82bcff', brightMagenta: '#dcb0ff', brightCyan: '#7fd8e8', brightWhite: '#ffffff',
};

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
    cursorBlink: true, allowProposedApi: true, scrollback: 10000, theme: TERM_THEME, macOptionIsMeta: true,
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(pane);
  term.onData((d) => api.terms.write(info.id, d));
  term.onResize(({ cols, rows }) => api.terms.resize(info.id, cols, rows));
  // Let Cmd+1/2/3 and Cmd+N reach the app instead of the terminal.
  term.attachCustomKeyEventHandler((e) => !((e.metaKey) && ['1', '2', '3', ',', 'n'].includes(e.key)));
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
        <button class="btn small" id="h-task" ${s.cwd ? '' : 'disabled'}>Continue as agent</button>
        <button class="btn small ghost" id="h-file">Show session file</button>
      </div>
    </div>
    <div class="transcript" id="h-tr"><div class="muted">Loading…</div></div>`;
  $('#h-resume').onclick = () => openTerminal({ kind: s.agent, cwd: s.cwd, resumeId: s.sessionId, title: `${agentLabel(s.agent)} · ${s.title}` });
  $('#h-file').onclick = () => api.reveal(s.file);
  $('#h-task').onclick = () => modal('Continue as agent', `
      <p class="muted" style="margin-top:0">Picks up this conversation in <code>${esc(tilde(s.cwd))}</code> and keeps it going in Agora. Close any terminal still running it first.</p>
      <label class="field"><span>Project</span><select id="m-project">${library.options(null)}</select></label>
      <textarea id="m-prompt" rows="5" placeholder="What should happen next?"></textarea>
      <label class="field" style="margin-top:10px"><span>Permissions</span><select id="m-aut">${Object.entries(AUTONOMY).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>`, {
    okLabel: 'Start agent',
    onOk: async (m) => {
      const prompt = $('#m-prompt', m).value.trim();
      if (!prompt) { toast('Write what should happen next.'); return false; }
      const task = await attempt(() => api.tasks.continueSession({ file: s.file, projectId: $('#m-project', m).value || null, prompt, agent: s.agent, cwd: s.cwd, sessionId: s.sessionId, autonomy: $('#m-aut', m).value, title: s.title }));
      if (!task) return false;
      state.tasks.set(task.id, task);
      openSession(task.id);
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
    <h2>Agent sessions</h2>
    <label class="field"><span>Folder for new agent sessions</span><div class="folder-pick"><input class="input" data-k="taskRoot" value="${esc(s.taskRoot)}"><button class="btn" id="s-root">Choose…</button></div></label>
    <label class="field"><span>Parallel agent sessions</span><input class="input" type="number" min="1" max="16" data-k="maxParallel" value="${s.maxParallel}" style="width:100px"><div class="hint">Agents in the same folder take turns. Other sessions run in parallel up to this limit.</div></label>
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
    <div class="u-foot"><span class="muted">Shared by every chat, agent and terminal on this account.</span><button class="btn small" id="u-refresh">Refresh</button></div>`;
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
  projectsChanged();
  library.render();
  renderAttention();
  state.usage = await attempt(() => api.usage.get()) || null;
  renderUsage();
  if (!state.info.agents?.claude && !state.info.agents?.codex) {
    toast('Neither claude nor codex was found. Check Settings.', true);
  }
  setInterval(library.render, 30000);
})();
