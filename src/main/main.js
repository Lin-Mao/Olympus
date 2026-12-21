const { app, BrowserWindow, ipcMain, dialog, shell, Notification, net, nativeTheme, clipboard, nativeImage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { Settings, notesFolder } = require('./settings');
const { resolveInside } = require('./artifacts');
const { readSources } = require('./projects');
const { problems, inWords } = require('./files');
const { TaskManager } = require('./tasks');
const { DraftStore } = require('./drafts');
const { ActivityStore } = require('./activity');
const { TerminalManager } = require('./terminals');
const history = require('./history');
const { SessionSearch } = require('./search');
const { getEnv, resolveAgents } = require('./env');
const { UsageService } = require('./usage');
const { ModelCatalog } = require('./models');
const { LiveMonitor } = require('./live');
const { registerMemory } = require('./memory-ipc');
const { Notes } = require('./notes');
const { SessionCards } = require('./session-cards');
const { QuickAsk } = require('./quick-ask');
const { createKeepAwake } = require('./keep-awake');
const preview = require('./preview');
const { Thumbs } = require('./thumbs');
const { openDocumentLink, forgetLinks } = require('./document-links');
const { browse, changes, fileStamp, retainTabs, releaseTabs, workspaceRoot } = require('./workspace-files');

const dev = !app.isPackaged && process.argv.includes('--olympus-dev') ? require('../../scripts/dev.cjs') : null;
app.setName(dev ? 'Olympus Dev' : 'Olympus');
if (dev) dev.init(app);
const background = process.env.OLYMPUS_BACKGROUND === '1';
// Dev selects its own userData first. Only the owner may load or write tasks.
if (!app.requestSingleInstanceLock({ background })) {
  app.quit();
  return;
}
const appIcon = path.join(__dirname, '..', '..', 'assets', 'olympus.png');
preview.registerScheme();

let win = null;
let screenLocked = false;
function isAway() {
  return screenLocked || !win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isFocused();
}
let organizer, quickAsk, notes;
let settings; let tasks; let terms; let usage; let live; let models; let cards; let activity;

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// Match the renderer's --bg so there's no flash of the wrong color before the page paints.
const windowBg = () => (nativeTheme.shouldUseDarkColors ? '#15171c' : '#ffffff');
nativeTheme.themeSource = 'system';
nativeTheme.on('updated', () => {
  if (win && !win.isDestroyed()) win.setBackgroundColor(windowBg());
});

// Runs from source open behind the other windows without activating, so starting or restarting a
// development copy never takes the keyboard from whatever you are working in. Click its Dock icon to
// see it. OLYMPUS_BACKGROUND=1 (the end-to-end tests) also hides the Dock icon.
if (background && process.platform === 'darwin' && app.dock) app.dock.hide();

function createWindow({ front = app.isPackaged && !background } = {}) {
  win = new BrowserWindow({
    show: front,
    width: 1400, height: 900, minWidth: 900, minHeight: 560,
    title: app.getName(),
    icon: appIcon,
    backgroundColor: windowBg(),
    // Center the native 14pt controls in the renderer's 52pt workspace bar.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 19 },
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      additionalArguments: dev ? ['--olympus-dev'] : [],
      contextIsolation: true,
      nodeIntegration: false,
      safeDialogs: true,   // a page in the preview that keeps showing alerts can be stopped
      sandbox: true,
      plugins: true, // Chromium's PDF viewer, for PDF previews
    },
  });
  if (process.platform === 'darwin') {
    // Reapply on renderer reload as well as native full-screen transitions.
    const updateInset = () => send('window:traffic-lights', !win.isFullScreen());
    win.webContents.on('dom-ready', updateInset);
    win.on('enter-full-screen', updateInset);
    win.on('leave-full-screen', updateInset);
  }
  if (!front) win.once('ready-to-show', () => {
    win.showInactive();
    if (process.platform === 'darwin') win.blur(); // sends it to the back; ignored while hidden
  });
  // Keep Cmd+W in the workspace even when a cross-origin document has focus.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing || !(process.platform === 'darwin' ? input.meta : input.control) || input.alt) return;
    const key = input.key.toLowerCase();
    if (!['w', 'p', 't'].includes(key) && !(key === 'n' && input.shift)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) send('app:shortcut', { key, shiftKey: input.shift });
  });
  // Minimize keeps the question. Closing or replacing its renderer discards it.
  // A new page starts with the Live view closed, so stop watching for the old one (nettop, once a second).
  // Only once the new page is there: a navigation the window refuses (a file dropped on it) starts too.
  win.webContents.on('did-navigate', () => { quickAsk.discard(); forgetLinks(); if (live?.watching) live.watch(false); });
  const page = win;
  const index = path.join(__dirname, '..', 'renderer', 'index.html');
  let loadedAt = 0, crashes = 0, retry = null, stopped = false;
  // plain: after the window stopped twice in a row. What was shown may be what stopped it, and shown
  // again at once it would stop the window again, every time and for good: the page then opens on a new
  // session, with its tabs still in their bars (workspace.js).
  const reopen = (plain = false) => {
    clearTimeout(retry);
    stopped = false;
    loadedAt = Date.now();
    if (!page.isDestroyed()) page.loadFile(index, plain === true ? { query: { plain: '1' } } : undefined);
  };
  win.webContents.on('render-process-gone', (_event, { reason }) => {
    quickAsk.discard();
    if (live?.watching) live.watch(false);
    if (reason === 'clean-exit' || page.isDestroyed()) return;
    console.error('window:', reason);
    // Sessions and terminals run in this process, so a fresh page picks up where they are. A page that
    // stops again soon after is not loaded again at once: a plain page says so, and the window tries
    // again later, a little later each time.
    crashes = Date.now() - loadedAt < 10000 ? crashes + 1 : 0;
    if (!crashes) return setImmediate(() => reopen());
    const secs = Math.min(30 * 2 ** (crashes - 1), 600);
    clearTimeout(retry);
    retry = setTimeout(() => reopen(true), secs * 1000);
    stopped = true;
    setImmediate(() => { if (!page.isDestroyed()) page.loadFile(path.join(__dirname, '..', 'renderer', 'stopped.html'), { query: { wait: String(secs) } }); });
  });
  win.on('closed', () => { clearTimeout(retry); quickAsk.discard(); forgetLinks(); if (live?.watching) live.watch(false); });
  // A notification clicked while that page is shown asks for the conversation: the app comes back first.
  win.reopenStopped = () => { if (!stopped) return false; reopen(true); return true; };
  preview.guardFrames(win.webContents, (url) => shell.openExternal(url));
  win.loadFile(index);
  // Links in agent output open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // "Reload now" on the page shown after repeated crashes.
  win.webContents.on('did-navigate-in-page', (_e, url) => { if (stopped && url.endsWith('#reload')) reopen(true); });
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; }
    catch (err) { return { ok: false, error: inWords(err) }; }
  });
}

