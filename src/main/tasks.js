// Conversations with Claude Code or Codex, in two flavours:
//   task - works in a folder and produces files (Cowork style)
//   chat - a plain read-only conversation with web search
// Each conversation keeps one long-lived agent session while it is in use, so you can talk to it
// for as long as you like. Messages sent while the agent is busy wait in a queue; permission
// prompts and questions wait for your answer. Idle sessions are closed after a while and resumed
// transparently on the next message.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getEnv, resolveAgents } = require('./env');
const { createSession } = require('./sessions');
const { Projects, projectContext, createWorktree } = require('./projects');
const { normalizeLevel } = require('./sessions/policy');

const BUSY = new Set(['queued', 'running', 'waiting', 'stopping']);

function slugify(s) {
  return (s || 'task').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'task';
}

class TaskManager extends EventEmitter {
  constructor(dataDir, settings, { sessionFactory } = {}) {
    super();
    this.dir = path.join(dataDir, 'tasks');
    this.chatDir = path.join(dataDir, 'chat');   // shared working folder for all chats
    this.settings = settings;
    this.projects = new Projects(dataDir);
    this.createSession = sessionFactory || createSession;
    this.tasks = new Map();     // id -> record
    this.live = new Map();      // id -> { session, idleTimer }
    this.queue = [];            // task ids waiting for a free slot
    fs.mkdirSync(this.dir, { recursive: true });
    this.load();
  }

  load() {
    for (const id of fs.readdirSync(this.dir)) {
      try {
        const t = JSON.parse(fs.readFileSync(path.join(this.dir, id, 'task.json'), 'utf8'));
        if (BUSY.has(t.status)) { t.status = 'stopped'; t.error = 'Agora was closed while this conversation was working.'; }
        t.openRequests = [];
        t.pending = t.pending || [];
        t.live = false;
        t.pinned = !!t.pinned;
        if (!this.projects.items.some((p) => p.id === t.projectId)) t.projectId = null;
        if (t.autonomy === 'chat') t.autonomy = 'ask';
        t.seq = this.events(t.id).reduce((m, e) => Math.max(m, e.seq || 0), 0);
        this.tasks.set(t.id, t);
      } catch { /* ignore broken entries */ }
    }
  }

