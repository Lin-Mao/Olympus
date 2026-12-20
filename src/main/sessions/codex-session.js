// A long-lived Codex conversation over `codex app-server` (JSON-RPC).
// One app-server process per conversation; approvals and questions arrive as server requests.
const { providerArgs } = require('../memory-context');
const { codexTool, unavailable } = require('./memory-tool');
const { EventEmitter } = require('events');
const fs = require('fs');
const crypto = require('crypto');
const { CodexRpc } = require('./codex-rpc');
const notesTool = require('./notes-tool');
const { codexPolicy, codexProfiles, PROFILES } = require('./policy');
const { clip, clipInput } = require('../parsers');

// The command itself, without the shell it is run with.
const shellCommand = (s) => {
  const m = /^\S*\/?(?:zsh|bash|sh) -l?c (['"]?)([\s\S]*)\1$/.exec(s || '');
  return (m ? m[2] : s || 'Command').trim();
};

const OUTPUT = 6000;   // characters of a finished command's output that Codex is given
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

const TAIL = 2 * 1024 * 1024;

// Whether Codex was given anything after a command ended: its output, or the notice that it is over.
// Its own log says so, the app server does not. file: that log, id: the command. Null: cannot tell yet.
function heardOf(file, id, turn) {
  const size = fs.statSync(file).size;
  const length = Math.min(size, TAIL);
  const bytes = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, bytes, 0, length, size - length); } finally { fs.closeSync(fd); }
  let ended = false, over = false;
  for (const line of bytes.toString('utf8').split('\n')) {
    let x;
    try { x = JSON.parse(line); } catch { continue; }
    const p = x.payload || {};
    if (x.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'CommandExecution' && p.item.id === id) ended = true;
    // Not the note that the turn was stopped, which nobody has read yet.
    else if (ended && x.type === 'response_item' && (/_output$/.test(p.type) || ['user', 'developer'].includes(p.role)) && !line.includes('<turn_aborted>')) return true;
    else if (x.type === 'event_msg' && ['task_complete', 'turn_aborted'].includes(p.type) && p.turn_id === turn) over = true;
  }
  return over ? !ended : null;   // not in the part that was read: a lot came after it
}

function joinText(parts) {
  return (Array.isArray(parts) ? parts : []).map((p) => (typeof p === 'string' ? p : p?.text || '')).filter(Boolean).join('\n');
}

// Codex says which commands only read, list or search; the rest are 'unknown'.
function commandActions(item) {
  const actions = (item.commandActions || []).map(({ type, name, path, query }) => ({ type, name, path, query }));
  return actions.length ? { actions } : {};
}