// Electron would stop everything, with every session in it, until you answer its message. Once there is a
// window, say it there instead.
let problemAt = 0;
function unexpected(err) {
  console.error('unexpected:', err?.stack || err);
  if (Date.now() - problemAt < 60e3) return;
  problemAt = Date.now();
  send('app:problem', `Something went wrong: ${err?.message || err}`);
}

// What a page may ask of the system. Electron says yes to everything unless told otherwise, so a page
// an agent wrote, printed to a PDF or drawn for a thumbnail in a window of its own, could have the
// microphone, your place, notifications or the clipboard asked for in Olympus's name. Only Olympus's own
// page gets anything, and only the clipboard (Copy buttons, and pasting as plain text in a note).
function guardPermissions(ses) {
  const OWN = new Set(['clipboard-sanitized-write', 'clipboard-read']);
  const ownPage = (url) => typeof url === 'string' && url.startsWith('file://') && /\/renderer\/index\.html(?:[?#]|$)/.test(url);
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(OWN.has(permission) && !!win && !win.isDestroyed() && wc === win.webContents && details?.isMainFrame !== false && ownPage(details?.requestingUrl || wc.getURL()));
  });
  // Asked without a request too (is it allowed already?), sometimes without saying which page asks.
  ses.setPermissionCheckHandler((wc, permission, origin, details) => OWN.has(permission) && details?.isMainFrame !== false
    && (wc ? !!win && !win.isDestroyed() && wc === win.webContents && ownPage(wc.getURL()) : String(origin || '').startsWith('file://')));
  ses.setDevicePermissionHandler(() => false);   // no USB, serial or HID device for any page
}

