import { createLibrary } from './library.js';
import { mountQuickAsk } from './quick-ask.js';
import { createProjects } from './projects.js';
import { createNotes } from './notes.js';
import { createArtifactLibrary } from './artifact-library.js';
import { artifactMime } from './artifact-ref.mjs';
import { createOutside } from './outside.js';
import { isBusy } from '../session-pins.mjs';
import { mountMemory, memoryDialog, chatMemory, saveSelection, unfinishedMemory } from './memory-ui.js';
import { mountProfile } from './profile.js';
import { createLive, lasted } from './live.js';
import { turnMarks } from './turn-marks.js';
import { hasDraft, mountDraft, chipText, normalize, fromText } from './draft.js';
import { openReplyBox, closeReplyBox } from './reply-box.js';
import { anchor, findQuote } from './quote-mark.js';
import { createDraftStorage } from './draft-storage.js';
import { showImagePreview } from './image-preview.js';
import { mountSessionTokens, tokensText } from './session-tokens.js';
import { quoteSelection } from './quote.js';
import { mountCodeCopy } from './code-copy.js';
import { createSteps, workingLine } from './steps.js';
import { createFind } from './find.js';
import { showDiagrams } from './diagrams.js';
import { showMath } from './math.js';
import { placeThumbs, fillSlots, showDocumentLinks, showPages, isPage, previewPath } from './thumbs.js';
import { createFollow } from './follow.js';
import { replyReader } from './reply-read.mjs';
import { treeButton, fileList } from './worktree.js';
import { agentIcon, agentMark, decorateIcons } from './icons.js';
import { createModelPicker } from './model-picker.js';
import { esc, fileName, renderMarkdown, renderMessage } from './md.js';
import { createWorkspace, menu, closeMenu } from './workspace.js';
import { pageBlocks, kindOf, kindIcon, kindLabel, uiIcon, fileOnDisk } from './preview.js';

const api = window.olympus;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  view: 'chat',
  // Filled in by the main process once it has read the login shell, which can take seconds. Until then
  // the window already works, so what it needs at once has a value from the start.
  info: { platform: navigator.platform.startsWith('Mac') ? 'darwin' : '' },
  settings: null,
  tasks: new Map(),
  shelf: new Map(),           // documents in Artifacts, by id
  events: new Map(),          // conversation id -> events[]
  projects: [],
  conv: { selected: 'new' },
  newSessions: new Map(),
  newConv: null,              // provider, permissions and folder for the next new conversation
  memoryPicks: new Map(),
  memoryNotices: new Map(),
  drafts: new Map(),          // composer key -> ordered quotes, replies and trailing text
  draftIds: new Set(),        // saved drafts, including unopened conversations
  trees: new Map(),           // conversation id -> { state, files } of its worktree (worktree.js)
  unfolded: new Map(),        // conversation id -> folded lines you opened or closed (steps.js)
  attach: new Map(),          // conversation id (or 'new') -> files waiting to be sent
  usage: null,
  terms: new Map(),           // term id -> { info, term, fit, pane }
  activeTerm: null,           // the terminal you are in, if any
  notes: new Map(),           // note id -> its row in the list
  noteGroups: [],             // user-defined order, independent of the source project
};

// ---------- utilities ----------

// undo: what its Undo button does.
function toast(msg, isErr = false, undo = null) {
  const el = $('#toast');
  el.replaceChildren(Object.assign(document.createElement('span'), { textContent: msg }));
  if (undo) el.append(Object.assign(document.createElement('button'), { textContent: 'Undo', onclick: () => { el.className = ''; undo(); } }));
  el.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = ''; }, undo ? 6000 : isErr ? 5000 : 2200);
}

