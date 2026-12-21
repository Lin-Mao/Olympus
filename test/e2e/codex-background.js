// Offline integration: the real Codex app-server leaves commands running and Olympus gives it a turn to
// report when they are over. Temporary home and local model responses, nothing is sent anywhere.
// Run with: node test/e2e/codex-background.js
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

// The model: what it answers depends on the last user message.
async function model(body) {
  const turn = body.input.slice(body.input.findLastIndex((x) => x.role === 'user'));
  const text = JSON.stringify(turn[0]);
  const outputs = turn.filter((x) => x.type === 'function_call_output').length;
  const run = (cmd, wait) => ({ tool: { name: 'exec_command', input: { cmd, yield_time_ms: wait } } });
  if (/From Olympus/.test(text)) return { text: `${/message of the user/.test(text) ? 'Carried' : 'Report'}: ${/RESULT\d/.exec(text)}` };
  const background = /background (\d)/.exec(text);
  if (background) return outputs ? { text: 'Started.' } : run(`sleep ${background[1]}; echo RESULT${background[1]}`, 300);
  if (/last words/.test(text)) { if (!outputs) return run('sleep 1; echo RESULT7', 300); await sleep(1500); return { text: 'Started.' }; }
  if (/foreground/.test(text)) return outputs ? { text: 'Done.' } : run('echo RESULT8', 3000);
  if (/collect/.test(text)) {
    if (outputs) return { text: 'Collected.' };
    const id = Number([...JSON.stringify(body.input).matchAll(/session ID (\d+)/g)].at(-1)[1]);
    return { tool: { name: 'write_stdin', input: { session_id: id, chars: '', yield_time_ms: 9000 } } };
  }
  if (/slow/.test(text)) { await sleep(3500); return { text: 'Slow.' }; }
  return { text: 'Fine.' };
}

function endpoint() {
  let count = 0;
  const server = http.createServer((req, res) => {
    const data = [];
    req.on('data', (b) => data.push(b));
    req.on('end', async () => {
      if (!req.url.includes('responses')) return res.writeHead(404).end('{}');
      const raw = Buffer.concat(data);
      const { tool, text } = await model(JSON.parse(req.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(raw) : raw));
      const id = `resp_${++count}`;
      const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      send('response.created', { response: { id, status: 'in_progress', output: [] } });
      send('response.output_item.done', { item: tool ? { type: 'function_call', call_id: `call_${count}`, name: tool.name, arguments: JSON.stringify(tool.input) }
        : { type: 'message', id: `msg_${count}`, role: 'assistant', content: [{ type: 'output_text', text }] } });
      send('response.completed', { response: { id, status: 'completed', output: [] } });
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  const server = await endpoint();
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-cb-')));
  const home = path.join(tmp, '.codex');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.toml'), ['model_provider = "offline"', 'model = "gpt-5.4"', '[model_providers.offline]', 'name = "Offline"',
    'wire_api = "responses"', 'env_key = "LOCAL_SAMPLE_KEY"', `base_url = "http://127.0.0.1:${server.address().port}/v1"`].join('\n'));
  const env = { PATH: process.env.PATH, HOME: tmp, CODEX_HOME: home, SHELL: '/bin/zsh', LOCAL_SAMPLE_KEY: 'mock', NO_PROXY: 'localhost,127.0.0.1', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1' };
  const tm = new TaskManager(tmp, { get: () => ({ taskRoot: path.join(tmp, 'work'), maxParallel: 3, idleMinutes: 5 }) }, {
    sessionFactory: (task, { readMemory }) => new CodexSession(task, { bin: 'codex', env, readMemory }),
  });
  const said = (t) => tm.events(t.id).filter((e) => ['user', 'text', 'error'].includes(e.kind)).map((e) => e.text);
  const idle = async (t) => {
    for (const end = Date.now() + 20000; Date.now() < end; await sleep(30)) if (['done', 'stopped', 'failed'].includes(t.status)) return;
    throw new Error(`still ${t.status}`);
  };
  const say = async (t, text) => { tm.send(t.id, text); await sleep(40); await idle(t); };
  const check = async (name, steps, expected) => {
    const t = tm.create({ agent: 'codex', prompt: 'hello', autonomy: 'full' });
    await idle(t);
    await steps(t);
    await idle(t);
    assert.deepEqual(said(t).slice(2), expected, name);
    assert.equal(t.background, undefined, name);
    console.log('passed:', name);
  };
  try {
    await check('a report when it is over', async (t) => { await say(t, 'background 2'); await sleep(3000); },
      ['background 2', 'Started.', 'Report: RESULT2']);
    await check('over while Codex writes its last words', async (t) => { await say(t, 'last words'); await sleep(1200); },
      ['last words', 'Started.', 'Report: RESULT7']);
    await check('over during another turn', async (t) => { await say(t, 'background 2'); await say(t, 'slow'); await sleep(1200); },
      ['background 2', 'Started.', 'slow', 'Slow.', 'Report: RESULT2']);
    await check('told with the message that waits', async (t) => { await say(t, 'background 2'); tm.send(t.id, 'slow'); await sleep(200); tm.send(t.id, 'next'); await sleep(4500); },
      ['background 2', 'Started.', 'slow', 'Slow.', 'next', 'Carried: RESULT2']);
    await check('nothing to report of a command it waited for', async (t) => { await say(t, 'foreground'); await sleep(1200); },
      ['foreground', 'Done.']);
    await check('nor of one it looked up itself', async (t) => { await say(t, 'background 2'); await say(t, 'collect'); await sleep(1200); },
      ['background 2', 'Started.', 'collect', 'Collected.']);
    await check('nor of one that Stop ended', async (t) => {
      tm.send(t.id, 'background 3');
      for (let i = 0; i < 200 && !tm.events(t.id).some((e) => e.kind === 'tool'); i++) await sleep(20);
      await tm.stop(t.id);
      await sleep(3500);
    }, ['background 3']);
    await check('Stop leaves an earlier one alone', async (t) => { await say(t, 'background 3'); tm.send(t.id, 'slow'); await sleep(700); await tm.stop(t.id); await sleep(3500); },
      ['background 3', 'Started.', 'slow', 'Report: RESULT3']);
    console.log('codex-background: passed');
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    tm.stopAll();
    server.close();
    server.closeAllConnections();
    await sleep(300);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
