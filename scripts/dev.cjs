// Only loaded by the unpackaged app with --olympus-dev.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const defaults = {
  taskRoot: path.join(os.homedir(), 'Olympus Dev'),
  usageCheckMinutes: 0,
  sessionCards: false,
};

function init(app) {
  // Set both paths before taking the lock or creating any Chromium sessions.
  const dir = path.join(app.getPath('appData'), 'Olympus Dev');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  return app.requestSingleInstanceLock();
}

function changeFor(file) {
  if (!file || path.basename(file).startsWith('.')) return null;
  if (/^src\/main\/.*\.(?:[cm]?js|json|swift)$/.test(file)) return 'restart';
  if (/^src\/renderer\/.*\.css$/.test(file)) return 'styles';
  if (/\.(?:[cm]?js|html|css|svg|png|webp|woff2?)$/.test(file)) return 'reload';
  return null;
}

function watch(app, getWindow, root = path.resolve(__dirname, '..')) {
  // Editors can replace several files in one save. A restart includes a reload.
  let timer;
  const pending = new Set();
  const watchers = ['src', 'assets'].map((dir) =>
    fs.watch(path.join(root, dir), { recursive: true }, (_event, name) => {
      const change = changeFor(name && dir + '/' + name.split(path.sep).join('/'));
      if (!change) return;
      pending.add(change);
      clearTimeout(timer);
      timer = setTimeout(flush, 250);
    }));

  function flush() {
    if (pending.has('restart')) {
      app.relaunch({ args: [root, '--olympus-dev'] });
      app.quit();
      return;
    }
    const win = getWindow();
    if (!win.isDestroyed()) {
      if (pending.has('reload')) win.webContents.reloadIgnoringCache();
      else win.webContents.send('dev:styles');
    }
    pending.clear();
  }

  app.once('before-quit', () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  });
}

module.exports = { init, defaults, watch };
