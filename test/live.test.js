const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LiveMonitor, LogFollower, Timeline, Traffic, applyClaudeStatus, parseLsof, codexCallLabel, CELL_MS, CELLS } = require('../src/main/live');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-live-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const at = (s) => new Date(Date.now() - s * 1000).toISOString();
const add = (file, ...rows) => fs.appendFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
const user = (s, content) => ({ type: 'user', timestamp: at(s), message: { content } });
const reply = (s, content, stop_reason) => ({ type: 'assistant', timestamp: at(s), message: { content, stop_reason } });
const states = (a) => a.timeline.segs.map((x) => x.state);
const last = (a) => [a.timeline.last.state, a.timeline.last.label];

test('claude log: turns, parallel tools, interrupts', () => {
  const f = path.join(tmp, 'c.jsonl');
  add(f, user(90, 'go'), reply(80, [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npm test' } }], 'tool_use'),
    reply(79, [{ type: 'tool_use', id: 'b', name: 'Read', input: { file_path: '/x' } }], 'tool_use'));
  const log = new LogFollower(f, 'claude');
  assert.deepEqual(last(log.read()), ['tool', 'Bash: npm test  (+1 more)']);
  add(f, user(70, [{ type: 'tool_result', tool_use_id: 'a' }]));
  assert.deepEqual(last(log.read()), ['tool', 'Read: /x']);
  add(f, user(60, [{ type: 'tool_result', tool_use_id: 'b' }]));
  assert.equal(last(log.read())[0], 'model');
  // A record written in two parts is read once it is complete.
  const line = JSON.stringify(reply(50, [{ type: 'text', text: '完成' }], 'end_turn')) + '\n';
  const cut = Buffer.from(line).indexOf(Buffer.from('完')) + 1;
  fs.appendFileSync(f, Buffer.from(line).subarray(0, cut));
  assert.equal(last(log.read())[0], 'model');
  fs.appendFileSync(f, Buffer.from(line).subarray(cut));
  assert.equal(last(log.read())[0], 'idle');
  add(f, user(40, 'again'), reply(30, [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: {} }], 'tool_use'));
  assert.equal(last(log.read())[0], 'needs');
  add(f, user(20, [{ type: 'text', text: '[Request interrupted by user]' }]));
  assert.deepEqual(last(log.read()), ['idle', 'Interrupted']);
});

test('claude status file overrides the log', () => {
  const f = path.join(tmp, 's.jsonl');
  add(f, user(60, 'go'), reply(50, [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'rm x' } }], 'tool_use'));
  const a = new LogFollower(f, 'claude').read();
  const now = Date.now();
  applyClaudeStatus(a, { status: 'waiting', waitingFor: 'permission prompt', statusUpdatedAt: now - 40000 }, now);
  assert.deepEqual(last(a), ['needs', 'permission prompt']);
  applyClaudeStatus(a, { status: 'busy', statusUpdatedAt: now - 20000 }, now);
  assert.deepEqual(last(a), ['tool', 'Bash: rm x']);
  applyClaudeStatus(a, { status: 'idle', statusUpdatedAt: now - 10000 }, now);
  assert.deepEqual(states(a), ['model', 'tool', 'needs', 'tool', 'idle']);
});

test('codex log: turns and tool labels, also when the tail starts mid-turn', () => {
  const f = path.join(tmp, 'rollout-x.jsonl');
  const ev = (s, type) => ({ type: 'event_msg', timestamp: at(s), payload: { type } });
  const item = (s, payload) => ({ type: 'response_item', timestamp: at(s), payload });
  add(f, ev(700, 'task_started'), item(650, { type: 'reasoning' }), { type: 'event_msg', timestamp: at(98), payload: { type: 'x', pad: 'y'.repeat(1.2 * 1024 * 1024) } },
    item(90, { type: 'custom_tool_call', call_id: '1', name: 'exec', input: 'text(await tools.exec_command({cmd:"rg \\"foo\\" src"}))' }));
  const log = new LogFollower(f, 'codex');
  assert.deepEqual(last(log.read()), ['tool', 'exec: rg "foo" src']);
  assert.deepEqual(states(log.activity), ['model', 'tool']);   // looked back far enough to fill the blocks
  add(f, item(80, { type: 'custom_tool_call_output', call_id: '1' }));
  assert.equal(last(log.read())[0], 'model');
  add(f, ev(70, 'task_complete'), { type: 'event_msg', timestamp: at(69), payload: { type: 'token_count' } });
  assert.equal(last(log.read())[0], 'idle');
  assert.equal(codexCallLabel({ name: 'shell', arguments: '{"command":["ls","-l"]}' }), 'shell: ls -l');
  assert.equal(codexCallLabel({ name: 'exec', input: 'await tools.write_stdin({session_id:1})' }), 'write_stdin');
});

