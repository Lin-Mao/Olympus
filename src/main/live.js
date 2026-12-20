// What every Claude Code and Codex session on this computer is doing right now.
//   Olympus's own conversations: the event stream in tasks.js (exact).
//   Sessions started elsewhere: read-only, from what the CLIs leave on disk.
//     Claude Code: <claude home>/sessions/<pid>.json (busy / idle / waiting) plus the transcript
//     Codex:       rollout files a running codex process holds open (found with lsof)
// States: needs (waiting for you), tool, model, queued (Olympus only), idle.
// Codex does not log approval prompts, so an outside Codex session that is waiting for one shows
// as `tool`. On macOS, nettop tells whether data is arriving from the model while in `model`.
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { claudeHome, codexHome } = require('./env');
const { claudeToolSummary } = require('./parsers');
const history = require('./history');

// The timeline shows the last hour as 120 blocks of 30 seconds.
const CELL_MS = 30 * 1000;
const CELLS = 120;
const KEEP_MS = CELL_MS * (CELLS + 6);
const TAIL_BYTES = 1024 * 1024;
const MAX_TAIL_BYTES = 32 * 1024 * 1024;
const BUSY = new Set(['queued', 'running', 'waiting', 'stopping']);

function oneLine(s, n = 160) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

// ---------- timeline ----------

class Timeline {
  constructor() { this.segs = []; }   // [{ state, label, t }], each lasting until the next one
  get last() { return this.segs[this.segs.length - 1]; }

  push(state, t, label = '') {
    const last = this.last;
    if (last && last.state === state && last.label === label) return;
    if (last) t = Math.max(t, last.t);
    if (last && last.t === t) this.segs.pop();
    this.segs.push({ state, label, t });
    const cutoff = Date.now() - KEEP_MS;
    while (this.segs.length > 1 && this.segs[1].t < cutoff) this.segs.shift();
  }

  // Fixed blocks, oldest first. A block shows the state that took most of it, except
  // that waiting for you always shows. null = the session was not there yet.
  cells(now) {
    const end = Math.floor(now / CELL_MS) * CELL_MS + CELL_MS;
    const start = end - CELLS * CELL_MS;
    const acc = Array.from({ length: CELLS }, () => null);
    this.segs.forEach((seg, i) => {
      const to = Math.min(this.segs[i + 1]?.t ?? now, now);
      const from = Math.max(seg.t, start);
      if (to <= from) return;
      for (let c = Math.floor((from - start) / CELL_MS); c < CELLS && start + c * CELL_MS < to; c++) {
        const a = start + c * CELL_MS;
        const ms = Math.min(to, a + CELL_MS) - Math.max(from, a);
        const cell = acc[c] || (acc[c] = {});
        const s = cell[seg.state] || (cell[seg.state] = { ms: 0, top: 0, label: '' });
        s.ms += ms;
        if (ms > s.top) { s.top = ms; s.label = seg.label; }
      }
    });
    return acc.map((cell) => {
      if (!cell) return null;
      const state = cell.needs ? 'needs' : Object.keys(cell).sort((x, y) => cell[y].ms - cell[x].ms)[0];
      return { state, label: cell[state].label };
    });
  }
}

// ---------- shared turn logic ----------

// Follows one session: whether a turn is running and which tool calls are open.
class Activity {
  constructor() { this.timeline = new Timeline(); this.open = new Map(); this.inTurn = null; this.t = 0; }

  turn(t) { this.open.clear(); this.inTurn = true; this.settle(t); }
  end(t, label = '') { this.open.clear(); this.inTurn = false; this.t = t; this.timeline.push('idle', t, label); }
  queue(t, label) {
    // The reason can change during one wait. Keep the original elapsed time
    // while recording each reason at the correct place on the timeline.
    if (this.timeline.last?.state === 'queued' && this.timeline.last.label === label) return;
    if (this.timeline.last?.state !== 'queued') this.queuedSince = t;
    this.open.clear();
    this.inTurn = false;
    this.t = t;
    this.timeline.push('queued', t, label);
  }
  start(id, call, t) { this.inTurn = true; this.open.set(id, call); this.settle(t); }
  finish(id, t) { this.open.delete(id); this.inTurn = true; this.settle(t); }

