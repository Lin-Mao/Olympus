// The real Codex app-server against a model endpoint that misbehaves: refuses the connection, answers with
// an error page, says it is limited, sends nonsense, breaks off in the middle of a reply, or never answers.
// Whatever it does, the conversation is never left at work for good: it ends by itself with words that can
// be read, or Stop ends it in time; the message is not lost; and when the endpoint is well again the same
// conversation goes on. Temporary home and local model responses, nothing is sent anywhere.
// Run with: node test/e2e/codex-faults.js
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { TaskManager } = require('../../src/main/tasks');
const { CodexSession } = require('../../src/main/sessions/codex-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fault = null;
const seen = { ok: 0, faulty: 0 };
const hanging = new Set();

function endpoint() {
  let count = 0;
  const server = http.createServer((req, res) => {
    const data = [];
    req.on('data', (b) => data.push(b));
    req.on('end', () => {
      if (!req.url.includes('responses')) return res.writeHead(404).end('{}');
      if (fault) {
        seen.faulty++;
        if (fault === 'page') { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<!doctype html><html><head><title>502 Bad Gateway</title></head><body>' + '<p>The gateway is not well.</p>'.repeat(2000) + '</body></html>'); }
        else if (fault === 'limited') { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '3600' }); res.end(JSON.stringify({ error: { type: 'rate_limit_exceeded', code: 'rate_limit_exceeded', message: 'Rate limit reached. Please try again in 1h.' } })); }
        else if (fault === 'error') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { type: 'server_error', message: 'The server had an error while processing your request.' } })); }
        else if (fault === 'nonsense') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end('event: response.created\ndata: {not json\n\n\u0000\u0001garbage'); }
        else if (fault === 'broken') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_x', status: 'in_progress', output: [] } })}\n\n`);
          res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Half of an ans' })}\n\n`);
          setTimeout(() => res.destroy(), 150);
        } else if (fault === 'silent') { hanging.add(res); res.on('close', () => hanging.delete(res)); }
        else res.destroy();   // refused
        return;
      }
      seen.ok++;
      let body = {};
      try { const raw = Buffer.concat(data); body = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(raw) : raw); } catch { /* answered all the same */ }
      const last = JSON.stringify((body.input || []).findLast?.((x) => x.role === 'user') || '');
      const text = `Fine: ${/and after (\w+)/.exec(last)?.[1] || /hello/.exec(last)?.[0] || 'yes'}`;
      const id = `resp_${++count}`;
      const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      send('response.created', { response: { id, status: 'in_progress', output: [] } });
      send('response.output_item.done', { item: { type: 'message', id: `msg_${count}`, role: 'assistant', content: [{ type: 'output_text', text }] } });
      send('response.completed', { response: { id, status: 'completed', output: [] } });
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  const server = await endpoint();
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-cf-')));
  const home = path.join(tmp, '.codex');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.toml'), ['model_provider = "offline"', 'model = "gpt-5.4"', '[model_providers.offline]', 'name = "Offline"',
    'wire_api = "responses"', 'env_key = "LOCAL_SAMPLE_KEY"', `base_url = "http://127.0.0.1:${server.address().port}/v1"`].join('\n'));
  const env = { PATH: process.env.PATH, HOME: tmp, CODEX_HOME: home, SHELL: '/bin/zsh', LOCAL_SAMPLE_KEY: 'mock', NO_PROXY: 'localhost,127.0.0.1', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1' };
  const tm = new TaskManager(tmp, { get: () => ({ taskRoot: path.join(tmp, 'work'), maxParallel: 3, idleMinutes: 5 }) }, {
    sessionFactory: (task, { readMemory }) => new CodexSession(task, { bin: 'codex', env, readMemory }),
  });
  const BUSY = ['queued', 'running', 'waiting', 'stopping'];
  const until = async (fn, ms, what) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (fn()) return true; if (what) throw new Error('Timeout: ' + what); return false; };
  const results = [];
  let code = 0;
  try {
    const t = tm.create({ agent: 'codex', prompt: 'hello', autonomy: 'read' });
    await until(() => !BUSY.includes(t.status), 30000, 'the first reply, with the endpoint well');
    assert.ok(tm.events(t.id).some((e) => e.kind === 'text' && e.text.includes('Fine')), 'Codex answered: ' + JSON.stringify(tm.events(t.id).slice(-3)));
    for (const kind of ['refused', 'page', 'error', 'limited', 'nonsense', 'broken', 'silent']) {
      const said = `question while the endpoint is ${kind}`;
      const before = tm.events(t.id).length;
      fault = kind;
      const asked = seen.faulty;
      const began = Date.now();
      tm.send(t.id, said);
      await sleep(100);
      let trying = null;
      const byItself = await until(() => { trying = t.retrying || trying; return !BUSY.includes(t.status); }, 30000);
      let stopMs = null;
      if (!byItself) {
        const at = Date.now();
        await tm.stop(t.id);
        await until(() => !BUSY.includes(t.status), 25000);
        stopMs = Date.now() - at;
      }
      const after = tm.events(t.id).slice(before);
      const shown = after.filter((e) => ['error', 'result', 'note', 'text'].includes(e.kind)).map((e) => String(e.text || '')).join(' | ');
      const r = { kind, asked: seen.faulty - asked, byItself, stopMs, status: t.status, error: (t.error || '').slice(0, 160), tookMs: Date.now() - began, shown: shown.slice(0, 200), pending: t.pending.length, trying };
      results.push(r);
      assert.ok(!BUSY.includes(t.status), `${kind}: the conversation is no longer at work (${t.status})`);
      assert.ok(seen.faulty > asked, `${kind}: the endpoint was asked`);
      const inLog = after.filter((e) => e.kind === 'user' && e.text === said).length;
      const inQueue = t.pending.filter((p) => p.text === said).length;
      assert.equal(inLog + inQueue, 1, `${kind}: the message is there once (log ${inLog}, queue ${inQueue})`);
      const longest = Math.max(0, ...after.map((e) => String(e.text || '').length), (t.error || '').length);
      assert.ok(longest < 4000, `${kind}: what is shown is short (${longest} characters)`);
      assert.ok(!/<html|<!doctype/i.test(shown + (t.error || '')), `${kind}: no page of markup is shown: ${shown.slice(0, 200)}`);
      assert.equal(t.retrying, undefined, `${kind}: nothing is said to be tried again once the turn is over`);
      // While Codex reconnects that is said beside "working", and is no part of the conversation.
      assert.ok(!after.some((e) => /Reconnecting/.test(String(e.text || ''))), `${kind}: reconnecting is not written into the log: ${shown.slice(0, 160)}`);
      if (['refused', 'page', 'error', 'broken'].includes(kind) && r.asked > 2) assert.ok(trying && trying.attempt >= 1, `${kind}: it is said that Codex is trying again: ${JSON.stringify(trying)}`);
      // And what the endpoint answered, where it did answer: an error page is not "the API does not answer".
      if (trying && { page: 502, limited: 429 }[kind]) assert.equal(trying.status, { page: 502, limited: 429 }[kind], `${kind}: the status the endpoint gave: ${JSON.stringify(trying)}`);
      // Well again: the same conversation goes on, with what waits in its queue taken out of the way first.
      fault = null;
      for (const res of hanging) res.destroy();
      for (const p of [...t.pending]) { try { await tm.removePending(t.id, p.id); } catch { /* sent meanwhile */ } }
      await until(() => !BUSY.includes(t.status), 20000, `${kind}: at rest before the next message`);
      const again = `and after ${kind}`;
      tm.send(t.id, again);
      await until(() => tm.events(t.id).some((e) => e.kind === 'text' && e.text.includes(`Fine: ${kind}`)), 60000, `${kind}: a reply once the endpoint is well again: ${JSON.stringify(tm.events(t.id).slice(-3).map((e) => [e.kind, String(e.text || '').slice(0, 80)]))}`);
      await until(() => !BUSY.includes(t.status), 20000, `${kind}: at rest after the reply`);
      r.wentOn = true;
    }
    console.log(JSON.stringify(results, null, 1));
    assert.equal(results.length, 7);
    assert.ok(seen.ok >= 8, 'the well endpoint answered each time: ' + seen.ok);
    console.log('Codex faults: refused, an error page, a server error, limited, nonsense, a broken stream and silence. Each ended or was stopped, kept the message, and the conversation went on. Passed.');
  } catch (err) {
    console.error(err);
    console.error(JSON.stringify(results, null, 1));
    code = 1;
  } finally {
    tm.stopAll();
    server.close();
    server.closeAllConnections();
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(code);
  }
})();