app.whenReady().then(async () => {
  guardPermissions(session.defaultSession);
  if (!app.isPackaged && !background) app.dock?.setIcon(appIcon);
  const dataDir = app.getPath('userData');
  settings = new Settings(dataDir, dev?.defaults);
  activity = new ActivityStore(dataDir);
  tasks = new TaskManager(dataDir, settings, {
    activity, notes: () => notes, trashItem: (p) => shell.trashItem(p),
    isAway: () => process.platform === 'darwin' && isAway(),
    inTerminal: (t) => !!terms?.list().some((x) => !x.exited && x.resumeId && x.resumeId === t.sessionId && x.kind === t.agent),
  });
  const drafts = new DraftStore(dataDir, tasks);
  handle('drafts:list', () => drafts.list());
  handle('drafts:read', id => drafts.read(id));
  handle('drafts:write', (id, value) => drafts.write(id, value));
  // At most as much zoom as leaves the page 760 by 480: beyond it the layout no longer fits (200% on the
  // smallest window left the conversation no height). On a window 1400 wide that is still 184%.
  ipcMain.on('window:fit-zoom', (event) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    const [width, height] = win.getContentSize();
    const most = Math.max(1, Math.min(width / 760, height / 480));
    if (event.sender.getZoomFactor() > most + 0.01) event.sender.setZoomFactor(most);
  });
  ipcMain.on('drafts:flush', (event, id, value) => {
    try { drafts.write(id, value); } catch (err) { console.error('draft:', err.message); }
    event.returnValue = true;
  });
  tasks.on('removed', id => drafts.discard(id));
  quickAsk = new QuickAsk(tasks, settings);
  handle('quick:ask', (agent, text) => quickAsk.ask(agent, text, action => send('quick:web', action)));
  handle('quick:stop', () => quickAsk.stop());
  handle('quick:discard', () => quickAsk.discard());
  handle('quick:save', () => quickAsk.save());
  preview.register({ tasks, artifacts: tasks.artifacts });
  terms = new TerminalManager(settings, tasks.pins);

  models = new ModelCatalog({ dataDir, getEnv, resolveAgents, settings });
  organizer = registerMemory({ tasks, models, getEnv, resolveAgents, handle, send, getWindow: () => win });
  cards = new SessionCards({ tasks, settings, getEnv, resolveAgents, models });
  usage = new UsageService({ settings, tasks, getEnv, resolveAgents, fetchImpl: (url, opts) => net.fetch(url, opts), stateFile: path.join(dataDir, 'usage-checks.json') });

  tasks.on('task', (t) => { send('task:update', t); updateBadge(); });
  tasks.on('event', (id, ev) => send('task:event', id, ev));
  tasks.on('removed', (id) => { forgetLinks(id); send('task:removed', id); updateBadge(); });
  tasks.shelf.on('update', (rows) => send('artifacts:update', rows));
  tasks.on('attention', (t, kind) => notify(t, kind));
  usage.on('update', (u) => send('usage:update', u));
  terms.on('data', (id, data, at) => send('term:data', id, data, at));
  terms.on('exit', (id, code) => send('term:exit', id, code));

  live = new LiveMonitor({ tasks, terms, getEnv });
  live.isPaused = () => !win || win.isDestroyed() || !win.isVisible();
  live.isAway = () => !win || win.isDestroyed() || !win.isFocused();
  app.on('browser-window-focus', () => live.poke());
  live.on('update', (rows) => { send('live:update', rows); usage.follow(rows); });
  handle('live:watch', (on) => live.watch(on));

  // App
  let keepAwake;
  if (process.platform === 'darwin') {
    const { powerMonitor, powerSaveBlocker } = require('electron');
    powerMonitor.on('lock-screen', () => { screenLocked = true; });
    powerMonitor.on('unlock-screen', () => { screenLocked = false; });
    keepAwake = createKeepAwake({
      powerMonitor, powerSaveBlocker,
      changed: mode => send('keep-awake:update', mode),
      problem: text => send('app:problem', text),
    });
    handle('keep-awake:toggle', keepAwake.toggle);
    app.once('will-quit', keepAwake.dispose);
  }
  handle('profile:get', (since) => ({
    name: path.basename(app.getPath('home')), ...activity.snapshot(since),
  }));
  handle('app:info', async () => {
    const env = await getEnv();
    const bins = await resolveAgents(settings.get());
    return { agents: bins, sources: history.sources(env), dataDir, platform: process.platform, problems, keepAwake: keepAwake?.mode() };
  });
  handle('settings:get', () => settings.get());
  handle('settings:set', (patch) => {
    const previous = settings.get();
    const saved = settings.set(patch);
    if (saved.maxParallel !== previous.maxParallel) tasks.pumpQueue();
    if (notesFolder(saved) !== notesFolder(previous)) { notes.open(); send('notes:update'); }
    return saved;
  });
  handle('dialog:folder', async (defaultPath) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath });
    return r.canceled ? null : r.filePaths[0];
  });
  // A full path only. A relative one would be looked for where the app was started, which is / once installed.
  const fullPath = (p) => {
    if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw Error('This is not the full path of a file.');
    return p;
  };
  handle('shell:open', (p) => shell.openPath(fullPath(p)));
  handle('shell:reveal', (p) => { shell.showItemInFolder(fullPath(p)); return true; });

  // Projects and local session metadata
  handle('projects:list', () => tasks.projects.items);
  handle('projects:reorder', (ids) => tasks.projects.reorder(ids));
  handle('projects:save', (input) => tasks.projects.save(input));
  handle('projects:remove', async (id) => {
    // Its sessions start again without the project's instructions, which would end commands left running.
    if (tasks.list().some(t => t.projectId === id && (['running','waiting','queued','stopping'].includes(t.status) || t.background?.length))) {
      throw Error('Finish the project’s running conversations and their background commands first.');
    }
    const file = tasks.memory.file(id);
    if (fs.existsSync(file)) await shell.trashItem(file);
    tasks.removeProject(id);
    for (const info of terms.list()) if (info.projectId === id) info.projectId = null;
  });
  handle('projects:import', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Add project knowledge', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF and text files', extensions: ['pdf', 'txt', 'md', 'mdx', 'csv', 'json', 'yaml', 'yml', 'tex', 'rst', 'tsv'] }],
    });
    return result.canceled ? [] : readSources(result.filePaths);
  });
  handle('tasks:update', (id, patch) => tasks.update(id, patch));
  handle('tasks:chatFile', (id, rel, visible, seq) => tasks.setChatFile(id, rel, visible, seq));

  // Notes
  notes = new Notes({
    dataDir, folder: () => notesFolder(settings.get()), trashItem: (p) => shell.trashItem(p),
    hasProject: (id) => tasks.projects.items.some((p) => p.id === id),
  });
  notes.on('update', () => send('notes:update'));
  handle('notes:catalog', () => ({ groups: notes.groups, rows: notes.list() }));
  handle('notes:list', (query) => notes.list(query));
  handle('notes:read', (id) => notes.read(id));
  handle('notes:create', (projectId, title, groupId) => notes.create(tasks.projects.get(projectId)?.id || null, title, groupId));
  handle('notes:saveGroup', (id, name) => notes.saveGroup(id, name));
  handle('notes:reorderGroups', (ids) => notes.reorderGroups(ids));
  handle('notes:removeGroup', (id) => notes.removeGroup(id));
  handle('notes:moveToGroup', (id, groupId) => notes.moveToGroup(id, groupId));
  handle('notes:write', (id, text, base) => notes.write(id, text, base));
  handle('notes:rename', (id, title) => notes.rename(id, title));
  handle('notes:link', (id, projectId) => notes.link(id, projectId));
  handle('notes:pin', (id, pinned) => notes.pin(id, pinned));
  handle('notes:remove', (id) => notes.remove(id));
  handle('notes:leave', (id) => notes.leave(id));
  handle('notes:addImage', (type, data) => notes.addImage(type, data));
  handle('notes:image', (rel) => notes.image(rel));
  // The last words typed, while the window is closing.
  ipcMain.on('notes:flush', (event, id, text, base) => {
    try { notes.write(id, text, base); } catch (err) { console.error('note:', err.message); }
    event.returnValue = true;
  });

  // Tasks
  handle('tasks:list', () => tasks.list());
  handle('tasks:readReply', (id, seq) => tasks.readReply(id, seq));
  handle('tasks:events', (id) => tasks.events(id));
  handle('tasks:create', (opts) => tasks.start(opts, async ({ source, base }) => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', message: 'The busy folder has uncommitted changes',
      detail: `An isolated worktree starts at ${base.slice(0, 8)} and won't include those changes. Queue this session if it needs the latest files in ${source}.`,
      buttons: ['Create worktree', 'Queue in original', 'Cancel'], defaultId: 1, cancelId: 2,
    });
    return ['isolate', 'queue', 'cancel'][response];
  }));
  handle('tasks:worktree', (id, action, token) => tasks.worktreeAction(id, action, token, terms.list()));
  // keepDraft: a reply sent from beside a quoted passage. What is in the message box was not sent.
  handle('tasks:send', (id, text, attachments, memory, keepDraft) => (keepDraft
    ? tasks.send(id, text, attachments, memory) : drafts.submit(id, () => tasks.send(id, text, attachments, memory))));
  handle('tasks:steer', (id, message) => message.pendingId
    ? tasks.steer(id, message) : drafts.submit(id, () => tasks.steer(id, message)));

  handle('workspace:browse', (id, options) => browse(tasks, id, options));
  handle('workspace:stamp', (id, rel) => fileStamp(tasks, id, rel));

  // Artifacts. A file is named by the folder it was found in: a session's or a project's.
  handle('artifacts:list', () => tasks.shelf.list());
  handle('artifacts:add', (scope, rel, sessionId) => {
    const root = workspaceRoot(tasks, scope);
    const file = root && resolveInside(root.cwd, rel);
    if (!file) throw Error('This file is no longer available.');
    return tasks.shelf.add(sessionId, file, root.cwd).item.id;
  });
  handle('artifacts:move', (id, sessionId) => tasks.shelf.move(id, sessionId));
  handle('artifacts:remove', (id) => tasks.shelf.remove(id));
  handle('artifacts:opened', (id) => tasks.shelf.opened(id));

  // Preview pane
  handle('preview:link', (id, target) => openDocumentLink(tasks, id, target, {
    confirm: async (message, detail, action) => (await dialog.showMessageBox(win, {
      type: 'question', message, detail, buttons: ['Cancel', action], defaultId: 0, cancelId: 0,
    })).response === 1,
    open: file => shell.openPath(file),
    reveal: file => shell.showItemInFolder(file),
  }));
  handle('preview:versions', (id, rel) => tasks.artifactVersions(id, rel));
  handle('preview:inline', (id, kind, content) => tasks.inlineArtifact(id, kind, content));
  const thumbs = new Thumbs({ tasks, artifacts: tasks.artifacts });
  handle('preview:bytes', (id, rel, v) => preview.imageBytes({ tasks, artifacts: tasks.artifacts }, id, rel, v));
  handle('clipboard:image', (png) => {
    // Bytes, and no more than a picture is: anything else that has a length would be given a buffer of
    // that length, and a length of a thousand million ends the app.
    const bytes = png instanceof ArrayBuffer ? new Uint8Array(png) : png;
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 256 * 1024 * 1024) throw Error('This image could not be copied.');
    const image = nativeImage.createFromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
    if (image.isEmpty()) throw Error('This image could not be copied.');
    clipboard.writeImage(image);
  });
  handle('preview:thumb', (id, rel, v) => thumbs.get(id, rel, v));
  handle('preview:exportPdf', (id, rel, v) => preview.exportPdf(win, { tasks, artifacts: tasks.artifacts }, id, rel, v));
  handle('tasks:respond', (id, requestId, response) => tasks.respond(id, requestId, response));
  handle('tasks:setAutonomy', (id, level) => tasks.setAutonomy(id, level));
  handle('tasks:setEffort', (id, effort) => tasks.setEffort(id, effort));
  handle('tasks:configure', (id, patch) => tasks.configure(id, patch));
  handle('tasks:refreshCard', (id) => cards.refresh(id));
  handle('models:list', (agent, opts) => models.list(agent, opts));
  handle('tasks:context', (id) => tasks.contextUsage(id));
  handle('tasks:release', (id) => tasks.releaseForTerminal(id));
  handle('tasks:removePending', (id, pid) => tasks.removePending(id, pid));
  handle('tasks:sendPendingNow', (id, pid) => tasks.sendPendingNow(id, pid));

  // Usage
  handle('usage:get', () => usage.get());
  handle('usage:refresh', () => usage.refresh());
  handle('usage:opened', () => usage.opened());
  handle('tasks:stop', (id) => tasks.stop(id));
  handle('tasks:remove', async (id, keep = [], removeMemory = false) => {
    // The task log is the recovery source until its usage snapshot is durable.
    try { await activity.flush(); } catch (err) { console.error('activity:', err.message); }   // a full disk must not keep you from deleting
    retainTabs(tasks, id, keep);
    try { tasks.remove(id, removeMemory); } catch (err) { releaseTabs(id); throw err; }
  });
  handle('workspace:release', (id) => releaseTabs(id));
  handle('workspace:changes', (id) => changes(tasks, id));
  handle('workspace:import', (id, rel) => {
    const root = workspaceRoot(tasks, id);
    const file = root && resolveInside(root.cwd, rel);
    if (!file) throw Error('This file is no longer available.');
    return readSources([file]);
  });
  handle('tasks:files', (id) => tasks.files(id));

  // Terminals
  handle('term:create', (opts) => {
    const project = tasks.projects.get(opts.projectId);
    const cwd = opts.cwd || project?.cwd;
    if (cwd && tasks.reserved([cwd])) throw new Error('A worktree operation is in progress. Try again shortly.');
    return terms.create({ ...opts, cwd, projectId: project?.id || null });
  });
  handle('term:update', (id, patch) => terms.update(id, { ...patch, projectId: tasks.projects.get(patch.projectId)?.id || null }));
  handle('term:list', () => terms.list());
  handle('term:restore', () => terms.restore());
  handle('term:busy', (id) => terms.working().some((t) => t.id === id));
  handle('term:close', (id) => terms.close(id));
  ipcMain.on('term:write', (_e, id, data) => terms.write(id, data));
  ipcMain.on('term:resize', (_e, id, cols, rows) => terms.resize(id, cols, rows));

  // Search in sessions, Olympus's own and those the CLIs saved on their own
  const search = new SessionSearch({ tasks, getEnv });
  handle('search:own', (query) => search.own(query));
  handle('search:outside', (query) => search.outside(query));
  handle('search:open', (file, agent, at) => history.open(file, agent, at));

  // Make sure the default task folder exists. It can be on a disk that is not connected now.
  try { fs.mkdirSync(settings.get().taskRoot, { recursive: true }); } catch (err) { console.error('folder:', err.message); }

  createWindow();
  process.on('uncaughtException', unexpected);
  updateBadge();
  if (dev) dev.watch(app, () => win);
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (background || data?.background) return;
    if (win.isDestroyed()) createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  live.start();
  // Thumbnails are drawn in hidden windows, so counting windows would not do.
  app.on('activate', () => { if (win.isDestroyed()) createWindow({ front: !background }); });
}).catch((err) => {
  // Otherwise Olympus would stay in the Dock with no window and no reason.
  console.error(err);
  if (!background) dialog.showErrorBox('Olympus could not start', `${err.message}\n\nYour data is in ${app.getPath('userData')}.`);
  app.exit(1);
});

