// Interactive terminal sessions (Claude Code, Codex, or a plain shell) in pseudo-terminals.
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isFolder } = require('./folders');
const pty = require('node-pty');
const { getEnv, resolveAgents } = require('./env');

const KEEP = 200000;   // characters of output kept per terminal, enough to draw its screen again

// node-pty 1.1 on macOS keeps two pseudo-terminals open in this process for every one it starts: the
// terminal's own end, and a spare it opened first. They stay after the program ends, and the Mac has 511
// in all, for every app. Close both at once. Only character devices of the pseudo-terminal kind are
// touched, never the ends that terminals still in use read from.
const major = (rdev) => (rdev >>> 24) & 0xff;
const reading = new Map();   // the ends Olympus reads from and what reads each, until they are closed
function closeSpareEnds(proc) {
  if (process.platform !== 'darwin' || typeof proc._fd !== 'number' || !proc._pty) return;
  const own = proc._fd;
  reading.set(own, proc);
  // A number is given out again as soon as it is free, perhaps before this is heard: only its own.
  proc._socket?.once?.('close', () => { if (reading.get(own) === proc) reading.delete(own); });
  let slave, master;
  try { slave = fs.statSync(proc._pty).rdev; master = fs.fstatSync(proc._fd).rdev; } catch { return; }
  // Descriptors are handed out from the lowest free number, so in a process that has been open a long
  // time the spare can be anywhere: look at all of them.
  let open;
  try { open = fs.readdirSync('/dev/fd').map(Number).filter((n) => n > 2); } catch { return; }
  for (const fd of open) {
    if (reading.has(fd)) continue;
    let st;
    try { st = fs.fstatSync(fd); } catch { continue; }
    if (!st.isCharacterDevice()) continue;
    if (st.rdev === slave || (major(st.rdev) === major(master) && st.rdev !== master)) {
      try { fs.closeSync(fd); } catch { /* gone */ }
    }
  }
}

class TerminalManager extends EventEmitter {
  constructor(settings, pins) {
    super();
    this.settings = settings;
    this.pins = pins;
    this.terms = new Map(); // id -> { proc, info, cols, rows, text: recent output, at: characters so far }
  }

  list() { return [...this.terms.values()].map((t) => t.info); }

  // What a new window needs to show the terminals that are there already.
  // Output still gathered for the window goes out first, so a new window does not get it twice.
  restore() {
    for (const t of this.terms.values()) t.flush?.();
    return [...this.terms.values()].map(({ info, cols, rows, text, at }) => ({ info, cols, rows, text, at }));
  }

  // Terminals with something going on: an agent, or a shell that is not just at its prompt. A shell
  // hands the terminal to the command it runs, also when that is a script for the same shell.
  working() {
    const open = [...this.terms.values()].filter((t) => !t.info.exited);
    const shells = open.filter((t) => t.info.kind === 'shell').map((t) => t.proc.pid);
    const idle = new Set();
    if (shells.length && process.platform !== 'win32') {
      try {
        for (const line of execFileSync('ps', ['-o', 'pid=,tpgid=', '-p', shells.join(',')], { encoding: 'utf8', timeout: 2000 }).split('\n')) {
          const [pid, front] = line.trim().split(/\s+/).map(Number);
          if (pid && pid === front) idle.add(pid);
        }
      } catch { /* cannot tell: better to ask */ }
    }
    return open.filter((t) => !idle.has(t.proc.pid)).map((t) => t.info);
  }

  update(id, { title, pinned, projectId }) {
    const info = this.terms.get(id)?.info;
    if (!info) throw new Error('Terminal is closed.');
    title = require('./titles').plainTitle(title);
    if (!title || title.length > 200) throw new Error('Enter a title of up to 200 characters.');
    this.pins.update(info, pinned, info.projectId !== projectId);
    Object.assign(info, { title, projectId });
    return info;
  }

