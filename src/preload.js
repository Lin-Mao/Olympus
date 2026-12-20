const { contextBridge, ipcRenderer, webUtils } = require('electron');

ipcRenderer.on('window:traffic-lights', (_event, visible) => {
  document.documentElement.classList.toggle('mac-windowed', visible);
});

// Zooming in (View > Zoom In) also resizes the page: Olympus keeps it from getting smaller than its
// layout can take (main.js).
let fitting = null;
window.addEventListener('resize', () => {
  clearTimeout(fitting);
  fitting = setTimeout(() => ipcRenderer.send('window:fit-zoom'), 150);
});

if (process.argv.includes('--olympus-dev')) {
  window.addEventListener('DOMContentLoaded', () => {
    document.title = 'Olympus Dev';
    const badge = document.createElement('span');
    badge.className = 'badge codex';
    badge.textContent = 'DEV';
    document.querySelector('#new-session')?.before(badge);
  });

  // Keep the current view, inputs and scroll position while editing styles.
  ipcRenderer.on('dev:styles', () => {
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
      const url = new URL(link.href);
      url.searchParams.set('dev', Date.now());
      link.href = url.href;
    }
  });
}

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function on(channel, fn) {
  if (typeof fn !== 'function') return () => {};
  const listener = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('olympus', {
  drafts: {
    list: () => call('drafts:list'),
    read: id => call('drafts:read', id),
    write: (id, value) => call('drafts:write', id, value),
    flush: (id, value) => ipcRenderer.sendSync('drafts:flush', id, value),
  },
  quickAsk: {
    ask: (agent, text) => call('quick:ask', agent, text),
    onWeb: fn => on('quick:web', fn),
    stop: () => call('quick:stop'),
    discard: () => call('quick:discard'),
    save: () => call('quick:save'),
  },
  info: () => call('app:info'),
  keepAwake: {
    toggle: () => call('keep-awake:toggle'),
    onUpdate: fn => on('keep-awake:update', fn),
  },
  memory: {
    pendingCounts: () => call('memory:pendingCounts'),
    list: scope => call('memory:list', scope),
    affected: id => call('memory:affected', id),
    change: (scope, stamp, action) => call('memory:change', scope, stamp, action),
    preview: (target, text, picks) => call('memory:preview', target, text, picks),
    review: (scope, stamp) => call('memory:review', scope, stamp),
    export: scope => call('memory:export', scope),
    import: (scope, stamp) => call('memory:import', scope, stamp),
    onChange: fn => on('memory:changed', fn),
    onSaved: fn => on('memory:saved', fn),
  },
  profile: since => call('profile:get', since),
  settings: { get: () => call('settings:get'), set: (p) => call('settings:set', p) },
  pickFolder: (defaultPath) => call('dialog:folder', defaultPath),
  openPath: (p) => call('shell:open', p),
  reveal: (p) => call('shell:reveal', p),
  copyImage: (png) => call('clipboard:image', png),
  workspace: {
    release: (id) => call('workspace:release', id),
    changes: (id) => call('workspace:changes', id),
    import: (id, rel) => call('workspace:import', id, rel),
    onShortcut: fn => on('app:shortcut', fn),
    browse: (id, options) => call('workspace:browse', id, options),
    stamp: (id, rel) => call('workspace:stamp', id, rel),
  },
  notes: {
    catalog: () => call('notes:catalog'),
    list: (query) => call('notes:list', query),
    read: (id) => call('notes:read', id),
    create: (projectId, title, groupId) => call('notes:create', projectId, title, groupId),
    saveGroup: (id, name) => call('notes:saveGroup', id, name),
    reorderGroups: (ids) => call('notes:reorderGroups', ids),
    removeGroup: (id) => call('notes:removeGroup', id),
    moveToGroup: (id, groupId) => call('notes:moveToGroup', id, groupId),
    write: (id, text, base) => call('notes:write', id, text, base),
    flush: (id, text, base) => ipcRenderer.sendSync('notes:flush', id, text, base),
    rename: (id, title) => call('notes:rename', id, title),
    link: (id, projectId) => call('notes:link', id, projectId),
    pin: (id, pinned) => call('notes:pin', id, pinned),
    remove: (id) => call('notes:remove', id),
    leave: (id) => call('notes:leave', id),
    addImage: (type, data) => call('notes:addImage', type, data),
    image: (rel) => call('notes:image', rel),
    onUpdate: (fn) => on('notes:update', fn),
  },
  artifacts: {
    list: () => call('artifacts:list'),
    add: (scope, rel, sessionId) => call('artifacts:add', scope, rel, sessionId),
    move: (id, sessionId) => call('artifacts:move', id, sessionId),
    remove: (id) => call('artifacts:remove', id),
    opened: (id) => call('artifacts:opened', id),
    onUpdate: (fn) => on('artifacts:update', fn),
  },
  projects: {
    list: () => call('projects:list'),
    save: (input) => call('projects:save', input),
    reorder: (ids) => call('projects:reorder', ids),
    remove: (id) => call('projects:remove', id),
    import: () => call('projects:import'),
  },
  tasks: {
    update: (id, patch) => call('tasks:update', id, patch),
    chatFile: (id, rel, visible, seq) => call('tasks:chatFile', id, rel, visible, seq),
    list: () => call('tasks:list'),
    readReply: (id, seq) => call('tasks:readReply', id, seq),
    events: (id) => call('tasks:events', id),
    create: (opts) => call('tasks:create', opts),
    worktree: (id, action, token) => call('tasks:worktree', id, action, token),
    send: (id, text, attachments, memory, keepDraft) => call('tasks:send', id, text, attachments, memory, keepDraft),
    steer: (id, message) => call('tasks:steer', id, message),
    stop: (id) => call('tasks:stop', id),
    remove: (id, keep, removeMemory) => call('tasks:remove', id, keep, removeMemory),
    files: (id) => call('tasks:files', id),
    respond: (id, requestId, response) => call('tasks:respond', id, requestId, response),
    setAutonomy: (id, level) => call('tasks:setAutonomy', id, level),
    setEffort: (id, effort) => call('tasks:setEffort', id, effort),
    configure: (id, patch) => call('tasks:configure', id, patch),
    context: (id) => call('tasks:context', id),
    refreshCard: (id) => call('tasks:refreshCard', id),
    release: (id) => call('tasks:release', id),
    removePending: (id, pid) => call('tasks:removePending', id, pid),
    sendPendingNow: (id, pid) => call('tasks:sendPendingNow', id, pid),
    onUpdate: (fn) => on('task:update', fn),
    onEvent: (fn) => on('task:event', fn),
    onRemoved: (fn) => on('task:removed', fn),
  },
  terms: {
    update: (id, patch) => call('term:update', id, patch),
    create: (opts) => call('term:create', opts),
    list: () => call('term:list'),
    restore: () => call('term:restore'),
    busy: (id) => call('term:busy', id),
    close: (id) => call('term:close', id),
    write: (id, data) => ipcRenderer.send('term:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
    onData: (fn) => on('term:data', fn),
    onExit: (fn) => on('term:exit', fn),
  },
  usage: {
    get: () => call('usage:get'),
    refresh: () => call('usage:refresh'),
    opened: () => call('usage:opened'),
    onUpdate: (fn) => on('usage:update', fn),
  },
  live: {
    watch: (on) => call('live:watch', on),
    onUpdate: (fn) => on('live:update', fn),
  },
  onOpen: (fn) => on('app:open', fn),
  onProblem: (fn) => on('app:problem', fn),
  // Path of a file dropped or picked in the window (empty for pasted images).
  models: { list: (agent, opts) => call('models:list', agent, opts) },
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  preview: {
    link: (id, target) => call('preview:link', id, target),
    versions: (id, rel) => call('preview:versions', id, rel),
    inline: (id, kind, content) => call('preview:inline', id, kind, content),
    bytes: (id, rel, v) => call('preview:bytes', id, rel, v),
    thumb: (id, rel, v) => call('preview:thumb', id, rel, v),
    exportPdf: (id, rel, v) => call('preview:exportPdf', id, rel, v),
  },
  search: {
    own: (query) => call('search:own', query),
    outside: (query) => call('search:outside', query),
    open: (file, agent, at) => call('search:open', file, agent, at),
  },
});