function updateBadge() {
  if (!tasks) return;
  if (process.platform === 'darwin' && app.dock) {
    const n = tasks.dockCount();
    app.dock.setBadge([dev && 'Dev', n].filter(Boolean).join(' · '));
  } else app.setBadgeCount?.(tasks.waitingCount());
}

// Tell the person when a conversation needs them or finishes, unless they are looking at Olympus.
function notify(t, kind) {
  if (!settings.get().notifications || !Notification.isSupported()) return;
  if (win && !win.isDestroyed() && win.isFocused()) return;
  const who = t.agent === 'codex' ? 'Codex' : 'Claude';
  const body = { request: `${who} needs your approval or an answer.`, done: `${who} finished.`, failed: `${who} stopped with an error.` }[kind];
  if (!body) return;
  const n = new Notification({ title: t.title, body, silent: kind === 'done' });
  n.on('click', () => {
    if (win.isDestroyed()) {   // closed on macOS while the sessions went on
      createWindow({ front: !background });
      win.webContents.once('did-finish-load', () => send('app:open', { id: t.id }));
      return;
    }
    win.show(); win.focus();
    if (win.reopenStopped?.()) { win.webContents.once('did-finish-load', () => send('app:open', { id: t.id })); return; }
    send('app:open', { id: t.id });
  });
  n.show();
}

