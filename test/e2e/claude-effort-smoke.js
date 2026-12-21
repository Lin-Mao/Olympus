// Real ClaudeSession (Agent SDK + bundled Claude Code) against the fake Messages API: the effort
// level reaches the API, can be changed mid-conversation, and context usage is reported after a
// turn without extra token-count requests. Run with:  node test/e2e/claude-effort-smoke.js
require('../fixtures/temp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { start } = require('./fake-anthropic');
const { ClaudeSession } = require('../../src/main/sessions/claude-session');

(async () => {
  const api = await start();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-effort-home-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-effort-cwd-'));
  const env = {
    ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`, ANTHROPIC_API_KEY: 'sk-ant-fake',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
    HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '', NO_PROXY: '127.0.0.1,localhost',
  };
  const model = process.env.OLYMPUS_SMOKE_MODEL || 'claude-opus-4-6';
  const task = { agent: 'claude', cwd, autonomy: 'read', addDirs: [], model, effort: 'low' };
  const s = new ClaudeSession(task, { env });
  const contexts = [];
  s.on('context', (c) => contexts.push(c));
  const fastStates = [];
  s.on('fast', (f) => fastStates.push(f));
  const timeout = setTimeout(() => { console.error('TIMEOUT', s.stderrTail); process.exit(1); }, 90000);
  const turn = (text) => new Promise((resolve) => { s.once('turnEnd', resolve); s.send(text); });
  const streamed = () => api.log.filter((l) => l.url.startsWith('/v1/messages') && l.stream && !l.url.includes('count_tokens'));

  await s.start();
  await turn('First question');
  const first = streamed().pop();
  await s.setEffort({ effort: '' });
  await turn('Second question');
  const second = streamed().pop();
  await s.setEffort({ effort: 'medium' });
  await turn('Third question');
  const third = streamed().pop();
  // Switch model and turn Fast on in the same running session.
  await s.configure({ ...task, model: 'claude-sonnet-4-5', effort: 'medium', fast: true }, ['model', 'fast']);
  await turn('Fourth question');
  const fourth = streamed().pop();
  await new Promise((r) => setTimeout(r, 1500));
  const countCalls = api.log.filter((l) => l.url.includes('count_tokens')).length;

  const report = { model, models: [third.model, fourth.model], speed: fourth.speed, fastStates: fastStates.slice(-2), efforts: [first.effort, second.effort, third.effort], thinking: [first.thinking, second.thinking, third.thinking], countCalls, context: contexts.at(-1) };
  console.log(JSON.stringify(report, null, 2));
  assert.strictEqual(first.effort, 'low', 'effort from the start options');
  assert.notStrictEqual(second.effort, 'low', 'back to the model default');
  assert.strictEqual(third.effort, 'medium', 'effort changed mid-conversation');
  assert.ok(contexts.length >= 3, 'context reported after every turn');
  assert.strictEqual(fourth.model, 'claude-sonnet-4-5', 'model switched mid-conversation');
  assert.ok(fastStates.length, 'Claude reports whether Fast is on');
  const c = contexts.at(-1);
  assert.ok(c.used > 0 && c.max > 0 && c.categories.some((x) => x.kind === 'free'), 'usable context reading');
  assert.strictEqual(countCalls, 0, 'summary readings make no token-count requests');
  s.close();
  clearTimeout(timeout);
  api.server.close();
  console.log('OK');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