  async create({ kind = 'shell', cwd, resumeId, title, projectId = null, cols = 100, rows = 30 } = {}) {
    const env = await getEnv();
    const bins = await resolveAgents(this.settings.get());
    // The folder may be gone: a project that was moved, a conversation whose folder was deleted. A shell
    // started there ends at once without a word. It starts at home instead, and says why.
    const wanted = typeof cwd === 'string' ? cwd.trim() : '';
    const there = !!wanted && path.isAbsolute(wanted) && !wanted.includes('\0') && isFolder(wanted);
    const dir = there ? wanted : os.homedir();
    const notice = wanted && !there ? `\x1b[2mThe folder ${wanted.replace(/[\x00-\x1f\x7f]/g, '?')} is not there any more. This starts in your home folder.\x1b[0m\r\n` : '';
    const size = (n, or) => (Number.isInteger(n) && n > 0 && n <= 2000 ? n : or);
    cols = size(cols, 100); rows = size(rows, 30);
    if (!['shell', 'claude', 'codex'].includes(kind)) kind = 'shell';
    resumeId = typeof resumeId === 'string' && /^[\w.-]{1,128}$/.test(resumeId) ? resumeId : null;
    title = typeof title === 'string' ? require('./titles').plainTitle(title).slice(0, 200) : '';
    projectId = typeof projectId === 'string' ? projectId : null;
    let file; let args = [];
    if (kind === 'claude') {
      if (!bins.claude) throw new Error('Could not find the claude CLI. Install Claude Code, or set its path in Settings.');
      file = bins.claude;
      if (resumeId) args = ['--resume', resumeId];
    } else if (kind === 'codex') {
      if (!bins.codex) throw new Error('Could not find the codex CLI. Install Codex, or set its path in Settings.');
      file = bins.codex;
      if (resumeId) args = ['resume', resumeId];
    } else {
      file = bins.shell;
      args = ['-l'];
    }
    const proc = openPty(file, args, { name: 'xterm-256color', cols, rows, cwd: dir, env });
    const id = crypto.randomUUID();
    const info = {
      id, kind, projectId, cwd: dir, resumeId: resumeId || null,
      title: title || `${kind === 'shell' ? 'Shell' : kind === 'claude' ? 'Claude' : 'Codex'} · ${dir.split('/').filter(Boolean).pop() || '/'}`,
      createdAt: Date.now(), exited: false, exitCode: null,
    };
    const term = { proc, info, cols, rows, text: notice, at: notice.length };
    this.terms.set(id, term);
    // A program that writes without pause (a noisy build, `yes`) sends thousands of pieces a second. They
    // go to the window together, a few dozen times a second, instead of each as a message of its own.
    let batch = notice;
    let timer = null;
    const flush = term.flush = () => {
      clearTimeout(timer);
      timer = null;
      if (!batch || !this.terms.has(id)) { batch = ''; return; }
      const data = batch;
      batch = '';
      this.emit('data', id, data, term.at);
    };
    proc.onData((data) => {
      if (!this.terms.has(id)) return;
      term.at += data.length;
      term.text += data;
      // Start at a line, so as not to cut a control sequence in half.
      if (term.text.length > KEEP * 2) term.text = term.text.slice(term.text.indexOf('\n', term.text.length - KEEP) + 1).slice(-KEEP);
      batch += data;
      // What is typed shows at once; what pours out, every 16 ms or 256 KB.
      if (batch.length > 262144) flush();
      else timer ||= setTimeout(flush, batch.length === data.length && data.length < 256 ? 0 : 16);
    });
    if (notice) timer = setTimeout(flush, 0);
    proc.onExit(({ exitCode }) => {
      clearTimeout(timer);
      flush();   // its last words before it says it ended
      info.exited = true; info.exitCode = exitCode;
      this.emit('exit', id, exitCode);
    });
    return info;
  }

  // Sent without waiting for an answer, so an error here would have nobody to go to: only text is written.
  write(id, data) {
    const t = this.terms.get(id);
    if (!t || t.info.exited || typeof data !== 'string') return;
    try { t.proc.write(data); } catch { /* exited meanwhile */ }
  }

  resize(id, cols, rows) {
    const t = this.terms.get(id);
    const size = (n) => Number.isInteger(n) && n > 0 && n <= 2000;
    if (t && !t.info.exited && size(cols) && size(rows)) { try { t.proc.resize(cols, rows); Object.assign(t, { cols, rows }); } catch { /* exited */ } }
  }

  close(id) {
    const t = this.terms.get(id);
    if (!t) return;
    if (!t.info.exited) {
      try { t.proc.kill(); } catch { /* already gone */ }
      // A program that ignores the hangup would stay, with its terminal, for as long as Olympus runs.
      setTimeout(() => { if (!t.info.exited) { try { t.proc.kill('SIGKILL'); } catch { /* gone */ } } }, 3000).unref?.();
    }
    this.terms.delete(id);
  }

  closeAll() { for (const id of [...this.terms.keys()]) this.close(id); }
}

// Every pseudo-terminal Olympus starts goes through here, also the one that is no terminal of yours
// (live.js): one started on the side kept its spare end, a pseudo-terminal lost for each time it ran,
// and had its own end closed under it when the next terminal was opened.
function openPty(file, args, options) {
  const proc = pty.spawn(file, args, options);
  closeSpareEnds(proc);
  return proc;
}

module.exports = { TerminalManager, openPty };