// Quitting ends every session and terminal, and ⌘Q is next to ⌘W. Development copies restart on their own.
let asking = false;
let quitting = false;
function confirmQuit() {
  const sessions = tasks?.working() || [];
  const open = terms?.working() || [];
  const names = [...sessions, ...open].map((x) => x.title);
  if (dev || !names.length) return true;
  asking = true;
  const count = (n, one) => n && `${n} ${one}${n === 1 ? '' : 's'}`;
  const what = [count(sessions.length, 'session'), count(open.length, 'terminal')].filter(Boolean).join(' and ');
  if (!background) app.focus({ steal: true });
  dialog.showMessageBox({
    type: 'warning', message: 'Quit while work is still running?',
    detail: `Quitting stops ${what}:\n\n${names.slice(0, 6).map((n) => `• ${n.length > 60 ? `${n.slice(0, 59)}…` : n}`).join('\n')}${names.length > 6 ? `\n• and ${names.length - 6} more` : ''}\n\nClosing the window instead keeps them running.`,
    buttons: ['Cancel', 'Quit'], defaultId: 0, cancelId: 0,
  }).catch(() => ({ response: 1 })).then(({ response }) => {
    asking = false;
    if (response === 1) { quitting = true; app.quit(); }
    else if (win.isDestroyed() && process.platform !== 'darwin') createWindow();   // closing it was what asked to quit
  });
  return false;
}

let draining = false;
let drained = false;
app.on('before-quit', (event) => {
  if (drained) return;
  if (asking || (!quitting && !confirmQuit())) { event.preventDefault(); return; }
  quitting = true;
  if (draining) { event.preventDefault(); return; }
  organizer?.stop();
  quickAsk?.discard();
  if (cards) cards.stop();
  if (live) live.stop();
  if (usage) usage.stop();
  if (tasks) tasks.stopAll();
  if (terms) terms.closeAll();
  if (activity && activity.version !== activity.saved) {
    event.preventDefault();
    draining = true;
    activity.flush().catch(() => { /* Replay committed task events at launch. */ }).finally(() => {
      drained = true;
      app.quit();
    });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