// A long paste (a log, a file) shows a screenful until opened. All of it stays in the page, for copying,
// quoting and Find, which opens it on a match.
// opened, key: where the conversation remembers what was opened, as for its folded steps. The list is
// drawn again when a turn ends or its tab is shown again, and what you were reading must not close.
function foldLong(bubble, text, opened, key) {
  if (!bubble || !text) return;
  let lines = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
  if (lines <= 30 && text.length <= 3000) return;
  bubble.classList.add('long');
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'bubble-more';
  more.dataset.lines = lines === 1 ? '1 line' : `${lines.toLocaleString()} lines`;
  more.onclick = () => {
    const open = bubble.classList.toggle('open');
    more.setAttribute('aria-expanded', String(open));
    if (key) opened?.set(key, open);
    if (!open && bubble.getBoundingClientRect().top < 0) bubble.scrollIntoView({ block: 'start' });
  };
  const open = !!key && opened?.get(key) === true;
  bubble.classList.toggle('open', open);
  more.setAttribute('aria-expanded', String(open));
  bubble.after(more);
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
const STATUS_LABEL = { running: 'working', waiting: 'needs you', queued: 'queued', stopping: 'stopping', done: 'idle', failed: 'error', stopped: 'stopped' };
const AUTONOMY = {
  read: { label: 'Read only', hint: 'Read files, search and discuss without editing files.' },
  ask: { label: 'Ask me', hint: 'Review requests for commands and edits in this session.' },
  edits: { label: 'Edits allowed', hint: 'Allow file edits. Commands may still need approval.' },
  auto: { label: 'Auto', hint: 'The agent’s own safety review approves or blocks each step. Needs a recent CLI and an account that has auto mode.' },
  full: { label: 'Full access', hint: 'No permission checks and no sandbox. Use only for work you trust in folders you can afford to lose.' },
};

function modal(title, bodyHtml, { okLabel = 'OK', onOk, danger = false, focus = 'textarea, input', onClose } = {}) {
  closeMenu();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><div class="mbody">${bodyHtml}</div>
    <div class="foot"><button class="btn ghost" data-x>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okLabel)}</button></div></div>`;
  document.body.appendChild(back);
  const close = () => { back.remove(); onClose?.(); };
  // Pressed and let go beside the dialog. Selecting text can end there too.
  let beside = false;
  back.addEventListener('mousedown', (e) => { beside = e.target === back; });
  back.addEventListener('click', (e) => { if (e.target === back && beside) close(); });
  $('[data-x]', back).onclick = close;
  const ok = $('[data-ok]', back);
  ok.onclick = async () => {
    ok.disabled = true;
    try { if ((await onOk?.(back)) !== false) close(); }
    finally { ok.disabled = false; }
  };
  const first = $(focus, back);
  if (first) setTimeout(() => first.focus(), 30);
  back.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // Escape drops half-typed Chinese, not the dialog
    // Tab goes round the dialog's own fields and buttons, not on into the page behind it.
    if (e.key === 'Tab') {
      const stops = [...back.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent);
      const at = stops.indexOf(document.activeElement);
      if (stops.length && (e.shiftKey ? at <= 0 : at === stops.length - 1)) { e.preventDefault(); stops.at(e.shiftKey ? -1 : 0).focus(); }
    }
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('[data-ok]', back).click();
  });
  return back;
}

// ---------- views ----------

const library = createLibrary({ state, modal, attempt, toast, isBusy, ago, openSession, newSession,
  openProject: id => workspace.project(id), projects: () => projects, showProjects: () => setView('projects'),
  termsChanged: () => workspace.othersChanged(), activeChat: () => workspace.activeChat(),
  projectOf: (s) => projectOf(s), outside: () => outside, stopsWork: (t) => stopsWork(t),
});
const projects = createProjects({
  api, state, el: $('#projects-main'), modal, attempt, toast, ago, tilde, openSession, openMemory, openPage: newSession,
  changed() { projectsChanged(); library.render(); notes.projectsChanged(); artifacts.refresh(); },
  colorChanged() { library.render(); notes.projectsChanged(); artifacts.refresh(); },
  openArtifacts: () => workspace.showArtifacts(), openNote: (id, project) => workspace.openNote(id, { project }), sessionOptions: () => sessionOptions(state.newConv),
});
const draftStorage = createDraftStorage({ api, state, toast, library });
mountQuickAsk({ api, state, toast, draftChanged: id => draftStorage.changed(id, true) });

function currentProject() {
  return state.view === 'chat' ? state.projectId : null;
}

let cancelOutside = () => {};   // outside.js: a session read from disk that has not arrived yet
function setView(v) {
  closeReplyBox();
  const before = state.view;
  if (v !== before) { closeMenu(); $('#ctx-pop')?.remove(); }   // they belong to the page they were opened on
  if (v !== before) artifacts.close();
  if (before === 'chat' && v !== 'chat') draftStorage.flush(workspace.activeChat());
  if (v !== 'chat') $('.token-details:popover-open')?.hidePopover();
  if ((v === 'live') !== (state.view === 'live')) attempt(() => api.live.watch(v === 'live'));
  if (v !== 'outside') cancelOutside();
  state.view = v;
  document.body.classList.toggle('in-workspace', v === 'chat');
  workspace.placeRail();
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  library.render();
  $$('.view').forEach((s) => s.classList.toggle('active', s.id === `view-${v}`));
  if (v === 'chat') { workspace.refreshFiles(); workspace.resume(); }
  if (v === 'projects') projects.showAll();
  if (before === 'notes' && v !== 'notes') notes.exit();
  if (v === 'notes') notes.enter();
  if (v === 'artifacts') artifacts.enter();
  if (v === 'settings') renderSettings();
  live.render();
}

// A session belongs to a project when it is one of Olympus's in that project, or runs in the project's folder.
function projectOf(r) {
  if (r.projectId) return library.project(r.projectId) || null;
  const cwd = r.cwd || '';
  return (state.projects || []).find((p) => p.cwd && (cwd === p.cwd || cwd.startsWith(p.cwd.replace(/\/?$/, '/')))) || null;
}

const outside = createOutside({
  api, el: $('#view-outside'), attempt, toast, tilde, projectOf,
  openProject: (id) => workspace.project(id), show: () => setView('outside'),
});
cancelOutside = outside.cancel;

const live = createLive({
  el: $('#live-main'), badgeButton: $('.rail-btn[data-view="live"]'), tilde, agentLabel,
  isOpen: () => state.view === 'live',
  projectOf,
  // Olympus's own sessions open in place; others can only be read, so show their transcript.
  open: async (r) => {
    if (r.openId) { openSession(r.openId); return; }
    if (!r.file) { toast('This session has no messages yet.'); return; }
    await outside.open(r);
  },
});
api.live.onUpdate(live.update);

function makeDraft(projectId) {
  const result = { ...loadNewDefaults(), projectId, cwd: library.project(projectId)?.cwd || '',
    folderMode: 'default', worktreeMode: '', branch: '', addDirs: [], title: '' };
  state.newSessions.set(projectId, result);
  return result;
}

function setFolder(draft, path = '', separate = false) {
  const root = library.project(draft.projectId)?.cwd || '';
  const mode = separate && root ? 'separate' : path && path !== root ? 'custom' : 'default';
  const cwd = mode === 'separate' ? '' : path || root;
  if (cwd !== draft.cwd) draft.branch = '';
  if (!cwd) draft.worktreeMode = '';
  draft.folderMode = mode;
  draft.cwd = cwd;
  draft.addDirs = draft.addDirs.filter(dir => dir !== cwd);
}

function hasSessionDraft(draft) {
  const key = draftKey(draft.projectId);
  return draft.title || draft.addDirs.length || hasDraft(state.drafts.get(key), state.attach.get(key));
}

// A separate folder is an opt-in for one draft. Keep it with actual work,
// but don't let an abandoned empty composer change the next New session.
function resetEmptyDraft(draft) {
  if (draft.folderMode !== 'separate' || hasSessionDraft(draft)) return false;
  setFolder(draft);
  return true;
}

function newSession(projectId = null) {
  const pid = library.project(projectId)?.id || null;
  state.newConv = state.newSessions.get(pid) || makeDraft(pid);
  setView('chat');
  selectConv('new');
  library.reveal(pid);
}

// found: words to show in it, after a search.
function openSession(id, found) {
  if (state.tasks.has(id)) {
    setView('chat');
    selectConv(id, found);
  } else if (state.terms.has(id)) {
    setView('chat');
    workspace.openTerm(id);
  }
}

function projectsChanged() {
  if (state.view === 'settings' && settingsTab === 'Memory') renderProjectMemory();
  for (const [pid, draft] of state.newSessions) {
    const p = library.project(pid);
    if (pid && !p) {
      state.newSessions.delete(pid);
      const key = draftKey(pid);
      for (const file of state.attach.get(key) || []) if (file.thumb) URL.revokeObjectURL(file.thumb);
      state.attach.delete(key);
      state.memoryPicks.delete(key);
      state.drafts.delete(key);
    }
    if (draft.folderMode === 'default' || (draft.folderMode === 'separate' && !p?.cwd)) setFolder(draft);
  }
  if (!state.newSessions.has(state.newConv?.projectId)) state.newConv = state.newSessions.get(null) || makeDraft(null);
  workspace.projectsChanged();
}

// A project selected explicitly in the header can take the current draft with
// it. Switching from the sidebar always restores that project's own draft.
function chooseProject(pid) {
  const nc = state.newConv;
  const key = draftKey(nc.projectId);
  const next = draftKey(pid);
  const stored = state.newSessions.get(pid);
  if (sending.has(key)) {
    state.newConv = stored || makeDraft(pid);
  } else if (stored && (hasSessionDraft(stored) || stored.worktreeMode || stored.folderMode === 'custom')) {
    state.newConv = stored;
    toast('Restored the draft for this project.');
  } else {
    state.memoryPicks.delete(key);
    for (const map of [state.drafts, state.attach]) {
      if (map.has(key)) { map.set(next, map.get(key)); map.delete(key); }
    }
    state.newSessions.delete(nc.projectId);
    state.newSessions.set(pid, nc);
    nc.projectId = pid;
    if (nc.folderMode === 'custom' || nc.addDirs.length || nc.worktreeMode) {
      nc.addDirs = [];
      nc.worktreeMode = nc.branch = '';
      toast('Switched to the project’s default folder settings. Check folders before sending.');
    }
    setFolder(nc);
  }
  selectConv('new');
}

const WORKTREE_MODES = { auto: 'Auto', always: 'Always Worktree', queue: 'Queue' };
const worktreeHelp = {
  auto: 'Use the original folder unless another session is editing it, or a folder above or inside it. For a busy Git folder, start an isolated worktree. Other folders wait.',
  always: 'Start in a new Git worktree even when the selected folder is free.',
  queue: 'Stay in the original folder and wait for other writers. Useful when sharing the same documents.',
};
function worktreeOptions(selected, inherit = false) {
  const modes = inherit ? { '': 'Use setting · ' + WORKTREE_MODES[state.settings.worktreeMode], ...WORKTREE_MODES } : WORKTREE_MODES;
  return Object.entries(modes).map(([key, label]) => `<option value="${key}" ${selected === key ? 'selected' : ''}>${label}</option>`).join('');
}

function sessionOptions(nc) {
  const dirs = [...nc.addDirs];
  const projectFolder = library.project(nc.projectId)?.cwd || '';
  const separateLabel = 'New folder in ' + tilde(state.settings.taskRoot);
  const m = modal('Session options', `
    <label class="field"><span>Title</span><input class="input" maxlength="200" id="c-title" value="${esc(nc.title)}" placeholder="Written for you"></label>
    <label class="field"><span>Model</span><input class="input" id="c-model" value="${esc(nc.model)}" placeholder="CLI default"></label>
    ${projectFolder ? `<label class="field check"><input type="checkbox" id="c-separate" ${nc.folderMode === 'separate' ? 'checked' : ''}>
      <span>Use a separate folder for this session<span class="hint" id="c-location" hidden> · ${esc(separateLabel)}</span></span></label>` : ''}
    <div id="c-folder-options">
      <label class="field"><span>Working folder</span>
        <div class="folder-pick"><input class="input" id="c-folder" value="${esc(nc.cwd || projectFolder)}" placeholder="${esc(projectFolder || separateLabel)}"><button class="btn" id="c-pick">Choose…</button></div>
        <div class="hint">Leave blank to use ${projectFolder ? 'the project folder' : 'a separate session folder'}.</div></label>
      <label class="field"><span>Worktree mode</span><select id="c-worktree">${worktreeOptions(nc.worktreeMode, true)}</select>
        <div class="hint" id="worktree-help"></div></label>
      <label class="field" id="branch-fields" hidden><span>New branch (optional)</span>
        <input class="input" id="c-branch" value="${esc(nc.branch)}" placeholder="Generate automatically">
        <div class="hint">The new worktree starts at HEAD, without uncommitted edits.</div>
      </label>
    </div>
    <button class="btn small" id="c-add-dir">+ Add context folder</button><div class="chips" id="c-dirs"></div>`, {
    okLabel: 'Save',
    onOk: () => {
      const separate = $('#c-separate', m)?.checked;
      const cwd = separate ? '' : $('#c-folder', m).value.trim() || projectFolder;
      const branch = $('#c-branch', m).value.trim();
      const worktreeMode = separate ? '' : $('#c-worktree', m).value;
      if (worktreeMode === 'always' && !cwd) { toast('Choose a Git folder first.', true); return false; }
      nc.addDirs = dirs;
      setFolder(nc, cwd, separate);
      nc.worktreeMode = cwd ? worktreeMode : '';
      nc.branch = cwd && (worktreeMode || state.settings.worktreeMode) === 'always' ? branch : '';
      nc.title = $('#c-title', m).value.trim();
      const model = $('#c-model', m).value.trim();
      if (model !== nc.model) Object.assign(nc, { model, effort: '', fast: false, fastTier: '', ultracode: false });
      workspace.render(true);
    },
  });
  const separate = $('#c-separate', m);
  if (separate) {
    separate.onchange = () => {
      $('#c-folder-options', m).hidden = separate.checked;
      $('#c-location', m).hidden = !separate.checked;
    };
    separate.onchange();
  }
  $('#c-pick', m).onclick = async (e) => {
    e.preventDefault();
    const field = $('#c-folder', m);
    const path = await attempt(() => api.pickFolder(field.value || undefined));
    if (path) field.value = path;
  };
  const paintMode = () => {
    const mode = $('#c-worktree', m).value || state.settings.worktreeMode;
    $('#worktree-help', m).textContent = worktreeHelp[mode];
    $('#branch-fields', m).hidden = mode !== 'always';
  };
  $('#c-worktree', m).onchange = paintMode;
  paintMode();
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

$$('.rail-btn').forEach((b) => { b.onclick = () => setView(b.dataset.view); });
// Keep the drag alive while the user switches from the shelf to the Notes page.
const notesButton = $('.rail-btn[data-view=notes]');
notesButton.ondragover = e => {
  if (!e.dataTransfer.types.includes(artifactMime)) return;
  e.preventDefault();
  if (state.view !== 'notes') setView('notes');
};
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.target.closest?.('.modal-back, #model-pop') || $('.image-preview[open], #quick-ask[open]')) return;
  if (e.key === 'Escape' && !$('.pv-menu.open') && artifacts.close()) { e.preventDefault(); return; }
  const tokenDetails = e.key === 'Escape' && $('.token-details:popover-open');
  if (tokenDetails) {
    e.preventDefault();
    tokenDetails.hidePopover();
    return;
  }
  // What is open on top closes first, also when the click that opened it left the focus on the page:
  // Escape must never stop the agent instead.
  if (e.key === 'Escape' && (e.target === document.body || e.target.closest?.('.draft-editor textarea, .composer2 button, .chat-head, .reply-box')
      || !e.target.closest?.('input, textarea, select, [contenteditable=true]'))) {
    const pop = $('#ctx-pop, #usage-pop');
    const menus = $$('.pv-menu.open');
    if (pop || menus.length || closeReplyBox()) {
      e.preventDefault();
      pop?.remove();
      for (const m of menus) m.classList.remove('open');
      for (const b of $$('[data-menu][aria-expanded=true]')) b.setAttribute('aria-expanded', 'false');
      return;
    }
  }
  if (e.key === 'Escape' && state.view === 'chat' && !e.repeat && !$('.modal-back, #model-pop, #ctx-pop, #usage-pop')
      && (e.target === document.body || e.target.closest?.('.draft-editor textarea, .composer2 button, .chat-head'))) {
    if (workspace.closeFind()) { e.preventDefault(); return; }
    const task = state.tasks.get(workspace.activeChat());
    if (isBusy(task) && task.status !== 'stopping') {
      e.preventDefault();
      attempt(() => api.tasks.stop(task.id));
    }
    return;
  }
  // On a Mac, Ctrl with a letter moves the cursor and deletes in text.
  if (!(state.info?.platform === 'darwin' ? e.metaKey : e.metaKey || e.ctrlKey) || $('.modal-back')) return;
  if (e.key.toLowerCase() === 'b' && !e.shiftKey && !e.altKey) { e.preventDefault(); workspace.toggleRail(); return; }
  if (state.view === 'chat' && workspace.shortcut(e)) return;
  if (e.key === '2') { e.preventDefault(); setView(state.view === 'notes' ? 'chat' : 'notes'); return; }
  if (e.key === '3') { e.preventDefault(); setView(state.view === 'artifacts' ? 'chat' : 'artifacts'); return; }
  if (state.view === 'artifacts' && e.key.toLowerCase() === 'f') { e.preventDefault(); artifacts.find(); return; }
  if (state.view === 'notes' && !e.shiftKey && ['n', 'f'].includes(e.key.toLowerCase())) { e.preventDefault(); if (e.key.toLowerCase() === 'n') notes.add(); else notes.find(); return; }
  const view = { 5: 'live', ',': 'settings' }[e.key];
  if (view) { e.preventDefault(); setView(view); }
  if (state.view === 'outside' && e.key.toLowerCase() === 'f') { e.preventDefault(); outside.find.open(); }
  if (e.key === '1') { e.preventDefault(); newSession(currentProject()); }
  if (e.key.toLowerCase() === 'n' && !e.shiftKey) { e.preventDefault(); newSession(); }
  if (e.key.toLowerCase() === 'k') { e.preventDefault(); workspace.showRail(); $('#session-search').focus(); }
});

// Suggestions only fill the draft. They never change permissions or folders.
const SUGGESTIONS = [
  { label: 'Summarize a PDF', text: 'Summarize the attached PDF as a one-page brief, with the key numbers in a table.' },
  { label: 'Analyze data', text: 'Build a single-page HTML report with charts from the attached CSV.' },
  { label: 'Draw a diagram', text: 'Draw a Mermaid diagram of how a request flows through a mixture-of-experts layer.' },
  { label: 'Explain a concept', text: 'Explain the attention formula step by step, with the math.' },
];

function loadNewDefaults() {
  const { defaultAgent, defaultAutonomy } = state.settings;
  const agent = localStorage.getItem('olympus.provider') || defaultAgent || 'claude';
  return {
    agent,
    ...rememberedModel(agent),
    autonomy: AUTONOMY[defaultAutonomy] ? defaultAutonomy : 'ask',
  };
}

// Model, effort and Fast chosen for new sessions, remembered per provider. Ultracode is never carried over.
function rememberedModel(agent) {
  const fallback = agent === 'codex' ? state.settings?.codexModel : state.settings?.claudeModel;
  return {
    model: localStorage.getItem(`olympus.model.${agent}`) ?? (fallback || ''),
    effort: localStorage.getItem(`olympus.effort.${agent}`) || '',
    fast: localStorage.getItem(`olympus.fast.${agent}`) === '1',
    fastTier: localStorage.getItem(`olympus.fastTier.${agent}`) || '',
    ultracode: false,
  };
}
function rememberModel(v) {
  localStorage.setItem('olympus.provider', v.agent);
  localStorage.setItem(`olympus.model.${v.agent}`, v.model || '');
  localStorage.setItem(`olympus.effort.${v.agent}`, v.effort || '');
  localStorage.setItem(`olympus.fast.${v.agent}`, v.fast ? '1' : '');
  localStorage.setItem(`olympus.fastTier.${v.agent}`, v.fastTier || '');
}
const picker = createModelPicker({ api, rememberedModel, getPlan: (agent) => state.usage?.[agent]?.plan });

// Ring next to Send showing how full the context window is.
function paintContext(root, t) {
  const btn = $('[data-context]', root);
  if (!btn) return;
  const c = t?.context;
  if (!c || !c.max) { btn.hidden = true; return; }
  btn.hidden = false;
  const p = Math.max(0, Math.min(100, c.percent ?? (c.used / c.max) * 100));
  const r = 7; const len = 2 * Math.PI * r;
  btn.className = `ctx-ring ${p >= 85 ? 'high' : p >= 60 ? 'mid' : ''}`;
  btn.title = `Context: ${tokensText(c.used)} of ${tokensText(c.max)} (${Math.round(p)}%)`;
  btn.innerHTML = `<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="${r}" class="bg"/><circle cx="9" cy="9" r="${r}" class="fg" stroke-dasharray="${(p / 100) * len} ${len}" transform="rotate(-90 9 9)"/></svg>`;
}

async function showContext(btn, id) {
  const old = $('#ctx-pop');
  if (old) { old.remove(); return; }
  const pop = document.createElement('div');
  pop.id = 'ctx-pop';
  document.body.appendChild(pop);
  const place = () => {
    const r = btn.getBoundingClientRect();
    pop.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    pop.style.bottom = `${window.innerHeight - r.top + 8}px`;
  };
  const fill = (c) => {
    if (!c || !c.max) { pop.innerHTML = '<div class="muted">No reading yet. It appears after the first reply.</div>'; return; }
    const pct = (n) => `${((n / c.max) * 100).toFixed(1)}%`;
    const rows = c.categories.filter((x) => x.kind !== 'deferred').sort((a, b) => b.tokens - a.tokens);
    const deferred = c.categories.filter((x) => x.kind === 'deferred');
    const p = Math.min(100, (c.used / c.max) * 100);
    pop.innerHTML = `
      <div class="ctx-title"><b>Context</b><span>${tokensText(c.used)}/${tokensText(c.max)} (${Math.round(p)}%)</span></div>
      <i class="ctx-bar"><i style="width:${p}%"></i></i>
      ${rows.map((x) => `<div class="ctx-row ${x.kind}"><span>${esc(x.name)}</span><span>${pct(x.tokens)}</span></div>`).join('')}
      ${deferred.length ? `<div class="ctx-note">Loaded on demand. Not counted in the used total.</div>
        ${deferred.map((x) => `<div class="ctx-row deferred"><span>${esc(x.name)}</span><span>${tokensText(x.tokens)}</span></div>`).join('')}` : ''}
      <div class="ctx-note">${c.model ? `${esc(c.model)} · ` : ''}updated ${ago(c.at)}</div>`;
    place();
  };
  pop.onclick = (e) => e.stopPropagation();
  fill(state.tasks.get(id)?.context);
  place();
  setTimeout(() => document.addEventListener('click', () => pop.remove(), { once: true }), 0);
  const fresh = await api.tasks.context(id).catch(() => null);
  if (pop.isConnected && fresh) fill(fresh);
}

function permissionOptions(selected) {
  return Object.entries(AUTONOMY).map(([key, { label, hint }]) =>
    `<option value="${key}" title="${esc(hint)}" ${selected === key ? 'selected' : ''}>${label}</option>`).join('');
}

// Some changes start the agent's process anew, which ends the commands it left running.
const stopsWork = (t) => !t?.background || confirm(`This stops what the session is still running in the background:\n\n${t.background.map((n) => `• ${n}`).join('\n')}\n\nContinue?`);

const sending = new Set();
const justSent = new Set();    // conversations whose next message should be scrolled to (follow.js)
function draftKey(pid) { return 'new:' + (pid || ''); }
const artifacts = createArtifactLibrary({
  api, state, el: $('#view-artifacts'), ago, menu, attempt, toast, workspace: () => workspace, openSession, setShelf,
});
const notes = createNotes({
  artifacts, menu, openSession: (id, at) => openSession(id, at ? { at } : undefined), openTab: (id) => workspace.openNote(id),
  api, state, el: $('#view-notes'), toast, attempt, ago, modal,
  project: library.project, inTab: (id) => workspace.hasNote(id),
  beside: (id) => workspace.openNote(id, { beside: true }), show: () => setView('notes'),
  changed: () => { workspace.othersChanged(); projects.refresh(); },
});
const workspace = createWorkspace({
  artifacts, setShelf,
  api, state, library, toast, attempt, createChatPane, setView, loadEvents, modal, ago, projects: () => projects, notes: () => notes,
  terminals: { open: openTerminal, close: closeTerm, mount: mountTerm, fit: fitTerm, focus: (id) => state.terms.get(id)?.term.focus(), canContinue, continue: continueInTerminal },
  draft: pid => state.newSessions.get(pid) || makeDraft(pid), resetEmptyDraft,
});
quoteSelection();
mountCodeCopy({ toast });

function selectConv(id, found) {
  workspace.select(id, id === 'new' ? state.newConv.projectId : state.tasks.get(id)?.projectId, undefined, found);
}

// What was said in a session is read when it is opened and kept while it is likely to be looked at
// again. A long session takes megabytes, and Olympus stays open for weeks: the ones opened longest
// ago are read again from the disk the next time.
const KEEP_EVENTS = 8;
const eventLoads = new Map();
const eventUse = new Map();     // session -> when it was last opened
const shownChats = new Map();   // chat pane -> the session in it
const restoredDrafts = new Set();
function loadEvents(id) {
  eventUse.set(id, performance.now());
  if (eventLoads.has(id)) return eventLoads.get(id);
  if (state.events.has(id)) return Promise.resolve();
  // The draft is in memory from the first time on, and newer there than on the disk.
  const draft = restoredDrafts.has(id) ? null : attempt(() => draftStorage.restore(id)).then(() => { restoredDrafts.add(id); });
  const load = Promise.all([readEvents(id), draft])
    .finally(() => { eventLoads.delete(id); releaseEvents(); });
  eventLoads.set(id, load);
  return load;
}
function releaseEvents() {
  if (state.events.size <= KEEP_EVENTS) return;
  const shown = new Set(shownChats.values());
  const idle = [...state.events.keys()].filter((id) => !shown.has(id) && !eventLoads.has(id))
    .sort((a, b) => (eventUse.get(a) || 0) - (eventUse.get(b) || 0));
  for (const id of idle.slice(0, state.events.size - KEEP_EVENTS)) { state.events.delete(id); eventUse.delete(id); }
}

async function readEvents(id) {
  if (state.events.has(id)) return;
  // Collect live events that arrive while the saved ones load, then merge by sequence number.
  const live = [];
  state.events.set(id, live);
  const saved = (await attempt(() => api.tasks.events(id))) || [];
  if (!state.tasks.has(id)) return;
  const maxSeq = saved.reduce((m, e) => Math.max(m, e.seq || 0), 0);
  state.events.set(id, [...saved, ...live.filter((e) => (e.seq || 0) > maxSeq)]);
}

// Each group owns its own timeline, composer and request controls, including during async sends.
function createChatPane(main, pane) {
  let selected = null, thread = null, tab = null, takeFocus = false;
  let editor, lastField, updateComposer, updateTokens;
  const $ = (selector, root) => {
    if (!root && selector.startsWith('#') && selector !== '#session-search') {
      return main.querySelector(pane ? selector.replace('#', '#right-') : selector);
    }
    return (root || document).querySelector(selector);
  };
  function scopeIds(root = main) {
    if (pane) for (const el of root.querySelectorAll('[id]:not([id^=right-])')) el.id = 'right-' + el.id;
  }

  const find = createFind({
    main, name: pane ? 'find-right' : 'find', thread: () => thread,
    leave: () => $('#composer [data-input]')?.focus({ preventScroll: true }),
  });

  const checkReply = replyReader({
    thread: () => thread, unread: id => state.tasks.get(id)?.unreadReply,
    viewing: id => state.view === 'chat' && workspace.activeChat() === id && document.hasFocus() &&
      !document.hidden && !document.querySelector('.modal-back, #quick-ask[open], .image-preview[open]'),
    read: (id, seq) => attempt(() => api.tasks.readReply(id, seq)),
  });
  // The already-selected chat can also be read without switching tabs.
  main.addEventListener('pointerdown', checkReply);
  main.addEventListener('keydown', checkReply);
  main.addEventListener('wheel', checkReply, { passive: true });

  function paint(focus) {
    takeFocus = focus;
    renderConvMain();
    takeFocus = false;
    if (thread) { thread.follow.restore(); thread.refreshMarks(); }
    find.refresh();
  }
  async function show(next, force, focus) {
    if (!force && next === tab) { if (focus) checkReply(); return; }
    // While its message box is still there to take what was written in it.
    closeReplyBox(main);
    if (selected !== next?.chat) {
      draftStorage.flush(selected);
      // The model menu belongs to the session it was opened for. Left open, it would set the next one's.
      if (document.querySelector('#model-pop')) picker.close();
      document.querySelector('#ctx-pop')?.remove();   // and what fills its context is that session's
      CSS.highlights?.delete('quote-at');
    }
    thread?.follow.remember();
    if (next !== tab) find.close(false);
    tab = next;
    thread = null;
    selected = next?.chat;
    shownChats.set(main, selected);
    editor = lastField = null;
    main.replaceChildren();
    if (!next) return;
    if (selected !== 'new') await loadEvents(selected);
    if (tab === next) {
      paint(focus && workspace.activeChat() === selected);
      if (focus) checkReply();
    }
  }

  // files: what it made, path -> event. replies: its texts. placed: files with a small preview (thumbs.js).
  const newTurn = () => ({ files: new Map(), replies: [], placed: new Set(), answer: '', done: false });

  function makeThread(el, id) {
    if (!state.unfolded.has(id)) state.unfolded.set(id, new Map());
    const th = { el, id, requests: new Map(), turn: newTurn() };
    th.steps = createSteps({ list: el, opened: state.unfolded.get(id), rel: (text) => rel(th, text) });
    th.follow = createFollow({ list: el, button: $('#to-end'), steps: th.steps, view: tab });
    return th;
  }

  // Show paths inside the conversation's folder relative to it.
  function rel(th, p) {
    const t = state.tasks.get(th.id);
    if (!p || !t) return p || '';
    const root = t.cwd.endsWith('/') ? t.cwd : t.cwd + '/';
    // macOS CLIs report realpaths: /var, /tmp and /etc live under /private.
    return p.split('/private' + root).join('').split(root).join('');
  }

  function renderConvMain() {
    const id = selected;
    const t = id === 'new' ? null : state.tasks.get(id);
    if (!id || (id !== 'new' && !t)) return;


    const p = !t && library.project(state.newConv.projectId);
    if (p) {
      thread = null;
      main.innerHTML = projects.pageHtml(p, composerHtml());
      scopeIds();
      projects.mount(main.firstElementChild);
      mountComposer(null);
      return;
    }
    if (!t) {
      thread = null;
      main.innerHTML = `
        <div class="chat-head">
          <h1>${esc(state.newConv.title || 'New session')}</h1>
          <select id="ch-project" aria-label="Project">${library.options(state.newConv.projectId)}</select>
          <button class="btn small" id="session-options" title="Title, model, worktree and folders">Session options</button>
        </div>
        <div class="session-start">
          <div class="session-welcome">
            <h2>What can I help with?</h2>
            ${composerHtml()}
            <div class="suggest">${SUGGESTIONS.map((s, i) => `<button data-sg="${i}" title="${esc(s.text)}">${esc(s.label)}</button>`).join('')}</div>
          </div>
        </div>`;
      scopeIds();
      $('#ch-project').onchange = (e) => chooseProject(e.target.value || null);
      $('#session-options').onclick = () => sessionOptions(state.newConv);
      $$('[data-sg]', main).forEach((b) => {
        b.onclick = () => {
          const s = SUGGESTIONS[+b.dataset.sg];
          const input = $('#composer [data-input]');
          input.value = input.value ? input.value + '\n' + s.text : s.text;
          input.dispatchEvent(new Event('input'));
          input.focus();
        };
      });
      mountComposer(null);
      return;
    }

    main.innerHTML = `${headHtml(t)}${WRAP}${t.worktree?.removed ? '<p class="muted worktree-archived">The worktree was moved to Trash. This conversation is available for reference.</p>' : composerHtml()}`;
    scopeIds();
    wireHead(t.id);
    drawTimeline(t);
    updateComposer = mountComposer(t);
  }

  const WRAP = `<div class="timeline-wrap"><div class="timeline chat-timeline" id="chat-timeline"></div><nav class="turn-marks" id="turn-marks" aria-label="Your messages" hidden></nav><button class="to-end" id="to-end" hidden>${uiIcon('down')}</button></div>`;

  // Title, buttons and the line of facts below them.
  function headHtml(t) {
    const busy = isBusy(t);
    const folderName = t.cwd.split('/').filter(Boolean).pop() || t.cwd;
    const action = (id, icon, label, on) => `<button class="icon-btn" id="${id}" title="${label}" aria-label="${label}" ${on ? '' : 'disabled'}>${uiIcon(icon)}</button>`;
    return `
      <div class="chat-head">
        ${t.archived ? `<h1 class="archived" title="${esc(t.title)}"><span>${esc(t.title)}</span><span class="archived-pill">${uiIcon('archive')}Archived</span></h1>`
          : `<h1 title="${esc(t.title)}">${esc(t.title)}</h1>`}
        ${t.status === 'waiting' ? '<span class="status-pill waiting">needs you</span>' : ''}
        <span class="chat-actions">
          ${t.archived ? `<button class="btn small" id="c-archive" title="Move back to the session list">${uiIcon('restore')}Restore</button>` : action('c-archive', 'archive', 'Archive', !busy)}
          ${action('c-del', 'trash', 'Delete…', !busy || t.status === 'queued')}
        </span>
      </div>
      <div class="chat-facts">
        ${agentMark(t.agent, agentLabel(t.agent) + (t.model ? ' · ' + esc(t.model) : ''))}
        <button class="btn small ghost session-project" title="${t.projectId || t.hadProject ? 'Edit session' : 'Edit session or put it in a project'}">${esc(library.project(t.projectId)?.name || 'No project')}</button>
        ${t.worktree && !t.worktree.removed ? treeButton(t, state.trees.get(t.id))
          : t.worktreeBranch ? `<span class="branch">⑂ ${esc(t.worktreeBranch)}</span>` : ''}
        ${t.worktree?.removed ? '<span>Worktree removed</span>' : `<span class="link" id="c-cwd" title="${esc(t.cwd)}">📁 ${t.ownFolder ? (t.projectId ? 'Separate folder' : 'Session files') : esc(folderName)}</span>`}
        <div class="session-tokens" id="session-tokens" hidden></div>
        ${t.background && !busy ? `<span class="left-running" title="${esc(t.background.join('\n'))}"><span class="dot running"></span>Running in the background</span>`
          : t.live || busy || t.worktree?.removed ? '' : '<span title="The agent process stopped to save memory. Your next message continues the conversation.">○ Asleep</span>'}
      </div>`;
  }

  function wireHead(id) {
    const now = () => state.tasks.get(id);
    main.headDrawn = headHtml(now());
    $('.session-project', main).onclick = () => library.editSession(now());
    if ($('#c-cwd')) $('#c-cwd').onclick = () => attempt(() => api.openPath(now().cwd));
    if ($('#review-worktree')) $('#review-worktree').onclick = () => reviewChanges(now());
    $('#c-archive').onclick = async () => {
      const t = now();
      if (!t.archived && !stopsWork(t)) return;
      // Out of sight, what waits there would wait unseen.
      if (!t.archived && t.pending?.length && !confirm(`${t.pending.length === 1 ? 'A message is' : `${t.pending.length} messages are`} still waiting to be sent in this conversation. Archive it anyway? ${t.pending.length === 1 ? 'It stays' : 'They stay'} there for when you open it again.`)) return;
      const saved = await attempt(() => api.tasks.update(t.id, { archived: !t.archived }));
      if (!saved) return;
      if (!saved.archived) { toast('Back in the session list.'); return; }
      // You are done with it, so its tab goes too. Search and the project's page still open it.
      const reopen = workspace.closeChat(t.id);
      toast(`“${saved.title}” archived`, false, async () => {
        if (await attempt(() => api.tasks.update(t.id, { archived: false }))) reopen();
      });
    };
    $('#c-del').onclick = () => {
      const t = now();
      const kept = [...state.shelf.values()].filter((a) => a.sessionId === t.id).length;
      const confirmation = modal('Delete conversation?', `
      <p>“${esc(t.title)}” and its saved file versions will be deleted from Olympus. ${t.background ? ' What it left running is stopped.' : ''}${t.pending?.length ? ` ${t.pending.length === 1 ? 'The message waiting to be sent is' : `The ${t.pending.length} messages waiting to be sent are`} deleted too.` : ''} This cannot be undone.</p>
      <p class="muted">Attachments go to the Trash.${t.worktree?.removed ? '' : ` Files in <code>${esc(tilde(t.cwd))}</code> are kept.`} ${agentLabel(t.agent)}’s own transcript stays on this computer, where search can find it outside Olympus.${t.archived ? '' : ' To only clear it from the sidebar, archive it instead.'}${kept ? ` ${kept === 1 ? 'Its document' : `Its ${kept} documents`} in Artifacts will stay, with every version.` : ''}</p>
      <div data-affected></div>`, {
        okLabel: 'Delete', danger: true,
        onOk: async back => (await attempt(async () => {
          await api.tasks.remove(t.id, workspace.keep(t.id), !!$('[data-forget]', back)?.checked);
          return true;
        })) === true,
      });
      attempt(() => api.memory.affected(t.id)).then(rows => {
        if (!rows?.length || !confirmation.isConnected) return;
        $('[data-affected]', confirmation).innerHTML = `<label class="field check">
          <input type="checkbox" data-forget><span>Also delete these saved memories (${rows.length})</span></label>
          <ul class="memory-affected">${rows.map(r => '<li>' + esc(r.heading) + '</li>').join('')}</ul>`;
      });
    };
    updateTokens = mountSessionTokens($('#session-tokens'));
    updateTokens(now());
  }

  function drawTimeline(t) {
    thread = makeThread($('#chat-timeline'), t.id);
    thread.el.addEventListener('scrollend', checkReply);
    thread.el.dataset.memoryTask = t.id;
    thread.files = filesKey(t);
    thread.el.oncontextmenu = (e) => {
      const card = e.target.closest('[data-rel]');
      if (card) return workspace.fileMenu(e, t.id, card.dataset.rel, card.dataset.outputSeq);
      const sent = e.target.closest('.bubble .file-chip[data-kind=image]');
      if (sent) return workspace.fileMenu(e, t.id, sent.dataset.file);
      // A message or a reply, to come back to from a note. Not while text is selected: that is for copying.
      const message = e.target.closest('.ev.user, .ev.text, .ev.result');
      const seq = Number(message?.dataset.key?.match(/^e(\d+)$/)?.[1]);
      if (seq && !String(getSelection()).trim()) menu(e, [['Copy Link to Message', () => notes.links.copy({ kind: 'session', id: t.id, at: seq })]]);
    };
    thread.refreshMarks = turnMarks(thread.el, $('#turn-marks'));
    renderTimeline(thread);
  }
  const filesKey = (t) => (t.chatFiles || []).join();

  // The session's state changed. What you are writing, selecting or reading stays as it is: only the
  // head is drawn again, and the timeline when other files are shown in it.
  function patch(t) {
    if (main.headDrawn !== headHtml(t)) {
      const box = document.createElement('div');
      box.innerHTML = headHtml(t);
      scopeIds(box);
      for (const part of ['.chat-head', '.chat-facts']) main.querySelector(part).replaceWith(box.querySelector(part));
      wireHead(t.id);
    }
    if (thread.files !== filesKey(t) || (thread.held && !isBusy(t))) {
      thread.follow.remember();
      clearTimeout(thread.tick);
      const box = document.createElement('div');
      box.innerHTML = WRAP;
      scopeIds(box);
      main.querySelector('.timeline-wrap').replaceWith(box.firstElementChild);
      drawTimeline(t);
      thread.follow.restore();
      thread.refreshMarks();
      find.refresh();
    }
    updateComposer?.(t);
    updateTokens(t);
    updateWorking(thread);
    refreshRequestCards(thread);
  }

  async function reviewChanges(t) {
    const review = await attempt(() => api.tasks.worktree(t.id, 'review'));
    const current = state.tasks.get(t.id);
    if (!review || !current || selected !== t.id || current.worktree.removed) return;
    refreshTree(t.id);
    const { branch, target, source } = current.worktree;
    const { files, changes } = review;
    const busy = isBusy(current) || current.pending.length;
    const waiting = busy ? 'Finish the current turn and queued messages first.' : '';
    const done = review.merged && !changes;   // nothing here that is not in the target
    const reason = waiting || review.blocked;
    const summary = done ? (review.untouched ? 'No changes in this worktree' : `Everything is merged into ${target}`)
      : `${files.length} file${files.length === 1 ? '' : 's'} changed · ${changes ? 'not committed yet' : 'committed'}`;
    const note = done ? waiting || 'Clean up moves this folder to the Trash to free disk space. The conversation stays, but you can only read it after that.'
      : reason || `Can merge into ${target} without conflicts.`;
    const m = modal('Review changes', `
      <p class="tree-summary">${esc(summary)}</p>
      <p class="tree-note ${done ? '' : reason ? 'blocked' : 'fine'}">${esc(note)}</p>
      ${files.length ? `<div class="file-list">${fileList(review)}</div>` : ''}
      <div class="hint tree-where"><span>${esc(branch)} → ${esc(target || 'detached HEAD')}</span><span>${esc(tilde(source))}</span></div>`, { okLabel: 'Close' });
    $('.modal', m).classList.add('worktree-review');
    $('[data-x]', m).remove();
    $('[data-ok]', m).className = 'btn ghost';
    if (done) $('.foot', m).insertAdjacentHTML('beforeend', `<button class="btn primary" data-discard ${busy ? 'disabled' : ''}>Clean up…</button>`);
    else {
      $('.foot', m).insertAdjacentHTML('afterbegin', `<button class="btn danger" data-discard ${busy ? 'disabled' : ''}>Discard…</button>`);
      $('.foot', m).insertAdjacentHTML('beforeend', `<button class="btn primary" data-merge ${reason ? 'disabled' : ''}>${changes ? 'Commit &amp; merge…' : 'Merge…'}</button>`);
    }
    const apply = async (action, question) => {
      // Merging or discarding ends the agent of this session, and what it left running in the background.
      if (!stopsWork(state.tasks.get(t.id)) || !confirm(question)) return;
      $$('button', m).forEach((b) => { b.disabled = true; });
      const result = await attempt(() => api.tasks.worktree(t.id, action, review.token));
      m.remove();
      if (result) toast(result);
      refreshTrees(true);   // the others now compare with a newer target
    };
    if (!done) $('[data-merge]', m).onclick = () => apply(changes ? 'commit-merge' : 'merge',
      (changes ? `Commit all ${files.length} listed files, including new ones, to ${branch} and merge into ${target}?` : `Merge ${branch} into ${target}?`) +
      '\n\nThe worktree stays available. Nothing will be pushed.');
    $('[data-discard]', m).onclick = () => apply('discard', done
      ? `Move this worktree to the Trash?\n\n${current.worktree.root}\n\nAll of its changes are in ${target}. Files Git ignores, such as installed packages, go with it. The conversation will become read-only.`
      : `Move this entire worktree to Trash, including uncommitted and ignored files?\n\n${current.worktree.root}\n\n` +
        'The conversation will become read-only. Unmerged branches are kept. Merged branches may be deleted.');
    $('[data-ok]', m).focus();
  }

  // ---------- composer: message, attachments, folders, permissions ----------

  function composerHtml() {
    return `
      <div class="mem-notice" hidden></div>
      <div class="composer2" id="composer">
        <div class="pending"></div>
        <div class="att-chips"></div>
        <div class="extra-folders"></div>
        <div class="draft-editor">
          <div class="draft-parts"></div>
          <textarea rows="1" data-input></textarea>
        </div>
        <div class="tools">
          <button class="icon-btn" data-attach title="Attach files. You can also drop or paste them.">＋</button>
          <span class="folder-btn" data-folder></span>
          <button class="icon-btn mem-trigger" data-memory title="Memory for this message" aria-label="Memory for this message">${uiIcon('memory')}</button>
          <span class="spacer"></span>
          ${steerButton('data-steer', 'Send to the running task now')}
          <button class="send-btn" data-send disabled></button>
        </div>
        <div class="composer-settings">
          <button class="model-btn" data-model aria-haspopup="listbox" title="Model, effort and speed"></button>
          <span class="spacer"></span>
          <span class="level-pick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5.5c0 4.4 3 7.6 7 9.5 4-1.9 7-5.1 7-9.5V6Z"/></svg>
            <select class="level-select" data-level aria-label="Permissions">${permissionOptions()}</select></span>
          <button class="ctx-ring" data-context hidden></button>
        </div>
        <input type="file" multiple hidden data-file>
      </div>`;
  }

  function steerButton(attr, label) {
    const mac = state.info.platform === 'darwin';
    const title = `${label} · ${mac ? '⌘' : 'Ctrl'} Enter`;
    return `<button class="steer-btn" ${attr} hidden title="${title}" aria-label="${title}">${uiIcon('send')}<kbd>${mac ? '⌘↵' : 'Ctrl ↵'}</kbd></button>`;
  }

  function composerKey() { return selected === 'new' ? draftKey(state.newConv.projectId) : selected; }
  function draftField() { return lastField?.isConnected ? lastField : $('#composer [data-input]'); }

  function paintActions(key) {
    const btn = $('#composer [data-steer]');
    if (!btn || composerKey() !== key) return;
    const task = state.tasks.get(key);
    const draft = editor.hasText() || !!state.attach.get(key)?.length;
    paintSend($('#composer [data-send]'), task, draft, sending.has(key));
    // ⌘↵ sends what you wrote to the running turn, or the first queued message when the box is empty.
    // Only the one it would send shows the key.
    const steer = task?.status === 'running' && !sending.has(key);
    btn.hidden = !steer || !draft;
    const next = $('#composer [data-promote]');
    if (next) next.hidden = !steer || draft;
  }

  // The same control queues a draft or stops the current turn when empty.
  function paintSend(btn, task, draft, sendingNow) {
    const icon = !isBusy(task) ? 'send' : draft ? 'queue' : 'stop';
    let label = icon === 'queue' ? 'Queue · Enter' : 'Send · Enter';
    if (icon === 'stop') label = task.status === 'queued' ? 'Cancel queued turn · Esc' : 'Stop this turn · Esc';
    if (sendingNow) label = task ? 'Sending…' : 'Starting…';
    const stopping = icon === 'stop' && task.status === 'stopping';
    btn.disabled = sendingNow || stopping || (icon === 'send' && !draft);
    btn.classList.toggle('sending', sendingNow);
    btn.title = btn.ariaLabel = stopping ? 'Stopping…' : label;
    if (btn.dataset.icon !== icon) {
      btn.dataset.icon = icon;
      btn.innerHTML = icon === 'stop' ? '' : uiIcon(icon);
    }
  }

  // Returns a function that takes over the session's new state.
  function mountComposer(t) {
    const root = $('#composer');
    if (!root) return null;
    const key = composerKey();
    const nc = state.newConv;
    const input = $('[data-input]', root);
    lastField = input;
    root.addEventListener('focusin', e => { if (e.target.matches('textarea')) lastField = e.target; });
    root.addEventListener('focusout', e => {
      if (!root.contains(e.relatedTarget)) draftStorage.flush(key);
    });
    const draft = editor = mountDraft(root, state.drafts.get(key), value => {
      if (value) state.drafts.set(key, value);
      else state.drafts.delete(key);
      draftStorage.changed(key);
      paintActions(key);
    }, (chip, el) => editReply(key, chip, el), markQuote);

    let session = t || nc;
    const paintNotice = () => {
      const notice = state.memoryNotices.get(key);
      if (!notice) return;
      const box = root.previousElementSibling;   // the tab showing above the message box
      const pending = notice.result === 'pending';
      const hide = () => { box.hidden = true; state.memoryNotices.delete(key); };
      box.hidden = false;
      box.innerHTML = `<span>${pending ? 'Memory suggestion' : 'Memory saved'}</span>
        <button data-view-memory>${pending ? 'Review' : 'View'}</button>
        ${pending ? '' : '<button data-undo-memory>Undo</button>'}
        <button data-hide-memory aria-label="Dismiss">×</button>`;
      // In a dialog over the chat. Closed without a decision, the line stays; handled, it goes (onChange).
      $('[data-view-memory]', box).onclick = () => attempt(() => chatMemory({
        task: session, notice, modal, toast, place: library.project(notice.scope)?.name || 'Personal',
        closed: () => { if (!$('.modal-back')) draftField()?.focus({ preventScroll: true }); },
      }));
      $('[data-hide-memory]', box).onclick = hide;
      if (!pending) $('[data-undo-memory]', box).onclick = async () => {
        const changed = await attempt(() => api.memory.change(notice.scope, notice.stamp, { op: 'undo' }));
        if (changed) { hide(); toast('Memory save undone'); }
      };
    };
    paintNotice();
    const mem = $('[data-memory]', root);
    mem.dataset.scope = session.projectId || 'user';
    mem.classList.toggle('has-choice', state.memoryPicks.has(key));
    mem.onclick = () => {
      mem.classList.remove('has-update');
      memoryDialog({
        task:session, choices:state.memoryPicks.get(key), draft:draft.text(), modal, manage:openMemory, toast,
        apply: picks => {
          if (Object.keys(picks).length) state.memoryPicks.set(key,picks);
          else state.memoryPicks.delete(key);
          draftStorage.changed(key);
          mem.classList.toggle('has-choice',state.memoryPicks.has(key));
        },
      });
    };
    const level = $('[data-level]', root);
    let busy = isBusy(t);
    const paintLevel = () => {
      const locked = busy && t.status !== 'queued';
      level.value = session.autonomy;
      level.title = AUTONOMY[session.autonomy].hint;
      level.disabled = locked && session.autonomy === 'read';
      $('option[value=read]', level).disabled = locked;
    };
    paintLevel();

    $('[data-context]', root).onclick = (e) => { e.stopPropagation(); if (t) showContext(e.currentTarget, t.id); };

    // Model, effort, Ultracode and Fast in one picker. A session keeps its provider.
    const modelBtn = $('[data-model]', root);
    const modelValue = () => {
      // The new-session draft can be replaced while the picker is open (e.g. projects reloading).
      const s = t ? state.tasks.get(t.id) || t : state.newConv;
      return { agent: s.agent, model: s.model || '', effort: s.effort || '', fast: !!s.fast, fastTier: s.fastTier || '', ultracode: !!s.ultracode, fastState: s.fastState || null };
    };
    // Paint the button that is on screen now: the composer may have been rebuilt while the picker was open.
    const paintModel = () => {
      const btn = composerKey() === key ? $('#composer [data-model]') : null;
      if (btn) btn.innerHTML = picker.buttonHtml(modelValue());
      refreshComposer(key);
    };
    modelBtn.onclick = (e) => {
      e.stopPropagation();
      picker.open(modelBtn, {
        value: modelValue(),
        locked: !!t,
        onChange: async (v) => {
          if (composerKey() !== key) { picker.close(); return false; }   // this pane shows another session now
          if (!t) {
            const draft = state.newConv;
            Object.assign(draft, { agent: v.agent, model: v.model, effort: v.effort, fast: v.fast, fastTier: v.fastTier, ultracode: v.ultracode });
            rememberModel(draft);
            paintModel();
            return true;
          }
          const r = await attempt(() => api.tasks.configure(t.id, { model: v.model, effort: v.effort, fast: v.fast, fastTier: v.fastTier, ultracode: v.ultracode }));
          if (r) { state.tasks.set(r.id, r); paintModel(); }
          return !!r;
        },
      });
    };
    // Show model names once the catalogs are known.
    if (!picker.models(modelValue().agent).length) picker.load(modelValue().agent).then(() => { if (modelBtn.isConnected) paintModel(); });

    const updateFolders = async (addDirs) => {
      if (t) { if (stopsWork(t)) await attempt(() => api.tasks.update(t.id, { addDirs })); }
      else { nc.addDirs = addDirs; paintFolders(); }
    };
    const paintFolders = () => {
      const fb = $('[data-folder]', root);
      const cwd = t ? '' : nc.cwd;
      const name = cwd ? ((nc.worktreeMode || state.settings.worktreeMode) === 'always' ? '⑂ ' + (nc.branch || 'New worktree') : cwd.split('/').filter(Boolean).pop() || cwd)
        : !t && nc.projectId ? 'Separate folder' : '';
      const hint = t ? 'Add a folder to this session. The original working folder and attachments stay in place.'
        : cwd || 'New folder in ' + tilde(state.settings.taskRoot) + '. Click to choose a working folder.';
      const reset = !t && nc.folderMode !== 'default'
        ? library.project(nc.projectId)?.cwd ? 'Use project folder' : 'Use a separate session folder' : '';
      fb.innerHTML = `<button class="${name ? 'btn small ghost' : 'icon-btn'}" data-pick title="${esc(hint)}" ${name ? '' : 'aria-label="Add folder"'} ${busy ? 'disabled' : ''}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a1 1 0 0 1 1-1h6l3 3h7a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Zm0 3h18"/></svg>
        ${name ? `<span>${esc(name)}</span>` : ''}</button>${reset ? `<button class="x" data-clear title="${reset}" aria-label="${reset}">×</button>` : ''}`;
      $('[data-pick]', fb).onclick = async () => {
        const p = await attempt(() => api.pickFolder(cwd || undefined));
        if (!p || !root.isConnected) return;
        if (t) {
          if (p === t.cwd || t.addDirs.includes(p)) return toast('This folder is already available.');
          return updateFolders([...t.addDirs, p]);
        }
        setFolder(nc, p);
        paintFolders();
      };
      const clr = $('[data-clear]', fb);
      if (clr) clr.onclick = () => { setFolder(nc); nc.worktreeMode = ''; nc.branch = ''; paintFolders(); };
      const folders = $('.extra-folders', root);
      folders.innerHTML = session.addDirs.map((dir, i) => `<span class="chip" title="${esc(dir)}">
        <span>${esc(dir.split('/').filter(Boolean).pop() || dir)}</span><button data-remove-dir="${i}" title="Remove folder from session" ${busy ? 'disabled' : ''}>×</button></span>`).join('');
      folders.onclick = (e) => {
        const i = e.target.dataset.removeDir;
        if (i !== undefined) updateFolders(session.addDirs.filter((_, j) => j !== +i));
      };
    };

    level.onchange = async () => {
      const lv = level.value;
      if (lv === 'full' && t && !confirm('Full access turns off permission checks and the sandbox. Continue?')) { level.value = t.autonomy; return; }
      if (!t) { nc.autonomy = lv; level.title = AUTONOMY[lv].hint; return; }
      if ((lv === 'read' || t.autonomy === 'read') && !stopsWork(t)) { level.value = t.autonomy; return; }
      level.disabled = true;
      const result = await attempt(() => api.tasks.setAutonomy(t.id, lv));
      if (!result) { level.value = t.autonomy; level.disabled = false; }
    };

    const fileInput = $('[data-file]', root);
    $('[data-attach]', root).onclick = () => fileInput.click();
    fileInput.onchange = () => { addFiles(key, [...fileInput.files]); fileInput.value = ''; };
    input.onpaste = $('.draft-parts', root).onpaste = (e) => {
      // A background pane may receive paste without a preceding focusin.
      if (e.target.matches('textarea')) lastField = e.target;
      const files = [...(e.clipboardData?.files || [])];
      const text = files.length ? '' : e.clipboardData?.getData('text/plain') || '';
      if (files.length) { e.preventDefault(); addFiles(key, files); }
      else if (text.length > PASTE_CHARS || lineCount(text) > PASTE_LINES) {
        e.preventDefault();
        addFiles(key, [new File([text], 'Pasted text.txt', { type: 'text/plain' })], text);
      }
    };

    const sendBtn = $('[data-send]', root);
    const send = async (steer = false) => {
      const text = draft.text();
      const atts = [...(state.attach.get(key) || [])];
      const current = state.tasks.get(key);
      const midTurn = steer && isBusy(current);
      const pendingId = midTurn && !text && !atts.length ? current.pending?.[0]?.id : undefined;
      if (sending.has(key) || (!text && !atts.length && !pendingId)) return;
      if (midTurn && current.status !== 'running') {
        toast({ waiting: 'Answer the request above first.', stopping: 'This turn is stopping. Press Enter to queue.' }[current.status]
          || 'No turn is running yet. Press Enter to queue.');
        return;
      }
      if (!t && nc.autonomy === 'full' && !confirm('Full access turns off all permission checks and the sandbox. Start anyway?')) return;
      if (atts.some(a => a.missing)) return toast('A pasted attachment is missing. Remove it and attach it again.', true);
      const payload = atts.map(({ name, path, data, stamp }) => (path ? { name, path, stamp } : { name, data }));
      draftStorage.flush(key);
      sending.add(key);
      if (t && (midTurn || !isBusy(current))) justSent.add(key);
      refreshComposer(key);
      const memory = state.memoryPicks.get(key);
      const r = midTurn
        ? await attempt(() => api.tasks.steer(key, { turn: current.turns, text, attachments: payload, pendingId, memory }))
        : t ? await attempt(() => api.tasks.send(t.id, text, payload, memory))
        : await attempt(() => api.tasks.create({ ...nc, prompt: text, attachments: payload, memory }));
      sending.delete(key);
      if (!r || r.status === 'queued') justSent.delete(key);   // it waits above the message box
      refreshComposer(key);
      // A status update can replace the composer while the IPC request is in flight.
      const active = composerKey() === key && $('#composer [data-input]');
      if (!r) { if (active) active.focus(); return; }
      if (!pendingId) {
        state.memoryPicks.delete(key);
        if (active) $('#composer [data-memory]')?.classList.remove('has-choice');
      }
      draftStorage.forget(key);
      state.drafts.delete(key);
      for (const a of atts) if (a.thumb) URL.revokeObjectURL(a.thumb);
      const remaining = (state.attach.get(key) || []).filter((a) => !atts.includes(a));
      if (remaining.length) state.attach.set(key, remaining);
      else state.attach.delete(key);
      if (active) editor.clear();
      if (remaining.length) draftStorage.changed(key, true);
      else if (!active) library.draftChanged(key);
      renderAttachChips(key);
      if (!t) {
        state.newSessions.delete(nc.projectId);
        state.tasks.set(r.id, r);
        if (nc === state.newConv) {
          state.newConv = makeDraft(nc.projectId);
        }
        workspace.started(nc.projectId, r);
        library.reveal(nc.projectId);
      } else if (active && state.view === 'chat' && workspace.activeChat() === selected && !$('.modal-back')) active.focus();
    };
    sendBtn.onclick = async e => {
      if (sendBtn.dataset.icon !== 'stop') return send();
      // A double click on Queue must not stop the turn as the draft clears.
      if (e.detail > 1 || !isBusy(state.tasks.get(key))) return;
      sendBtn.disabled = true;
      await attempt(() => api.tasks.stop(key));
      if (sendBtn.isConnected) paintActions(key);
    };
    $('[data-steer]', root).onclick = () => send(true);
    $('.pending', root).onclick = (e) => { if (e.target.closest('[data-promote]')) send(true); };
    input.onkeydown = $('.draft-parts', root).onkeydown = (e) => {
      if (!e.target.matches('textarea') || e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!e.repeat) send(state.info.platform === 'darwin' ? e.metaKey : e.ctrlKey);
    };

    renderAttachChips(key);
    paintFolders();
    paintModel();
    if (takeFocus && state.view === 'chat' && !$('.modal-back') && document.activeElement !== $('#session-search')) input.focus({ preventScroll: true });
    return (next) => {
      t = session = next;
      busy = isBusy(t);
      mem.dataset.scope = t.projectId || 'user';
      paintNotice();
      paintLevel();
      paintFolders();
      paintModel();
    };
  }

  // Update placeholder, hint and the queued messages without touching what is being typed.
  function refreshComposer(key) {
    const root = $('#composer');
    if (!root || composerKey() !== key) return;
    const input = $('[data-input]', root);
    const t = state.tasks.get(key);
    const who = agentLabel(t ? t.agent : state.newConv.agent);
    const busy = isBusy(t);
    const p = !t && library.project(state.newConv.projectId);
    input.placeholder = busy ? 'Queue a message…' : p ? `New session in ${p.name}` : `Message ${who}…`;
    input.disabled = $('[data-attach]', root).disabled = sending.has(key);
    for (const control of $$('.draft-parts button, .att-chip button', root)) control.disabled = input.disabled;
    paintContext(root, t);
    const pend = $('.pending', root);
    const items = t?.pending || [];
    // Held: written before a Stop or an error. It goes when you send it; what you write now goes first.
    // As the main process counts it: the one you sent now is not held, also while it waits for a folder.
    const isHeld = (p) => !!t?.heldAt && p.t <= t.heldAt && p.id !== t.sendNow;
    const held = items.filter(isHeld).length;
    const queue = items.length ? `<div class="pending-head">Queued (${items.length})${held ? ` <span class="held-note" title="Held after ${t.status === 'failed' ? 'an error' : 'Stop'}: these go only when you send them. What you write now goes first.">· ${held} held</span>` : ''}</div>` + items.map((p, i) => `
      <div class="pending-item${isHeld(p) ? ' held' : ''}" data-pid="${p.id}">
        <button class="ptext" title="Edit">${esc(p.text || '')}${p.files?.length ? ` <span class="muted">+${p.files.length} file${p.files.length > 1 ? 's' : ''}</span>` : ''}</button>
        ${!busy ? '<button class="btn small" data-now>Send now</button>' : i ? '' : steerButton('data-promote', 'Send this to the running task now')}
        <button class="x" title="Remove from queue">×</button>
      </div>`).join('') : '';
    if (pend.drawn !== queue) pend.drawn = pend.innerHTML = queue;   // leave it alone while you click
    $$('.pending-item', pend).forEach((el) => {
      $('.x', el).onclick = () => attempt(() => api.tasks.removePending(key, el.dataset.pid));
      $('.ptext', el).onclick = () => editPending(key, el.dataset.pid);
      const now = $('[data-now]', el);
      if (now) now.onclick = () => attempt(() => api.tasks.sendPendingNow(key, el.dataset.pid));
    });
    paintActions(key);
  }

  // Out of the queue and back into the message box, with its files.
  async function editPending(key, pid) {
    if (sending.has(key)) return;
    const msg = await attempt(() => api.tasks.removePending(key, pid));
    if (!msg) return;
    for (const f of msg.files) {
      const bytes = kindOf(f.name) === 'image' && await api.preview.bytes(key, '__uploads/' + f.name).catch(() => null);
      if (bytes) f.thumb = URL.createObjectURL(new Blob([bytes]));
    }
    if (msg.files.length) state.attach.set(key, [...msg.files, ...(state.attach.get(key) || [])]);
    if (msg.memory) state.memoryPicks.set(key, { ...msg.memory, ...state.memoryPicks.get(key) });
    if (composerKey() === key && $('#composer')) {
      editor.restore(msg.text);
      renderAttachChips(key);
      $('#composer [data-memory]').classList.toggle('has-choice', state.memoryPicks.has(key));
    } else {
      const { parts, tail } = normalize(state.drafts.get(key));
      const back = fromText(msg.text);
      state.drafts.set(key, { parts: [...back.parts, ...parts], tail: [back.rest, tail].filter(s => s.trim()).join('\n\n') });
    }
    draftStorage.changed(key, true);
  }

  // ---------- attachments ----------

  // A longer paste becomes an attachment, so it does not bury the message.
  const PASTE_CHARS = 2000;
  const PASTE_LINES = 40;
  const lineCount = (text) => text.trimEnd().split('\n').length;

  // pasted: the text of a long paste, kept so it can go back into the message.
  async function addFiles(key, files, pasted) {
    const added = [];
    for (const f of files) {
      const p = api.pathForFile(f);
      const item = { name: f.name || `pasted-${Date.now()}.png`, size: f.size, type: f.type, text: pasted };
      if (p) item.path = p;
      else {
        if (f.size > 25 * 1024 * 1024) { toast(`${item.name} is too large to paste. Drop it from Finder instead.`, true); continue; }
        item.data = await new Promise((resolve) => {
          const r = new FileReader();
          r.onerror = r.onabort = () => resolve(null);
          r.onload = () => resolve(String(r.result).split(',')[1] || '');
          r.readAsDataURL(f);
        });
        if (item.data === null) { toast('Unable to read ' + item.name, true); continue; }
      }
      if (f.type.startsWith('image/')) item.thumb = URL.createObjectURL(f);
      if (!p && !pasted) item.blob = crypto.randomUUID();
      added.push(item);
    }
    state.attach.set(key, [...(state.attach.get(key) || []), ...added]);
    draftStorage.changed(key, true);
    renderAttachChips(key);
    if (composerKey() === key && !$('.image-preview[open]')) draftField()?.focus();
  }

  function renderAttachChips(key) {
    const box = $('#composer .att-chips');
    if (!box || composerKey() !== key) return;
    paintActions(key);
    const list = state.attach.get(key) || [];
    const pastedSize = (text) => (lineCount(text) > 1 ? `${lineCount(text).toLocaleString()} lines` : `${text.length.toLocaleString()} characters`);
    box.innerHTML = list.map((a, i) => a.text ? `
      <span class="att-chip pasted" title="${esc(a.text.trim().split('\n').slice(0, 8).join('\n').slice(0, 500))}">
        <span class="ficon">${kindIcon(kindOf(a.name))}</span><span class="nm">Pasted text</span><span class="muted">${pastedSize(a.text)}</span>
        <button class="as-text" data-text="${i}" title="Put it in the message instead">Insert as text</button>
        <button class="x" data-i="${i}" title="Remove">×</button>
      </span>` : a.thumb ? `
      <span class="att-chip image-chip">
        <button class="att-preview" data-image="${i}" title="Preview ${esc(a.name)}" aria-label="Preview ${esc(a.name)}">
          <img src="${esc(a.thumb)}" alt=""><span class="nm">${esc(a.name)}</span><span class="muted">${bytes(a.size || 0)}</span>
        </button>
        <button class="x" data-i="${i}" title="Remove" aria-label="Remove ${esc(a.name)}">×</button>
      </span>` : `
      <span class="att-chip" title="${esc(a.path || a.name)}">
        <span class="ficon">${kindIcon(kindOf(a.name))}</span>
        <span class="nm">${esc(a.name)}</span><span class="muted">${bytes(a.size || 0)}</span>
        <button class="x" data-i="${i}" title="Remove">×</button>
      </span>`).join('');
    for (const button of $$('.att-preview', box)) {
      button.oncontextmenu = (e) => { const { thumb } = list[Number(button.dataset.image)]; menu(e, [['Copy image', () => workspace.copy(thumb)]]); };
      button.onclick = () => {
        if (sending.has(key)) return;
        const field = draftField();
        const index = $$('.draft-editor textarea', main).indexOf(field);
        const { selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
        const editorTop = field.closest('.draft-editor').scrollTop;
        showImagePreview({ api, menu }, list, list[Number(button.dataset.image)], () => {
          if (composerKey() !== key || state.view !== 'chat') return;
          const target = field.isConnected ? field : $$('.draft-editor textarea', main)[index] || $('#composer [data-input]');
          if (!target) return;
          target.focus({ preventScroll: true });
          target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
          target.scrollTop = scrollTop;
          target.closest('.draft-editor').scrollTop = editorTop;
        });
      };
    }
    $$('.x', box).forEach((b) => {
      b.onclick = () => {
        const [gone] = list.splice(+b.dataset.i, 1);
        if (gone?.thumb) URL.revokeObjectURL(gone.thumb);
        draftStorage.changed(key, true);
        renderAttachChips(key);
      };
    });
    $$('.as-text', box).forEach((b) => {
      b.onclick = () => {
        if (sending.has(key)) return;
        const input = draftField();
        const [item] = list.splice(+b.dataset.text, 1);
        input.setRangeText(item.text, input.selectionEnd, input.selectionEnd, 'end');
        input.dispatchEvent(new Event('input'));   // saves the draft and fits the height
        draftStorage.flush(key);
        renderAttachChips(key);
        input.focus();
      };
    });
  }

  // Drop files anywhere on the conversation to attach them.
  (function setupDrop() {
    // Not by counting what came in and what left: while an agent writes, the line under the pointer is drawn
    // again and its dragleave is never heard here, so the count stayed one too high and the frame stayed
    // on the conversation after the file had been taken away.
    let seen = 0, watch = null;
    const off = () => { main.classList.remove('dropping'); clearInterval(watch); watch = null; };
    const over = (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return false;
      seen = Date.now();
      if (!watch) {
        main.classList.add('dropping');
        // The drag left the window from a line that was drawn again that moment: nothing says so.
        // While a file is over the window the system keeps telling, also when it is held still.
        watch = setInterval(() => { if (Date.now() - seen > 2500) off(); }, 500);
      }
      return true;
    };
    main.addEventListener('dragenter', over);
    main.addEventListener('dragleave', (e) => { if (!main.contains(e.relatedTarget)) off(); });
    main.addEventListener('dragover', (e) => { if (over(e) || workspace.draggingFile()) e.preventDefault(); });
    // It went on to another part of the window.
    document.addEventListener('dragenter', (e) => { if (watch && !main.contains(e.target)) off(); }, true);
    main.addEventListener('drop', (e) => {
      off();
      if (workspace.dropFile(e, pane)) return;
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      addFiles(composerKey(), [...e.dataTransfer.files]);
    });
  })();

  // Append a quote after any replies in this pane's draft.
  main.addEventListener('olympus:remember', e => {
    const task = state.tasks.get(selected);
    if (task) saveSelection({ task, ...e.detail, modal, toast, project: library.project(task.projectId) });
  });
  main.addEventListener('olympus:quote', (e) => quoteIntoComposer(e.detail.text, null, e.detail));
  // Reply to a passage of the conversation or of a document, in a box beside it. at: { range, rect }.
  function quoteIntoComposer(text, item, at = {}) {
    const input = $('#composer [data-input]');
    if (!input || input.disabled) return;
    const key = composerKey();
    const source = item ? (item.rel.startsWith('__inline/') ? item.title : item.rel) : '';
    const range = at.range;
    // The draft it belongs to, also if another session is shown by the time the box closes.
    const box = editor;
    // Where in the conversation it is, for its chip to show again.
    const where = range && !source ? anchor(range, text) : null;
    openReplyBox({
      quote: text, source, range, toast, owner: main, ...replyTarget(key),
      anchor: () => (range?.startContainer.isConnected ? range.getBoundingClientRect() : at.rect),
      add: reply => box.add(text, source, reply, where),
      send: reply => sendReply(key, { text, source, reply }),
    });
  }
  // The passage a chip replies to, where it still is in the conversation shown. Not in a document.
  function quoteRange(chip) {
    return chip && !chip.source && thread?.el.isConnected ? findQuote(thread.el, chip.text, chip.at) : null;
  }
  // Marked while the pointer is on its chip. The reply box, while open, marks it itself.
  function markQuote(chip) {
    const shown = chip && !editor?.chipAt(chip)?.classList.contains('editing');
    const range = shown && CSS.highlights ? quoteRange(chip) : null;
    if (range) CSS.highlights.set('quote-at', new Highlight(range));
    else CSS.highlights?.delete('quote-at');
  }
  function replyTarget(key) {
    const t = state.tasks.get(key);
    return { agent: agentLabel(t ? t.agent : state.newConv.agent), canSend: !!t, busy: isBusy(t) };
  }
  // A chip in the message box, opened again from where it is.
  function editReply(key, chip, el) {
    const box = editor;
    markQuote(null);
    openReplyBox({
      quote: chip.text, source: chip.source, reply: chip.reply, chip: el, range: quoteRange(chip), toast, owner: main, ...replyTarget(key),
      anchor: () => (el.isConnected ? el.getBoundingClientRect() : null),
      keep: reply => box.update(chip, reply),
      remove: () => { box.remove(chip); draftField()?.focus({ preventScroll: true }); },
      send: async reply => {
        const ok = await sendReply(key, { ...chip, reply });
        if (ok) box.remove(chip);
        return ok;
      },
    });
  }
  // Just this reply. What else is in the message box stays there. A busy session queues it.
  async function sendReply(key, chip) {
    const t = state.tasks.get(key);
    if (!t || sending.has(key)) return false;
    const busy = isBusy(t);
    if (!busy) justSent.add(key);
    // keepDraft: the message box of this session still holds what was not sent.
    const r = await attempt(() => api.tasks.send(t.id, chipText(chip), [], undefined, true));
    if (!r || r.status === 'queued') justSent.delete(key);
    if (r && busy) toast('Queued. It is sent when the current turn ends.');
    refreshComposer(key);
    return !!r;
  }

  // ---------- timeline ----------

  // One event that cannot be drawn (a log of an older version, a field of an unexpected kind) is left out,
  // not the rest of the conversation after it.
  function drawEvent(th, ev, live) {
    try { appendEvent(th, ev, live); } catch (err) { console.warn('event not drawn:', ev?.kind, ev?.seq, err.message); }
  }

  function renderTimeline(th) {
    const el = th.el;
    el.innerHTML = '';
    th.deliveryOrder = new Map((state.tasks.get(th.id).chatFiles || []).map((seq, i) => [seq, i]));
    for (const ev of state.events.get(th.id) || []) {
      if (ev.kind === 'user' && !ev.steered) showFiles(th);
      drawEvent(th, ev, false);
    }
    // The last turn of a continued CLI session has no end of its own.
    if (th.imported) { th.imported = false; th.steps.finish(); }
    // While it works the cards of its last turn wait, also when that turn was over already (patch).
    th.held = isBusy(state.tasks.get(th.id)) && [...th.turn.files.values()].some((f) => th.deliveryOrder.has(f.seq));
    if (!isBusy(state.tasks.get(th.id))) showFiles(th);
    updateWorking(th);
  }

  function fileChip(th, f) {
    const k = kindOf(f);
    return `<button class="file-chip" data-file="${esc(f)}" data-kind="${k || ''}"><span class="ficon">${kindIcon(k)}</span>${esc(fileName(f))}</button>`;
  }

  function openFileChip(th, btn) {
    const t = state.tasks.get(th.id);
    if (btn.dataset.kind) workspace.fromChat(th.id, { rel: btn.dataset.file, kind: btn.dataset.kind, title: fileName(btn.dataset.file) });
    else if (t) api.openPath(fileOnDisk(t, btn.dataset.file));
  }

  // What the agent wrote. Diagrams in it are drawn where they are.
  function replyNode(th, ev, live) {
    const localFile = p => previewPath(state.tasks.get(th.id)?.cwd, p);
    const node = div('ev text', `<div class="md">${renderMarkdown(ev.text, localFile)}</div>`);
    const turn = th.turn;
    const card = path => {
      const file = localFile(path);
      if (!file) return null;
      turn.placed.add(file);
      return fileCard(th, turn, file);
    };
    showDocumentLinks(node.firstElementChild, { localFile, preview: card,
      open: (path, button) => workspace.openLink(th.id, path, button) });
    th.turn.answer = ev.text.trim();
    showMath(node.firstElementChild, (draw) => { th.follow.resize(node, draw, live ? node : null); find.refresh(); });
    showDiagrams(node.firstElementChild, {
      open: (block) => openBlock(th.id, block),
      resize: (figure, change) => { th.follow.resize(figure, change, live ? node : null); find.refresh(); },
    });
    showPages(node.firstElementChild, {
      open: (block) => openBlock(th.id, block), get: api.preview.thumb,
      file: async (block) => ({ id: th.id, rel: (await api.preview.inline(th.id, block.kind, block.code)).rel }),
    });
    fillSlots(node.firstElementChild, card, (p) => {
      const chip = div('', fileChip(th, p)).firstElementChild;
      chip.onclick = () => workspace.openLink(th.id, p, chip);
      return chip;
    });
    th.turn.replies.push(node);
    return node;
  }

  // A file this turn made: for thumbs.js.
  function fileCard(th, turn, file) {
    const title = fileName(file);
    const kind = kindOf(file);
    return {
      kind, title, rel: file, get: api.preview.thumb,
      file: () => ({ id: th.id, rel: file, v: turn.files.get(file)?.version }),
      open: () => workspace.fromChat(th.id, { rel: file, kind, title }),
    };
  }

  function outputCard(th, ev) {
    const label = ev.fileKind ? kindLabel(ev.fileKind) : ev.rel.split('.').pop().toUpperCase();
    const node = div('ev output-card', `
      <button class="artifact-card" data-rel="${esc(ev.rel)}" data-output-seq="${ev.seq}" title="${esc(ev.rel)}">
        <span class="art-ico">${kindIcon(ev.fileKind)}</span>
        <span class="art-text"><span class="art-name">${esc(ev.rel)}</span><span class="art-meta">${esc(label)} · ${ev.version > 1 ? `version ${ev.version}` : 'new'}</span></span>
        <span class="art-open">Open</span>
      </button>
      <button class="icon-btn art-keep">${uiIcon('keep')}</button>`);
    node.dataset.key = 'e' + ev.seq;
    node.firstElementChild.onclick = () => workspace.fromChat(th.id, { rel: ev.rel, kind: ev.fileKind, title: fileName(ev.rel) });
    workspace.bookmark(node.lastElementChild, th.id, ev.rel);
    return node;
  }

  // The main process validates delivery marks after the script-output scan.
  // Never infer delivery from a filename, extension or the number of files.
  function showFiles(th) {
    const { turn } = th;
    if (!turn.files.size) return;
    const visible = [...turn.files.values()].filter(file => th.deliveryOrder.has(file.seq))
      .sort((a, b) => th.deliveryOrder.get(a.seq) - th.deliveryOrder.get(b.seq));
    for (const file of visible) {
      // One that cannot be drawn (a record without its file name) is passed over, as an event is: the
      // rest of the conversation, and its message box after it, are still drawn.
      try { th.el.append(outputCard(th, file)); } catch (err) { console.warn('A file card could not be drawn.', err); continue; }
      // Office documents open externally, only on a user's click.
      if (file.fileKind) turn.preview ||= file;
    }
    const replies = turn.replies.filter((n) => n.parentElement === th.el);   // not the folded ones
    if (turn.done && replies.length) {
      const previewable = new Map(visible.filter(file => file.fileKind).map(file => [file.rel, file]));
      placeThumbs(replies.map((n) => n.firstElementChild), previewable, turn.placed, (file) => fileCard(th, turn, file));
    }
  }

  // Cards under a reply for the pieces of web pages it contains.
  function blockCards(th, blocks) {
    const wrap = div('block-cards', blocks.map((b, i) => `
      <button class="artifact-card" data-b="${i}">
        <span class="art-ico">${kindIcon(b.kind)}</span>
        <span class="art-text"><span class="art-name">${esc(b.title)}</span><span class="art-meta">${kindLabel(b.kind)} · click to preview</span></span>
      </button>`).join(''));
    $$('[data-b]', wrap).forEach((btn) => { btn.onclick = () => openBlock(th.id, blocks[+btn.dataset.b]); });
    return wrap;
  }

  async function openBlock(id, b, auto = false) {
    const r = await attempt(() => api.preview.inline(id, b.kind, b.code));
    if (r && thread?.id === id) workspace.fromChat(id, { rel: r.rel, kind: b.kind, title: b.title }, { auto });
  }

  function appendEvent(th, ev, live = true) {
    const el = th.el;
    if (!el?.isConnected) return;
    if (ev.seq) th.renderedThrough = ev.seq;
    const steps = th.steps;
    let node = null;
    let role = 'keep';   // what becomes of it when the turn ends (steps.js)
    let finished = false;
    if (th.imported && (ev.kind === 'user' || !ev.imported)) steps.finish();
    th.imported = !!ev.imported;
    switch (ev.kind) {
      case 'user':
        if (ev.steered) role = 'steer'; else { steps.startTurn(ev.t); th.turn = newTurn(); }
        node = div('ev user', `<div class="bubble">${ev.text ? renderMessage(ev.text) : ''}${ev.files?.length ? `<div class="bubble-files">${ev.files.map((f) => fileChip(th, f)).join('')}</div>` : ''}</div>`);
        if (ev.steered) node.title = 'Sent to the running turn';
        $$('.file-chip', node).forEach((b) => { b.onclick = () => openFileChip(th, b); });
        foldLong($('.bubble', node), ev.text, state.unfolded.get(th.id), ev.seq ? `bubble:${ev.seq}` : '');
        break;
      case 'text': {
        node = replyNode(th, ev, live);
        role = 'text';
        const blocks = pageBlocks(ev.text);
        if (blocks.length) {
          const pieces = blocks.filter((b) => !isPage(b.code));
          if (pieces.length) node.appendChild(blockCards(th, pieces));
          if (live) openBlock(th.id, blocks[blocks.length - 1], true);
        }
        break;
      }
      case 'tool':
        if (ev.name === 'AskUserQuestion') return;   // the question itself is shown
        // falls through
      case 'thinking': case 'raw':
        steps.addStep(ev); break;
      case 'file_change':
        steps.addStep(ev);
        if (live) workspace.refreshFiles();
        break;
      case 'tool_result':
        steps.result(ev); break;
      case 'artifact':
        th.turn.files.set(ev.rel, ev);
        return;
      case 'todo':
        if (live) workspace.refreshFiles();
        return;
      case 'usage':
        return;
      case 'result':
        if (ev.isError) {
          steps.stop();
          // Codex says what went wrong, and ends the turn with the same words: shown once.
          if (ev.text && th.turn.failed === ev.text) break;
          node = div('ev error', esc(ev.text || 'The agent reported an error.'));
          break;
        }
        finished = true;
        // Both CLIs repeat the final assistant message as the result; show it once.
        if (!ev.text || th.turn.answer === ev.text.trim()) break;
        node = replyNode(th, ev, live);
        break;
      case 'request':
        node = requestCard(th, ev);
        if (ev.requestKind !== 'question') role = 'aside';
        break;
      case 'request_resolved': {
        const card = th.requests.get(ev.id);
        if (card) { markResolved(card, ev); steps.answered(card, ev.t); }
        return;
      }
      case 'note':
        if (ev.imported) { steps.addStep({ ...ev, kind: 'raw' }); break; }   // a tool call from the CLI's transcript
        if (!ev.keep) role = 'aside';
        node = div('ev note', esc(ev.text)); break;
      case 'error':
        th.turn.failed = ev.text;
        node = div('ev error', esc(ev.text)); break;
      default:
        return;
    }
    if (node) {
      if (ev.seq && ['text', 'user', 'result'].includes(ev.kind)) node.dataset.eventSeq = ev.seq;
      if (ev.imported) node.classList.add('imported');
      steps.add(node, role, ev);
    }
    if (finished) th.turn.done = true;
    if (!live) { if (finished) steps.finish(ev.t); return; }
    if (finished) th.follow.during(() => steps.finish(ev.t));
    if (ev.kind === 'user') {
      const own = justSent.delete(th.id);
      // A message for the running turn belongs to what is already on screen.
      if (ev.steered) { if (own) tab.reading = null; } else th.follow.sent(node, own);
    } else if (ev.kind !== 'result' || node) th.follow.added(node);
    updateWorking(th);
    th.follow.sync();
    if (ev.kind === 'user') th.refreshMarks();
    find.refresh();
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
    let w = workingLine(el);
    clearTimeout(th.tick);
    if (!running) { w?.remove(); th.steps.settle(true); th.follow.sync(); return; }
    if (!w) { w = div('working', ''); el.appendChild(w); }
    const now = th.steps.now();
    const time = now.start && Date.now() - now.start >= 1000 ? lasted(Date.now() - now.start) : '';
    const html = t.status === 'waiting' ? '<span class="dot waiting"></span>Waiting for you'
      : t.status === 'queued' ? `<span class="dot queued"></span>${esc(queuedText(t))}`
      : t.status === 'stopping' ? '<span class="dot running"></span>Stopping…'
      : t.retrying ? `<span class="dot queued"></span><span class="doing">${esc(retryText(t))}</span>`
      : `<span class="dot running"></span><span class="doing ${now.code ? 'code' : ''}">${esc(now.label || `${agentLabel(t.agent)} is working…`)}</span>`
        + `<span class="so-far">${[now.count ? `${now.count} step${now.count === 1 ? '' : 's'}` : '', time].filter(Boolean).map((x) => ` · ${x}`).join('')}</span>`;
    if (w.innerHTML !== html) { w.innerHTML = html; th.follow.sync(); }
    // Count the time on while it works.
    if (t.status === 'running') th.tick = setTimeout(() => updateWorking(th), 1000);
  }

  // The agent cannot reach its API and tries again by itself; Stop ends the waiting.
  function retryText(t) {
    const { attempt, max, status } = t.retrying;
    const why = status === 529 ? 'The API is overloaded' : status === 429 ? 'The API says to slow down' : status >= 500 ? `The API answered with an error (${status})` : status ? `The API refused (${status})` : 'The API does not answer';
    return `${why}. ${agentLabel(t.agent)} is trying again${attempt && max ? ` (${attempt} of ${max})` : ''}…`;
  }

  // What a queued session is waiting for.
  function queuedText(t) {
    const { kind, id } = t.queuedFor || {};
    const other = kind === 'folder' && state.tasks.get(id);
    if (other) return `Queued · starts when “${other.title}” finishes, because it can change the same files`;
    if (kind === 'slots') return 'Queued · starts when another session finishes (limit in Settings)';
    if (kind === 'worktree') return 'Queued · starts when the worktree operation finishes';
    return 'Queued';
  }

  return {
    show, find, quote: quoteIntoComposer,
    // A message linked from a note: open what it is folded into, put it at the top and mark it briefly.
    reveal(key) {
      const node = thread?.el.querySelector(`[data-key="${CSS.escape(key)}"]`);
      if (!node) return toast('That message is no longer in this session.');
      thread.steps.reveal(node);
      thread.steps.restore({ key, top: 14 });
      thread.follow.remember();
      (node.querySelector('.bubble') || node).animate([{ outline: '3px solid var(--bubble-line)', outlineOffset: '2px' }, { outline: '3px solid transparent', outlineOffset: '2px' }], 1200);
    },
    focus: () => $('#composer [data-input]')?.focus({ preventScroll: true }),
    attach(file) {
      if (!$('#composer')) return;
      const key = composerKey();
      state.attach.set(key, [...(state.attach.get(key) || []), { path: file.path, name: file.name, size: file.size }]);
      draftStorage.changed(key, true);
      renderAttachChips(key);
      $('#composer [data-input]').focus();
    },
    event(id, ev) { if (thread?.id === id) drawEvent(thread, ev); },
    refreshBookmarks() {
      if (!thread) return;
      for (const b of $$('.art-keep', thread.el)) workspace.bookmark(b, thread.id, b.previousElementSibling.dataset.rel);
    },
    update(t, changed, completed) {
      if (thread?.id !== t.id) return;
      if (changed) {
        patch(t);
        const preview = thread.turn.preview;
        if (completed && preview) workspace.fromChat(t.id, { rel: preview.rel, kind: preview.fileKind }, { auto: true });
      } else { updateTokens(t); updateWorking(thread); refreshComposer(t.id); refreshRequestCards(thread); }
    },
  };
}

// ---------- worktree status ----------
// Read with Git on this machine when a turn ends, a session opens or you come back to the window.
async function refreshTree(id) {
  const w = state.tasks.get(id)?.worktree;
  const next = w && !w.removed ? await api.tasks.worktree(id, 'state').catch(() => null) : null;
  if (JSON.stringify(next) === JSON.stringify(state.trees.get(id) ?? null)) return;
  if (next) state.trees.set(id, next); else state.trees.delete(id);
  const t = state.tasks.get(id);
  for (const b of t ? $$(`[data-tree="${id}"]`) : []) {
    const box = document.createElement('div');
    box.innerHTML = treeButton(t, next);
    const fresh = box.firstElementChild;
    for (const name of ['class', 'title', 'aria-label']) b.setAttribute(name, fresh.getAttribute(name));
    b.innerHTML = fresh.innerHTML;
  }
  library.render();
}
let treesAt = 0;
async function refreshTrees(now = false) {
  if (!now && Date.now() - treesAt < 30000) return;
  treesAt = Date.now();
  for (const id of [...state.tasks.keys()]) await refreshTree(id);   // one at a time
}
window.addEventListener('focus', () => refreshTrees());

api.tasks.onUpdate((t) => {
  const prev = state.tasks.get(t.id);
  state.tasks.set(t.id, t);
  if (t.worktree && (!prev || (isBusy(prev) && !isBusy(t)) || prev.worktree?.removed !== t.worktree.removed)) refreshTree(t.id);
  // Re-render the header only when something it shows changes; otherwise patch the live parts.
  const changed = !prev || prev.status !== t.status || prev.sessionId !== t.sessionId || prev.title !== t.title || prev.projectId !== t.projectId
    || prev.worktree?.removed !== t.worktree?.removed || prev.archived !== t.archived
    || prev.chatFiles?.join() !== t.chatFiles?.join() || prev.background?.join() !== t.background?.join()
    || prev.autonomy !== t.autonomy || prev.effort !== t.effort || prev.fast !== t.fast || prev.fastTier !== t.fastTier || prev.ultracode !== t.ultracode
    || JSON.stringify(prev.fastState || null) !== JSON.stringify(t.fastState || null) || prev.live !== t.live || prev.model !== t.model || prev.addDirs.join('\n') !== t.addDirs.join('\n');
  workspace.taskUpdate(t, prev, changed);
  library.render();
  if (changed) notes.links.paintAll();
  renderAttention();
});
api.tasks.onEvent((id, ev) => {
  if (ev.kind === 'usage' && state.view === 'settings') profile?.changed();
  const list = state.events.get(id);
  if (!list) return;
  if (ev.seq && list.some((e) => e.seq === ev.seq)) return; // already have it
  list.push(ev);
  workspace.event(id, ev);
});
api.tasks.onRemoved((id) => {
  draftStorage.forget(id);
  state.tasks.delete(id);
  state.events.delete(id);
  eventUse.delete(id);
  restoredDrafts.delete(id);
  for (const a of state.attach.get(id) || []) if (a.thumb) URL.revokeObjectURL(a.thumb);
  state.trees.delete(id);
  state.attach.delete(id);
  state.memoryPicks.delete(id);
  state.memoryNotices.delete(id);
  state.drafts.delete(id);
  state.unfolded.delete(id);
  workspace.forget(id);
  // Closing its pane closes a reply box beside it, which keeps what was written in the draft of the
  // session that is gone now.
  state.drafts.delete(id);
  draftStorage.forget(id);
  library.render();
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

// A terminal is a tab beside chats and files. Without a folder it starts in the home folder.
async function openTerminal({ kind, cwd, resumeId, title, projectId = null }, group) {
  const info = await attempt(() => api.terms.create({ kind, cwd, resumeId, projectId, title, cols: 120, rows: 32 }));
  if (!info) return;
  addTerminal({ info });
  workspace.openTerm(info.id, group);
}

// Go on with a conversation in its own command line. What is said there does not come back here.
function canContinue(id) { const t = state.tasks.get(id); return !!t?.sessionId && !isBusy(t) && !t.worktree?.removed; }
async function continueInTerminal(id, group) {
  const t = state.tasks.get(id);
  if (!stopsWork(t)) return;
  const cwd = await attempt(() => api.tasks.release(id));
  if (cwd) openTerminal({ kind: t.agent, cwd, projectId: t.projectId, resumeId: t.sessionId, title: `${agentLabel(t.agent)} · ${t.title}` }, group);
}

// text: what a terminal from before this window printed, up to `at`.
function addTerminal({ info, cols, rows, text = '', at = 0 }) {
  const pane = document.createElement('div');
  pane.className = 'term-pane';
  const term = new window.Terminal({
    fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', fontSize: 13, lineHeight: 1.15,
    cursorBlink: true, allowProposedApi: true, scrollback: 10000, theme: termTheme(), macOptionIsMeta: true,
    ...(cols ? { cols, rows } : {}),
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  // Old output can hold questions to the terminal, which must not be answered a second time.
  let replaying = !!text;
  if (text) term.write(text, () => { replaying = false; });
  for (const early of earlyOutput.get(info.id) || []) if (early.at > at) term.write(early.data);
  earlyOutput.delete(info.id);
  term.onData((d) => { if (!replaying) api.terms.write(info.id, d); });
  term.onResize(({ cols, rows }) => api.terms.resize(info.id, cols, rows));
  // Let the app's own shortcuts reach it instead of the terminal.
  term.attachCustomKeyEventHandler((e) => !(e.metaKey && ['1', '2', '4', '5', ',', 'n', 'b', 'k'].includes(e.key)));
  state.terms.set(info.id, { info, term, fit, pane });
}

// Terminals run in the main process and outlive this window when it is closed or reloaded.
async function restoreTerminals() {
  for (const saved of await attempt(() => api.terms.restore()) || []) if (!state.terms.has(saved.info.id)) addTerminal(saved);
}

// Put a terminal into a pane of the workspace (or take it out again).
function mountTerm(holder, id) {
  const t = state.terms.get(id);
  if (!t) { holder.replaceChildren(); return; }
  if (t.pane.parentElement !== holder || holder.childElementCount !== 1) holder.replaceChildren(t.pane);
  fitTerm(holder);
}
function fitTerm(holder) {
  const t = [...state.terms.values()].find((x) => x.pane.parentElement === holder);
  if (!t || !holder.clientWidth || !holder.clientHeight) return;
  if (!t.term.element) t.term.open(t.pane);   // it measures its font, so not while it is hidden
  requestAnimationFrame(() => { try { if (holder.clientWidth) t.fit.fit(); } catch { /* hidden meanwhile */ } });
}

// Closing its tab ends a terminal. Ask first when something is still running in it.
async function closeTerm(id) {
  const t = state.terms.get(id);
  if (!t) return;
  const doClose = () => {
    api.terms.close(id);
    t.term.dispose();
    t.pane.remove();
    state.terms.delete(id);
    earlyOutput.delete(id);
    closedTerms.add(id);
    if (closedTerms.size > 50) closedTerms.delete(closedTerms.values().next().value);
    workspace.othersChanged();
    library.render();
  };
  if (t.info.exited || !await api.terms.busy(id).catch(() => true)) { doClose(); return; }
  modal('Close terminal?', `<p class="muted">${t.info.kind === 'shell' ? 'The command running in it will be stopped.' : `This ends the running ${agentLabel(t.info.kind)} session. Its conversation stays on this computer, and search can find it outside Olympus.`}</p>`, { okLabel: 'Close', danger: true, onOk: doClose });
}

const earlyOutput = new Map();   // terminal id -> what arrived before it was mounted here
const closedTerms = new Set();   // output still on its way when one was closed is not kept for later
api.terms.onData((id, data, at) => {
  const t = state.terms.get(id);
  if (!t) {
    if (closedTerms.has(id)) return;
    if (!earlyOutput.has(id)) earlyOutput.set(id, []);
    const early = earlyOutput.get(id);
    early.push({ data, at });
    // The main process keeps the last 200,000 characters to draw a terminal again; no need for more here.
    while (early.length > 1 && at - early[0].at > 200000) early.shift();
    return;
  }
  t.term.write(data);
});
api.terms.onExit((id, code) => {
  const t = state.terms.get(id);
  // One this window never showed: what it said is not kept for long.
  if (!t) { setTimeout(() => { if (!state.terms.has(id)) earlyOutput.delete(id); }, 30000); return; }
  t.info.exited = true;
  library.render();
  t.term.write(`\r\n\x1b[2m[process exited with code ${code}]\x1b[0m\r\n`);
});

// =====================================================================
// Settings
// =====================================================================

let settingsTab = 'Profile';
let profile;
const settingsIcons = {
  Profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1"/>',
  Memory: '<path d="M4 5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2zm0 14a2 2 0 0 1 2-2h13M8 3v14m4-10h4m-4 4h3"/>',
  General: '<path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/>',
  Agents: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  Sessions: '<path d="M6 16 3 19V6q0-3 3-3h10q3 0 3 3v7q0 3-3 3zm4 4h8l3 2V9"/>',
};

let manager, requestedScope, countsRevision = 0;
async function refreshMemoryCounts() {
  const revision = ++countsRevision;
  const counts = await api.memory.pendingCounts().catch(() => ({}));
  if (revision !== countsRevision) return;
  state.memoryCounts = counts;
  paintMemoryCount();
  if (settingsTab === 'Memory') manager?.refreshCounts();
}
function paintMemoryCount() {
  const total = Object.values(state.memoryCounts || {}).reduce((n, count) => n + count, 0);
  const badge = $('#mm-count');
  if (badge) {
    badge.hidden = !total;
    badge.textContent = total || '';
    badge.setAttribute('aria-label', total + ' suggestions to review');
  }
}
function openMemory(scope) {
  requestedScope = scope || 'user';
  settingsTab = 'Memory';
  setView('settings');
}
function openMemorySource(id, seq) {
  openSession(id);
  if (!seq) return;
  let frames = 0;
  const findSource = () => {
    if (state.view !== 'chat' || frames++ > 100) return;
    const node = $$('.chat-timeline [data-event-seq]').find(el =>
      el.dataset.eventSeq === String(seq) && el.closest('.chat-timeline').dataset.memoryTask === id);
    if (!node) { requestAnimationFrame(findSource); return; }
    for (let p = node.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
    node.scrollIntoView({block:'center'});
    node.dataset.memoryJump = 'true';
    setTimeout(() => delete node.dataset.memoryJump, 2200);
  };
  requestAnimationFrame(findSource);
}
function renderProjectMemory(findPending = false) {
  const area = $('#mm-browser');
  if (!area) return;
  const current = state.projectId || manager?.scope || state.projects[0]?.id || 'user';
  // Explicit links from a chat or project must never lead to another scope.
  const pending = findPending && [current, ...state.projects.map(p => p.id), 'user'].find(id => state.memoryCounts?.[id]);
  manager = mountMemory(area, {
    state, toast, ago, editProject:p => newSession(p.id), openSession:openMemorySource,
    initial:requestedScope || pending || unfinishedMemory() || current,
  });
  requestedScope = null;
}

api.memory.onChange(scope => {
  if (state.view === 'settings') refreshMemoryCounts();
  if (state.view === 'settings' && settingsTab === 'Memory') manager?.changed(scope);
  const drop = (key, notice) => {
    if (state.memoryNotices.get(key) !== notice) return;
    state.memoryNotices.delete(key);
    for (const list of $$('.chat-timeline')) if (list.dataset.memoryTask === key) {
      const box = $('.mem-notice', list.closest('main'));
      if (box) box.hidden = true;
    }
  };
  for (const [key, notice] of state.memoryNotices) if (notice.scope === scope) {
    if (notice.result !== 'pending') { drop(key, notice); continue; }   // it can no longer be undone
    // Another chat's suggestion is still waiting when this one was handled.
    api.memory.list(scope).then((doc) => { if (!doc.pending.some((p) => p.sources.some((s) => s.task === key))) drop(key, notice); }, () => {});
  }
  for (const b of $$('.mem-trigger')) if (scope === 'user' || scope === b.dataset.scope) b.classList.add('has-update');
});
api.memory.onSaved((id, change) => {
  if (change.error) { toast(change.error,true); return; }
  state.memoryNotices.set(id, change);
  const task = state.tasks.get(id);
  const label = change.result === 'pending' ? 'Memory suggestion ready for review' : 'Memory saved';
  toast(label + (task ? ' · ' + task.title : ''));
});

async function renderSettings() {
  const [s] = await Promise.all([api.settings.get(), refreshMemoryCounts()]);
  state.settings = s;
  const info = state.info = { ...(state.info || {}), ...(await attempt(() => api.info()) || {}) };
  const main = $('#settings-main');
  const status = (name, p) => `<div class="agent-status"><span class="dot ${p ? 'done' : 'failed'}"></span><strong>${name}</strong> ${p ? `<code>${esc(p)}</code>` : '<span class="muted">not found on PATH</span>'}</div>`;
  main.innerHTML = `<div class="settings">
    <h1>Settings</h1>
    <nav class="settings-tabs" aria-label="Settings">
      ${Object.entries(settingsIcons).map(([tab, icon]) => `<button data-tab="${tab}" aria-controls="settings-${tab}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span data-label="${tab}">${tab}</span>${tab === 'Memory' ? '<small class="mm-count" id="mm-count" hidden></small>' : ''}</button>`).join('')}
    </nav>
    <section id="settings-Profile" class="profile" hidden></section>
    <section id="settings-Memory" hidden><div id="mm-browser"><div id="mm-main"></div></div></section>
    <section id="settings-General" hidden>
      <h2>Notifications</h2>
      <label class="field check"><input type="checkbox" data-k="notifications" ${s.notifications ? 'checked' : ''}> <span>Notify me when a conversation finishes or needs me (only while Olympus is in the background)</span></label>
      <h2>Workspace</h2>
      <label class="field"><span>Automatically preview generated documents</span>
        <select class="input" data-k="documentPreview">${[['beside', 'Beside chat'], ['tab', 'In a new tab'], ['off', 'Never']].map(([v,label]) => `<option value="${v}" ${s.documentPreview === v ? 'selected' : ''}>${label}</option>`).join('')}</select>
        <span class="hint">Background sessions never switch your tabs.</span></label>
      <h2>Usage</h2>
      <label class="field"><span>While sessions work, ask the accounts for usage at most every (minutes)</span><input class="input" type="number" min="0" max="1440" data-k="usageCheckMinutes" value="${s.usageCheckMinutes ?? 10}" style="width:100px"><div class="hint">Readings that arrive during your conversations are free and always shown. Olympus also asks when you open the usage panel and the last check is over 5 minutes old, and every 5 minutes once a limit is 80% used. It never asks while all sessions are idle. 0 means only when you press Refresh; 5 is the shortest. After a "too many requests" answer it waits, then checks at most once an hour for a day.</div></label>
      <label class="field check"><input type="checkbox" data-k="claudeUsagePolling" ${s.claudeUsagePolling ? 'checked' : ''}> <span>Ask Anthropic for Claude plan usage with Claude Code's sign-in</span></label>
      <p class="hint">Reads the sign-in Claude Code saved (macOS may ask once to allow access to the Keychain item "Claude Code-credentials") and asks Anthropic's usage endpoint, the same one Claude Code and Orca use. It is not a documented API and may change. When off, Olympus still shows the limits Claude reports during your conversations. Codex usage comes from <code>codex app-server</code> with Codex's own sign-in.</p>
      <h2>Sessions outside Olympus</h2>
      <p class="hint"><code>${esc(info.sources?.claude || '')}</code><br><code>${esc(info.sources?.codex || '')}</code><br>Set <code>CLAUDE_CONFIG_DIR</code> or <code>CODEX_HOME</code> in your shell profile to change these.</p>
      <p class="hint">App data: <code>${esc(info.dataDir || '')}</code></p>
    </section>
    <section id="settings-Agents" hidden>
      <h2>Agents</h2>
      ${status('Claude Code', info.agents?.claude)}
      ${status('Codex', info.agents?.codex)}
      <p class="hint">Install the Claude Code and Codex CLIs, then sign in once in a terminal (<code>claude</code>, <code>codex login</code>). Olympus reuses that sign-in and your subscription.</p>
      <label class="field"><span>Claude CLI path <span class="muted">(terminals and optionally sessions)</span></span><input class="input" data-k="claudePath" value="${esc(s.claudePath)}" placeholder="claude (from PATH)"></label>
      <label class="field"><span>Codex CLI path</span><input class="input" data-k="codexPath" value="${esc(s.codexPath)}" placeholder="codex (from PATH)"></label>
      <label class="field check"><input type="checkbox" data-k="claudeUseInstalled" ${s.claudeUseInstalled ? 'checked' : ''}> <span>Run Claude conversations on my installed <code>claude</code> instead of the runtime bundled with Olympus</span></label>
      <h2>Defaults</h2>
      <label class="field"><span>Default provider</span><select data-k="defaultAgent"><option value="claude" ${s.defaultAgent === 'claude' ? 'selected' : ''}>Claude</option><option value="codex" ${s.defaultAgent === 'codex' ? 'selected' : ''}>Codex</option></select></label>
      <label class="field"><span>Default Claude model</span><input class="input" data-k="claudeModel" value="${esc(s.claudeModel)}" placeholder="CLI default"></label>
      <label class="field"><span>Default Codex model</span><input class="input" data-k="codexModel" value="${esc(s.codexModel)}" placeholder="CLI default"></label>
    </section>
    <section id="settings-Sessions" hidden>
      <h2>Sessions</h2>
      <label class="field"><span>Default location for session files</span><div class="folder-pick"><input class="input" data-k="taskRoot" value="${esc(s.taskRoot)}"><button class="btn" data-folder-for="taskRoot">Choose…</button></div></label>
      <label class="field"><span>Notes folder</span><div class="folder-pick"><input class="input" data-k="notesRoot" value="${esc(s.notesRoot || '')}" placeholder="${esc(s.taskRoot)}/Notes"><button class="btn" data-folder-for="notesRoot">Choose…</button></div><div class="hint">One Markdown file per note. Changing the folder does not move the notes you have.</div></label>
      <label class="field"><span>Parallel sessions</span><input class="input" type="number" min="1" max="16" data-k="maxParallel" value="${s.maxParallel}" style="width:100px"><div class="hint">Read-only sessions can run alongside writers without using a slot.</div></label>
      <label class="field"><span>Worktree mode</span><select data-k="worktreeMode">${worktreeOptions(s.worktreeMode)}</select>
        <div class="hint" id="settings-worktree-help">${worktreeHelp[s.worktreeMode]}</div></label>
      <label class="field"><span>Default permissions</span><select data-k="defaultAutonomy">${permissionOptions(s.defaultAutonomy)}</select></label>
      <h2>Session activity</h2>
      <label class="field"><span>Put an idle agent to sleep after (minutes)</span><input class="input" type="number" min="1" max="1440" data-k="idleMinutes" value="${s.idleMinutes}" style="width:100px"><div class="hint">The agent process stops to save memory; your next message wakes it with the full conversation.</div></label>
      <label class="field check"><input type="checkbox" data-k="sessionCards" ${s.sessionCards ? 'checked' : ''}> <span>Automatically title sessions and summarize the latest exchange</span></label>
      <p class="hint">When a session starts and after each turn, a small model (Haiku for Claude, a small GPT model for Codex) reads an excerpt and updates them. Titles you write yourself are kept. This uses a little of that provider's plan. View summaries in Live or hover over a session in the sidebar. You can also update a summary from the session’s ••• menu.</p>
    </section>
  </div>`;
  profile = mountProfile($('#settings-Profile', main));
  paintMemoryCount();
  function select(tab, findPending = false) {
    settingsTab = tab;
    for (const b of $$('.settings-tabs button', main)) {
      const selected = b.dataset.tab === tab;
      b.setAttribute('aria-pressed', selected);
      $('#settings-' + b.dataset.tab, main).hidden = !selected;
    }
    main.scrollTop = 0;
    if (tab === 'Profile') profile.refresh();
    if (tab === 'Memory') renderProjectMemory(findPending);
  }
  for (const b of $$('.settings-tabs button', main)) b.onclick = () => select(b.dataset.tab, true);
  select(settingsTab, !requestedScope);
  // Only the field that changed. Sent all together, one refused value still standing in its field
  // (a folder that is no full path) would have every later change refused with it.
  const save = async (el) => {
    const patch = { [el.dataset.k]: el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value };
    const previous = state.settings;
    const saved = await attempt(() => api.settings.set(patch));
    state.settings = saved || previous;
    $('#settings-worktree-help', main).textContent = worktreeHelp[state.settings.worktreeMode];
    const { defaultAgent, defaultAutonomy } = state.settings;
    if (defaultAgent !== previous.defaultAgent) localStorage.removeItem('olympus.provider');
    for (const draft of state.newSessions.values()) {
      if (defaultAgent !== previous.defaultAgent && !draft.model) draft.agent = defaultAgent;
      if (draft.autonomy === previous.defaultAutonomy) draft.autonomy = defaultAutonomy;
    }
    return !!saved;
  };
  // A refused value stays in its field with the reason, to be corrected. A folder shows as it was saved (~ expanded).
  $$('[data-k]', main).forEach((el) => { el.onchange = async () => { if (!await save(el)) return; toast('Saved'); if (/Path$|Root$/.test(el.dataset.k)) renderSettings(); }; });
  for (const b of $$('[data-folder-for]', main)) b.onclick = async (e) => {
    e.preventDefault();
    const field = $(`[data-k="${b.dataset.folderFor}"]`, main);
    const p = await attempt(() => api.pickFolder(field.value || field.placeholder || undefined));
    if (p) { field.value = p; if (await save(field)) toast('Saved'); }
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
// "57" or "57.3", as precise as the reading.
const percentText = (n) => String(Math.round(n * 10) / 10);
// The limit started over after this reading, so its percentage no longer holds.
const wasReset = (w) => !!w.resetsAt && w.resetsAt <= Date.now();
const limitReached = (p) => p.blocked && !p.windows.some((w) => w.usedPercent >= 100 && wasReset(w));
function level(p) { return p >= 100 ? 'full' : p >= 80 ? 'high' : ''; }

function renderUsage() {
  const u = state.usage;
  const bar = $('#usage');
  if (!bar) return;
  const chip = (key, name) => {
    const p = u?.[key];
    const label = `${agentIcon(key)}<b>${name}</b>`;
    if (!p || (!p.windows.length && !p.error)) return `<button class="u-chip" data-p="${key}">${label} <span class="muted">…</span></button>`;
    if (!p.windows.length) return `<button class="u-chip" data-p="${key}" title="${esc(p.error)}">${label} <span class="muted">unavailable</span></button>`;
    const ws = p.windows.slice(0, 2).map((w) => wasReset(w) ? `<span class="u-win" title="${esc(w.label)}: reset since the last reading">${esc(w.label)} <i class="u-bar"></i> –</span>` : `<span class="u-win ${level(w.usedPercent)}" title="${esc(w.label)}: ${Math.round(w.usedPercent)}% used${w.resetsAt ? ', resets in ' + untilText(w.resetsAt) : ''}">${esc(w.label)} <i class="u-bar"><i style="width:${Math.min(100, w.usedPercent)}%"></i></i> ${Math.round(w.usedPercent)}%</span>`).join('');
    return `<button class="u-chip ${limitReached(p) ? 'blocked' : ''}" data-p="${key}">${label}${ws}</button>`;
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
  attempt(() => api.usage.opened());   // checks the accounts if the last check is old
  setTimeout(() => document.addEventListener('click', () => pop.remove(), { once: true }), 0);
}
// Reset times pass while nothing is being read. An open panel keeps its own time.
setInterval(() => { if (!$('#usage-pop')) renderUsage(); }, 60000);

// Keep the countdown local. Replacing the button on each tick would lose clicks and focus.
let usageTimer;
function updateRefreshButton() {
  clearTimeout(usageTimer);
  const button = $('#u-refresh');
  if (!button) return;
  const providers = state.settings?.claudeUsagePolling === false ? ['codex'] : ['claude', 'codex'];
  const now = Date.now();
  const wait = (p) => Math.max(0, (state.usage?.[p]?.nextRefreshAt || 0) - now);
  const checking = providers.some((p) => state.usage?.[p]?.refreshing);
  const ready = providers.filter((p) => !wait(p));
  const delay = Math.min(...providers.map(wait));
  const duration = (ms) => ms > 60000 ? `${Math.ceil(ms / 60000)}m` : `${Math.ceil(ms / 1000)}s`;
  button.disabled = checking || !ready.length;
  button.textContent = checking ? 'Refreshing…' : delay ? `Refresh in ${duration(delay)}`
    : ready.length === 1 ? `Refresh ${agentLabel(ready[0])}` : 'Refresh';
  for (const p of providers) {
    const ms = wait(p);
    $(`[data-usage-wait="${p}"]`).textContent = !checking && ms > delay + 1000 ? ` · Retry in ${duration(ms)}` : '';
  }
  for (const el of $$('#usage-pop [data-usage-time]')) el.textContent = ago(Number(el.dataset.usageTime));
  if (!checking) usageTimer = setTimeout(updateRefreshButton, providers.some(wait) ? 1000 : 30000);
}

function fillUsagePopover() {
  const pop = $('#usage-pop');
  const u = state.usage || {};
  const section = (key, name) => {
    const p = u[key] || { windows: [] };
    // A window the latest reading left out says how old it is.
    const age = (w) => (p.updatedAt - w.at >= 60000 ? `Read <span data-usage-time="${w.at}"></span> · ` : '');
    const rows = p.windows.map((w) => wasReset(w) ? `
      <div class="u-row">
        <span class="u-label">${esc(w.label)}</span><i class="u-bar wide"></i><span class="u-pct">–</span>
        <span class="u-reset">Reset since the last reading</span>
      </div>` : `
      <div class="u-row">
        <span class="u-label">${esc(w.label)}</span>
        <i class="u-bar wide ${level(w.usedPercent)}"><i style="width:${Math.min(100, w.usedPercent)}%"></i></i>
        <span class="u-pct">${percentText(w.usedPercent)}% used · ${percentText(100 - w.usedPercent)}% left</span>
        <span class="u-reset">${age(w)}${w.resetsAt ? `resets in ${untilText(w.resetsAt)} <span class="muted">(${new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })})</span>` : ''}</span>
      </div>`).join('');
    const credits = p.credits ? `<div class="u-note">${p.credits.balance != null ? `Credits: ${esc(String(p.credits.balance))}` : `Extra usage: ${esc(String(p.credits.used ?? '?'))} of ${esc(String(p.credits.limit ?? '?'))}`}</div>` : '';
    const disabled = key === 'claude' && state.settings?.claudeUsagePolling === false;
    const last = p.updatedAt ? `Updated <span data-usage-time="${p.updatedAt}"></span> · from ${p.source === 'chat' ? 'a live conversation' : 'your account'}` : 'No reading yet';
    return `<div class="u-sec">
      <div class="u-title"><b>${name}</b>${p.plan ? ` <span class="badge">${esc(p.plan)}</span>` : ''}${limitReached(p) ? ' <span class="badge err">limit reached</span>' : ''}</div>
      ${rows}
      ${disabled ? '<div class="u-note">Claude account checks are off in Settings. Only conversations update this reading.</div>'
        : p.error && !p.refreshing ? `<div class="u-note">${esc(p.error)}</div>` : ''}
      ${credits}
      <div class="u-note muted">${p.refreshing ? 'Checking your account…' : last}<span data-usage-wait="${key}"></span></div>
    </div>`;
  };
  pop.innerHTML = `${section('claude', 'Claude')}${section('codex', 'Codex (ChatGPT plan)')}
    <div class="u-foot"><span class="muted">Shared by every session and terminal on this account.</span><button class="btn small" id="u-refresh">Refresh</button></div>`;
  updateRefreshButton();
  $('#u-refresh').onclick = async (e) => {
    clearTimeout(usageTimer);
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = 'Refreshing…';
    const r = await attempt(() => api.usage.refresh());
    if (r) state.usage = r;
    renderUsage();
  };
}

api.usage.onUpdate((u) => { state.usage = u; renderUsage(); });

function renderAttention() {
  const n = [...state.tasks.values()].filter((t) => t.status === 'waiting').length;
  $('#sb-waiting').textContent = n ? `${n} waiting for you` : '';
}

const awakeButton = $('#keep-awake');
function renderKeepAwake(mode) {
  const detail = {
    off: 'Off. Click to prevent automatic sleep while plugged in.',
    active: 'On while plugged in. The screen can still lock and turn off.',
    paused: 'Paused on battery. Resumes when plugged in.',
  }[mode];
  awakeButton.dataset.mode = mode;
  awakeButton.setAttribute('aria-pressed', String(mode !== 'off'));
  awakeButton.setAttribute('aria-description', detail);
  awakeButton.title = 'Keep Awake · ' + detail;
  awakeButton.hidden = false;
}
api.keepAwake.onUpdate(renderKeepAwake);
awakeButton.onclick = () => attempt(api.keepAwake.toggle);

// Clicking a system notification opens that conversation, also when that had to open a window first.
let booted = false, openLater = null;
function openFromOutside(id) {
  openSession(id);
  library.reveal(state.tasks.get(id)?.projectId);
}
api.onProblem((text) => toast(text, true));
api.onOpen(({ id }) => { if (booted) openFromOutside(id); else openLater = id; });

// =====================================================================
// Boot
// =====================================================================

function setShelf(rows) {
  state.shelf = new Map(rows.map(a => [a.id, a]));
  artifacts.refresh();
}

(async function boot() {
  decorateIcons();
  // Model names for the message box and the Live view (read from the on-disk cache when fresh).
  setTimeout(() => { picker.load("claude"); picker.load("codex"); }, 4000);
  state.settings = await attempt(() => api.settings.get()) || {};
  // Where the agents are comes from the login shell. Sessions are listed meanwhile.
  const info = attempt(() => api.info()).then((value) => {
    state.info = { ...state.info, ...(value || {}) };
    if (state.info.keepAwake) renderKeepAwake(state.info.keepAwake);
    return state.info;
  });
  if (state.info.platform !== 'darwin') {
    $('#new-session').title = 'New session outside a project (Ctrl+N)';
  }
  const tasks = await attempt(() => api.tasks.list()) || [];
  for (const t of tasks) state.tasks.set(t.id, t);
  state.draftIds = new Set(await attempt(() => api.drafts.list()) || []);
  state.projects = await attempt(() => api.projects.list()) || [];
  state.newConv = makeDraft(null);
  renderAttention();
  state.usage = await attempt(() => api.usage.get()) || null;
  renderUsage();
  setShelf(await attempt(() => api.artifacts.list()) || []);
  // Tabs can show terminals and notes that were there before this window.
  await Promise.all([restoreTerminals(), notes.refresh()]);
  workspace.start();
  booted = true;
  if (openLater) openFromOutside(openLater);
  api.artifacts.onUpdate((rows) => { setShelf(rows); workspace.shelfChanged(); });
  setInterval(library.render, 30000);
  refreshTrees(true);
  const found = await info;
  if (found.problems?.length) toast(found.problems.join(' '), true);
  else if (!found.agents?.claude && !found.agents?.codex) {
    toast('Neither claude nor codex was found. Check Settings.', true);
  }
})();