  current() {
    if (!this.inTurn) {
      const last = this.timeline.last;
      return { state: last?.state === 'queued' ? 'queued' : 'idle', label: last?.label || '' };
    }
    const calls = [...this.open.values()];
    const ask = calls.find((c) => c.needs);
    if (ask) return { state: 'needs', label: ask.label };
    if (calls.length) return { state: 'tool', label: calls[0].label + (calls.length > 1 ? `  (+${calls.length - 1} more)` : '') };
    return { state: 'model', label: '' };
  }

  settle(t) {
    this.t = t;
    const c = this.current();
    this.timeline.push(c.state, t, c.label);
  }
}

// ---------- session logs ----------

function claudeRecord(a, o) {
  if (o.isSidechain || (o.type !== 'user' && o.type !== 'assistant')) return;
  const t = Date.parse(o.timestamp);
  if (!t) return;
  const content = o.message?.content;
  const blocks = Array.isArray(content) ? content : [{ type: 'text', text: String(content || '') }];
  if (o.type === 'user') {
    const results = blocks.filter((b) => b.type === 'tool_result');
    if (results.length) for (const b of results) a.finish(b.tool_use_id, t);
    else if (blocks.some((b) => b.text?.startsWith('[Request interrupted'))) a.end(t, 'Interrupted');
    else if (!o.isMeta) a.turn(t);
    return;
  }
  const calls = blocks.filter((b) => b.type === 'tool_use');
  for (const b of calls) {
    const needs = b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode';
    const what = needs ? { AskUserQuestion: 'Asked you a question', ExitPlanMode: 'Plan ready for review' }[b.name]
      : `${b.name}: ${oneLine(b.input?.description || claudeToolSummary(b.name, b.input || {}))}`.replace(/: $/, '');
    a.start(b.id, { label: what, needs }, t);
  }
  if (calls.length) return;
  const stop = o.message?.stop_reason;
  if (stop && stop !== 'tool_use' && stop !== 'pause_turn' && !a.open.size) a.end(t);
  else { a.inTurn = true; a.settle(t); }
}