test('blocks show the main state, and always a wait for you', () => {
  const t = new Timeline();
  const now = Math.floor(Date.now() / CELL_MS) * CELL_MS - 1;
  const k = CELL_MS / 10000;   // offsets were written for 10 s blocks; scale them to the block size
  t.push('model', now - 25000 * k); t.push('needs', now - 14000 * k, 'ok?'); t.push('tool', now - 13000 * k, 'ls');
  const cells = t.cells(now);
  assert.equal(cells.length, CELLS);
  assert.deepEqual(cells.slice(-4).map((c) => c && c.state), [null, 'model', 'needs', 'tool']);
});

test('lsof and traffic readings', () => {
  const m = parseLsof('p12\nf3\nn/a/rollout-1.jsonl\nf4\nn/a/other\np13\nf1\nn/b/rollout-2.jsonl\n');
  assert.deepEqual([...m].map(([p, s]) => [p, [...s]]), [[12, ['/a/rollout-1.jsonl']], [13, ['/b/rollout-2.jsonl']]]);
  const tr = new Traffic();
  tr.sample(1, 5000, 1000); tr.sample(1, 5537, 2000);
  assert.equal(tr.receiving(1, 'claude', 0, 2000), false);
  tr.sample(1, 9000, 3000);
  assert.equal(tr.receiving(1, 'claude', 0, 3000), true);
  assert.equal(tr.receiving(2, 'claude', 0, 3000), null);
});

test('Live looks less often while you are in another app, and at once when you come back', async () => {
  const env = { CLAUDE_CONFIG_DIR: path.join(tmp, 'away-claude'), CODEX_HOME: path.join(tmp, 'away-codex') };
  const tasks = new EventEmitter();
  tasks.list = () => [];
  const monitor = new LiveMonitor({ tasks, terms: { terms: new Map() }, getEnv: async () => env });
  monitor.discover = async () => {};
  let away = false;
  monitor.isAway = () => away;
  const next = async () => { await monitor.loop(); return monitor.timer._idleTimeout; };
  monitor.stopped = false;
  assert.equal(await next(), 5000);
  away = true;
  assert.equal(await next(), 15000);
  monitor.watching = true;
  assert.equal(await next(), 1000, 'Live open: every second');
  monitor.watching = false;
  let looked = 0;
  const loop = monitor.loop.bind(monitor);
  monitor.loop = () => { looked++; return loop(); };
  away = false;
  monitor.poke();
  assert.equal(looked, 1);
  monitor.stop();
});

