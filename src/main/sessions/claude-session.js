// A long-lived Claude Code conversation driven through the Claude Agent SDK.
// One `claude` process per conversation: messages stream in through an input queue,
// tool permissions and questions come back through `canUseTool` and wait for the user.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const { ClaudeParser, claudeToolSummary } = require('../parsers');
const { managedEnv } = require('../memory-context');
const { claudeName, claudeMemoryServer } = require('./memory-tool');
const notesTool = require('./notes-tool');
const { claudeOptions, claudePermissionMode, claudeDeny } = require('./policy');

let sdkPromise = null;
function loadSdk() {
  if (!sdkPromise) sdkPromise = import('@anthropic-ai/claude-agent-sdk');
  return sdkPromise;
}

// An async iterable the SDK reads user messages from; it stays open between turns.
class InputQueue {
  constructor() { this.items = []; this.waiters = []; this.closed = false; }
  push(item) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false }); else this.items.push(item);
  }
  end() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }
  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
      return: () => { this.end(); return Promise.resolve({ value: undefined, done: true }); },
    };
  }
}

class ClaudeSession extends EventEmitter {
  constructor(task, { env, executable, readMemory, readNotes } = {}) {
    super();
    this.task = task;
    this.readMemory = task.managedMemory && readMemory;
    this.readNotes = readNotes;
    this.ownCalls = new Set();   // of the two tools Olympus adds
    this.env = env;
    this.executable = executable || null; // null: the runtime bundled with the SDK
    this.input = new InputQueue();
    this.steers = new Set(); // UUIDs submitted to the SDK but not yet consumed
    this.sent = new Set();   // the same for messages that start a turn
    this.parser = new ClaudeParser();
    this.pending = new Map();   // request id -> { resolve, kind, toolName, input, suggestions }
    this.alwaysAllow = new Set();
    this.turnActive = false;
    this.background = false;    // commands or agents it left running between turns
    this.closed = false;
    this.stderrTail = '';
  }

  async start() {
    const sdk = await loadSdk();
    const o = claudeOptions(this.task);
    const options = {
      cwd: this.task.cwd,
      env: { ...managedEnv(this.env, this.task.managedMemory), CLAUDE_AGENT_SDK_CLIENT_APP: 'olympus' },
      permissionMode: o.permissionMode,
      extraArgs: { 'replay-user-messages': null },
      allowDangerouslySkipPermissions: this.task.autonomy !== 'read',
      // A recorded prompt otherwise ignores updated project instructions on resume.
      systemPrompt: { type: 'preset', preset: 'claude_code', append: o.append, snapshot: false },
      canUseTool: (name, input, opts) => this.canUseTool(name, input, opts),
      stderr: (d) => { this.stderrTail = (this.stderrTail + d).slice(-4000); },
    };
    if (this.task.sessionId) options.resume = this.task.sessionId;
    if (this.task.model) options.model = this.task.model;
    if (this.task.effort) options.effort = this.task.effort;
    // Fast and Ultracode are session flag settings.
    const flags = {};
    if (this.task.managedMemory) flags.autoMemoryEnabled = false;
    if (this.task.fast) flags.fastMode = true;
    if (this.task.ultracode) flags.ultracode = true;
    const deny = claudeDeny(this.task);
    if (deny.length) flags.permissions = { deny };
    if (Object.keys(flags).length) options.settings = flags;
    if (o.tools) options.tools = o.tools;
    const during = read => args => this.turnActive && !this.closed ? read(args) : null;
    if (this.readMemory || this.readNotes) {
      options.mcpServers = {
        ...(this.readMemory ? { olympus_memory: claudeMemoryServer(sdk, during(this.readMemory)) } : {}),
        ...(this.readNotes ? { olympus_notes: notesTool.claudeNotesServer(sdk, during(this.readNotes)) } : {}),
      };
    }
    if (o.additionalDirectories.length) options.additionalDirectories = o.additionalDirectories;
    if (this.executable) options.pathToClaudeCodeExecutable = this.executable;
    this.query = sdk.query({ prompt: this.input, options });
    this.loop = this.read();
  }

