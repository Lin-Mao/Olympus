import { esc, fileName } from './md.js';
import { hasDraft } from './draft.js';
import { agentIcon } from './icons.js';
import { createViewer, uiIcon, kindIcon, kindOf, fileOnDisk } from './preview.js';
import { Workspace, chatKey, fileKey, sessionOnly } from './workspace-state.mjs';
import { copyImage } from './copy-image.js';
import { createExplorer } from './explorer.js';
import { isBusy } from '../session-pins.mjs';

const $ = sel => document.querySelector(sel);
const STORAGE = 'olympus.workspaces.v1';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const iconButton = (action, icon, label) => `<button class="icon-btn" data-ws="${action}" title="${label}" aria-label="${label}">${uiIcon(icon)}</button>`;

let dismissMenu;
// A dialog that opens closes the menu: left open, it would stay above the dialog, and its items in reach.
export function closeMenu() { dismissMenu?.(); }
export function menu(e, entries, prepare) {
  e.preventDefault();
  dismissMenu?.();
  const box = document.createElement('div');
  box.className = 'ws-menu';
  const controller = new AbortController();
  const close = () => { dismissMenu = null; controller.abort(); box.remove(); cleanup?.(); };
  for (const [name, run] of entries) {
    const b = document.createElement('button');
    b.textContent = name;
    b.onclick = () => { close(); run(); };
    box.append(b);
  }
  const cleanup = prepare?.(box, close);
  dismissMenu = close;
  (document.querySelector('.image-preview[open]') || document.body).append(box);   // above it, not behind
  box.style.left = Math.max(4, Math.min(e.clientX, innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.max(4, Math.min(e.clientY, innerHeight - box.offsetHeight - 8)) + 'px';
  const signal = controller.signal;
  document.addEventListener('pointerdown', ev => { if (!box.contains(ev.target)) close(); }, { signal, capture: true });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); close(); }
    // A shortcut changes what is shown: the menu was opened for what was there before, and left open it
    // would stay above another page with its items in reach (Close tab, for a tab no longer in sight).
    else if ((ev.metaKey || ev.ctrlKey) && !['Meta', 'Control', 'Shift', 'Alt'].includes(ev.key)) close();
  }, { signal, capture: true });
  window.addEventListener('blur', close, { signal });
  (box.querySelector('[aria-pressed=true]') || box.firstElementChild)?.focus();
}

// What the plus adds, all of them tabs of the same rank.
const ADD = { session: ['chat', 'New session'], terminal: ['terminal', 'Terminal'], note: ['note', 'Note'] };