// Turn app-server notifications into the common event shape used by the UI.
class CodexMapper {
  constructor() { this.lastMessage = ''; this.changes = new Map(); }
  notification(method, p) {
    const item = p.item || {};
    if (method === 'item/started') {
      switch (item.type) {
        case 'commandExecution': return [{ kind: 'tool', id: item.id, name: 'Shell', summary: item.command || '', ...commandActions(item) }];
        case 'mcpToolCall': return [{ kind: 'tool', id: item.id, name: `${item.server || 'mcp'}.${item.tool || ''}`, summary: '', detail: clipInput(item.arguments) }];
        case 'webSearch': return [{ kind: 'tool', id: item.id, name: 'WebSearch', summary: item.query || '' }];
        case 'fileChange': this.changes.set(item.id, item.changes || []); return [];
        default: return [];
      }
    }
    if (method === 'item/completed') {
      switch (item.type) {
        case 'agentMessage':
          this.lastMessage = item.text || '';
          return item.text ? [{ kind: 'text', text: item.text }] : [];
        case 'reasoning': {
          const text = joinText(item.summary) || joinText(item.content);
          return text ? [{ kind: 'thinking', text }] : [];
        }
        case 'commandExecution': {
          const failed = item.status === 'failed' || item.status === 'declined' || (typeof item.exitCode === 'number' && item.exitCode !== 0);
          const out = item.status === 'declined' ? '(declined)' : (item.aggregatedOutput || '');
          return [{ kind: 'tool_result', id: item.id, text: clip(out), isError: failed }];
        }
        case 'fileChange':
          this.changes.delete(item.id);   // kept for its approval request only
          if (item.status === 'declined' || item.status === 'failed') return [{ kind: 'error', text: `File changes ${item.status}.` }];
          return [{ kind: 'file_change', changes: (item.changes || []).map((c) => ({ path: c.path, change: (c.kind && c.kind.type) || c.kind || 'update' })) }];
        case 'mcpToolCall':
          return [{ kind: 'tool_result', id: item.id, text: item.error ? JSON.stringify(item.error) : clip(JSON.stringify(item.result ?? '')), isError: item.status === 'failed' || !!item.error }];
        case 'webSearch':
          return [{ kind: 'tool_result', id: item.id, text: '', isError: false }];
        default: return [];
      }
    }
    if (method === 'turn/plan/updated') {
      return [{ kind: 'todo', items: (p.plan || []).map((s) => ({ text: s.step, done: s.status === 'completed', active: s.status === 'inProgress' })) }];
    }
    if (method === 'error') {
      const e = p.error || p;
      // Transient failures Codex retries by itself ("Reconnecting... 2/5") are status, not errors.
      // Said beside "working" while it lasts, as for Claude (tasks.js): five lines of "Reconnecting" for
      // every request that failed were kept in the conversation for good.
      if (p.willRetry) {
        const said = typeof e.message === 'string' ? e.message.slice(0, 500) : '';
        const m = /Reconnecting\D{0,20}(\d{1,3})\s{0,3}\/\s{0,3}(\d{1,3})/.exec(said);
        // What the API answered is beside the message, not in it.
        const info = e.codexErrorInfo && typeof e.codexErrorInfo === 'object' ? Object.values(e.codexErrorInfo).find((v) => Number.isInteger(v?.httpStatusCode)) : null;
        const more = typeof e.additionalDetails === 'string' ? e.additionalDetails.slice(0, 500) : '';
        const status = info?.httpStatusCode || Number(/\bstatus (\d{3})\b/.exec(`${said} ${more}`)?.[1]) || 0;
        return [{ kind: 'retry', attempt: m ? Number(m[1]) : 0, max: m ? Number(m[2]) : 0, status }];
      }
      return [{ kind: 'error', text: e.message || JSON.stringify(e) }];
    }
    return [];
  }
}

class CodexSession extends EventEmitter {
  constructor(task, { bin, env, rpcFactory, readMemory, readNotes } = {}) {
    super();
    this.task = task;
    this.readMemory = task.managedMemory && readMemory;
    this.readNotes = readNotes;
    this.bin = bin;
    this.env = env;
    this.rpcFactory = rpcFactory || ((b, o) => new CodexRpc(b, o));
    this.mapper = new CodexMapper();
    this.pending = new Map(); // request id -> { rpcId, kind, method, params }
    this.turnActive = false;
    this.turnId = null;
    this.usage = null;
    this.closed = false;
    this.steering = [];   // what was sent into the running turn and Codex has not taken in yet
    this.commands = new Map(); // item id -> { label, turn }: commands that have not finished. Codex can leave them running
    this.ended = [];   // commands that ended in this turn, and that Codex may not have heard of
  }

  get background() { return !this.closed && this.commands.size > 0; }

  // How many messages sent into the running turn Codex has not taken in yet.
  get unread() { return this.steering.length; }

  tellBackground() { this.emit('background', [...this.commands.values()].map((c) => c.label)); }

  // A command that goes on after its turn. Codex says when it finishes, also between turns.
  track(method, item = {}) {
    // Codex gets what it ran before this together with the output of this.
    if (method === 'item/started' && ['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'].includes(item.type)) this.ended = [];
    if (item.type !== 'commandExecution') return;
    if (method === 'item/started') this.commands.set(item.id, { label: shellCommand(item.command).split('\n')[0].slice(0, 120), turn: this.turnId });
    else {
      const command = this.commands.get(item.id);
      if (method !== 'item/completed' || !command) return;
      this.commands.delete(item.id);
      const result = { id: item.id, turn: command.turn, command: shellCommand(item.command).slice(0, 2000), exitCode: item.exitCode ?? null, durationMs: item.durationMs ?? null, output: (item.aggregatedOutput || '').slice(-OUTPUT) };
      if (this.turnActive) { this.ended.push(result); return; }
      if (!command.stopped) this.tellFinished([result]);
    }
    if (!this.turnActive) this.tellBackground();
  }