  async read() {
    let error = null;
    try {
      for await (const msg of this.query) {
        if (msg.type === 'system' && msg.subtype === 'init') this.model = msg.model;
        if (msg.type === 'user' && msg.isReplay) { this.taken(msg.uuid); continue; }
        if (msg.type === 'command_lifecycle' && msg.state === 'started') this.taken(msg.command_uuid);
        if (msg && msg.fast_mode_state !== undefined && (msg.type === 'result' || (msg.type === 'system' && msg.subtype === 'init'))) {
          this.emit('fast', { state: msg.fast_mode_state, reason: msg.fast_mode_disabled_reason || null });
        }
        if (msg.type === 'system' && msg.subtype === 'background_tasks_changed') {
          const all = (Array.isArray(msg.tasks) ? msg.tasks : []).filter(Boolean);
          const names = all.filter((t) => !t.ambient).map((t) => (typeof t.description === 'string' && t.description) || 'Background work');
          this.background = names.length > 0;
          this.emit('background', names, all.length === 0);
        }
        // Claude goes on by itself when a background command or agent finishes.
        if (msg.type === 'assistant' && !msg.parent_tool_use_id && !this.turnActive && !this.input.closed) {
          this.turnActive = true;
          this.emit('turnStart');
        }
        for (const ev of this.parser.parseEvent(msg)) {
          // The receipt contains the ID and revision. Do not duplicate the
          // response body in events.jsonl or the session-card prompt. Notes
          // that were read are listed by TaskManager.readNotes, by title.
          if (ev.kind === 'tool' && this.ownTool(ev.name)) {
            this.ownCalls.add(ev.id);
            continue;
          }
          if (ev.kind === 'tool_result' && this.ownCalls.delete(ev.id)) continue;
          if (ev.kind === 'usage' && msg.uuid) ev.usageId = msg.uuid;
          if (ev.kind === 'session') { if (ev.sessionId) this.emit('session', ev.sessionId); continue; }
          if (ev.kind === 'rate_limit') { this.emit('rateLimit', ev.info); continue; }
          // A steer arriving just as Claude finishes can have a separate result.
          // Keep the folder and queue locked until Claude drains its own input.
          if (ev.kind === 'result' && !ev.isError && (this.steers.size || msg.queued_turn_count > 0)) continue;
          // The end of what it did by itself, about background work, just before it reads your message.
          if (ev.kind === 'result' && !ev.isError && msg.origin?.kind === 'task-notification' && this.sent.size) continue;
          if (ev.kind === 'result' && this.steers.size && !this.background) { this.giveBack(); this.close(); }
          this.emit('event', ev);
          if (ev.kind === 'result') {
            this.turnActive = false;
            this.emit('turnEnd', { isError: ev.isError, text: ev.text });
            this.readContext().then((ctx) => ctx && this.emit('context', ctx)).catch(() => {});
          }
        }
      }
    } catch (err) {
      error = err;
    }
    this.closed = true;
    // The loop can also end on an error of ours while Claude Code is still running. close() does
    // nothing once `closed` is set, so end the process here.
    this.input.end();
    try { this.query?.close(); } catch { /* gone */ }
    this.cancelPending('The conversation ended.');
    const msg = error ? (error.message || String(error)) : null;
    if (this.turnActive) {
      this.turnActive = false;
      // What was sent into the turn and never read goes back to the queue: the next process would not know of it.
      this.giveBack();
      this.emit('turnEnd', { isError: true, text: msg || this.stderrTail.trim().split('\n').slice(-6).join('\n') || 'Claude Code exited.' });
    }
    this.emit('exit', { error: msg, stderr: this.stderrTail });
  }

  send(text, steer = false) {
    if (this.closed || this.input.closed) throw new Error('This conversation is closed.');
    this.turnActive = true;
    const uuid = crypto.randomUUID();
    (steer ? this.steers : this.sent).add(uuid);
    // "next" folds into the running loop after tool calls. "now" interrupts active work.
    this.input.push({ type: 'user', uuid, message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: this.task.sessionId || '', ...(steer ? { priority: 'next' } : {}) });
  }

  taken(uuid) { this.steers.delete(uuid); this.sent.delete(uuid); }

  // How many messages sent into the running turn Claude has not read yet.
  get unread() { return this.steers.size; }

  // Messages for the running turn that Claude never got to see.
  giveBack() {
    const n = this.steers.size;
    this.steers.clear();
    if (n) this.emit('unread', n);
  }

  steer(text) {
    if (!this.turnActive) throw new Error('Claude is no longer working on this turn.');
    this.send(text, true);
  }

  ownTool(name) { return (this.readMemory && name === claudeName) || (this.readNotes && name === notesTool.claudeName); }

