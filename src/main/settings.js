const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeLevel } = require('./sessions/policy');
const { writeFileAtomic } = require('./files');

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

class Settings {
  constructor(dir, defaults = {}) {
    this.file = path.join(dir, 'settings.json');
    this.data = { ...DEFAULTS, ...defaults };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch { /* first run */ }
    this.data.worktreeMode = worktreeMode(this.data.worktreeMode);
    this.data.defaultAutonomy = normalizeLevel(this.data.defaultAutonomy);
  }
  get() { return { ...this.data }; }
  set(patch) {
    for (const k of Object.keys(patch || {})) if (k in DEFAULTS) this.data[k] = patch[k];
    this.data.worktreeMode = worktreeMode(this.data.worktreeMode);
    this.data.defaultAutonomy = normalizeLevel(this.data.defaultAutonomy);
    this.data.maxParallel = Math.max(1, Math.min(16, parseInt(this.data.maxParallel, 10) || 3));
    this.data.idleMinutes = Math.max(1, Math.min(1440, parseInt(this.data.idleMinutes, 10) || 60));
    const um = parseInt(this.data.usageCheckMinutes, 10);
    this.data.usageCheckMinutes = um === 0 ? 0 : Math.max(5, Math.min(1440, um || 10));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify(this.data, null, 2));
    return this.get();
  }
}

// Relative paths would depend on where Olympus was started.
const notesFolder = ({ notesRoot, taskRoot }) => (path.isAbsolute(notesRoot?.trim() || '') ? notesRoot.trim() : path.join(taskRoot, 'Notes'));

module.exports = { Settings, DEFAULTS, worktreeMode, notesFolder };
