// The real Claude Code against an API that misbehaves: refuses the connection, answers with an error page,
// says it is overloaded, never answers, or breaks off in the middle of a reply. Whatever it does, the
// conversation is never left at work for good: it ends by itself with words that can be read, or Stop ends
// it in time; the message is not lost; and when the API is well again the same conversation goes on.
// A local stand-in for the API, temporary data, in the background.
// Run: npx electron test/e2e/api-faults.js [--out=/tmp/olympus-api-faults]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-api-faults-'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'proj'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'projects.json'), JSON.stringify([{ id: 'p', name: 'Faults', cwd: path.join(tmp, 'proj'), sources: [], pinned: true }]));
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(root, 'test/e2e/bin/claude'), codexPath: path.join(root, 'test/e2e/bin/codex'), memoryMode: 'native', maxParallel: 6 }));
app.setPath('userData', path.join(tmp, 'data'));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require(root + '/src/main/live');
LiveMonitor.prototype.discover = async () => {}; Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mainErrors = [];
process.on('uncaughtExceptionMonitor', (e) => mainErrors.push(String(e?.stack || e).slice(0, 400)));
process.on('unhandledRejection', (e) => mainErrors.push('unhandled: ' + String(e?.stack || e).slice(0, 400)));

// In front of the stand-in: passes requests on while `fault` is null, otherwise does what the fault says.
let fault = null;
const seen = { ok: 0, faulty: 0 };
const hanging = new Set();
async function front(backendPort) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const model = req.url.startsWith('/v1/messages') && !req.url.includes('count_tokens');
      if (!fault || !model) {
        seen.ok++;
        const pass = http.request({ host: '127.0.0.1', port: backendPort, path: req.url, method: req.method, headers: req.headers }, (back) => { res.writeHead(back.statusCode, back.headers); back.pipe(res); });
        pass.on('error', () => { res.destroy(); });
        pass.end(body);
        return;
      }
      seen.faulty++;
      if (fault === 'page') { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<!doctype html><html><head><title>502 Bad Gateway</title></head><body>' + '<p>The gateway is not well.</p>'.repeat(2000) + '</body></html>'); }
      else if (fault === 'overloaded') { res.writeHead(529, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })); }
      else if (fault === 'limited') { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '3600' }); res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed your rate limit.' } })); }
      else if (fault === 'nonsense') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('event: message_start\ndata: {not json\n\n\u0000\u0001garbage'); }
      else if (fault === 'broken') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_x', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`);
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half of an ans' } })}\n\n`);
        setTimeout(() => res.destroy(), 150);
      } else if (fault === 'silent') { hanging.add(res); res.on('close', () => hanging.delete(res)); }   // never answered
      else res.destroy();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents; wc.setBackgroundThrottling(false);
  const pageErrors = [];
  wc.on('console-message', (e) => { if ((e.level ?? e.params?.level) === 'error') pageErrors.push(String(e.message || e.params?.message).slice(0, 300)); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (cond, ms = 40000, what = cond) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await js(`return !!(${cond})`)) return true; throw Error('Timeout: ' + what); };
  const task = (id) => js(`return (await api.tasks.list()).find(t => t.id === ${JSON.stringify(id)})`);
  const events = (id) => js(`return api.tasks.events(${JSON.stringify(id)})`);
  const BUSY = ['queued', 'running', 'waiting', 'stopping'];
  const results = [];

  async function run() {
    const fake = await require(root + '/test/e2e/fake-anthropic').start();
    const server = await front(fake.port);
    const port = server.address().port;
    const good = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', HTTPS_PROXY: '', HTTP_PROXY: '', NO_PROXY: '127.0.0.1,localhost' };
    Object.assign(process.env, good);
    require(root + '/src/main/env').resetEnv?.();
    await wait(`$('[data-project="p"]') && $('#composer [data-input]')`);
    // One conversation, so that going on after each fault is resuming the same one.
    const id = await js(`return (await api.tasks.create({ prompt: 'hello first', agent: 'claude', autonomy: 'read', projectId: 'p' })).id`);
    await wait(`(await api.tasks.events(${JSON.stringify(id)})).some(e => e.kind === 'text' && e.text.includes('Echo: hello first'))`, 60000, 'the first reply, with the API well');
    await wait(`!${JSON.stringify(BUSY)}.includes((await api.tasks.list()).find(t => t.id === ${JSON.stringify(id)}).status)`);

    for (const kind of ['refused', 'page', 'overloaded', 'limited', 'nonsense', 'broken', 'silent']) {
      const said = `question while the API is ${kind}`;
      const before = (await events(id)).length;
      fault = kind;
      const faultyBefore = seen.faulty;
      const began = Date.now();
      await js(`await api.tasks.send(${JSON.stringify(id)}, ${JSON.stringify(said)}, [])`);
      // It may end by itself (an error it can say) or go on trying: half a minute is given to either.
      let ended = false;
      let trying = null;
      for (const end = Date.now() + 30000; Date.now() < end && !ended; await sleep(200)) {
        const now = await task(id);
        trying = now.retrying || trying;
        ended = !BUSY.includes(now.status);
      }
      const byItself = ended;
      let stopMs = null;
      if (!ended) {
        const at = Date.now();
        await js(`await api.tasks.stop(${JSON.stringify(id)})`);
        // Stop has its own fallback when the agent does not answer it.
        for (const end = Date.now() + 25000; Date.now() < end && !ended; await sleep(150)) ended = !BUSY.includes((await task(id)).status);
        stopMs = Date.now() - at;
      }
      const t = await task(id);
      const after = (await events(id)).slice(before);
      const shown = after.filter((e) => ['error', 'result', 'note'].includes(e.kind) || (e.kind === 'text')).map((e) => String(e.text || '')).join(' | ');
      // While the agent tries again by itself, that is said: "working" must not stand for "nothing is coming".
      if (['refused', 'page', 'broken'].includes(kind)) assert.ok(trying && trying.attempt >= 1 && trying.max >= trying.attempt, `${kind}: it is said that the agent is trying again: ${JSON.stringify(trying)}`);
      assert.equal(t.retrying, undefined, `${kind}: and no longer once the turn is over`);
      const r = { kind, asked: seen.faulty - faultyBefore, byItself, stopMs, trying, status: t.status, error: (t.error || '').slice(0, 200), tookMs: Date.now() - began, shown: shown.slice(0, 240), pending: t.pending.length };
      results.push(r);
      assert.ok(ended, `${kind}: the conversation is no longer at work (${t.status})`);
      assert.ok(seen.faulty > faultyBefore || kind === 'refused', `${kind}: the API was asked`);
      // The message is in the conversation or back in its queue, once.
      const inLog = after.filter((e) => e.kind === 'user' && e.text === said).length;
      const inQueue = t.pending.filter((p) => p.text === said).length;
      assert.equal(inLog + inQueue, 1, `${kind}: the message is there once (log ${inLog}, queue ${inQueue})`);
      // What is said about it can be read: no page of markup, no megabyte.
      const longest = Math.max(0, ...after.map((e) => String(e.text || '').length), (t.error || '').length);
      assert.ok(longest < 4000, `${kind}: what is shown is short (${longest} characters)`);
      assert.ok(!/<html|<!doctype/i.test(shown + (t.error || '')), `${kind}: no page of markup is shown: ${shown.slice(0, 200)}`);
      // The API is well again: the same conversation goes on, with what waits in its queue taken out of the way first.
      fault = null;
      for (const res of hanging) res.destroy();
      for (const p of (await task(id)).pending) await js(`await api.tasks.removePending(${JSON.stringify(id)}, ${JSON.stringify(p.id)})`).catch(() => {});
      const again = `and after ${kind}`;
      await js(`await api.tasks.send(${JSON.stringify(id)}, ${JSON.stringify(again)}, [])`);
      await wait(`(await api.tasks.events(${JSON.stringify(id)})).some(e => e.kind === 'text' && e.text.includes(${JSON.stringify('Echo: ' + again)}))`, 90000, `${kind}: a reply once the API is well again`);
      await wait(`!${JSON.stringify(BUSY)}.includes((await api.tasks.list()).find(t => t.id === ${JSON.stringify(id)}).status)`, 30000);
      r.wentOn = true;
    }
    console.log(JSON.stringify(results, null, 1));
    assert.deepEqual(mainErrors, [], 'nothing uncaught in the main process');
    assert.deepEqual(pageErrors, [], 'no error on the page');
    assert.equal(results.length, 7);
    assert.ok(!JSON.stringify(await events(id)).includes('"retry"'), 'trying again is not written into the conversation');
    assert.ok(!results.some((r) => /error_during_execution/.test(r.shown)), 'Stop is said in a word, not in the program\'s name for it');
    console.log('API faults: refused, an error page, overloaded, limited, nonsense, a broken stream and silence. Each ended or was stopped, kept the message, and the conversation went on. Passed.');
    server.close();
  }
  wc.once('did-finish-load', () => run().then(() => 0, (err) => { console.error(err); console.error(JSON.stringify(results, null, 1)); console.error('MAIN', mainErrors.slice(0, 3), 'PAGE', pageErrors.slice(0, 3)); return 1; })
    .then((code) => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* still in use */ } app.exit(code); }));
});
setTimeout(() => { console.error('API faults: time is up'); app.exit(2); }, 12 * 60 * 1000).unref();
require(root + '/src/main/main');