// Codex tool input is JSON arguments, or a script that calls tools.exec_command({cmd: "..."}).
function codexCallLabel(p) {
  const raw = p.arguments ?? p.input ?? '';
  let text = '';
  let name = p.name || 'shell';
  try {
    const args = p.action || (typeof raw === 'string' ? JSON.parse(raw) : raw);
    const cmd = args.cmd || args.command;
    text = Array.isArray(cmd) ? cmd.join(' ') : cmd || Object.values(args).find((v) => typeof v === 'string') || '';
  } catch {
    const m = String(raw).match(/\bcmd"?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/);
    const tool = String(raw).match(/\btools\.(\w+)\s*\(/);
    if (m) text = (m[1] ?? m[2] ?? m[3]).replace(/\\n/g, ' ').replace(/\\(.)/g, '$1');
    else if (tool) name = tool[1];
    else text = raw;
  }
  return text ? `${name}: ${oneLine(text)}` : name;
}

function codexRecord(a, o) {
  const p = o.payload || {};
  const t = Date.parse(o.timestamp);
  if (!t) return;
  if (o.type === 'event_msg') {
    if (p.type === 'task_started') a.turn(t);
    else if (p.type === 'task_complete') a.end(t);
    else if (p.type === 'turn_aborted') a.end(t, 'Interrupted');
    return;
  }
  if (o.type !== 'response_item') return;
  if (/_call_output$/.test(p.type)) a.finish(p.call_id, t);
  else if (/^(custom_tool|function|local_shell)_call$/.test(p.type)) {
    const needs = p.name === 'request_user_input';
    a.start(p.call_id, { label: needs ? 'Asked you a question' : codexCallLabel(p), needs }, t);
  } else if (a.inTurn === null) { a.inTurn = true; a.settle(t); }   // log tail starts mid-turn
}

// Reads a growing .jsonl file: the recent tail first, then only what was added.
class LogFollower {
  constructor(file, agent) {
    this.file = file;
    this.record = agent === 'codex' ? codexRecord : claudeRecord;
    this.reset();
  }

  reset() { this.activity = new Activity(); this.offset = null; this.rest = Buffer.alloc(0); }

  read() {
    const { size } = fs.statSync(this.file);
    if (this.offset !== null && size < this.offset) this.reset();
    if (this.offset === null) {
      // Widen the tail until it says what the session is doing and covers the blocks shown.
      for (let tail = TAIL_BYTES; ; tail *= 4) {
        this.reset();
        this.offset = Math.max(0, size - tail);
        const partial = this.offset > 0;
        this.consume(size, partial);
        const first = this.activity.timeline.segs[0];
        if (!partial || tail * 4 > MAX_TAIL_BYTES || (first && first.t <= Date.now() - CELLS * CELL_MS)) break;
      }
    } else if (size > this.offset) this.consume(size, false);
    return this.activity;
  }

  consume(size, dropFirst) {
    const buf = Buffer.alloc(size - this.offset);
    const fd = fs.openSync(this.file, 'r');
    let n;
    try { n = fs.readSync(fd, buf, 0, buf.length, this.offset); } finally { fs.closeSync(fd); }
    this.offset += n;
    const data = Buffer.concat([this.rest, buf.subarray(0, n)]);
    const end = data.lastIndexOf(10) + 1;
    this.rest = Buffer.from(data.subarray(end));
    const lines = data.subarray(0, end).toString('utf8').split('\n');
    if (dropFirst) lines.shift();
    for (const line of lines) {
      if (!line) continue;
      try { this.record(this.activity, JSON.parse(line)); } catch { /* not a record we know */ }
    }
  }
}

// Claude Code's own status wins over the log: it knows about permission prompts and interrupts.
function applyClaudeStatus(a, s, now = Date.now()) {
  const t = s.statusUpdatedAt || now;
  if (s.status === 'waiting' || s.waitingFor) a.timeline.push('needs', t, oneLine(s.waitingFor) || 'Waiting for you');
  else if (s.status === 'idle') { if (a.timeline.last?.state !== 'idle') a.end(t); }
  else if (s.status === 'busy') {
    // The log can be a moment ahead of the status file at the end of a turn.
    if (!a.inTurn && (a.t > now - 3000)) return;
    const c = a.inTurn ? a.current() : { state: 'model', label: '' };
    a.timeline.push(c.state, t, c.label);
  }
}

// ---------- processes ----------

function run(cmd, args) {
  return new Promise((resolve) => {
    // lsof exits with 1 when some files could not be listed; its output is still good.
    execFile(cmd, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (_err, stdout) => resolve(stdout || ''));
  });
}

async function processes() {
  const out = new Map();
  for (const line of (await run('ps', ['-axo', 'pid=,ppid=,comm='])).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) out.set(+m[1], { ppid: +m[2], comm: m[3].trim() });
  }
  return out;
}

// pid -> rollout files it holds open
function parseLsof(text) {
  const out = new Map();
  let pid = null;
  for (const line of text.split('\n')) {
    if (line[0] === 'p') pid = +line.slice(1);
    else if (line[0] === 'n' && /\/rollout-[^/]*\.jsonl$/.test(line)) {
      if (!out.has(pid)) out.set(pid, new Set());
      out.get(pid).add(line.slice(1));
    }
  }
  return out;
}

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// Bytes received per process, to tell "the model is answering" from "nothing has arrived yet".
class Traffic {
  constructor() { this.seen = new Map(); this.proc = null; this.buf = ''; }

  start() {
    if (this.proc || process.platform !== 'darwin') return;
    try {
      // nettop holds its output back when writing to a pipe, so give it a terminal.
      this.proc = require('./terminals').openPty('/usr/bin/nettop', ['-P', '-x', '-L', '0', '-s', '1', '-J', 'bytes_in'], { cols: 200, rows: 50 });
    } catch { return; }
    const proc = this.proc;
    proc.onData((d) => {
      const lines = (this.buf + d).split('\n');
      this.buf = lines.pop();
      for (const l of lines) {
        const m = l.match(/\.(\d+),(\d+),/);
        if (m) this.sample(+m[1], +m[2], Date.now());
      }
    });
    proc.onExit(() => { if (this.proc === proc) this.proc = null; });
  }

  sample(pid, total, now) {
    const s = this.seen.get(pid) || { total, hits: [] };
    // Keep-alive packets are around 400-550 bytes.
    s.hits = [...s.hits.filter((h) => now - h.t < 6000), { t: now, n: Math.max(0, total - s.total) }];
    s.total = total;
    this.seen.set(pid, s);
    // Every process that used the network is reported. Those that are gone are not kept.
    if (this.seen.size > 1000) for (const [p, x] of this.seen) if (now - x.hits.at(-1).t > 60000) this.seen.delete(p);
  }

  // Claude's data arrives in bursts about 4 seconds apart, Codex's almost continuously.
  receiving(pid, agent, since, now) {
    const s = this.seen.get(pid);
    if (!s || !s.hits.length || now - s.hits[s.hits.length - 1].t > 5000) return null;
    const from = Math.max(since, now - (agent === 'codex' ? 3000 : 6000));
    return s.hits.reduce((n, h) => n + (h.t >= from ? h.n : 0), 0) >= 1000;
  }

  stop() { const p = this.proc; this.proc = null; this.seen.clear(); this.buf = ''; try { p?.kill(); } catch { /* gone */ } }
}

// ---------- monitor ----------

class LiveMonitor extends EventEmitter {
  constructor({ tasks, terms, getEnv }) {
    super();
    Object.assign(this, { tasks, terms, getEnv });
    this.isPaused = () => false;
    this.isAway = () => false;   // the window is open but you are in another app
    this.own = new Map();        // conversation id -> Activity
    this.followers = new Map();  // session file -> LogFollower
    this.files = new Map();      // claude session id -> transcript file
    this.found = { at: 0, procs: new Map(), codex: new Map() };
    this.traffic = new Traffic();
    this.rows = [];
    this.watching = false;
    this.timer = null;
    tasks.on('event', (id, ev) => this.ownEvent(id, ev));
    tasks.on('task', (t) => this.ownStatus(t));
    tasks.on('removed', (id) => this.own.delete(id));
  }

  start() { this.stopped = false; this.loop(); }
  stop() { this.stopped = true; clearTimeout(this.timer); this.traffic.stop(); }

  // Once a second while the Live view is open, otherwise only often enough for the badge.
  watch(on) {
    this.watching = !!on;
    if (!on) this.traffic.stop();
    if (!this.stopped) this.loop();
    return this.rows;
  }

  async loop() {
    clearTimeout(this.timer);
    if (this.ticking) { this.again = true; return; }
    this.ticking = true;
    try {
      if (this.isPaused()) this.traffic.stop();
      else {
        if (this.watching) this.traffic.start();
        this.rows = await this.snapshot();
        this.emit('update', this.rows);
      }
    } catch (err) { console.error('live:', err.message); }
    this.ticking = false;
    if (this.stopped) return this.traffic.stop();
    const soon = this.again;
    this.again = false;
    // Each look lists every process (about 36 ms of CPU): once a second with Live open, every 5 seconds
    // for its badge, and every 15 while you are in another app (see main.js: back at once on return).
    this.timer = setTimeout(() => this.loop(), soon ? 0 : this.watching ? 1000 : this.isAway() ? 15000 : 5000);
  }

  // You came back to the window: look now rather than at the next slow tick.
  poke() { if (!this.stopped) this.loop(); }

  // ---- Olympus's conversations

  ownActivity(id) {
    if (!this.own.has(id)) this.own.set(id, new Activity());
    return this.own.get(id);
  }

  ownEvent(id, ev) {
    if (ev.imported) return;
    const a = this.ownActivity(id);
    // A command left running reports back between turns. That is not work of the agent.
    if (!a.inTurn && ['tool', 'tool_result'].includes(ev.kind)) return;
    if (ev.kind === 'user' && !ev.steered) a.turn(ev.t);
    else if (ev.kind === 'tool') a.start(ev.id, { label: `${ev.name}: ${oneLine(ev.detail?.description || ev.summary)}`.replace(/: $/, '') }, ev.t);
    else if (ev.kind === 'tool_result') a.finish(ev.id, ev.t);
    else if (ev.kind === 'request') {
      const what = ev.requestKind === 'question' ? 'Asked you a question' : `Approve ${oneLine([ev.tool || ev.title, ev.summary].filter(Boolean).join(': ')) || 'an action'}`;
      a.start(`request:${ev.id}`, { label: what, needs: true }, ev.t);
    } else if (ev.kind === 'request_resolved') a.finish(`request:${ev.id}`, ev.t);
  }

  ownStatus(t) {
    if (!this.own.has(t.id) && !BUSY.has(t.status)) return;
    const a = this.ownActivity(t.id);
    if (t.status === 'queued') a.queue(Date.now(), this.queueLabel(t));
    else if (t.status === 'running' && !a.inTurn) a.turn(Date.now());   // Claude went on by itself
    else if (!BUSY.has(t.status) && a.timeline.last?.state !== 'idle') {
      a.end(Date.now(), { failed: 'Stopped with an error', stopped: 'Stopped' }[t.status] || '');
    }
  }

  queueLabel(task) {
    const reason = task.queuedFor;
    if (reason?.kind === 'folder') {
      const other = this.tasks.get(reason.id);
      return other ? `Waiting for “${oneLine(other.title)}” to release the folder` : 'Waiting for the folder';
    }
    if (reason?.kind === 'worktree') return 'Waiting for the worktree operation to finish';
    if (reason?.kind === 'slots') {
      return `Waiting for a free slot (${this.tasks.slotsUsed()}/${this.tasks.settings.get().maxParallel})`;
    }
    return 'Queued';
  }

  // ---- everything else

  async discover(env, now) {
    if (now - this.found.at < 3000) return;
    const procs = await processes();
    const codex = new Map();
    let root;
    try {
      root = fs.realpathSync.native(codexHome(env)) + path.sep;
    } catch (err) {
      // A missing or inaccessible Codex home must not hide Claude or local sessions.
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(err.code)) throw err;
      this.found = { at: now, procs, codex };
      return;
    }
    // The ChatGPT app runs its own codex, which keeps old threads open; those are not CLI sessions.
    const pids = [...procs].filter(([, p]) => path.basename(p.comm) === 'codex' && !p.comm.includes('/ChatGPT.app/')).map(([pid]) => pid);
    const open = pids.length ? parseLsof(await run('lsof', ['-p', pids.join(','), '-Fpn'])) : new Map();
    for (const [pid, files] of open) for (const f of files) if (f.startsWith(root)) codex.set(f, pid);
    this.found = { at: now, procs, codex };
  }

  // Which of Olympus's terminals (or Olympus itself) a process runs under.
  owner(pid) {
    const terms = new Map([...this.terms.terms].map(([id, t]) => [t.proc.pid, id]));
    for (let p = pid, i = 0; p > 1 && i < 12; i++) {
      if (terms.has(p)) return { term: terms.get(p) };
      if (p === process.pid) return { olympus: true };
      p = this.found.procs.get(p)?.ppid;
    }
    return {};
  }

  claudeFile(env, sid) {
    if (!this.files.has(sid)) {
      const root = path.join(claudeHome(env), 'projects');
      let dirs = [];
      try { dirs = fs.readdirSync(root); } catch { /* no history yet */ }
      const file = dirs.map((d) => path.join(root, d, `${sid}.jsonl`)).find((f) => fs.existsSync(f));
      if (!file) return null;
      this.files.set(sid, file);
    }
    return this.files.get(sid);
  }

  follow(file, agent) {
    if (!this.followers.has(file)) this.followers.set(file, new LogFollower(file, agent));
    return this.followers.get(file).read();
  }

  claudeSessions(env) {
    const dir = path.join(claudeHome(env), 'sessions');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)); } catch { /* older CLI */ }
    const out = [];
    for (const n of names) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        if (s.sessionId && pidAlive(s.pid)) out.push(s);
      } catch { /* being rewritten */ }
    }
    return out;
  }

  row(base, a, now) {
    const cur = a.timeline.last || { state: 'idle', label: '', t: now };
    let label = cur.label;
    if (cur.state === 'model') {
      const on = base.pid ? this.traffic.receiving(base.pid, base.agent, cur.t, now) : null;
      label = on === null ? '' : on ? 'Receiving output' : 'No data from the model yet';
    }
    const since = cur.state === 'queued' ? a.queuedSince : cur.t;
    return { ...base, state: cur.state, label, since, cells: a.timeline.cells(now) };
  }

  async snapshot(now = Date.now()) {
    const env = await this.getEnv();
    const rows = [];
    const ownSessions = new Set();
    for (const t of this.tasks.list()) {
      const a = this.own.get(t.id);
      if (!a || !(t.live || BUSY.has(t.status))) continue;
      // A blocker can be renamed without an update to the waiting task itself.
      if (t.status === 'queued') a.queue(now, this.queueLabel(t));
      if (t.sessionId) ownSessions.add(t.sessionId);
      rows.push(this.row({
        key: `olympus:${t.id}`, source: 'olympus', agent: t.agent, openId: t.id, title: t.title, cwd: t.cwd, projectId: t.projectId || null,
        card: t.card || null, turns: t.turns || 0,
      }, a, now));
    }
    await this.discover(env, now);
    const used = new Set();
    const add = (agent, sid, pid, file, title, cwd, started, after) => {
      const key = `${agent}:${sid}`;
      const owner = this.owner(pid);
      if (ownSessions.has(sid) || owner.olympus || used.has(key)) return;
      let a; let meta = null;
      try {
        a = file ? this.follow(file, agent) : null;
        meta = file ? history.sessionMeta(file, agent) : null;
      } catch { a = null; }
      if (meta?.subagent) return;
      if (!a) { a = new Activity(); a.end(started || now); }
      used.add(key);
      if (file) used.add(file);
      after?.(a);
      rows.push(this.row({
        key, agent, pid, source: owner.term ? 'terminal' : 'external', openId: owner.term || null, file,
        title: title || meta?.title || 'New session', cwd: cwd || meta?.cwd || '',
      }, a, now));
    };
    const running = this.claudeSessions(env);
    for (const s of running) {
      add('claude', s.sessionId, s.pid, this.claudeFile(env, s.sessionId), s.name, s.cwd, s.startedAt, (a) => applyClaudeStatus(a, s, now));
    }
    // Where the transcript of a session is, only for as long as it runs.
    if (this.files.size > running.length) {
      const ids = new Set(running.map((s) => s.sessionId));
      for (const sid of this.files.keys()) if (!ids.has(sid)) this.files.delete(sid);
    }
    const names = this.found.codex.size ? this.codexNames(env) : null;
    for (const [file, pid] of this.found.codex) {
      const sid = path.basename(file, '.jsonl').slice(-36);
      add('codex', sid, pid, file, names.get(sid));
    }
    for (const f of this.followers.keys()) if (!used.has(f)) this.followers.delete(f);
    const rank = { needs: 0, tool: 1, model: 1, queued: 2, idle: 3 };
    // Working rows keep a steady order; idle ones are most recent first.
    return rows.sort((x, y) => rank[x.state] - rank[y.state] || (x.state === 'idle' ? y.since - x.since : x.key.localeCompare(y.key)));
  }

  codexNames(env) {
    const file = path.join(codexHome(env), 'session_index.jsonl');
    const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (!mtime) return new Map();
    if (this.names?.mtime !== mtime) {
      const map = new Map();
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        try { const r = JSON.parse(line); if (r.thread_name) map.set(r.id, r.thread_name); } catch { /* partial */ }
      }
      this.names = { mtime, map };
    }
    return this.names.map;
  }
}

module.exports = { LiveMonitor, LogFollower, Timeline, Activity, Traffic, applyClaudeStatus, parseLsof, codexCallLabel, CELL_MS, CELLS };
