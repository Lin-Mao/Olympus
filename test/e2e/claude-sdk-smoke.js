// Drives the real ClaudeSession (Agent SDK + its bundled Claude Code runtime) against the fake
// Messages API: approval of a Bash call, a multiple-choice question, and a multi-turn conversation
// in one process. Run with:  node test/e2e/claude-sdk-smoke.js
require('../fixtures/temp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { start } = require('./fake-anthropic');
const { ClaudeSession } = require('../../src/main/sessions/claude-session');

(async () => {
  const api = await start();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-claude-home-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-claude-cwd-'));
  fs.writeFileSync(path.join(cwd, 'paper.tex'), '\\section{MoE}');
  const env = {
    ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`, ANTHROPIC_API_KEY: 'sk-ant-fake',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
    HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '', NO_PROXY: '127.0.0.1,localhost',
  };
  const task = { agent: 'claude', projectContext: 'Olympus test context A', cwd, autonomy: 'ask', addDirs: [], model: 'claude-sonnet-4-5' };
  const s = new ClaudeSession(task, { env });
  const events = []; const requests = []; const turns = []; let sid = null;
  s.on('event', (e) => events.push(e));
  s.on('request', (r) => { requests.push(r); setTimeout(() => s.respond(r.id, r.kind === 'question' ? { answers: { [r.questions[0].id]: ['LaTeX'] } } : { decision: 'allow' }), 50); });
  s.on('session', (x) => { sid = x; });
  const turnEnd = () => new Promise((resolve) => s.once('turnEnd', (e) => { turns.push(e); resolve(e); }));
  const timeout = setTimeout(() => { console.error('TIMEOUT', JSON.stringify({ events, requests, turns, stderr: s.stderrTail }, null, 2).slice(0, 4000)); process.exit(1); }, 90000);

  await s.start();
  s.send('Please run ls in this folder');
  await turnEnd();
  s.send('Now ask me which format I want');
  await turnEnd();
  s.send('Thanks, that is all');
  await turnEnd();

  const report = {
    sessionId: sid,
    requests: requests.map((r) => [r.kind, r.tool || r.questions?.[0]?.question, r.summary || '']),
    texts: events.filter((e) => e.kind === 'text').map((e) => e.text),
    tools: events.filter((e) => e.kind === 'tool').map((e) => `${e.name}: ${e.summary}`),
    toolResults: events.filter((e) => e.kind === 'tool_result').map((e) => [e.isError, e.text.slice(0, 80)]),
    turns,
    apiCalls: api.log.filter((l) => l.url.startsWith('/v1/messages')).length,
  };
  console.log(JSON.stringify(report, null, 2));
  assert.ok(sid, 'got a session id');
  assert.ok(api.log.some((l) => l.system.includes('Olympus test context A')), 'project instructions reached the model');
  assert.deepStrictEqual(report.requests.map((r) => r[0]), ['approval', 'question']);
  assert.strictEqual(report.requests[0][1], 'Bash');
  assert.ok(report.toolResults.some(([err, t]) => !err && t.includes('made-by-claude.txt')), 'Bash ran after approval');
  assert.ok(fs.existsSync(path.join(cwd, 'made-by-claude.txt')), 'command really ran in the task folder');
  assert.ok(report.texts.some((t) => t.includes('LaTeX')), 'answer reached the model');
  assert.ok(report.texts.some((t) => t.includes('Echo: Thanks')), 'third turn in the same session');
  assert.strictEqual(turns.length, 3);
  // Deliver a steer while the last model request is already in flight.
  const beforeSteer = api.log.length;
  const finished = turnEnd();
  s.send('Reply slowly');
  while (!api.log.slice(beforeSteer).some((r) => r.stream)) await new Promise((r) => setTimeout(r, 20));
  s.steer('include the new requirement');
  await finished;
  assert.match(events.filter((e) => e.kind === 'text').at(-1).text, /include the new requirement/, 'Claude answered the steer before Olympus released the queue');
  s.close();

  // Idle close, then resume the same conversation in a new process.
  await new Promise((r) => setTimeout(r, 500));
  const before = api.log.length;
  const s2 = new ClaudeSession({ ...task, sessionId: sid, autonomy: 'read', projectContext: 'Olympus test context B' }, { env });
  let sid2 = null; s2.on('session', (x) => { sid2 = x; });
  await s2.start();
  const done2 = new Promise((resolve) => s2.once('turnEnd', resolve));
  s2.send('Do you remember me?');
  const end2 = await done2;
  const call = api.log.slice(before).filter((l) => l.url.startsWith('/v1/messages') && l.stream).pop();
  console.log('resume:', JSON.stringify({ sid2, end2, messagesSent: call && call.messages }));
  assert.strictEqual(sid2, sid, 'same session id after resume');
  assert.match(call.system, /Olympus test context B/);
  assert.doesNotMatch(call.system, /Olympus test context A/);
  assert.ok(call.messages > 5, 'earlier turns were sent as context');
  assert.ok(call.tools.includes('Read'), 'read access remains available');
  assert.ok(!call.tools.includes('Bash') && !call.tools.includes('Write') && !call.tools.includes('Edit'), 'no write tools on read-only resume');
  s2.close();

  await new Promise((resolve) => setTimeout(resolve, 300));
  const s3 = new ClaudeSession({ ...task, sessionId: sid, addDirs: [home] }, { env });
  let sid3;
  s3.on('session', (id) => { sid3 = id; });
  await s3.start();
  const done3 = new Promise((resolve) => s3.once('turnEnd', resolve));
  s3.send('Thanks again');
  assert.equal((await done3).isError, false);
  assert.equal(sid3, sid);
  const resumed = api.log.filter((l) => l.url.startsWith('/v1/messages') && l.stream).pop();
  assert.ok(resumed.tools.includes('Bash') && resumed.tools.includes('Write'), 'Ask me restores file and command tools');
  assert.ok(resumed.messages > call.messages);
  s3.close();
  clearTimeout(timeout);
  api.server.close();
  console.log('CLAUDE SDK SMOKE OK');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