export function createWorkspace({ api, state, library, toast, attempt, createChatPane, setView, loadEvents, draft, resetEmptyDraft, modal, ago, projects, terminals, notes, artifacts, setShelf }) {
  const spaces = new Map();
  const detached = new Map();
  const links = new Map();   // granted documents in this window only
  let w, pid, dragTab, dragFile, saveTimer;
  const container = $('#workspace');
  const source = id => id?.startsWith('artifact-') ? state.shelf.get(id) : id?.startsWith('project-') ? library.project(id.slice(8)) : state.tasks.get(id) || detached.get(id) || links.get(id);
  const context = () => ({ w, project: library.project(pid), task: state.tasks.get(w.chat) });
  // ---------- Artifacts: documents the user asked to keep, each worked on in one session ----------

  const ownerOf = a => state.tasks.get(a?.sessionId);
  const projectOf = a => { const t = ownerOf(a); return library.project(t ? t.projectId : a.projectId)?.id || null; };
  const keptAt = path => [...state.shelf.values()].find(a => a.path === path);
  const pathOf = f => source(f.scope)?.cwd ? fileOnDisk(source(f.scope), f.rel) : f.path;
  const shelf = {
    here: () => [...state.shelf.values()].filter(a => projectOf(a) === pid),
    load: async () => setShelf(await api.artifacts.list()),
    showAll: () => setView('artifacts'),
    open: openArtifact,
    menu: artifactMenu,
    chatEntry(id, rel) {
      const latest = state.events.get(id)?.findLast(e => e.kind === 'artifact' && e.rel === rel);
      const visible = latest && state.tasks.get(id)?.chatFiles?.includes(latest.seq);
      return [visible ? 'Hide from chat' : 'Show in chat', () => attempt(() => api.tasks.chatFile(id, rel, !visible, latest?.seq))];
    },
    entry(f, owner) {
      if (sessionOnly(f.rel) || f.upload) return [];
      const a = keptAt(pathOf(f));
      return a ? [['Copy Link', () => artifacts.copyLink(a.id)], ['Remove from Artifacts', () => unkeep(a)]]
        : [['Add to Artifacts', () => addKept(f, owner)]];
    },
  };
  function bookmark(button, id, rel) {
    const file = { scope: id, rel };
    const kept = keptAt(pathOf(file));
    button.setAttribute('aria-pressed', String(!!kept));
    button.title = kept ? 'Remove from Artifacts' : 'Add to Artifacts';
    button.setAttribute('aria-label', button.title + ' · ' + rel);
    button.onclick = () => kept ? unkeep(kept) : addKept(file, id);
  }
  async function addKept(f, owner) {
    // It belongs to the session it was found in; from a project folder, to the chat that is open.
    const session = [owner, f.owner, f.scope, w.chat].find(id => state.tasks.has(id));
    if (await attempt(() => api.artifacts.add(f.scope, f.rel, session || null))) toast('Added to Artifacts');
  }
  async function unkeep(a) {
    const drop = async () => { if (await attempt(() => api.artifacts.remove(a.id).then(() => true))) toast('Removed from Artifacts'); };
    if (a.versions.length < 2 && !a.missing) return drop();
    const name = esc(fileName(a.rel));
    modal('Remove from Artifacts?', a.missing
      ? `<p class="muted">“${name}” is no longer in its folder: the ${a.versions.length === 1 ? 'version' : `${a.versions.length} versions`} kept here ${a.versions.length === 1 ? 'is' : 'are'} the last copy. ${a.versions.length === 1 ? 'It goes' : 'They go'} to the Trash.</p>`
      : `<p class="muted">“${name}” stays in its folder. The ${a.versions.length} versions kept with it go to the Trash.</p>`, { okLabel: 'Remove', danger: true, onOk: drop });
  }
  // The session it belongs to on the left, the document on the right. alone: only the document, as
  // large as it gets.
  function openArtifact(a, { alone = false, temporary = false } = {}) {
    const t = !alone && ownerOf(a);
    const narrow = container.clientWidth < 710;
    if (t) {
      const chat = w.openChat(t.id, 0);
      if (chat.group && !narrow) w.move(chat, 0);
    }
    if (a.kind) {
      openFile({ scope: a.id, rel: a.rel, kind: a.kind }, { temporary, owner: t?.id || null, group: alone ? 0 : t && !narrow ? 1 : undefined });
      const tab = w.tab(fileKey(a.cwd, a.rel, a.id));
      if (tab) {
        if (alone ? tab.group : t && !narrow && tab.group !== 1) w.move(tab, alone ? 0 : 1);
        if (alone && w.current(1)) w.zoom = 0;
        // Nothing on disk any more: show the last version that was saved.
        if (a.missing) tab.v = a.versions.at(-1);
      }
    }
    render();
    if (!a.kind) { if (a.missing) toast('This file is no longer in its folder.'); else menuForExternal(a, a); }
    if (a.notice) api.artifacts.opened(a.id);
  }
  function artifactMenu(a) {
    const t = ownerOf(a);
    const name = fileName(a.rel);
    return [
      ...(t ? [['Open with its session', () => openArtifact(a)]] : []),
      ...(a.kind ? [['Open in its own tab', () => openArtifact(a, { alone: true })]] : []),
      ...(a.missing ? [] : [['Add to chat', () => attach({ ...a, scope: a.id, name })]]),
      [t ? 'Move to another session…' : 'Choose a session…', () => moveArtifact(a)],
      ...(a.missing ? [] : [['Open in default app', () => api.openPath(a.path)], ['Show in Finder', () => api.reveal(a.path)]]),
      ['Copy Link', () => artifacts.copyLink(a.id)],
      ['Copy path', () => navigator.clipboard.writeText(a.path)],
      ['Remove from Artifacts', () => unkeep(a)],
    ];
  }
  function moveArtifact(a) {
    const others = [...state.tasks.values()].filter(t => t.id !== a.sessionId && !t.archived && (t.projectId || null) === projectOf(a))
      .sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
    if (!others.length) return toast('There is no other session in this project yet.');
    const back = modal('Move to another session', `<p class="muted">Work on “${esc(fileName(a.rel))}” continues in the session you choose. The file does not move.</p>
      <label class="field"><span>Session</span><select class="input" data-session-choice>${others.map(t => `<option value="${t.id}">${esc(t.title)}</option>`).join('')}</select></label>`, {
      okLabel: 'Move',
      onOk: async () => !!await attempt(() => api.artifacts.move(a.id, back.querySelector('[data-session-choice]').value).then(() => true)),
    });
  }
  // The list changed: follow moved files, and give up tabs of entries that are gone.
  function shelfChanged() {
    for (const [projectId, space] of spaces) {
      for (const t of [...space.tabs]) {
        if (!t.scope?.startsWith('artifact-')) continue;
        const a = state.shelf.get(t.scope);
        if (a?.cwd === t.cwd) continue;
        if (a) { space.close(t, false); continue; }
        const project = library.project(projectId);
        const other = [...state.tasks.values()].find(task => (task.projectId || null) === projectId && !task.worktree?.removed && task.cwd === t.cwd);
        const scope = other?.id || (project?.cwd === t.cwd ? 'project-' + project.id : null);
        if (scope) Object.assign(t, { scope, versions: [], v: null }); else space.close(t, false);
      }
    }
    render();
    panes.forEach(p => { p.viewer.refreshBar(); p.chat.refreshBookmarks(); });
    if (w?.tree.kept) explorer.refresh();
  }

  const explorer = createExplorer({
    shelf, ago,
    api, state, context, save, toast, toggle: toggleFiles, menu, open: openFile, attach,
    projects, loadEvents, drag: f => { dragFile = f; },
  });
  const railHead = $('#rail .library-head');
  const railKey = navigator.platform.startsWith('Mac') ? '⌘B' : 'Ctrl+B';
  railHead.insertAdjacentHTML('afterbegin', iconButton('rail', 'rail', `Toggle sidebar (${railKey})`));
  const railButton = railHead.querySelector('[data-ws=rail]');
  railButton.setAttribute('aria-controls', 'rail');
  railButton.onclick = toggleRail;
  // One sidebar for every page, open or closed for all of them. Each project used to keep its own,
  // which only the sessions page followed; the first project opened brings its choice along once.
  const RAIL = 'olympus.rail';
  let railOpen = { open: true, closed: false }[localStorage.getItem(RAIL)] ?? null;
  // Off the sessions page a closed sidebar leaves its switch at the top left, beside the window's buttons.
  const railFloat = document.createElement('div');
  railFloat.id = 'rail-float';
  railFloat.hidden = true;
  ($('#app') || document.body).append(railFloat);
  document.body.classList.toggle('hide-rail', railOpen === false);
  const treeHead = $('#explorer .tree-head');
  const filesButton = treeHead.querySelector('[data-ws=files]');
  const layouts = document.createElement('div');
  layouts.className = 'ws-layout';
  layouts.setAttribute('role', 'group');
  layouts.setAttribute('aria-label', 'Workspace layout');
  layouts.innerHTML = iconButton('left', 'panes', 'Show left group only') +
    iconButton('split', 'panes', 'Show both groups side by side') +
    iconButton('right', 'panes', 'Show right group only');
  const [leftOnly, both, rightOnly] = layouts.children;
  leftOnly.onclick = () => showGroup(0);
  both.onclick = showBoth;
  rightOnly.onclick = () => showGroup(1);
  layouts.onkeydown = e => {
    if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const buttons = [...layouts.children].filter(b => !b.disabled);
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const next = e.key === 'Home' ? buttons[0] : e.key === 'End' ? buttons.at(-1)
      : buttons.at((buttons.indexOf(e.target) + step) % buttons.length);
    next.focus({ preventScroll: true });
    next.click();
  };

  const panes = [0, 1].map(i => {
    const el = document.createElement('section');
    el.className = 'ws-group';
    el.id = i ? 'side' : 'primary-group';
    el.dataset.group = i;
    if (i) container.insertAdjacentHTML('beforeend', '<div class="ws-handle" id="split-resize"></div>');
    container.append(el);
    el.innerHTML = `
      <header class="ws-head">
        <div class="ws-tabs" role="tablist" aria-label="Open chats and files"></div>
        ${iconButton('new', 'plus', 'New session, terminal or note')}
      </header>
      <main class="main chat-pane" id="${i ? 'right-chat-main' : 'chat-main'}"></main>
      <div class="document-pane side" hidden></div>
      <div class="note-pane" hidden></div>
      <div class="term-holder" hidden></div>`;
    const main = el.querySelector('main'), doc = el.querySelector('.document-pane');
    const bar = el.querySelector('.ws-tabs');
    const chat = createChatPane(main, i);
    const noteBox = el.querySelector('.note-pane'), holder = el.querySelector('.term-holder');
    const note = notes().createView(noteBox);
    new ResizeObserver(() => terminals.fit(holder)).observe(holder);
    const revealTab = () => bar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    new ResizeObserver(revealTab).observe(bar);
    bar.addEventListener('wheel', e => {
      if (!e.deltaX && bar.scrollWidth > bar.clientWidth) { bar.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
    const viewer = createViewer({
      api, el: doc, getTask: source, toast, attempt, save, primary: !i,
      focus: () => focus(i), onAsk: (text, file, at) => quote(i, text, file, at),
      kept: tab => keptAt(pathOf(tab)), keep: tab => { const a = keptAt(pathOf(tab)); if (a) unkeep(a); else addKept(tab); },
      open: file => openFile({ ...file, scope: w.current(i).scope }, { group: i }),
      menu, copy,
    });
    el.addEventListener('pointerdown', e => {
      if (!e.target.closest('.ws-head')) focus(i);
    }, true);
    el.addEventListener('focusin', e => { if (e.target.matches('textarea')) focus(i); });
    el.querySelector('[data-ws=new]').onclick = e => addMenu(e, i);
    el.ondragover = e => {
      if (dragTab || (dragFile && !e.target.closest('.chat-pane'))) {
        e.preventDefault();
        el.classList.add('ws-over');
      }
    };
    el.ondragleave = e => { if (!el.contains(e.relatedTarget)) el.classList.remove('ws-over'); };
    el.ondrop = e => {
      el.classList.remove('ws-over');
      // Taken now: moving the tab draws the bar again, and the tab that was dragged is gone from the page
      // before its dragend, which then never reaches the document. A later drop of a file from Finder
      // would move that old tab.
      const tab = dragTab, file = dragFile;
      dragTab = dragFile = null;
      if (tab) {
        e.preventDefault();
        const before = w.tab(e.target.closest('.ws-tab')?.dataset.key);
        const split = !before && !e.target.closest('.ws-head') && !w.current(1 - i) && w.group(i).length > 1;
        move(tab, split ? 1 - i : i, before);
      } else if (file && !e.defaultPrevented) { e.preventDefault(); openFile(file, { group: i }); }
    };
    return { el, main, doc, chat, viewer, bar, revealTab, note, noteBox, holder };
  });
  const dragOver = () => {
    dragTab = dragFile = null;
    for (const p of panes) p.el.classList.remove('ws-over');
  };
  document.addEventListener('dragend', dragOver);
  // A drop anywhere ends the drag too, after the place it landed on has used it.
  document.addEventListener('drop', dragOver);
  // A drag that was given up after its tab or file row was drawn again never said so. Whatever comes in
  // now, from Finder or from here, says by its types whether it is a tab or a file of this window.
  document.addEventListener('dragenter', e => {
    const types = e.dataTransfer?.types || [];
    if (!types.includes('application/x-olympus-tab')) dragTab = null;
    if (!types.includes('application/x-olympus-file')) dragFile = null;
  }, true);

  // Save layout and reading positions only. Never persist messages, attachment bytes or credentials here.
  function persist() {
    clearTimeout(saveTimer);
    if (!w) return;
    try {
      localStorage.setItem(STORAGE, JSON.stringify({ pid, spaces: [...spaces] }, (key, val) =>
        key === 'tabs' ? val.filter(t => !links.has(t.scope)) :
        ['closed', 'replaced', 'versions', 'bust', 'stamp', 'autoTurn', 'suppressed', 'pin', 'news'].includes(key) ? undefined : val));
    } catch { /* Unavailable storage must not block a chat. */ }
  }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(persist, 180); }
  window.addEventListener('pagehide', persist);

  function valid(tab, projectId) {
    if (tab.chat === 'new') return true;
    if (tab.chat) return state.tasks.has(tab.chat) && (state.tasks.get(tab.chat).projectId || null) === projectId;
    if (tab.note) return state.notes.has(tab.note);
    if (tab.term) return state.terms.has(tab.term) && (state.terms.get(tab.term).info.projectId || null) === projectId;
    const root = source(tab.scope);
    return !!root && !root.worktree?.removed && root.cwd === tab.cwd &&
      (tab.scope.startsWith('project-') ? root.id : tab.scope.startsWith('artifact-') ? projectOf(root) : root.projectId || null) === projectId &&
      tab.key === fileKey(tab.cwd, tab.rel, tab.scope);
  }
  function start() {
    let last = null;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE));
      for (const [id, config] of saved?.spaces || []) {
        if (id && !library.project(id)) continue;
        const space = new Workspace({ defaultFiles: !!library.project(id)?.cwd, ...config });
        const belongs = owner => owner === 'new' || (state.tasks.has(owner) && (state.tasks.get(owner).projectId || null) === id);
        space.tabs = space.tabs.filter(t => valid(t, id) && (!t.owner || belongs(t.owner)));
        space.tabs = space.tabs.filter(t => !t.borrowed || space.pinFor(t));
        for (const owner of Object.keys(space.views)) if (!belongs(owner)) delete space.views[owner];
        if (!belongs(space.chat)) space.chat = space.tabs.find(t => t.chat)?.chat || 'new';
        space.reconcile();
        spaces.set(id, space);
      }
      last = saved?.pid || null;
    } catch { spaces.clear(); }
    // The window stopped twice in a row (main.js): opened on a new session, not on what was shown, which
    // may be what stopped it. Its tabs stay in their bars. Said once, and a later reload is an ordinary one.
    const plain = new URLSearchParams(location.search).get('plain') === '1';
    if (plain) {
      // Only the one that is about to be shown: the others keep what they had open.
      spaces.get(spaces.has(last) ? last : null)?.plain();
      try { history.replaceState(null, '', location.pathname); } catch { /* shown again plain on a reload, no harm */ }
    }
    project(spaces.has(last) ? last : null);
    if (plain) {
      // The window mostly comes back by itself, a while after it stopped, with nobody looking: said now
      // and once more at the first move of the pointer or key. True also when a clicked notification
      // opens its conversation next.
      const words = 'The window stopped twice in a row, so it did not open on what it showed before. That is still in its tab.';
      const kinds = ['pointermove', 'pointerdown', 'keydown'];
      toast(words, true);
      const again = () => {
        // Not over another notice (that an agent is missing, or one with an Undo to press): after it.
        const up = document.querySelector('#toast.show');
        if (up && up.textContent !== words) return;
        for (const type of kinds) document.removeEventListener(type, again, true);
        // Not when something was opened meanwhile, by a clicked notification or by hand.
        if (w?.chat === 'new') toast(words, true);
      };
      setTimeout(() => { for (const type of kinds) document.addEventListener(type, again, true); }, 3000);
    }
  }
  function enter(id) {
    pid = id || null;
    if (!spaces.has(pid)) spaces.set(pid, new Workspace({ files: !!library.project(pid)?.cwd }));
    w = spaces.get(pid);
    state.projectId = pid;
    state.newConv = draft(pid);
  }
  function project(id) {
    enter(id);
    setView('chat');
    if (!w.tabs.length) w.openChat('new');
    render(w.chat === 'new' && resetEmptyDraft(state.newConv));
    library.reveal(pid);
  }
  async function select(id, projectId, group, found) {
    enter(projectId);
    const tab = w.openChat(id, group);
    render(id === 'new' && resetEmptyDraft(state.newConv), !found);
    // It may be on screen already, and then drawing does not move the cursor there.
    if (id === 'new') focusTab(tab.group);
    if (!found) return;
    await loadEvents(id);
    if (w.current(tab.group) !== tab) return;
    if (found.query) panes[tab.group].chat.find.show(found.query, 'e' + found.at);
    else requestAnimationFrame(() => panes[tab.group].chat.reveal('e' + found.at));
  }
  function started(id, task) {
    const space = spaces.get(id || null);
    const tab = space?.started(task.id);
    if (!tab) return;
    const visible = space.current(tab.group) === tab;
    if (space === w) render(true, visible && w.focused === tab.group);
    save();
  }

  function focus(i) {
    if (!w?.current(i)) return;
    const previousChat = w.current()?.chat;
    const tab = w.current(i);
    w.focused = i;
    if (tab.chat && tab.chat !== w.chat) {
      w.activate(tab);
      render();
      return;
    } else if (previousChat !== tab.chat && !tab.term && !state.activeTerm) {
      // Documents and notes can leave the same chat selected. Terminals refresh via markTerm.
      library.render();
    }
    panes.forEach((p, n) => p.el.classList.toggle('focused', n === i));
    markTerm();
    save();
  }
  // The sidebar marks the terminal you are in, or else the chat.
  function markTerm() {
    const id = w.current()?.term || null;
    if (state.activeTerm === id) return;
    state.activeTerm = id;
    library.render();
  }
  function focusTab(i) {
    const t = w.current(i);
    if (t?.chat) panes[i].chat.focus();
    else if (t?.note) panes[i].note.focus();
    else if (t?.term) terminals.focus(t.term);
  }
  function activate(t) {
    if (!t.chat) w.zoom = null;
    if (t.rel && w.visible(t)) t.automatic = false;
    w.activate(t);
    render(false, true);
    focusTab(w.focused);
  }
  function move(t, i, before) {
    if (before === t || !w.tabs.includes(t)) return;   // dropped where it was, or closed meanwhile
    w.zoom = null;
    w.move(t, i, before);
    render();
  }
  function close(t) {
    if (!t) return;
    if (t.term) { terminals.close(t.term); return; }   // its tab goes when it has ended
    if (t.owner) {
      const session = w.tab(chatKey(t.owner));
      if (session) session.suppressed = state.tasks.get(t.owner)?.turns;
    }
    w.close(t);
    if (t.detached && !w.tabs.some(other => other.scope === t.scope)) {
      detached.delete(t.scope);
      api.workspace.release(t.scope);
    }
    render();
    if (t.note) notes().leave(t.note);
  }
  // Closes the tab of a session. Returns what opens it again, in the same place if that is still there.
  function closeChat(id) {
    const space = w, t = w.tab(chatKey(id));
    const next = t && w.tabs[w.tabs.indexOf(t) + 1];
    const blank = !w.tab(chatKey('new'));
    close(t);
    return () => {
      if (!t || w !== space || w.tab(t.key)) { select(id, state.tasks.get(id)?.projectId); return; }
      w.closed = w.closed.filter(x => x !== t);
      w.tabs.splice(w.tabs.includes(next) ? w.tabs.indexOf(next) : w.tabs.length, 0, t);
      // The empty tab that stood in for it, unless you began to write there.
      const key = 'new:' + (pid || '');
      const stand = blank && !hasDraft(state.drafts.get(key), state.attach.get(key)) && w.tab(chatKey('new'));
      w.activate(t);
      if (stand) w.close(stand, false);
      activate(t);
    };
  }
  function pin(t) { w.pin(t); render(); }
  function restore() {
    const t = w.closed.pop();
    if (!t || !valid(t, pid)) return;
    if (t.owner && t.owner !== w.chat) w.openChat(t.owner);
    if (!w.tab(t.key)) w.tabs.push(t);
    activate(w.tab(t.key));
  }

  function drawTabs(i) {
    const { bar } = panes[i];
    const tabs = w.bar(i);
    const html = tabs.map(t => {
      const task = state.tasks.get(t.chat);
      const page = t.chat === 'new' && library.project(pid);   // the project's own page
      const term = state.terms.get(t.term)?.info;
      const name = t.chat ? task?.title || page?.name || 'New session' : t.note ? state.notes.get(t.note)?.title || 'Note'
        : term ? term.title.replace(/^(Claude|Codex|Shell) · /, '') : t.title;
      const active = w.current(i) === t;
      const icon = page ? uiIcon('folder') : t.note ? uiIcon('note') : term ? (term.kind === 'shell' ? uiIcon('terminal') : agentIcon(term.kind)) : t.chat ? agentIcon(task?.agent || state.newConv.agent) : kindIcon(t.kind);
      const shortcut = !w.visible(t);
      const pinned = t.rel && !!w.pinFor(t);
      const pinLabel = pinned ? 'Unpin from workspace' : 'Pin to workspace';
      const status = ['running', 'waiting', 'queued'].includes(task?.status) ? `<i class="session-dot state-${task.status}"></i>` : '';
      return `<div class="ws-tab ${t.chat ? 'chat-tab' : 'pv-tab'} ${active ? 'active' : ''} ${t.temporary ? 'temporary' : ''}"
          draggable="${!shortcut}" data-key="${esc(t.key)}" data-rel="${esc(t.rel || '')}" title="${esc(t.rel ? t.cwd + '/' + t.rel : term ? name + '\n' + term.cwd : name)}">
        <button class="ws-pick ${t.chat ? '' : 'pv-tab-main'}" role="tab" aria-selected="${active}">${icon}<span>${esc(name)}</span>${status}</button>
        ${t.rel && !links.has(t.scope) && (active || pinned) ? `<button class="ws-pin" title="${pinLabel}" aria-label="${pinLabel}" aria-pressed="${pinned}">${uiIcon('pin')}</button>` : ''}
        ${shortcut ? '' : `<button class="ws-x ${t.chat ? '' : 'pv-tab-x'}" aria-label="Close ${esc(name)}">${uiIcon('close')}</button>`}
      </div>`;
    }).join('');
    if (bar.snapshot === html && tabs.every((t, n) => t === bar.items[n])) return;
    bar.snapshot = html;
    bar.items = tabs;
    bar.innerHTML = html;
    for (const [n, node] of [...bar.children].entries()) {
      const t = tabs[n];
      node.querySelector('.ws-pick').onclick = () => activate(t);
      const pinBtn = node.querySelector('.ws-pin');
      if (pinBtn) pinBtn.onclick = () => pin(t);
      if (!w.visible(t)) {
        node.oncontextmenu = e => menu(e, [['Open', () => activate(t)], ['Unpin from workspace', () => pin(t)]]);
        continue;
      }
      node.querySelector('.ws-x').onclick = () => close(t);
      node.onauxclick = e => { if (e.button === 1) close(t); };
      node.ondblclick = () => { t.temporary = false; render(); };
      node.ondragstart = e => { dragTab = t; e.dataTransfer.setData('application/x-olympus-tab', t.key); e.dataTransfer.effectAllowed = 'move'; };
      node.oncontextmenu = e => {
        const summary = t.chat && library.summaryLabel(t.chat);
        menu(e, [
          ...(summary ? [[summary, () => library.refreshSummary(t.chat)]] : []),
          ...(t.rel && !links.has(t.scope) ? [[w.pinFor(t) ? 'Unpin from workspace' : 'Pin to workspace', () => pin(t)]] : []),
          ...(t.note ? notes().entries(t.note).slice(0, 3) : []),
          ...(t.chat && state.tasks.has(t.chat) ? [['Copy Link', () => notes().links.copy({ kind: 'session', id: t.chat })]] : []),
          ...(t.chat && terminals.canContinue(t.chat) ? [['Continue in the command line', () => terminals.continue(t.chat, i)]] : []),
          ['Move to other group', () => move(t, 1 - i)],
          ['Close tab', () => close(t)],
          ['Close other tabs', () => { for (const other of tabs) if (t !== other && !w.pinFor(other)) close(other); }],
          ['Reopen closed tab', restore],
        ]);
      };
    }
    panes[i].revealTab();
  }
  function setRail(open) {
    railOpen = open;
    localStorage.setItem(RAIL, open ? 'open' : 'closed');
    document.body.classList.toggle('hide-rail', !open);
    if (w && state.view === 'chat') layout();
    else placeRail();
  }
  function toggleRail() { setRail(!(railOpen ?? true)); }
  // Where the switch goes: the sidebar's top while it is open, else the first group of the sessions
  // page, or the top left of any other page.
  function placeRail(pane) {
    const open = railOpen ?? true, chat = state.view === 'chat';
    const host = open ? railHead : chat && pane ? pane : chat && w ? null : railFloat;
    railFloat.hidden = host !== railFloat;
    if (host && host !== railButton.parentElement) {
      const focused = document.activeElement === railButton;
      host.prepend(railButton);
      if (focused) railButton.focus({ preventScroll: true });
    }
    railButton.setAttribute('aria-expanded', String(open));
  }

  function showGroup(i) {
    if (!w.active.every(Boolean) || w.zoom === i) return;
    focus(i);
    w.zoom = i;
    render();
  }

  function showBoth() {
    // Restoring a split never moves a tab, even if each group has just one.
    if (w.active.every(Boolean)) {
      if (w.zoom == null) return;
      w.zoom = null;
      render();
      // A quick round trip can finish before the tab strip's resize observer runs.
      for (const pane of panes) pane.revealTab();
      return;
    }
    // A file, note or terminal goes to the right of its chat, or of the tab next to it.
    const doc = alone();
    if (!doc) return;
    const others = w.group(doc.group).filter(t => t !== doc);
    const peer = others.find(t => t.chat === w.chat) || others.at(-1);
    if (doc.group === 1) w.move(peer, 0); else w.move(doc, 1);
    w.active[0] = peer.key;
    w.activate(doc);
    render();
  }
  // What the button can put on the right while only one group is open. Two chats are never put side by
  // side by the button: drag a tab, or choose Move to other group in its menu.
  function alone() {
    const tab = w.current();
    return tab && !tab.chat && w.group(tab.group).length > 1 ? tab : null;
  }

  function layoutControls(head, split, compact) {
    // The same controls follow the visible edge, including during keyboard use.
    const focused = document.activeElement;
    if (layouts.parentElement !== head) head.append(layouts);
    const filesHost = w.files && !compact ? treeHead : head;
    if (filesButton.parentElement !== filesHost) filesHost.append(filesButton);
    leftOnly.disabled = !w.active[0];
    rightOnly.disabled = !w.active[1];
    leftOnly.setAttribute('aria-pressed', String(w.zoom === 0 || !w.active[1]));
    rightOnly.setAttribute('aria-pressed', String(w.zoom === 1 || !w.active[0]));
    both.setAttribute('aria-pressed', String(split && w.zoom == null));
    both.disabled = !split && !alone();
    both.title = split ? 'Show both groups side by side' : both.disabled ? 'A file you open is shown beside the chat' : 'Show this on the right';
    both.setAttribute('aria-label', both.title);
    filesButton.title = w.files ? 'Hide file browser' : 'Show file browser';
    filesButton.setAttribute('aria-label', filesButton.title);
    filesButton.setAttribute('aria-expanded', String(w.files));
    filesButton.classList.toggle('on', w.files);
    if (focused === filesButton || layouts.contains(focused)) focused.focus({ preventScroll: true });
  }

  function layout() {
    if (!w) return;
    const split = w.active.every(Boolean);
    const zoom = w.zoom;
    if (railOpen == null) setRail(w.left !== false);
    const left = railOpen;
    const widths = w.sidebarWidths(innerWidth);
    $('#rail').style.width = Math.min(widths.rail, split && zoom == null ? innerWidth - 648 : innerWidth * .4) + 'px';
    $('#rail-resize').hidden = !left;
    $('#tree-resize').hidden = !w.files;
    $('#explorer').hidden = !w.files;
    $('#explorer').style.width = widths.files + 'px';
    // A floating browser starts below the layout controls. Keep the same
    // placement when zooming either group so the controls stay under the pointer.
    const compact = split && innerWidth - (left ? $('#rail').offsetWidth : 0) < 862;
    $('#view-chat').classList.toggle('overlay-files', compact);
    container.classList.toggle('split', split && zoom == null);
    container.style.setProperty('--share', w.ratio * 100 + '%');
    $('#split-resize').hidden = !split || zoom != null;
    panes.forEach(({ el }, i) => {
      el.hidden = !w.active[i] || (zoom != null && zoom !== i);
      el.classList.toggle('open', !el.hidden);
      el.classList.toggle('focused', w.focused === i);
    });
    const last = panes.findLast(p => !p.el.hidden);
    if (last) layoutControls(last.el.querySelector('.ws-head'), split, compact);
    // Only the leftmost visible header shares space with the native controls.
    // Zooming the right group can make it the first (and only) visible pane.
    const first = panes.find(p => !p.el.hidden);
    if (state.view === 'chat') placeRail(first?.el.querySelector('.ws-head') || railHead);
  }
  function render(force = false, focusChat = false) {
    if (!w) return;
    w.reconcile();
    if (!w.active.some(Boolean)) w.openChat('new');
    state.conv.selected = w.chat;
    layout();
    panes.forEach(({ main, chat, doc, viewer, note, noteBox, holder }, i) => {
      drawTabs(i);
      const tab = w.current(i);
      main.hidden = !tab?.chat;
      doc.hidden = !tab?.rel;
      chat.show(tab?.chat ? tab : null, force, focusChat && i === w.focused);
      viewer.show(tab?.rel ? tab : null, [...w.tabs, ...w.replaced]);
      noteBox.hidden = !tab?.note;
      note.show(tab?.note || null);
      holder.hidden = !tab?.term;
      terminals.mount(holder, tab?.term || null);
    });
    markTerm();
    library.render();
    explorer.render();
    save();
  }
  function showArtifacts() {
    Object.assign(w.tree, { changes: false, kept: true });
    toggleFiles(true);
  }
  function toggleFiles(show) {
    w.files = typeof show === 'boolean' ? show : !w.files;
    render();
  }

  function openFile(file, { owner = null, group, temporary = false, beside = false, auto = false } = {}) {
    if (auto && owner !== w.chat) return;
    const scope = file.scope || owner;
    const root = source(scope);
    if (!root?.cwd || root.worktree?.removed || (file.cwd && root.cwd !== file.cwd)) return;
    const { rel } = file;
    const kind = file.kind || kindOf(rel);
    if (!kind) {
      if (!auto) menuForExternal(file, root);
      return;
    }
    const key = fileKey(root.cwd, rel, scope);
    const existing = w.tab(key);
    if (auto && existing) {
      if (w.current(existing.group) === existing) {
        if (existing.scope.startsWith('project-') && owner && !existing.v) {
          existing.scope = owner;
          render();
        }
        panes[existing.group].viewer.changed();
        return;
      }
      return;
    }
    const chat = w.tab(chatKey(owner));
    const turn = state.tasks.get(owner)?.turns;
    const mode = state.settings.documentPreview;
    if (auto && (mode === 'off' || !chat || state.view !== 'chat' || w.current() !== chat ||
      chat.suppressed === turn || chat.autoTurn === turn || w.zoom != null)) return;
    const narrow = container.clientWidth < 710;
    const origin = chat?.group ?? w.focused;
    let target = group ?? (beside || ((chat || w.current()?.chat) && !narrow) ? 1 - origin : origin);
    if (auto) {
      chat.autoTurn = turn;
      if (mode === 'tab') target = origin;
      else {
        if (narrow) return;
        target = 1 - origin;
        const other = w.current(target);
        if (other && (other.owner !== owner || w.pinFor(other) || !other.automatic || other.v)) return;
      }
    }
    // From Artifacts: its own versions, also in a tab that is open already.
    if (existing && scope.startsWith('artifact-') && existing.scope !== scope) Object.assign(existing, { scope, versions: [], v: null });
    w.zoom = null;
    const doc = { key, scope, cwd: root.cwd, title: file.title || fileName(rel),
      rel, kind, owner, automatic: auto };
    const tab = w.openFile(doc, { group: target, temporary, background: auto, auto });
    if (auto && mode !== 'tab') w.activate(tab, false);
    if (beside && tab.group !== target) w.move(tab, target);
    if (!auto) {
      tab.automatic = false;
      if ($('#view-chat').classList.contains('overlay-files')) w.files = false;
    }
    render();
  }
  function menuForExternal(file, root) {
    const path = fileOnDisk(root, file.rel);
    if (confirm('Open “' + fileName(file.rel) + '” in its default app?')) api.openPath(path);
  }
  // What a conversation shows takes the place of what it showed before, until you keep the tab.
  function fromChat(id, file, options) {
    openFile(file, { temporary: true, ...options, owner: id });
  }
  async function openLink(id, path, button) {
    if (button.disabled) return;
    button.disabled = true;
    const space = w;
    const file = await attempt(() => api.preview.link(id, path));
    button.disabled = false;
    if (!file || !button.isConnected || space !== w || state.view !== 'chat' || !state.tasks.has(id)) return;
    if (file.scope.startsWith('linked-')) links.set(file.scope, { cwd: file.cwd, projectId: pid, owner: id });
    fromChat(id, file);
  }
  function chatTarget(fresh, from) {
    const t = !fresh && w.tab(chatKey(w.chat));
    if (t && w.current(t.group) === t) return t.group;
    const group = from != null ? 1 - from : t?.group ?? 0;
    const tab = w.openChat(t?.chat || 'new', group);
    if (from === tab.group) w.move(tab, group);
    w.zoom = null;
    render(fresh && resetEmptyDraft(state.newConv));
    return tab.group;
  }
  async function quote(i, text, file, at) {
    // Changes to an artifact are asked for in the session it belongs to.
    const bound = ownerOf(state.shelf.get(file?.scope));
    if (bound && w.chat !== bound.id) w.openChat(bound.id, 1 - i);
    const group = chatTarget(false, i);
    const t = w.current(group);
    if (t.chat !== 'new') await loadEvents(t.chat);
    if (w.current(group) === t) panes[group].chat.quote(text, file, { rect: at });
  }
  async function attach(file, fresh = false, dest) {
    const group = dest ?? chatTarget(fresh);
    const t = w.current(group);
    if (!t?.chat) return;
    if (t.chat !== 'new') await loadEvents(t.chat);
    if (w.current(group) !== t) return;
    const stamp = file.upload ? null : await attempt(() => api.workspace.stamp(file.scope, file.rel));
    if (w.current(group) !== t) return;
    if (!file.upload && !stamp) return toast('This file is no longer available.');
    panes[group].chat.attach({ ...file, size: file.size ?? Number(stamp?.split('/')[1]) });
  }
  async function copy(source) {
    if (await attempt(async () => { await copyImage(api, source); return true; })) toast('Image copied');
  }
  function fileMenu(e, id, rel, seq) {
    const t = state.tasks.get(id);
    const f = { scope: id, rel, kind: kindOf(rel), path: fileOnDisk(t, rel) };
    menu(e, [['Open', () => fromChat(id, f, { temporary: false })], ...(f.kind === 'image' ? [['Copy image', () => copy({ id, rel })]] : []), ...shelf.entry(f, id),
      ...(seq ? [['Hide from chat', () => attempt(() => api.tasks.chatFile(id, rel, false, Number(seq)))]] : []),
      ['Open in default app', () => api.openPath(f.path)],
      ['Copy path', () => navigator.clipboard.writeText(f.path)], ['Show in Finder', () => api.reveal(f.path)]]);
  }
  // Resolve a saved tab only against a currently authorized folder. Never silently
  // substitute another checkout with a file of the same name.
  function keep(id) {
    if (library.project(pid)?.cwd === state.tasks.get(id)?.cwd) return [];
    return [...new Set(w.tabs.filter(t => t.scope === id && (t.owner !== id || t.pinned) && !sessionOnly(t.rel)).map(t => t.rel))];
  }
  // ---------- terminals and notes ----------

  // Where a new terminal starts: the folder of the tab you are in. For a session in its own worktree
  // that is the worktree, so you see the files the agent is changing.
  function terminalFolder(i) {
    const t = w.current(i);
    const task = state.tasks.get(t?.chat);
    if (task && !task.worktree?.removed) return task.cwd;
    return state.terms.get(t?.term)?.info.cwd || library.project(pid)?.cwd || '';
  }
  function addMenu(e, i) {
    const r = e.currentTarget.getBoundingClientRect();
    const cwd = terminalFolder(i);
    const keys = { session: railKey.startsWith('⌘') ? '⌘T' : 'Ctrl+T', terminal: cwd.split('/').filter(Boolean).pop() || 'home folder', note: '' };
    const run = {
      session: () => select('new', pid, i),
      terminal: () => terminals.open({ kind: 'shell', cwd, projectId: pid }, i),
      note: () => newNote(i),
    };
    menu({ preventDefault() {}, clientX: r.left, clientY: r.bottom + 4 }, Object.keys(ADD).map(k => [ADD[k][1], run[k]]), box => {
      box.classList.add('add-menu');
      Object.keys(ADD).forEach((k, n) => {
        const b = box.children[n];
        b.dataset.add = k;
        b.innerHTML = `${uiIcon(ADD[k][0])}<span>${ADD[k][1]}</span>${keys[k] ? `<small title="${k === 'terminal' ? esc(cwd) : ''}">${esc(keys[k])}</small>` : ''}`;
      });
      box.addEventListener('keydown', ev => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
        if (!step) return;
        ev.preventDefault();
        const all = [...box.children];
        all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
      });
    });
  }
  async function newNote(i) {
    const project = pid;
    const id = await notes().create(project);
    if (id && pid === project) openNote(id, { group: i });
  }
  function showTab(tab, group) {
    if (state.view !== 'chat') setView('chat');
    w.zoom = null;
    const t = w.openFile({ owner: null, ...tab }, { group: group ?? w.focused });
    render();
    focusTab(t.group);
  }
  // beside: next to what is open in the project you were in last.
  function openNote(id, { project: p = pid, group, beside = false } = {}) {
    if (!state.notes.has(id)) return;
    if (p !== pid) enter(p);
    if (beside) {
      const chat = w.tab(chatKey(w.chat));
      group = container.clientWidth >= 710 || !container.clientWidth ? 1 - (chat?.group ?? w.focused) : w.focused;
    }
    showTab({ key: 'note:' + id, note: id }, group);
    const tab = w.tab('note:' + id);
    if (beside && tab.group !== group) move(tab, group);
  }
  function openTerm(id, group) {
    const info = state.terms.get(id)?.info;
    if (!info) return;
    if ((info.projectId || null) !== pid) { enter(info.projectId); group = undefined; }
    showTab({ key: 'term:' + id, term: id }, group);
  }
  // Terminals ended or moved to another project, notes renamed or deleted.
  function othersChanged() {
    let gone = false;
    for (const [projectId, space] of spaces) for (const t of [...space.tabs]) {
      if ((t.term || t.note) && !valid(t, projectId)) { space.close(t, false); gone = true; }
    }
    if (!w) return;
    if (gone) render(); else panes.forEach((_, i) => drawTabs(i));
  }
  // Notes can have changed on their own page meanwhile.
  const resume = () => { if (w) panes.forEach((p, i) => p.note.show(w.current(i)?.note || null)); };
  const hasNote = id => [...spaces.values()].some(space => space.tabs.some(t => t.note === id));

  function forget(id) {
    for (const [scope, link] of links) if (link.owner === id) links.delete(scope);
    for (const [projectId, space] of spaces) {
      const visiblePin = space.tabs.find(t => t.owner === id && t.pinned && space.current(t.group) === t);
      const chat = space.tab(chatKey(id));
      if (chat) space.close(chat, false);
      for (const t of [...space.tabs]) {
        if (t.owner === id && !t.pinned) { space.close(t, false); continue; }
        if (t.owner === id) {
          // Keep an explicit pin accessible even after its originating chat is gone.
          const local = space.tab(t.key);
          if (local && local !== t) {
            t.pinned = false;
            local.pinned = true;
            local.borrowed = false;
            space.close(t, false);
            continue;
          }
          t.owner = space.chat;
          if (t === visiblePin && !space.active[t.group]) space.activate(t, !space.active.some(Boolean));
        }
        if (t.scope !== id) continue;
        const project = library.project(projectId);
        const other = [...state.tasks.values()].find(task => task.id !== id && (task.projectId || null) === projectId &&
          !task.worktree?.removed && task.cwd === t.cwd);
        const replacement = project?.cwd === t.cwd ? 'project-' + project.id : other?.id;
        if (sessionOnly(t.rel) || (!replacement && state.tasks.has(id))) { space.close(t, false); continue; }
        if (replacement) t.scope = replacement;
        else {
          detached.set(id, { cwd: t.cwd, projectId });
          t.detached = true;
        }
        t.versions = [];
        t.v = null;
      }
      for (const list of ['closed', 'replaced']) space[list] = space[list].filter(t => t.chat !== id && t.scope !== id && t.owner !== id);
      delete space.views[id];
      if (space.tree.root === id) space.tree.root = '';
      const livePaths = new Set([library.project(projectId)?.cwd]);
      for (const t of state.tasks.values()) if ((t.projectId || null) === projectId) livePaths.add(t.cwd);
      for (const path of Object.keys(space.tree.expanded)) if (!livePaths.has(path)) delete space.tree.expanded[path];
    }
    if (!detached.has(id)) api.workspace.release(id);
    render();
  }
  function projectsChanged() {
    for (const [key, space] of spaces) {
      if (key && !library.project(key)) { spaces.delete(key); continue; }
      for (const t of [...space.tabs]) if (!valid(t, key)) space.close(t, false);
    }
    if (!spaces.has(pid)) project(null);
    else render(true);
  }
  function taskUpdate(t, prev, changed) {
    if (!w) return;
    if (prev && (t.projectId !== prev.projectId || (t.worktree?.removed && !prev.worktree?.removed))) {
      const follow = w.chat === t.id;
      forget(t.id);
      if (follow) select(t.id, t.projectId);
      return;
    }
    for (const [i, p] of panes.entries()) {
      p.chat.update(t, changed, isBusy(prev) && t.status === 'done');
      if (changed) drawTabs(i);
    }
    if (changed && t.id === w.chat) explorer.refresh();
  }
  api.workspace.onShortcut(input => {
    dismissMenu?.();   // these keys do not reach the page, where an open menu listens for shortcuts
    const quick = $('#quick-ask[open]');
    if (quick && input.key === 'w') quick.requestClose();
    if (!w || quick || input.key === 'n' || $('.modal-back, #model-pop, .image-preview[open]')) return;
    if (input.key === 'w' && (artifacts.close() || state.view === 'artifacts')) return;
    if (state.view !== 'chat') {
      if (input.key === 'w' && state.view === 'notes') { notes().close(); return; }
      if (input.key === 'w') { window.close(); return; }
      setView('chat');
    }
    shortcut(input);
  });
  function shortcut(e) {
    if (!w) return false;
    const k = e.altKey && /^Digit[1-9]$/.test(e.code) ? e.code.slice(-1) : e.key.toLowerCase();
    if (k === 't') { if (e.shiftKey) restore(); else select('new', pid); }
    else if (k === 'w') close(w.current());
    else if (k === 'p') { toggleFiles(true); explorer.search(); }
    else if (k === 'f' && !e.shiftKey && !e.altKey) {
      if (w.current()?.chat) panes[w.focused].chat.find.open();
      else toast('Find works in conversations, not in files yet.');
    } else if (k === 'g' && w.current()?.chat && panes[w.focused].chat.find.isOpen()) panes[w.focused].chat.find.step(e.shiftKey ? -1 : 1);
    else if ((k === ']' || k === '[') && e.shiftKey) {
      const tabs = w.bar(w.focused);
      activate(tabs[(tabs.indexOf(w.current()) + (k === ']' ? 1 : -1) + tabs.length) % tabs.length]);
    } else if (/^[1-9]$/.test(k) && e.altKey) {
      const tab = w.bar(w.focused)[Number(k) - 1];
      if (tab) activate(tab);
    } else return false;
    e.preventDefault?.();
    return true;
  }

  function resize(selector, key, min, max, panel) {
    const handle = $(selector);
    handle.ondblclick = () => { w[key] = panel ? undefined : .5; layout(); save(); };
    handle.onpointerdown = e => {
      e.preventDefault(); // A native drag from the adjacent row would cancel pointer capture.
      const original = w[key], x = e.clientX;
      const start = panel ? $(panel).offsetWidth : original;
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add('resizing');
      handle.onpointermove = ev => {
        const delta = ev.clientX - x;
        const amount = panel ? (key === 'filesWidth' ? -delta : delta) : delta / container.clientWidth;
        w[key] = delta ? clamp(start + amount, min, max) : original;
        layout();
      };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        document.body.classList.remove('resizing');
        save();
      };
    };
  }
  resize('#rail-resize', 'railWidth', 224, 400, '#rail');
  resize('#tree-resize', 'filesWidth', 232, 440, '#explorer');
  resize('#split-resize', 'ratio', .28, .72);
  window.addEventListener('resize', layout);
  // Poll metadata only for the two visible files. Reloading a historical version
  // or changing a background tab must never replace the active preview.
  setInterval(async () => {
    if (!w || state.view !== 'chat' || document.hidden) return;
    for (const [i, pane] of panes.entries()) {
      const doc = w.current(i);
      if (!doc?.rel || pane.el.hidden || sessionOnly(doc.rel) || doc.v) continue;
      const stamp = await api.workspace.stamp(doc.scope, doc.rel).catch(() => null);
      if (doc !== w.current(i) || doc.v) continue;
      if (doc.stamp !== undefined && stamp !== doc.stamp) pane.viewer.changed();
      doc.stamp = stamp;
    }
  }, 2400);

  return {
    start, select, closeChat, project, started, render, taskUpdate, fromChat, openLink, fileMenu, bookmark, copy, shelfChanged, forget, projectsChanged, shortcut, toggleFiles, showArtifacts,
    openNote, openTerm, othersChanged, hasNote, resume, moveArtifact, unkeep,
    keep, showRail() { setRail(true); }, toggleRail, placeRail: () => (state.view === 'chat' && w ? layout() : placeRail()),
    activeChat: () => w?.current()?.chat,
    refreshFiles: explorer.refresh,
    // Escape closes it before it stops the agent. True when there was one to close.
    closeFind() {
      const find = panes[w?.focused]?.chat.find;
      if (!find?.isOpen()) return false;
      find.close();
      return true;
    },
    event(id, ev) { for (const p of panes) p.chat.event(id, ev); },
    draggingFile: () => !!dragFile,
    dropFile(e, i) {
      const file = dragFile;
      if (!file) return false;
      dragFile = null;
      e.preventDefault();
      attach(file, false, i);
      return true;
    },
  };
}
