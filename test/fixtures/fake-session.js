// A scripted agent session for tests. Behaviour is chosen by the message text:
//   "approve ..."  -> asks to run a shell command first
//   "ask ..."      -> asks a multiple-choice question first
//   "slow ..."     -> takes 600 ms to answer
//   anything else  -> answers right away
const { EventEmitter } = require('events');
const crypto = require('crypto');

let counter = 0;
const created = [];

class FakeSession extends EventEmitter {
  constructor(task) {
    super();
    this.task = task;
    this.closed = false;
    this.pending = new Map();
    this.sent = [];
    this.autonomy = task.autonomy;
    created.push(this);
  }
  async start() {
    this.sid = this.task.sessionId || `fake-${++counter}`;
    this.resumed = !!this.task.sessionId;
    setImmediate(() => this.emit('session', this.sid));
  }
  async send(text) {
    this.sent.push(text);
    this.turn = { text, stopped: false };
    const turn = this.turn;
    const reply = async () => {
      if (turn.stopped) return;
      this.emit('event', { kind: 'text', text: `Reply to: ${text}` });
      this.emit('event', { kind: 'usage', inputTokens: 100, outputTokens: 10, costUsd: 0.01 });
      this.emit('event', { kind: 'result', text: `Reply to: ${text}`, isError: false });
      this.emit('rateLimit', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1900000000 }, seven_day: { utilization: 0.18, resetsAt: 1900500000 } } });
      this.emit('turnEnd', { isError: false, text });
    };
    if (/^approve/i.test(text)) {
      const id = crypto.randomUUID();
      this.emit('event', { kind: 'tool', id: 'b1', name: 'Bash', summary: 'make test' });
      this.pending.set(id, async (r) => {
        this.emit('event', { kind: 'tool_result', id: 'b1', text: r.decision === 'deny' ? 'denied' : 'ok', isError: r.decision === 'deny' });
        await reply();
      });
      setTimeout(() => this.emit('request', { id, kind: 'approval', tool: 'Bash', summary: 'make test', reason: 'Runs the test suite', detail: { command: 'make test' }, canAlways: true }), 20);
    } else if (/^ask/i.test(text)) {
      const id = crypto.randomUUID();
      this.pending.set(id, async (r) => {
        this.emit('event', { kind: 'text', text: `You picked ${JSON.stringify(r.answers)}` });
        await reply();
      });
      setTimeout(() => this.emit('request', { id, kind: 'question', questions: [{ id: 'Which format?', header: 'Format', question: 'Which format?', multiSelect: false, options: [{ label: 'Markdown', description: 'Plain text' }, { label: 'LaTeX', description: 'For the paper' }] }] }), 20);
    } else {
      setTimeout(reply, /^slow/i.test(text) ? 600 : 30);
    }
  }
  respond(id, r) {
    const fn = this.pending.get(id);
    if (!fn) return false;
    this.pending.delete(id);
    setTimeout(() => fn(r), 10);
    return true;
  }
  async interrupt() {
    for (const id of this.pending.keys()) this.emit('requestCancelled', id);
    this.pending.clear();
    if (this.turn) this.turn.stopped = true;
    setTimeout(() => this.emit('turnEnd', { isError: true, text: 'Stopped.', interrupted: true }), 10);
  }
  async setAutonomy(task) { this.autonomy = task.autonomy; }
  async readRateLimits() { return { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 63, windowDurationMins: 10080, resetsAt: 1900500000 } } }; }
  close() { this.closed = true; this.emit('exit', {}); }
}

module.exports = { createSession: (task) => new FakeSession(task), FakeSession, created };
