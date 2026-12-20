// Minimal JSON-RPC client for `codex app-server` (one JSON object per line over stdio).
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { LineBuffer } = require('../parsers');
const { version } = require('../../../package.json');

class CodexRpc extends EventEmitter {
  constructor(bin, { cwd, env, args = ['app-server'] } = {}) {
    super();
    this.nextId = 1;
    this.calls = new Map();
    this.stderrTail = '';
    this.exited = false;
    this.child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = new LineBuffer((line) => this.onLine(line));
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (d) => lines.push(d));
    this.child.stderr.on('data', (d) => { this.stderrTail = (this.stderrTail + d).slice(-4000); });
    this.child.stdin.on('error', () => {});
    const done = (code, err, signal) => {
      if (this.exited) return;
      this.exited = true;
      // A last line can be a request, which nobody is left to answer.
      try { lines.flush(); } catch { /* exited */ }
      // Ended from outside (out of memory, Activity Monitor) it has no exit code, only a signal.
      const how = signal ? `was ended by ${signal}` : `exited with code ${code}`;
      const reason = err ? err.message : (this.stderrTail.trim().split('\n').slice(-6).join('\n') || `codex app-server ${how}.`);
      for (const { reject } of this.calls.values()) reject(new Error(reason));
      this.calls.clear();
      this.emit('exit', { code, error: reason });
    };
    this.child.on('error', (err) => done(null, err));
    this.child.on('close', (code, signal) => done(code, null, signal));
  }

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && msg.method === undefined) {
      const call = this.calls.get(msg.id);
      if (!call) return;
      this.calls.delete(msg.id);
      if (msg.error) call.reject(Object.assign(new Error(msg.error.message || 'Codex request failed'), { code: msg.error.code }));
      else call.resolve(msg.result);
    } else if (msg.id !== undefined && msg.method) {
      // An error in handling one message must not hold up the ones behind it in the same chunk, such
      // as the end of the turn, nor leave Codex waiting for an answer.
      try { this.emit('request', msg.method, msg.params || {}, msg.id); } catch (err) {
        console.error('codex request:', err.message);
        try { this.replyError(msg.id, 'Olympus could not handle this request.', -32603); } catch { /* gone */ }
      }
    } else if (msg.method) {
      try { this.emit('notification', msg.method, msg.params || {}); } catch (err) { console.error('codex notification:', err.message); }
    }
  }

  write(obj) {
    if (this.exited) throw new Error('codex app-server is not running.');
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  }

  call(method, params = {}, timeoutMs = 0) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      this.calls.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      if (timeoutMs) timer = setTimeout(() => { this.calls.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      try { this.write({ id, method, params }); } catch (err) { this.calls.delete(id); clearTimeout(timer); reject(err); }
    });
  }

  notify(method, params = {}) { this.write({ method, params }); }
  reply(id, result) { this.write({ id, result }); }
  replyError(id, message, code = -32601) { this.write({ id, error: { code, message } }); }

  async initialize(capabilities) {
    await this.call('initialize', { clientInfo: { name: 'olympus', title: 'Olympus', version }, capabilities }, 20000);
    this.notify('initialized', {});
  }

  close() {
    if (this.exited) return;
    try { this.child.stdin.end(); } catch { /* gone */ }
    // Asked to end, then told, then made to: none may stay behind, one is started for every check of the plan usage.
    setTimeout(() => { if (!this.exited) this.child.kill('SIGTERM'); }, 1500).unref?.();
    setTimeout(() => { if (!this.exited) this.child.kill('SIGKILL'); }, 6000).unref?.();
  }
}

module.exports = { CodexRpc };
