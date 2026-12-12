// Search in what was said: your messages and the agents' replies, not the output of commands, system
// prompts or the work of sub-agents, where a common word turns up almost everywhere.
//
// Reading every saved session means hundreds of megabytes of JSON, so it happens in a worker thread,
// which keeps the text of each file until the file changes. Nothing is written to disk.
const path = require('path');
const { Worker, isMainThread, parentPort } = require('worker_threads');
const fs = require('fs');

const BEFORE = 14;       // characters of context in front of a match: the list is narrow
const AFTER = 140;
const OUTSIDE_LIMIT = 60;
const KEEP = 3 * 60e3;   // what was read takes hundreds of megabytes: give them back when you are done searching

// Markdown as it reads, so that a match here is also one in the drawn conversation.
function plain(text) {
  return text.replace(/!?\[([^\]\n]+)\]\([^)\s]+\)/g, '$1').replace(/\*\*|`+/g, '').replace(/^#{1,6} +/gm, '');
}

// messages: [{ at, text }]. Returns where the query is, or null: { count, at: the first message with
// it, snippet: [before, match, after] }.
function find(messages, query, matches) {
  let count = 0;
  let first = null;
  for (const { at, text } of messages) {
    const found = matches(text, query);
    if (!found.length) continue;
    count += 1;
    if (first) continue;
    const [start, end] = found[0];
    const tidy = (s) => s.replace(/\s+/g, ' ');
    first = { at, snippet: [(start > BEFORE ? '…' : '') + tidy(text.slice(Math.max(0, start - BEFORE), start)), tidy(text.slice(start, end)), tidy(text.slice(end, end + AFTER))] };
  }
  return first && { count, ...first };
}

// ---------- in the worker ----------

// What was said in one of Olympus's own conversations. `at` is the event it is in.
function ownMessages(file) {
  const out = [];
  let last = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!/"kind":"(user|text|result)"/.test(line)) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!['user', 'text', 'result'].includes(ev.kind) || typeof ev.text !== 'string' || ev.isError) continue;
    // The result repeats the last reply, which is shown once.
    if (ev.kind === 'result' && ev.text.trim() === last) continue;
    if (ev.kind !== 'user') last = ev.text.trim();
    if (ev.text) out.push({ at: ev.seq, text: ev.kind === 'user' ? ev.text : plain(ev.text) });
  }
  return out;
}

function startWorker() {
  const history = require('./history');
  const cache = new Map();   // file -> { stamp, messages }
  const ready = import('../text-match.mjs');
  const read = (file, load) => {
    const { mtimeMs, size } = fs.statSync(file);
    const stamp = `${mtimeMs}/${size}`;
    if (cache.get(file)?.stamp !== stamp) cache.set(file, { stamp, messages: load(file) });
    return cache.get(file).messages;
  };
  const jobs = {
    own({ files, query }, matches) {
      const hits = [];
      for (const { id, file } of files) {
        try {
          const hit = find(read(file, ownMessages), query, matches);
          if (hit) hits.push({ id, ...hit });
        } catch { /* deleted meanwhile */ }
      }
      return hits;
    },
    // Sessions run outside Olympus, newest first. Without a query: the latest ones.
    outside({ env, own, query }, matches) {
      const mine = new Set(own);
      const rows = [];
      for (const s of history.listSessions(env).sessions) {
        if (s.subagent || mine.has(s.sessionId) || !s.firstMessage) continue;
        const row = { file: s.file, agent: s.agent, title: s.title, cwd: s.cwd, updatedAt: s.updatedAt };
        if (query) {
          let hit = null;
          try { hit = find(read(s.file, (f) => history.messages(f, s.agent).map((m, at) => ({ at, text: m.role === 'user' ? m.text : plain(m.text) }))), query, matches); } catch { continue; }
          row.inTitle = matches(s.title, query).length > 0;
          if (!hit && !row.inTitle) continue;
          Object.assign(row, hit);
        }
        rows.push(row);
        if (!query && rows.length >= OUTSIDE_LIMIT) break;
      }
      return rows.sort((a, b) => !!b.inTitle - !!a.inTitle || b.updatedAt - a.updatedAt).slice(0, OUTSIDE_LIMIT);
    },
  };
  parentPort.on('message', async ({ id, job, args }) => {
    try { parentPort.postMessage({ id, value: jobs[job](args, (await ready).matches) }); }
    catch (err) { parentPort.postMessage({ id, error: err.message }); }
  });
}

// ---------- in the main process ----------

class SessionSearch {
  constructor({ tasks, getEnv, keep = KEEP }) { Object.assign(this, { tasks, getEnv, keep, waiting: new Map(), next: 0 }); }

  ask(job, args) {
    if (!this.worker) {
      const worker = this.worker = new Worker(__filename);
      worker.unref();   // never keeps the app open
      const fail = (err) => {
        if (this.worker !== worker) return;
        for (const { reject } of this.waiting.values()) reject(err instanceof Error ? err : new Error('The search stopped.'));
        this.waiting.clear();
        this.worker = null;
      };
      worker.on('error', fail);
      worker.on('exit', fail);
      worker.on('message', ({ id, value, error }) => {
        const { resolve, reject } = this.waiting.get(id);
        this.waiting.delete(id);
        if (error) reject(new Error(error)); else resolve(value);
        if (!this.waiting.size) this.timer = setTimeout(() => this.close(), this.keep).unref();
      });
    }
    clearTimeout(this.timer);
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, job, args });
    });
  }

  own(query) {
    const files = this.tasks.list().map((t) => ({ id: t.id, file: path.join(this.tasks.dir, t.id, 'events.jsonl') }));
    return this.ask('own', { files, query: String(query) });
  }

  async outside(query) {
    const { CLAUDE_CONFIG_DIR, CODEX_HOME } = await this.getEnv();
    const own = this.tasks.list().map((t) => t.sessionId).filter(Boolean);
    return this.ask('outside', { env: { CLAUDE_CONFIG_DIR, CODEX_HOME }, own, query: String(query) });
  }

  close() {
    clearTimeout(this.timer);
    const { worker } = this;
    this.worker = null;
    worker?.terminate();
  }
}

if (isMainThread) module.exports = { SessionSearch, find, plain };
else startWorker();