  // Commands Codex no longer runs, though it never said they ended (an older Codex, after Stop): forgotten,
  // so the conversation can go to sleep and quitting does not warn about them for ever.
  async settleBackground() {
    if (this.closed || this.turnActive || !this.commands.size) return;
    let data;
    try { ({ data } = await this.rpc.call('thread/backgroundTerminals/list', { threadId: this.threadId }, 5000)); } catch { return; }
    if (!Array.isArray(data) || this.turnActive) return;
    const running = new Set(data.map((t) => t.itemId));
    let gone = false;
    for (const id of [...this.commands.keys()]) if (!running.has(id)) { this.commands.delete(id); gone = true; }
    if (gone) this.tellBackground();
  }

  tellFinished(results) { this.emit('finished', results.map(({ command, exitCode, durationMs, output }) => ({ command, exitCode, durationMs, output }))); }

  // After a turn: what ended while Codex was already writing its last words.
  async checkEnded(turn, stopped) {
    const ended = this.ended.filter((c) => !(stopped && c.turn === turn));
    this.ended = [];
    const missed = [];
    for (const c of ended) {
      let heard = null;
      for (let i = 0; i < 4 && heard === null; i++) {
        if (i) await new Promise((r) => setTimeout(r, 100));
        try { heard = heardOf(this.log, c.id, turn); } catch { break; }
      }
      // Unknown: one of this turn was most likely waited for.
      if (!(heard ?? c.turn === turn)) missed.push(c);
    }
    if (missed.length && !this.closed) this.tellFinished(missed);
  }

  async connect(args) {
    let ready = false;
    const rpc = this.rpc = this.rpcFactory(this.bin, { cwd: this.task.cwd, env: this.env, args: ['app-server', ...providerArgs(this.task.managedMemory), ...args] });
    rpc.on('notification', (m, p) => this.onNotification(m, p));
    rpc.on('request', (m, p, id) => this.onRequest(m, p, id));
    rpc.on('exit', ({ error }) => {
      if (!ready) return;   // start() says what went wrong
      this.closed = true;
      this.cancelPending();
      if (this.turnActive) {
        this.turnActive = false;
        // As when the turn is stopped: what Codex had not taken in goes back to the queue.
        const unread = this.steering.length;
        this.steering = [];
        if (unread) this.emit('unread', unread);
        this.emit('turnEnd', { isError: true, text: error });
      }
      this.emit('exit', { error });
    });
    await rpc.initialize({ experimentalApi: true });   // memory lookups, and stopping commands
    ready = true;
    return rpc;
  }

  // Codex ignores what it does not know, so ask before relying on it.
  async hasProfiles() {
    try {
      const { data } = await this.rpc.call('permissionProfile/list', { cwd: this.task.cwd }, 10000);
      return Object.values(PROFILES).every((id) => data.some((p) => p.id === id && p.allowed));
    } catch { return false; }
  }

  async start() {
    if (!this.bin) throw new Error('Could not find the codex CLI. Install Codex, or set its path in Settings.');
    const profiles = codexProfiles(this.task);
    let rpc;
    try { rpc = await this.connect(profiles); } catch (err) {
      if (!profiles.length || this.closed || !/permission|config/i.test(err.message)) throw err;
      try { this.rpc?.close(); } catch { /* gone */ }   // the one that did not start
      rpc = await this.connect([]);   // an older Codex
    }
    this.profiles = profiles.length > 0 && await this.hasProfiles();
    if (profiles.length && !this.profiles && !this.task.sessionId) {
      this.emit('event', { kind: 'note', text: 'This Codex version cannot keep your notes folder closed to the agent. Update Codex.', keep: true });
    }
    const p = codexPolicy(this.task);
    const params = {
      cwd: this.task.cwd, approvalPolicy: p.approvalPolicy, ...(this.profiles && p.profile ? { permissions: p.profile } : { sandbox: p.sandbox }),
      // A profile takes the folders you added from here, a sandbox policy has its own list.
      ...(this.profiles ? { runtimeWorkspaceRoots: [this.task.cwd, ...(this.task.addDirs || [])] } : {}), approvalsReviewer: p.approvalsReviewer,
      developerInstructions: p.developerInstructions,
    };
    if (this.task.model) params.model = this.task.model;
    this.resuming = !!this.task.sessionId;
    const tools = [...(this.readMemory ? [codexTool] : []), ...(this.readNotes ? [notesTool.codexTool] : [])];
    let r;
    if (this.resuming) {
      // app-server restores the original dynamic tools from the rollout.
      r = await rpc.call('thread/resume', { ...params, threadId: this.task.sessionId, excludeTurns: true }, 30000);
    } else if (tools.length) {
      try {
        r = await rpc.call('thread/start', { ...params, dynamicTools: tools }, 30000);
      } catch (err) {
        // Retry only an explicit rejection of the optional tool schema.
        if (![-32600, -32602].includes(err.code) || !/dynamic.?tools?|experimentalApi/i.test(err.message)) throw err;
        this.emit('event', { kind: 'note', text: 'This Codex version supports automatic and selected memories only, and cannot read linked notes.' });
        r = await rpc.call('thread/start', params, 30000);
      }
    } else r = await rpc.call('thread/start', params, 30000);
    this.threadId = r?.thread?.id || this.task.sessionId;
    this.log = r?.thread?.path;
    // A conversation that goes on keeps the instructions it began with, whatever is passed here: see instruct().
    this.told = this.resuming ? this.task.told : hash(p.developerInstructions);
    this.model = r?.model;
    if (this.threadId) this.emit('session', this.threadId);
    if (!this.resuming) this.emit('told', this.told);
  }

