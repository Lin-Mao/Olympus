const fs = require('fs');
const os = require('os');
const path = require('path');
const { fullFolder, isRoot } = require('./folders');
const { normalizeLevel } = require('./sessions/policy');
const { writeFileAtomic, readJson } = require('./files');

const worktreeMode = (value) => ['auto', 'always', 'queue'].includes(value) ? value : 'auto';

const DEFAULTS = {
  claudePath: '',            // empty = find `claude` on PATH
  codexPath: '',             // empty = find `codex` on PATH
  taskRoot: path.join(os.homedir(), 'Olympus'), // where new task folders are created
  notesRoot: '',             // folder of the notes; empty = Notes in taskRoot
  maxParallel: 3,            // tasks running at once; the rest wait in a queue
  worktreeMode: 'auto',      // auto on a busy Git folder, always isolate, or queue in place
  defaultAgent: 'claude',
  defaultAutonomy: 'ask',    // read | ask | edits | auto | full
  idleMinutes: 60,           // close an idle agent session after this long; it resumes on the next message
  notifications: true,       // system notification when a conversation finishes or needs you
  documentPreview: 'beside', // beside | tab | off
  memoryMode: 'olympus',      // or 'native' to use the CLI defaults
  sessionCards: true,        // a small model sums up the last request and reply when a turn ends
  claudeUsagePolling: true,  // read Claude plan usage with Claude Code's sign-in
  usageCheckMinutes: 10,     // while sessions work, ask the accounts for usage at most this often (0 = only on Refresh)
  claudeUseInstalled: false, // run chats on your installed `claude` instead of the SDK's bundled runtime
  claudeModel: '',
  codexModel: '',
};

// A folder typed by hand: ~ is the home folder. Anything else must be a full path, since a relative one
// would depend on where Olympus was started (/ for the app).
function folder(value) {
  const v = typeof value === 'string' ? value.trim() : value;
  if (v === '~') return os.homedir();
  return typeof v === 'string' && v.startsWith('~/') ? path.join(os.homedir(), v.slice(2)) : v;
}
const FOLDERS = { taskRoot: 'The location for session files', notesRoot: 'The notes folder' };

// The same bounds for what is saved and for what is read: a file edited by hand or written by an older
// version must not leave, say, no slot for any session to run in.
function normalize(data, defaults) {
  for (const k of Object.keys(FOLDERS)) {
    data[k] = folder(data[k]);
    // Not a place to keep things: a relative path, the whole disk, or a name no file can have.
    if (typeof data[k] === 'string' && data[k] && (!path.isAbsolute(data[k]) || data[k].includes('\0') || isRoot(data[k]))) data[k] = defaults[k];
  }
  data.worktreeMode = worktreeMode(data.worktreeMode);
  data.defaultAutonomy = normalizeLevel(data.defaultAutonomy);
  data.maxParallel = Math.max(1, Math.min(16, parseInt(data.maxParallel, 10) || 3));
  // Not a whole number of minutes: the tests set a fraction to see agents go to sleep.
  const idle = Number(data.idleMinutes);
  data.idleMinutes = idle > 0 ? Math.min(1440, idle) : 60;
  const um = parseInt(data.usageCheckMinutes, 10);
  data.usageCheckMinutes = um === 0 ? 0 : Math.max(5, Math.min(1440, um || 10));
  for (const k of ['taskRoot', 'notesRoot', 'claudePath', 'codexPath', 'claudeModel', 'codexModel', 'documentPreview', 'memoryMode', 'defaultAgent']) {
    if (typeof data[k] !== 'string' || (k === 'taskRoot' && !data[k].trim())) data[k] = defaults[k];
  }
  return data;
}

class Settings {
  constructor(dir, defaults = {}) {
    this.file = path.join(dir, 'settings.json');
    this.defaults = { ...DEFAULTS, ...defaults };
    this.data = { ...this.defaults };
    Object.assign(this.data, readJson(this.file, {}, { optional: true }));
    normalize(this.data, this.defaults);
  }
  get() { return { ...this.data }; }
  set(patch) {
    const folders = {};
    for (const [k, what] of Object.entries(FOLDERS)) {
      const v = folder(patch?.[k]);
      if (typeof v !== 'string' || !v) continue;
      if (!path.isAbsolute(v)) throw new Error(`${what} must be a full path, such as ${path.join(os.homedir(), 'Olympus')}.`);
      folders[k] = fullFolder(v, what);
      // It may not be there yet, but what is there under that name and is no folder will never be one.
      const there = fs.statSync(folders[k], { throwIfNoEntry: false });
      if (there && !there.isDirectory()) throw new Error(`${what} is not a folder. Choose a folder.`);
    }
    for (const k of Object.keys(patch || {})) if (k in DEFAULTS) this.data[k] = folders[k] ?? patch[k];
    normalize(this.data, this.defaults);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify(this.data, null, 2), { flush: true, backup: true });
    return this.get();
  }
}

// Relative paths would depend on where Olympus was started.
const notesFolder = ({ notesRoot, taskRoot }) => (path.isAbsolute(notesRoot?.trim() || '') ? notesRoot.trim() : path.join(taskRoot, 'Notes'));

module.exports = { Settings, DEFAULTS, worktreeMode, notesFolder };
