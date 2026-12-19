// Interactive terminal sessions (Claude Code, Codex, or a plain shell) in pseudo-terminals.
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const os = require('os');
const pty = require('node-pty');
const { getEnv, resolveAgents } = require('./env');

const KEEP = 200000;   // characters of output kept per terminal, enough to draw its screen again

class TerminalManager extends EventEmitter {
  constructor(settings, pins) {
    super();
    this.settings = settings;
    this.pins = pins;
    this.terms = new Map(); // id -> { proc, info, cols, rows, text: recent output, at: characters so far }
  }

  list() { return [...this.terms.values()].map((t) => t.info); }

  // What a new window needs to show the terminals that are there already.
  restore() { return [...this.terms.values()].map(({ info, cols, rows, text, at }) => ({ info, cols, rows, text, at })); }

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
    if (!title?.trim() || title.trim().length > 200) throw new Error('Enter a title of up to 200 characters.');
    this.pins.update(info, pinned, info.projectId !== projectId);
    Object.assign(info, { title: title.trim(), projectId });
    return info;
  }

  async create({ kind = 'shell', cwd, resumeId, title, projectId = null, cols = 100, rows = 30 }) {
    const env = await getEnv();
    const bins = await resolveAgents(this.settings.get());
    const dir = cwd || os.homedir();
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
    const proc = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: dir, env });
    const id = crypto.randomUUID();
    const info = {
      id, kind, projectId, cwd: dir, resumeId: resumeId || null,
      title: title || `${kind === 'shell' ? 'Shell' : kind === 'claude' ? 'Claude' : 'Codex'} · ${dir.split('/').filter(Boolean).pop() || '/'}`,
      createdAt: Date.now(), exited: false, exitCode: null,
    };
    const term = { proc, info, cols, rows, text: '', at: 0 };
    this.terms.set(id, term);
    proc.onData((data) => {
      if (!this.terms.has(id)) return;
      term.at += data.length;
      term.text += data;
      // Start at a line, so as not to cut a control sequence in half.
      if (term.text.length > KEEP * 2) term.text = term.text.slice(term.text.indexOf('\n', term.text.length - KEEP) + 1).slice(-KEEP);
      this.emit('data', id, data, term.at);
    });
    proc.onExit(({ exitCode }) => {
      info.exited = true; info.exitCode = exitCode;
      this.emit('exit', id, exitCode);
    });
    return info;
  }

  write(id, data) { const t = this.terms.get(id); if (t && !t.info.exited) t.proc.write(data); }

  resize(id, cols, rows) {
    const t = this.terms.get(id);
    if (t && !t.info.exited && cols > 0 && rows > 0) { try { t.proc.resize(cols, rows); Object.assign(t, { cols, rows }); } catch { /* exited */ } }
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

module.exports = { TerminalManager };