  // Moved to another project, the project's instructions edited, no longer read only: say what holds now.
  async instruct(text) {
    const id = hash(text);
    if (this.told === id) return;
    try {
      await this.rpc.call('thread/inject_items', { threadId: this.threadId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text',
        text: `These instructions replace all earlier ones from Olympus in this conversation, including those of another project and any limit on permissions.\n\n${text}` }] }] }, 10000);
    } catch { return; }   // an older Codex goes on with what it was told
    this.told = id;
    this.emit('told', id);
  }

  async send(text) {
    if (this.closed) throw new Error('This conversation is closed.');
    const p = codexPolicy(this.task);
    this.turnActive = true;
    this.steering = [];
    this.usage = null;
    this.total = null;
    const params = {
      threadId: this.threadId, input: [{ type: 'text', text, text_elements: [] }],
      approvalPolicy: p.approvalPolicy, ...(this.profiles && p.profile ? { permissions: p.profile } : { sandboxPolicy: p.sandboxPolicy }), approvalsReviewer: p.approvalsReviewer,
    };
    if (this.task.model) params.model = this.task.model;
    // Applies to this turn and the ones after it; null goes back to the model's default.
    if (this.task.effort || this.effortSent) { params.effort = this.task.effort || null; this.effortSent = !!this.task.effort; }
    // Set the tier even on resume so Standard clears a previously accelerated thread.
    params.serviceTier = this.task.fast ? this.task.fastTier || 'priority' : 'default';
    try {
      await this.instruct(p.developerInstructions);
      const r = await this.rpc.call('turn/start', params, 30000);
      if (this.turnActive && r?.turn?.id) this.turnId = r.turn.id;
    } catch (err) {
      // Codex did not take the message. The caller ends the turn and keeps what was meant for it (the
      // message, results of finished commands, history to replay) for the next try.
      this.turnActive = false;
      throw err;
    }
  }

  async steer(text) {
    if (this.closed || !this.turnActive || !this.turnId) throw new Error('Codex is no longer working on this turn.');
    await this.rpc.call('turn/steer', {
      threadId: this.threadId, expectedTurnId: this.turnId,
      input: [{ type: 'text', text, text_elements: [] }],
    }, 15000);
    // Codex takes it in with its next request to the model, and says so then. Stopped before that, it
    // never sees it.
    this.steering.push(text);
  }

  onNotification(method, p) {
    if (p.threadId && this.threadId && p.threadId !== this.threadId) return; // another thread (subagent)
    if (method === 'item/started' && p.item?.type === 'userMessage' && this.steering.length) {
      const text = (Array.isArray(p.item.content) ? p.item.content : []).map((c) => (typeof c?.text === 'string' ? c.text : '')).join('');
      const i = this.steering.indexOf(text);
      if (i >= 0) this.steering.splice(i, 1);
    }
    if (method === 'turn/started' && p.turn?.id) { this.turnId = p.turn.id; return; }
    if (method === 'thread/tokenUsage/updated') {
      // A resumed thread's cumulative count may include work outside
      // Olympus. Use the idle snapshot, or derive a starting point from
      // the first request identified as belonging to this turn.
      if (this.resuming && p.tokenUsage?.total) {
        const { total, last } = p.tokenUsage;
        if (!this.turnActive) this.resumeBase = total;
        else if (!this.resumeBase && last && p.turnId && p.turnId === this.turnId) {
          this.resumeBase = {
            inputTokens: total.inputTokens - last.inputTokens,
            cachedInputTokens: total.cachedInputTokens - last.cachedInputTokens,
            outputTokens: total.outputTokens - last.outputTokens,
          };
        }
      }
      this.usage = p.tokenUsage?.last || null;
      this.total = p.tokenUsage?.total || null;
      const last = this.usage;
      const max = p.tokenUsage?.modelContextWindow || 0;
      if (last) {
        // What the model saw on the last request: the whole conversation so far plus its reply.
        const used = last.totalTokens || (last.inputTokens || 0) + (last.outputTokens || 0);
        this.emit('context', {
          used, max, percent: max ? Math.round((used / max) * 1000) / 10 : null, model: this.task.model || '',
          categories: [
            { id: 'cached', name: 'Cached input', tokens: last.cachedInputTokens || 0, kind: 'used' },
            { id: 'input', name: 'New input', tokens: Math.max(0, (last.inputTokens || 0) - (last.cachedInputTokens || 0)), kind: 'used' },
            { id: 'output', name: 'Output', tokens: last.outputTokens || 0, kind: 'used' },
            ...(max ? [{ id: 'free_space', name: 'Free space', tokens: Math.max(0, max - used), kind: 'free' }] : []),
          ].filter((c) => c.tokens > 0),
          at: Date.now(),
        });
      }
      return;
    }
    if (method === 'account/rateLimits/updated') { this.emit('rateLimits', p.rateLimits); return; }
    if (method === 'turn/completed') {
      const t = p.turn || {};
      if (!this.turnActive || (this.turnId && t.id && this.turnId !== t.id)) return;
      const u = this.usage || {};
      this.emit('event', {
        kind: 'usage', durationMs: t.durationMs,
        usageId: t.id || this.turnId,
        ...(this.resuming ? { resumeBase: this.resumeBase || null } : {}),
        inputTokens: u.inputTokens || 0, cachedInputTokens: u.cachedInputTokens, outputTokens: u.outputTokens || 0,
        totalInputTokens: this.total?.inputTokens, totalCachedInputTokens: this.total?.cachedInputTokens,
        totalOutputTokens: this.total?.outputTokens,
      });
      if (this.total?.inputTokens) this.resuming = false;
      let isError = false; let text = this.mapper.lastMessage;
      if (t.status === 'failed') { isError = true; text = t.error?.message || 'The turn failed.'; }
      if (t.status === 'interrupted') { isError = true; text = 'Stopped.'; }
      // Stopped or failed before Codex read what was sent into the turn: it goes back to the queue.
      const unread = this.steering.length;
      this.steering = [];
      if (unread && isError) this.emit('unread', unread);
      this.emit('event', { kind: 'result', text, isError });
      this.mapper.lastMessage = '';
      const turn = this.turnId;
      this.turnActive = false;
      this.turnId = null;
      this.tellBackground();
      this.emit('turnEnd', { isError, text, interrupted: t.status === 'interrupted' });
      if (this.ended.length) this.checkEnded(turn, t.status === 'interrupted');
      return;
    }
    this.track(method, p.item);
    const events = this.mapper.notification(method, p);
    // After "Reconnecting", the first word of an item says that Codex hears from its API again. A message
    // that has only begun shows nothing by itself, and the notice would stay until its first item was whole.
    if (events.some((ev) => ev.kind === 'retry')) this.retried = true;
    else if (this.retried && method.startsWith('item/')) {
      this.retried = false;
      if (!events.length) this.emit('event', { kind: 'alive' });
    }
    for (const ev of events) this.emit('event', ev);
  }

  onRequest(method, params, rpcId) {
    const id = crypto.randomUUID();
    let request = null;
    switch (method) {
      case 'item/tool/call': {
        const notes = params.tool === notesTool.codexTool.name;
        const read = notes ? this.readNotes : params.tool === codexTool.name && this.readMemory;
        const valid = read && !this.closed && this.turnActive && this.turnId && params.turnId === this.turnId &&
          params.threadId === this.threadId && params.namespace == null;
        // Whatever goes wrong here, Codex gets an answer: it waits for one without limit.
        let text = null;
        try { text = valid && read(params.arguments); } catch (err) { console.error('codex tool:', err.message); }
        this.rpc.reply(rpcId, { success: !!text, contentItems: [{ type: 'inputText', text: text || (notes ? notesTool.unavailable : unavailable) }] });
        return;
      }
      case 'item/commandExecution/requestApproval':
        request = { id, kind: 'approval', tool: 'Shell', summary: params.command || '', reason: params.reason || '', detail: { command: params.command, cwd: params.cwd }, canAlways: true };
        break;
      case 'item/fileChange/requestApproval': {
        const changes = this.mapper.changes.get(params.itemId) || [];
        request = { id, kind: 'approval', tool: 'Edit files', summary: changes.map((c) => c.path).join(', ') || params.reason || 'Apply file changes', reason: params.reason || '', detail: changes.length ? { changes: changes.map((c) => ({ path: c.path, diff: c.diff })) } : null, canAlways: true };
        break;
      }
      case 'item/permissions/requestApproval':
        request = { id, kind: 'approval', tool: 'Permissions', summary: params.reason || 'Extra permissions', reason: params.reason || '', detail: params.permissions, canAlways: true };
        break;
      case 'item/tool/requestUserInput':
        request = {
          id, kind: 'question',
          questions: (params.questions || []).map((q) => ({ id: q.id, header: q.header || '', question: q.question || '', multiSelect: false, options: (q.options || []).map((o) => ({ label: o.label, description: o.description || '' })) })),
        };
        break;
      default:
        try { this.rpc.replyError(rpcId, `Olympus does not handle ${method}.`); } catch { /* gone */ }
        return;
    }
    this.pending.set(id, { rpcId, kind: request.kind, method, params });
    this.emit('request', request);
  }

  respond(id, response = {}) {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    const allow = response.decision === 'allow' || response.decision === 'always';
    let result;
    switch (p.method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        result = { decision: response.decision === 'always' ? 'acceptForSession' : allow ? 'accept' : 'decline' };
        break;
      case 'item/permissions/requestApproval':
        result = allow ? { permissions: p.params.permissions || {}, scope: response.decision === 'always' ? 'session' : 'turn' } : { permissions: {}, scope: 'turn' };
        break;
      case 'item/tool/requestUserInput': {
        const answers = {};
        for (const [qid, a] of Object.entries(response.answers || {})) answers[qid] = { answers: Array.isArray(a) ? a : [a] };
        result = { answers };
        break;
      }
      default: return false;
    }
    try { this.rpc.reply(p.rpcId, result); } catch { /* gone */ }
    return true;
  }

  cancelPending() {
    for (const [id, p] of this.pending) {
      try {
        if (p.kind === 'question') this.rpc.reply(p.rpcId, { answers: {} });
        else if (p.method === 'item/permissions/requestApproval') this.rpc.reply(p.rpcId, { permissions: {}, scope: 'turn' });
        else this.rpc.reply(p.rpcId, { decision: 'cancel' });
      } catch { /* gone */ }
      this.emit('requestCancelled', id);
    }
    this.pending.clear();
  }

  async interrupt() {
    this.cancelPending();
    const turn = this.turnId;
    if (!turn || this.closed) return;
    for (const c of this.commands.values()) if (c.turn === turn) c.stopped = true;   // nothing to report about these
    try { await this.rpc.call('turn/interrupt', { threadId: this.threadId, turnId: turn }, 10000); } catch { /* finished already */ }
    // Codex stops thinking but lets the command run on. Stop means both. What an earlier turn left running stays.
    if (![...this.commands.values()].some((c) => c.turn === turn)) return;
    try {
      const { data } = await this.rpc.call('thread/backgroundTerminals/list', { threadId: this.threadId }, 5000);
      for (const { itemId, processId } of data) {
        if (this.commands.get(itemId)?.turn === turn) await this.rpc.call('thread/backgroundTerminals/terminate', { threadId: this.threadId, processId }, 5000);
      }
    } catch { /* an older Codex: it is shown as still running */ }
  }

  async setAutonomy(task) { this.task = task; } // applies from the next turn
  async setEffort(task) { this.task = { ...this.task, effort: task.effort }; } // likewise
  async configure(task) { this.task = { ...this.task, model: task.model, effort: task.effort, fast: task.fast, fastTier: task.fastTier }; } // next turn

  async readRateLimits() {
    return this.rpc.call('account/rateLimits/read', {}, 15000);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancelPending();
    this.rpc?.close();
  }
}

module.exports = { CodexSession, CodexMapper };