test('Live keeps Claude visible when the Codex home has never been created', async () => {
  const env = { CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-only'), CODEX_HOME: path.join(tmp, 'no-codex') };
  const tasks = new EventEmitter();
  const task = { id: 'active', agent: 'claude', title: 'Draft', status: 'running', live: true };
  tasks.list = () => [task];
  const monitor = new LiveMonitor({ tasks, terms: { terms: new Map() }, getEnv: async () => env });
  tasks.emit('task', task);
  assert.deepEqual((await monitor.snapshot()).map((row) => row.title), ['Draft']);
  assert.equal(fs.existsSync(env.CODEX_HOME), false);
});

test('monitor lists running CLI sessions and Olympus conversations once', async () => {
  const env = { CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex') };
  for (const d of ['claude/sessions', 'claude/projects/p', 'codex']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
  const session = (pid, sessionId, extra) => fs.writeFileSync(path.join(tmp, 'claude/sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, cwd: '/w', startedAt: Date.now(), ...extra }));
  session(process.ppid, 'outside', { name: 'Outside', status: 'waiting', waitingFor: 'permission prompt' });
  session(1, 'same', { status: 'busy' });
  session(99999999, 'gone', { status: 'busy' });
  const tasks = new EventEmitter();
  const task = { id: 't', agent: 'claude', title: 'Mine', cwd: '/w', status: 'running', sessionId: 'same', live: true };
  tasks.list = () => [task];
  const m = new LiveMonitor({ tasks, terms: { terms: new Map() }, getEnv: async () => env });
  const t = Date.now();
  tasks.emit('event', 't', { kind: 'user', t: t - 5000 });
  tasks.emit('event', 't', { kind: 'tool', id: '1', name: 'Bash', summary: 'ls', t: t - 4000 });
  tasks.emit('event', 't', { kind: 'request', id: 'r', requestKind: 'approval', tool: 'Bash', summary: 'ls', t: t - 3000 });
  let rows = await m.snapshot();
  assert.deepEqual(rows.map((r) => [r.title, r.state, r.label]).sort(), [['Mine', 'needs', 'Approve Bash: ls'], ['Outside', 'needs', 'permission prompt']]);
  tasks.emit('event', 't', { kind: 'request_resolved', id: 'r', t: t - 2000 });
  rows = await m.snapshot();
  assert.deepEqual([rows[1].title, rows[1].state], ['Mine', 'tool']);
  task.status = 'failed';
  tasks.emit('task', task);
  rows = await m.snapshot();
  assert.deepEqual([rows[1].state, rows[1].label], ['idle', 'Stopped with an error']);
});

test('a queued session has its own timeline, reason and uninterrupted wait across changes', async (t) => {
  const start = CELL_MS * 60000000;
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const tasks = new EventEmitter();
  const owner = { id: 'writing', agent: 'claude', title: 'Paper', status: 'running', live: true };
  const waiting = { id: 'waiting', agent: 'codex', status: 'queued', live: false, queuedFor: { kind: 'folder', id: owner.id } };
  const idle = { id: 'idle', agent: 'claude', status: 'done', live: true };
  tasks.list = () => [idle, waiting, owner];
  tasks.get = id => tasks.list().find(task => task.id === id);
  tasks.slotsUsed = () => 3;
  tasks.settings = { get: () => ({ maxParallel: 3 }) };
  const live = new LiveMonitor({ tasks, getEnv: async () => ({ CLAUDE_CONFIG_DIR: tmp }) });
  live.discover = async () => {};
  const status = () => tasks.emit('task', waiting);
  const row = async () => (await live.snapshot()).find(r => r.openId === waiting.id);
  tasks.emit('event', idle.id, { kind: 'user', t: start - 500 });
  tasks.emit('task', idle);
  tasks.emit('event', owner.id, { kind: 'user', t: start });
  owner.pending = [{ text: 'Follow-up' }];
  tasks.emit('task', owner);
  status();
  assert.deepStrictEqual((await live.snapshot()).map(r => r.state), ['model', 'queued', 'idle']);
  assert.match((await row()).label, /Paper.*folder/);
  t.mock.timers.tick(CELL_MS);
  owner.title = 'Updated paper';
  assert.match((await row()).label, /Updated paper/);
  t.mock.timers.tick(CELL_MS);
  waiting.queuedFor = { kind: 'slots' };
  status();
  t.mock.timers.tick(CELL_MS);
  waiting.queuedFor = { kind: 'worktree' };
  status();
  t.mock.timers.tick(CELL_MS - 1);
  const result = await row();
  assert.equal(result.since, start);
  assert.match(result.label, /worktree/);
  const recent = result.cells.slice(-4);
  assert.ok(recent.every(c => c.state === 'queued'));
  assert.match(recent[0].label, /Paper/);
  assert.match(recent[2].label, /free slot \(3\/3\)/);
  t.mock.timers.tick(CELL_MS * CELLS);
  assert.equal((await row()).since, start);
  assert.ok((await row()).cells.every(c => c.state === 'queued'));
  waiting.status = 'running';
  tasks.emit('event', waiting.id, { kind: 'user', t: Date.now() });
  status();
  assert.equal((await row()).state, 'model');
  waiting.live = true;
  waiting.status = 'queued';
  status();
  t.mock.timers.tick(1000);
  waiting.status = 'stopped';
  status();
  assert.equal((await row()).state, 'idle');
  assert.equal((await row()).label, 'Stopped');
});