  canUseTool(toolName, input, opts = {}) {
    if (this.ownTool(toolName)) return Promise.resolve({ behavior: 'allow', updatedInput: input });
    const { tools } = claudeOptions(this.task);
    if (tools && !tools.includes(toolName)) {
      return Promise.resolve({ behavior: 'deny', message: 'This session has read-only permission.' });
    }
    if (toolName !== 'AskUserQuestion' && (this.alwaysAllow.has(toolName) || (tools && ['WebSearch', 'WebFetch'].includes(toolName)))) {
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    const id = crypto.randomUUID();
    let request;
    if (toolName === 'AskUserQuestion' && Array.isArray(input.questions)) {
      request = {
        id, kind: 'question',
        questions: input.questions.map((q) => ({
          id: q.question, header: q.header || '', question: q.question || '', multiSelect: !!q.multiSelect,
          options: (q.options || []).map((x) => ({ label: x.label, description: x.description || '' })),
        })),
      };
    } else {
      request = {
        id, kind: 'approval', tool: toolName, summary: claudeToolSummary(toolName, input), detail: input,
        reason: opts.decisionReason || (opts.blockedPath ? `Needs access to ${opts.blockedPath}` : ''),
        canAlways: true,
      };
    }
    return new Promise((resolve) => {
      this.pending.set(id, { resolve, kind: request.kind, toolName, input, suggestions: opts.suggestions || [] });
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          this.emit('requestCancelled', id);
          resolve({ behavior: 'deny', message: 'Cancelled.' });
        }, { once: true });
      }
      this.emit('request', request);
    });
  }

  // response: approval -> { decision: 'allow' | 'always' | 'deny', message? }
  //           question -> { answers: { [questionId]: string[] } }
  respond(id, response = {}) {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    if (p.kind === 'question') {
      const answers = {};
      for (const [q, a] of Object.entries(response.answers || {})) answers[q] = (Array.isArray(a) ? a : [a]).join(', ');
      if (!Object.keys(answers).length) p.resolve({ behavior: 'deny', message: 'The user skipped the question.' });
      else p.resolve({ behavior: 'allow', updatedInput: { ...p.input, answers } });
    } else if (response.decision === 'allow' || response.decision === 'always') {
      const result = { behavior: 'allow', updatedInput: p.input };
      if (response.decision === 'always') {
        // Claude suggests saving the rule in the project's settings, where it would hold for every later
        // session and terminal. The button says this conversation.
        if (p.suggestions.length) result.updatedPermissions = p.suggestions.map((s) => ({ ...s, destination: 'session' }));
        else this.alwaysAllow.add(p.toolName);
      }
      p.resolve(result);
    } else {
      p.resolve({ behavior: 'deny', message: response.message || 'The user denied this action.' });
    }
    return true;
  }

  cancelPending(message) {
    for (const [id, p] of this.pending) {
      p.resolve({ behavior: 'deny', message });
      this.emit('requestCancelled', id);
    }
    this.pending.clear();
  }

  async interrupt() {
    this.cancelPending('Stopped by the user.');
    // An SDK interrupt can leave unread user messages running. Resume the saved
    // session next time instead of letting those start after Stop. Not while commands it left running
    // in the background go on: closing would end them too, and Stop ends only the turn. Then Claude
    // keeps the message and answers it next, as a turn of its own that Stop can end in turn.
    if (this.steers.size && !this.background) { this.giveBack(); this.close(); return; }
    if (this.query && !this.closed) { try { await this.query.interrupt(); } catch { /* already idle */ } }
  }

  async configure(task, changed = []) {
    const prev = this.task;
    this.task = { ...this.task, model: task.model, effort: task.effort, fast: task.fast, ultracode: task.ultracode };
    if (!this.query || this.closed) return;
    if (changed.includes('model')) await this.query.setModel(task.model || undefined);
    const flags = {};
    if (changed.includes('effort')) flags.effortLevel = task.effort || null;
    if (changed.includes('fast')) flags.fastMode = task.fast ? true : null;
    if (changed.includes('ultracode')) flags.ultracode = task.ultracode ? true : null;
    // Keep ultracode on when only the effort moves (an effort change alone turns it off).
    if (flags.effortLevel !== undefined && flags.ultracode === undefined && task.ultracode) flags.ultracode = true;
    if (Object.keys(flags).length) {
      try { await this.query.applyFlagSettings(flags); } catch (err) {
        // All of it or nothing: the model is changed already.
        if (changed.includes('model')) await this.query.setModel(prev.model || undefined).catch(() => {});
        this.task = prev;
        throw err;
      }
    }
  }

  async setEffort(task) {
    this.task = { ...this.task, effort: task.effort };
    // null returns to the model's default effort.
    if (this.query && !this.closed) await this.query.applyFlagSettings({ effortLevel: task.effort || null });
  }

  // Context window use, from the last response's usage and local estimates (no token-count calls).
  async readContext() {
    if (!this.query || this.closed || !this.query.getContextUsage) return null;
    const r = await this.query.getContextUsage({ detail: 'summary' });
    if (!r || typeof r.totalTokens !== 'number') return null;
    const max = r.rawMaxTokens || r.maxTokens || 0;
    return {
      used: r.totalTokens, max, percent: max ? Math.round((r.totalTokens / max) * 1000) / 10 : null, model: r.model || '',
      categories: (r.categories || []).filter((c) => c.tokens > 0).map((c) => ({ id: c.id || '', name: c.name, tokens: c.tokens, kind: c.kind || (c.isDeferred ? 'deferred' : 'used') })),
      at: Date.now(),
    };
  }

  async setAutonomy(task) {
    if (this.query && !this.closed) await this.query.setPermissionMode(claudePermissionMode(task));
    this.task = task;
  }

  close() {
    if (this.closed) return;
    // Claude Code takes a moment to go. Meanwhile this session must not be given another message.
    this.closing = true;
    this.cancelPending('The conversation was closed.');
    this.input.end();
    try { this.query?.close(); } catch { /* gone */ }
  }
}

module.exports = { ClaudeSession, InputQueue };