  list() { return [...this.tasks.values()].sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)); }
  get(id) { return this.tasks.get(id); }

  events(id) {
    try {
      return fs.readFileSync(path.join(this.dir, id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch { return []; }
  }

  save(task) {
    task.updatedAt = Date.now();
    task.live = this.live.has(task.id);
    fs.mkdirSync(path.join(this.dir, task.id), { recursive: true });
    fs.writeFileSync(path.join(this.dir, task.id, 'task.json'), JSON.stringify(task, null, 2));
    this.emit('task', task);
  }

  appendEvent(task, ev) {
    ev.t = ev.t || Date.now();
    task.seq = (task.seq || 0) + 1;
    ev.seq = task.seq;   // lets the UI drop events it already has
    fs.appendFileSync(path.join(this.dir, task.id, 'events.jsonl'), JSON.stringify(ev) + '\n');
    this.emit('event', task.id, ev);
  }

  must(id) {
    const t = this.tasks.get(id);
    if (!t) throw new Error('This conversation no longer exists.');
    return t;
  }

  update(id, patch) {
    const t = this.must(id);
    const title = patch.title === undefined ? t.title : patch.title.trim();
    if (!title || title.length > 200) throw new Error('Enter a session title of up to 200 characters.');
    if (patch.projectId !== undefined && patch.projectId !== t.projectId) {
      if (BUSY.has(t.status)) throw new Error('Wait for the current turn to finish before moving the session.');
      t.projectId = this.projects.get(patch.projectId)?.id || null;
    }
    t.title = title;
    if (patch.pinned !== undefined) t.pinned = !!patch.pinned;
    this.save(t);
    return t;
  }

  removeProject(id) {
    this.projects.remove(id);
    for (const t of this.tasks.values()) {
      if (t.projectId === id) {
        t.projectId = null;
        this.save(t);
      }
    }
  }

  // ---------- create and send ----------

  async start(opts) {
    if (!opts.worktree) return this.create(opts);
    if (opts.mode === 'chat' || opts.sessionId || !opts.prompt?.trim()) throw new Error('Start a new agent session with a goal first.');
    const branch = opts.branch?.trim();
    const project = this.projects.get(opts.projectId);
    const root = opts.cwd?.trim() || (!opts.customCwd && project?.cwd);
    const cwd = await createWorktree(root, branch);
    return this.create({ ...opts, cwd, worktreeBranch: branch });
  }

  create(opts) {
    const s = this.settings.get();
    const id = crypto.randomUUID();
    const mode = opts.mode === 'chat' ? 'chat' : 'task';
    const prompt = (opts.prompt || '').trim();
    if (!prompt) throw new Error('Write a message first.');
    const title = (opts.title || '').trim() || prompt.split('\n')[0].slice(0, 80);
    const project = this.projects.get(opts.projectId);
    let cwd = mode === 'chat' ? this.chatDir : (opts.cwd || '').trim() || (!opts.customCwd && project?.cwd);
    if (project?.cwd && cwd === project.cwd && !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('The project folder is unavailable. Choose a different work folder.');
    }
    if (!cwd) {
      const stamp = new Date().toISOString().slice(0, 10);
      cwd = path.join(s.taskRoot, `${stamp}-${slugify(title)}-${id.slice(0, 4)}`);
    }
    fs.mkdirSync(cwd, { recursive: true });
    const agent = opts.agent === 'codex' ? 'codex' : 'claude';
    const task = {
      id, mode, title, agent, cwd, projectId: project?.id || null, pinned: false,
      worktreeBranch: opts.worktreeBranch || null,
      model: opts.model || (agent === 'codex' ? s.codexModel : s.claudeModel) || '',
      autonomy: normalizeLevel(opts.autonomy, normalizeLevel(s.defaultAutonomy)),
      addDirs: mode === 'chat' ? [] : (opts.addDirs || []).filter(Boolean),
      sessionId: opts.sessionId || null,
      status: 'done', createdAt: Date.now(), turns: 0, costUsd: 0, inputTokens: 0, outputTokens: 0,
      pending: [], openRequests: [],
    };
    this.tasks.set(id, task);
    this.save(task);
    for (const ev of opts.importedEvents || []) this.appendEvent(task, { ...ev, imported: true });
    this.send(id, prompt);
    return task;
  }

  // Send a message. If the agent is busy it waits in the queue and goes out when the turn ends.
  send(id, text) {
    const task = this.must(id);
    text = (text || '').trim();
    if (!text) throw new Error('Write a message first.');
    task.pending.push({ id: crypto.randomUUID(), text, t: Date.now() });
    this.save(task);
    if (!BUSY.has(task.status)) this.kick(id);
    return task;
  }

  removePending(id, pendingId) {
    const task = this.must(id);
    task.pending = task.pending.filter((p) => p.id !== pendingId);
    if (!task.pending.length && task.status === 'queued') {
      this.queue = this.queue.filter((taskId) => taskId !== id);
      task.status = 'stopped';
    }
    this.save(task);
  }

  // Send one queued message now (only when the agent is not busy, e.g. after Stop).
  sendPendingNow(id, pendingId) {
    const task = this.must(id);
    if (BUSY.has(task.status)) throw new Error('Wait until the agent is done; queued messages go out in order.');
    const i = task.pending.findIndex((p) => p.id === pendingId);
    if (i > 0) task.pending.unshift(...task.pending.splice(i, 1));
    this.kick(id);
  }

  slotsUsed() {
    let n = 0;
    for (const t of this.tasks.values()) if (t.mode === 'task' && (t.status === 'running' || t.status === 'waiting' || t.status === 'stopping')) n++;
    return n;
  }

  // Two agent turns in the same working directory would edit the same files.
  // Resolve aliases as well (e.g. /tmp and /private/tmp on macOS).
  folderInUse(task) {
    const canonical = (dir) => {
      try { return fs.realpathSync(dir); } catch { return path.resolve(dir); }
    };
    const cwd = canonical(task.cwd);
    return [...this.tasks.values()].some((other) => other.id !== task.id && other.mode === 'task'
      && ['running', 'waiting', 'stopping'].includes(other.status) && canonical(other.cwd) === cwd);
  }

  kick(id) {
    const task = this.tasks.get(id);
    if (!task || !task.pending.length || (BUSY.has(task.status) && task.status !== 'queued')) return;
    if (task.mode === 'task' && (this.slotsUsed() >= this.settings.get().maxParallel || this.folderInUse(task))) {
      if (!this.queue.includes(id)) this.queue.push(id);
      task.status = 'queued';
      this.save(task);
      return;
    }
    this.queue = this.queue.filter((q) => q !== id);
    this.runTurn(task).catch((err) => this.failTurn(task, err.message || String(err)));
  }

  pumpQueue() {
    for (const id of [...this.queue]) {
      if (this.slotsUsed() >= this.settings.get().maxParallel) break;
      this.kick(id);
    }
  }

  async runTurn(task) {
    const msg = task.pending.shift();
    task.status = 'running';
    task.error = null;
    task.turns = (task.turns || 0) + 1;
    this.appendEvent(task, { kind: 'user', text: msg.text });
    this.save(task);
    const session = await this.ensureSession(task);
    this.clearIdle(task.id);
    await session.send(msg.text);
  }

  failTurn(task, message) {
    this.appendEvent(task, { kind: 'error', text: message });
    task.status = 'failed';
    task.error = message;
    this.save(task);
    this.emit('attention', task, 'failed');
    this.pumpQueue();
  }

  // ---------- sessions ----------

  async ensureSession(task) {
    const cur = this.live.get(task.id);
    // Apply project edits and moves on the next turn without interrupting
    // running work or changing the conversation's sessionId or original cwd.
    const context = projectContext(this.projects.get(task.projectId));
    if (cur && !cur.session.closed && cur.context === context) return cur.session;
    if (cur) this.closeSession(task.id);
    const env = await getEnv();
    const s = this.settings.get();
    const bins = await resolveAgents(s);
    const session = this.createSession({ ...task, projectContext: context }, { env, bins, claudeExecutable: s.claudeUseInstalled ? bins.claude : null });
    const entry = { session, context, idleTimer: null, closing: false };
    this.live.set(task.id, entry);
    this.wire(task.id, session, entry);
    try {
      await session.start();
    } catch (err) {
      this.live.delete(task.id);
      try { session.close(); } catch { /* not started */ }
      throw err;
    }
    this.save(task);
    return session;
  }

  wire(id, session, entry) {
    const task = () => this.live.get(id) === entry ? this.tasks.get(id) : null;
    session.on('session', (sid) => { const t = task(); if (t && t.sessionId !== sid) { t.sessionId = sid; this.save(t); } });
    session.on('event', (ev) => {
      const t = task(); if (!t) return;
      if (ev.kind === 'usage') {
        if (typeof ev.costUsd === 'number') t.costUsd = (t.costUsd || 0) + ev.costUsd;
        t.inputTokens = (t.inputTokens || 0) + (ev.inputTokens || 0);
        t.outputTokens = (t.outputTokens || 0) + (ev.outputTokens || 0);
      }
      this.appendEvent(t, ev);
    });
    session.on('request', (req) => {
      const t = task(); if (!t) return;
      t.openRequests = [...(t.openRequests || []), req.id];
      this.appendEvent(t, { ...req, kind: 'request', requestKind: req.kind });
      if (t.status !== 'stopping') t.status = 'waiting';
      this.save(t);
      this.emit('attention', t, 'request');
    });
    session.on('requestCancelled', (rid) => this.resolveRequest(id, rid, { decision: 'cancelled' }));
    session.on('rateLimit', (info) => this.emit('rateLimit', 'claude', info));
    session.on('rateLimits', (snap) => this.emit('rateLimit', 'codex', snap));
    session.on('turnEnd', ({ isError, text, interrupted }) => {
      const t = task(); if (!t) return;
      t.openRequests = [];
      if (t.status === 'stopping' || interrupted) t.status = 'stopped';
      else t.status = isError ? 'failed' : 'done';
      t.error = t.status === 'failed' ? (text || 'The agent reported an error.') : null;
      this.save(t);
      if (t.status === 'done' || t.status === 'failed') this.emit('attention', t, t.status);
      if (t.status === 'done' && t.pending.length) setTimeout(() => this.kick(id), 50);
      else this.scheduleIdle(id);
      this.pumpQueue();
    });
    session.on('exit', ({ error }) => {
      if (this.live.get(id) !== entry) return;
      this.live.delete(id);
      clearTimeout(entry.idleTimer);
      const t = this.tasks.get(id); if (!t) return;
      if (error && !entry.closing && !BUSY.has(t.status)) this.appendEvent(t, { kind: 'note', text: `Session ended: ${error}` });
      this.save(t);
    });
  }

  resolveRequest(id, requestId, response) {
    const t = this.tasks.get(id);
    if (!t || !(t.openRequests || []).includes(requestId)) return;
    t.openRequests = t.openRequests.filter((r) => r !== requestId);
    this.appendEvent(t, { kind: 'request_resolved', id: requestId, decision: response.decision || 'answered', answers: response.answers || null });
    if (t.status === 'waiting' && !t.openRequests.length) t.status = 'running';
    this.save(t);
  }

  respond(id, requestId, response) {
    const t = this.must(id);
    const entry = this.live.get(id);
    if (!entry || !(t.openRequests || []).includes(requestId) || !entry.session.respond(requestId, response)) {
      throw new Error('This request is no longer waiting for an answer.');
    }
    this.resolveRequest(id, requestId, response);
  }

  async setAutonomy(id, level) {
    const t = this.must(id);
    if (t.mode === 'chat') throw new Error('Chats are always read-only.');
    t.autonomy = normalizeLevel(level, t.autonomy);
    this.save(t);
    const entry = this.live.get(id);
    if (entry) await entry.session.setAutonomy({ ...t, projectContext: entry.context });
    return t;
  }

  clearIdle(id) { const e = this.live.get(id); if (e) { clearTimeout(e.idleTimer); e.idleTimer = null; } }

  scheduleIdle(id) {
    const e = this.live.get(id);
    if (!e) return;
    clearTimeout(e.idleTimer);
    const minutes = Math.max(1, Number(this.settings.get().idleMinutes) || 30);
    e.idleTimer = setTimeout(() => {
      const t = this.tasks.get(id);
      if (t && !BUSY.has(t.status)) this.closeSession(id);
    }, minutes * 60000);
    if (e.idleTimer.unref) e.idleTimer.unref();
  }

  closeSession(id) {
    const e = this.live.get(id);
    if (!e) return;
    e.closing = true;
    clearTimeout(e.idleTimer);
    this.live.delete(id);
    try { e.session.close(); } catch { /* gone */ }
    const t = this.tasks.get(id);
    if (t) this.save(t);
  }

  // ---------- stop / remove ----------

  async stop(id) {
    const t = this.must(id);
    if (t.status === 'queued') {
      this.queue = this.queue.filter((q) => q !== id);
      t.status = 'stopped';
      this.save(t);
      return;
    }
    if (!BUSY.has(t.status)) return;
    const e = this.live.get(id);
    t.status = 'stopping';
    this.save(t);
    if (!e) { t.status = 'stopped'; this.save(t); return; }
    await e.session.interrupt();
    setTimeout(() => {
      const cur = this.tasks.get(id);
      if (cur && cur.status === 'stopping') { this.closeSession(id); cur.status = 'stopped'; cur.openRequests = []; this.save(cur); this.pumpQueue(); }
    }, 15000).unref?.();
  }

  remove(id) {
    const t = this.must(id);
    if (BUSY.has(t.status) && t.status !== 'queued') throw new Error('Stop it before deleting.');
    this.closeSession(id);
    this.queue = this.queue.filter((q) => q !== id);
    this.tasks.delete(id);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    this.emit('removed', id);
  }

  liveSessions(agent) {
    const out = [];
    for (const [id, e] of this.live) if (this.tasks.get(id)?.agent === agent && !e.session.closed) out.push(e.session);
    return out;
  }

  // Files in the task folder, newest first, skipping hidden and dependency folders.
  files(id) {
    const task = this.tasks.get(id);
    if (!task || task.mode === 'chat') return [];
    const out = [];
    const walk = (dir, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < 4) walk(full, depth + 1); }
        else if (e.isFile()) {
          try {
            const st = fs.statSync(full);
            out.push({ path: full, rel: path.relative(task.cwd, full), size: st.size, mtimeMs: st.mtimeMs, newer: st.mtimeMs >= task.createdAt - 1000 });
          } catch { /* vanished */ }
        }
        if (out.length > 500) return;
      }
    };
    walk(task.cwd, 0);
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  waitingCount() { let n = 0; for (const t of this.tasks.values()) if (t.status === 'waiting') n++; return n; }

  stopAll() { for (const id of [...this.live.keys()]) this.closeSession(id); }
}

module.exports = { TaskManager, slugify };
