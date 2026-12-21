// Offline integration with the real Claude Code and the local stand-in API, in temporary homes: Stop while
// Claude has not read a message sent into the turn, with a command running in the background. The command
// must go on (Stop ends only the turn), and Claude answers the message in a turn of its own; nothing is
// queued twice. Without background work, the message comes back to the queue (stability tests).
// Run with: node test/e2e/claude-stop-background.js
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.resolve(__dirname, '../..');
const { TaskManager } = require(root + '/src/main/tasks');
const { ClaudeSession } = require(root + '/src/main/sessions/claude-session');
const { start } = require(root + '/test/e2e/fake-anthropic');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const api = await start(0);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-claude-stop-'));
  const env = { PATH: process.env.PATH, HOME: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'), USER: 'test', LANG: 'en_US.UTF-8', NO_PROXY: 'localhost,127.0.0.1', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'sk-ant-fake', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + api.port, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
  const tm = new TaskManager(path.join(tmp, 'data'), { get: () => ({ taskRoot: path.join(tmp, 'w'), maxParallel: 3, idleMinutes: 60, memoryMode: 'native' }) }, { sessionFactory: (task) => new ClaudeSession(task, { env }) });
  const t = tm.create({ prompt: 'please run in background', agent: 'claude', autonomy: 'full' });
  const idle = async () => { for (let i = 0; i < 1000 && !['done', 'stopped', 'failed'].includes(t.status); i++) await sleep(30); };
  await idle();
  const s0 = tm.live.get(t.id)?.session;
  for (let i = 0; i < 100 && !s0?.background; i++) await sleep(50);
  assert.ok(s0?.background, 'a command runs in the background');
  tm.send(t.id, 'slowly think one');
  for (let i = 0; i < 100 && t.status !== 'running'; i++) await sleep(20);
  await sleep(300);
  await tm.steer(t.id, { turn: t.turns, text: 'ASIDE-X' });
  await sleep(150);
  await tm.stop(t.id);
  const seen = [];
  for (let i = 0; i < 60; i++) { await sleep(200); if (seen.at(-1) !== t.status) seen.push(t.status); }
  const s1 = tm.live.get(t.id)?.session;
  const texts = tm.events(t.id).map((e) => e.kind + ':' + String(e.text ?? '').slice(0, 40));
  assert.ok(s1 === s0 && !s1.closed, 'the same Claude Code goes on');
  assert.ok(s1.background, 'and so does its background command');
  assert.deepEqual(t.pending, [], 'nothing queued twice');
  assert.ok(texts.some((x) => x === 'text:Echo: ASIDE-X'), 'Claude answered the message: ' + JSON.stringify(texts.slice(-6)));
  assert.equal(t.status, 'done');
  console.log('Claude stop with background work: the process and its command went on, and the unread message was answered.');
  tm.stopAll(); await sleep(2000); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
