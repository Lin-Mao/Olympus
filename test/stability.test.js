// What must hold when something goes wrong, or happens at an unlucky moment.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { TaskManager } = require('../src/main/tasks');
const { CodexSession } = require('../src/main/sessions/codex-session');
const { ClaudeSession } = require('../src/main/sessions/claude-session');
const { Projects } = require('../src/main/projects');
const { SessionSearch } = require('../src/main/search');
const files = require('../src/main/files');
const fake = require('./fixtures/fake-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (fn()) return;
  throw new Error('timed out waiting');
}
const temp = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-st-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
function manager(t, { setup, ...extra } = {}) {
  const dir = temp(t);
  const data = { taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, defaultAutonomy: 'ask', idleMinutes: 30, ...extra };
  const load = () => new TaskManager(dir, { get: () => ({ ...data }) }, { sessionFactory: (task) => {
    const s = fake.createSession(task);
    setup?.(s);
    return s;
  } });
  const tm = load();
  t.after(() => tm.stopAll());
  return Object.assign(tm, { load });
}
const last = () => fake.created.at(-1);
// The agent has the message.
const working = (task, text) => until(() => last()?.task.id === task.id && last().turn?.text.includes(text || 'slow') && task.status === 'running');
const texts = (tm, id, kind) => tm.events(id).filter((e) => e.kind === kind).map((e) => e.text);

test('a setting the agent refuses is not shown as changed, and the turn goes on', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one', model: 'first' });
  await working(task);
  last().configure = async () => { throw new Error('No such model.'); };
  await assert.rejects(tm.configure(task.id, { model: 'second' }), /Not changed. No such model/);
  assert.equal(task.model, 'first');
  await until(() => task.status === 'done');
  assert.equal(last().closed, false);
});

test('a full disk at the end of a turn does not leave the session busy or the others waiting', async (t) => {
  const tm = manager(t, { maxParallel: 1 });
  const a = tm.create({ prompt: 'slow one' });
  const b = tm.create({ prompt: 'two' });
  await working(a);
  const save = tm.save.bind(tm);
  t.mock.method(console, 'error', () => {});
  tm.captureChanged = () => { throw new Error('EIO'); };
  tm.save = (task, ...rest) => { if (task === a) throw new Error('ENOSPC'); return save(task, ...rest); };
  last().emit('background', ['x']);
  await until(() => a.status === 'failed' && b.status === 'done');
  assert.match(a.error, /could not be saved. ENOSPC/);
});

test('a message or session that cannot be saved is refused as a whole', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  const save = tm.save;
  tm.save = () => { throw new Error('ENOSPC'); };
  assert.throws(() => tm.send(task.id, 'two'), /ENOSPC/);
  assert.equal(task.pending.length, 0);
  assert.throws(() => tm.create({ prompt: 'new' }), /ENOSPC/);
  tm.save = save;
  const many = Array.from({ length: 51 }, (_, i) => ({ name: `${i}.txt`, data: 'YQ==' }));
  assert.throws(() => tm.create({ prompt: 'x', attachments: many }), /up to 50/);
  assert.throws(() => tm.create({ prompt: 'x', attachments: [{ name: 'a', path: '/nowhere/a' }] }), /missing/);
  assert.equal(tm.list().length, 1);
  assert.equal(fs.readdirSync(tm.dir).filter((n) => fs.existsSync(path.join(tm.dir, n, 'task.json'))).length, 1);
});

test('when the CLI has deleted its transcript, the conversation goes on from our copy', async (t) => {
  for (const how of ['start', 'turn']) {
    const gone = 'No conversation found with session ID: x';
    let lost = false;
    const tm = manager(t, { setup: (s) => {
      if (!lost || !s.task.sessionId) return;
      if (how === 'start') s.start = async () => { throw new Error(gone); };
      else s.send = async () => { s.emit('event', { kind: 'result', text: gone, isError: true }); s.emit('turnEnd', { isError: true, text: gone }); };
    } });
    const task = tm.create({ prompt: 'remember seven' });
    await until(() => task.status === 'done');
    const before = task.sessionId;
    tm.closeSession(task.id);
    lost = true;
    tm.send(task.id, 'which number?');
    await until(() => task.turns === 2 && task.status === 'done');
    assert.match(last().sent[0], /remember seven[\s\S]*which number\?/);
    assert.notEqual(task.sessionId, before);
    assert.equal(texts(tm, task.id, 'error').length, 0);
    assert.match(texts(tm, task.id, 'note').join(), /no longer has its record/);
    assert.equal(texts(tm, task.id, 'user').length, 2);
    tm.send(task.id, 'again');
    await until(() => task.turns === 3 && task.status === 'done');
    assert.equal(last().sent[1], 'again', 'told once');
  }
});

test('a last answer too long to repeat in full is still told in part', async (t) => {
  let lost = false;
  const tm = manager(t, { setup: (s) => { if (lost && s.task.sessionId) s.start = async () => { throw new Error('no rollout found for thread id x'); }; } });
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  tm.appendEvent(task, { kind: 'text', text: `${'a'.repeat(130000)} the end` });
  tm.closeSession(task.id);
  lost = true;
  tm.send(task.id, 'two');
  await until(() => task.turns === 2 && task.status === 'done');
  assert.match(last().sent[0], /the end[\s\S]*two/);
});

test('stopping gives back what the agent did not read, and a message after Stop still goes out', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  await tm.steer(task.id, { turn: 1, text: 'also this' });
  const s = last();
  s.interrupt = async () => { s.turn.stopped = true; s.emit('unread', 1); setTimeout(() => s.emit('turnEnd', { isError: true, interrupted: true }), 60); };
  const stopping = tm.stop(task.id);
  await until(() => task.pending.length);
  assert.deepEqual(task.pending.map((m) => m.text), ['also this']);
  await stopping;
  await until(() => task.status === 'stopped');
  await sleep(80);
  assert.equal(task.turns, 1, 'the queue waits after Stop');
  // What you write after Stop goes first; what was held waits for Send now.
  tm.send(task.id, 'go on');
  await until(() => task.turns === 2 && task.status === 'done');
  await sleep(80);
  assert.deepEqual(s.sent, ['slow one', 'go on']);
  assert.deepEqual(task.pending.map((m) => m.text), ['also this']);
  tm.sendPendingNow(task.id, task.pending[0].id);
  await until(() => task.turns === 3 && task.status === 'done');
  assert.deepEqual(s.sent, ['slow one', 'go on', 'also this']);

  tm.send(task.id, 'slow more');
  await working(task, 'slow more');
  s.interrupt = fake.FakeSession.prototype.interrupt;
  const again = tm.stop(task.id);
  await sleep(2);
  tm.send(task.id, 'changed my mind');
  await again;
  await until(() => s.sent.at(-1) === 'changed my mind' && task.status === 'done');
});

test('an agent that ends while it waits for you is not shown as waiting for ever', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  const s = last();
  s.emit('turnStart');
  s.emit('request', { id: 'r', kind: 'approval', tool: 'Bash', summary: 'x' });
  assert.equal(task.status, 'waiting');
  s.emit('exit', { error: 'It crashed.' });
  assert.equal(task.status, 'failed');
  assert.equal(task.openRequests.length, 0);
  assert.equal(task.error, 'It crashed.');
});

test('a deleted session does not come back with a late answer', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  const s = last();
  await tm.stop(task.id);
  await until(() => task.status === 'stopped');
  await tm.remove(task.id);
  s.emit('event', { kind: 'text', text: 'late' });
  s.emit('context', { used: 1 });
  s.emit('turnEnd', {});
  await sleep(50);
  assert.equal(tm.load().list().length, 0);
});

test('one folder spelled in two ways is still one place to write', async (t) => {
  const tm = manager(t);
  const dir = path.join(temp(t), 'Paper');
  fs.mkdirSync(dir);
  const other = dir.replace(/Paper$/, 'paper');
  if (!fs.existsSync(other)) return t.skip('this disk tells upper and lower case apart');
  const a = tm.create({ prompt: 'slow one', cwd: dir });
  await until(() => a.status === 'running');
  const b = tm.create({ prompt: 'two', cwd: other });
  await sleep(30);
  assert.equal(b.status, 'queued');
  await until(() => b.status === 'done');
});

test('work left in the background keeps its process until the project is deleted', async (t) => {
  const tm = manager(t);
  const one = tm.projects.save({ name: 'One', instructions: 'One rules' });
  const task = tm.create({ prompt: 'one', projectId: one.id });
  await until(() => task.status === 'done');
  const s = last();
  s.background = true;
  s.emit('background', ['npm run build']);
  assert.deepEqual(task.background, ['npm run build']);
  tm.projects.save({ id: one.id, name: 'One', instructions: 'New rules' });
  tm.send(task.id, 'two');
  await until(() => task.turns === 2 && task.status === 'done');
  assert.equal(last(), s);
  tm.removeProject(one.id);
  tm.send(task.id, 'three');
  await until(() => task.turns === 3 && task.status === 'done');
  assert.notEqual(last(), s);
  assert.equal(task.background, undefined);
  assert.equal(last().task.projectContext, '');
});

test('memories of the project a conversation left are withdrawn, also after a restart', async (t) => {
  const tm = manager(t, { memoryMode: 'olympus' });
  const [one, two] = ['One', 'Two'].map((name) => tm.projects.save({ name }));
  tm.memory.mutate(one.id, tm.memory.read(one.id).stamp, { op: 'add', heading: 'Secret color', content: 'It is teal.', core: true, type: 'design', allowed: 'Both' });
  const { id } = tm.memory.read(one.id).items[0];
  const task = tm.create({ prompt: 'one', projectId: one.id });
  await until(() => task.status === 'done');
  assert.match(last().sent[0], /It is teal/);
  tm.closeSession(task.id);
  task.projectId = two.id;
  tm.save(task);
  const later = tm.load();
  t.after(() => later.stopAll());
  later.send(task.id, 'two');
  await until(() => later.get(task.id).turns === 2 && later.get(task.id).status === 'done');
  assert.doesNotMatch(last().sent[0], /It is teal/);
  assert.match(last().sent[0], new RegExp(id), 'told to set it aside');
  later.send(task.id, 'three');
  await until(() => later.get(task.id).turns === 3 && later.get(task.id).status === 'done');
  assert.doesNotMatch(last().sent[1], new RegExp(id));
});

test('memory text with the line separators of Word and PDF files can be read again', (t) => {
  const tm = manager(t);
  const add = (heading, content) => tm.memory.mutate('user', tm.memory.read('user').stamp, { op: 'add', heading, content, core: false, type: 'person', allowed: 'Both' });
  add('Lines', 'one\u2028two\u2029three');
  add('More', 'plain');
  tm.memory.cache.clear();
  assert.equal(tm.memory.read('user').items.length, 2);
});

test('one damaged memory file does not stand in the way of the other projects', (t) => {
  const tm = manager(t);
  const project = tm.projects.save({ name: 'One' });
  fs.mkdirSync(path.dirname(tm.memory.file(project.id)), { recursive: true });
  fs.writeFileSync(tm.memory.file(project.id), 'not a memory file');
  assert.throws(() => tm.memory.read(project.id), /could not be read/);
  tm.memory.detach('some-session');
});

test('a damaged file is replaced by its last good copy, and kept', (t) => {
  const dir = temp(t);
  t.mock.method(console, 'error', () => {});
  const projects = new Projects(dir);
  projects.save({ name: 'One' });
  projects.save({ name: 'Two' });
  const file = path.join(dir, 'projects.json');
  for (const bad of ['', '[{"name":', 'null', '{}']) {
    fs.writeFileSync(file, bad);
    assert.equal(new Projects(dir).items.length, 1);
    fs.copyFileSync(file, `${file}.bak`);
  }
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.damaged-')).length > 0, true);
  assert.ok(files.problems.some((p) => /projects.json was damaged and was restored/.test(p)));
  if (process.getuid?.()) {
    fs.chmodSync(file, 0);
    assert.throws(() => new Projects(dir), /Could not read projects.json/, 'not allowed to read it is not damaged');
    fs.chmodSync(file, 0o600);
    assert.equal(new Projects(dir).items.length, 1);
  }
  fs.writeFileSync(path.join(dir, 'x.json'), '{');
  assert.throws(() => files.readJson(path.join(dir, 'x.json'), {}), /Could not read x.json/);
  assert.deepEqual(files.readJson(path.join(dir, 'x.json'), {}, { optional: true }), {});
});

// ---------- the two agents ----------

class Rpc extends EventEmitter {
  constructor(terminals = []) { super(); Object.assign(this, { calls: [], terminals }); }
  async initialize() {}
  async call(method, params) {
    this.calls.push([method, params]);
    if (method.startsWith('thread/') && /start$|resume$/.test(method)) return { thread: { id: 'thr' } };
    if (method === 'turn/start') return { turn: { id: `turn-${this.calls.filter(([m]) => m === method).length}` } };
    if (method === 'thread/backgroundTerminals/list') return { data: this.terminals };
    return {};
  }
  of(method) { return this.calls.filter(([m]) => m === method).map(([, p]) => p); }
  close() {}
}
const codex = async (rpc, task = {}) => {
  const s = new CodexSession({ agent: 'codex', cwd: '/w', autonomy: 'ask', addDirs: [], ...task }, { bin: 'codex', env: {}, rpcFactory: () => rpc });
  await s.start();
  return s;
};
const item = (rpc, what, id, command) => rpc.emit('notification', `item/${what}`, { threadId: 'thr', item: { type: 'commandExecution', id, command } });
const ended = (rpc, id, status = 'completed') => rpc.emit('notification', 'turn/completed', { threadId: 'thr', turn: { id, status } });

test('Codex: a command that outlives its turn is background work, and Stop ends only that of its own turn', async () => {
  const rpc = new Rpc([{ itemId: 'a', processId: 'p1' }, { itemId: 'b', processId: 'p2' }]);
  const s = await codex(rpc);
  const told = [];
  s.on('background', (names) => told.push(names));
  await s.send('one');
  item(rpc, 'started', 'a', `/bin/zsh -lc 'npm run build'`);
  ended(rpc, 'turn-1');
  assert.equal(s.background, true);
  assert.deepEqual(told.at(-1), ['npm run build']);
  await s.send('two');
  item(rpc, 'started', 'b', 'sleep 60');
  await s.interrupt();
  assert.deepEqual(rpc.of('thread/backgroundTerminals/terminate'), [{ threadId: 'thr', processId: 'p2' }]);
  item(rpc, 'completed', 'b', 'sleep 60');
  ended(rpc, 'turn-2', 'interrupted');
  item(rpc, 'completed', 'a', 'x');
  assert.deepEqual(told.at(-1), []);
  assert.equal(s.background, false);
});

test('Codex reports a background command when it is over, or with your next message', async (t) => {
  const tm = manager(t, { maxParallel: 1 });
  const result = (output) => [{ command: 'make', exitCode: 1, durationMs: 90000, output }];
  const task = tm.create({ prompt: 'one', agent: 'codex' });
  await until(() => task.status === 'done');
  const s = last();
  s.emit('finished', result('first result'));
  await until(() => task.turns === 2 && task.status === 'done');
  assert.match(s.sent[1], /From Olympus, not the user[\s\S]*\$ make\nExit code 1 after 90 s[\s\S]*first result/);
  assert.deepEqual(texts(tm, task.id, 'user'), ['one'], 'not shown as something you wrote');
  assert.equal(task.finished, undefined);

  // Waits for a free place like any other turn, and goes with your message if that comes first.
  const other = tm.create({ prompt: 'slow other' });
  await working(other);
  s.emit('finished', result('second result'));
  assert.equal(task.status, 'queued');
  tm.send(task.id, 'and now?');
  await until(() => task.turns === 3 && task.status === 'done');
  assert.match(s.sent[2], /second result[\s\S]*and now\?$/);
  await sleep(80);
  assert.equal(s.sent.length, 3, 'told once');

  // A cancelled report is kept for the next message, also in another process.
  tm.send(other.id, 'slow more');
  await until(() => other.status === 'running');
  s.emit('finished', result('third result'));
  await tm.stop(task.id);
  assert.equal(task.status, 'stopped');
  await until(() => other.status === 'done');
  await sleep(80);
  assert.equal(s.sent.length, 3);
  const later = tm.load();
  t.after(() => later.stopAll());
  later.send(task.id, 'hello');
  await until(() => later.get(task.id).turns === 4 && later.get(task.id).status === 'done');
  assert.match(last().sent[0], /third result[\s\S]*hello$/);
});

test('Codex: only what it has not heard of is reported', async (t) => {
  const log = path.join(temp(t), 'rollout.jsonl');
  const write = (...rows) => fs.appendFileSync(log, rows.map(([type, payload]) => `${JSON.stringify({ type, payload })}\n`).join(''));
  const rpc = new Rpc();
  const call = rpc.call.bind(rpc);
  rpc.call = async (method, params) => { const r = await call(method, params); if (r.thread) r.thread.path = log; return r; };
  const s = await codex(rpc);
  const told = [];
  s.on('finished', (list) => told.push(...list.map((c) => c.command)));
  const over = (id, command) => {
    rpc.emit('notification', 'item/completed', { threadId: 'thr', item: { type: 'commandExecution', id, command, exitCode: 0, durationMs: 5, aggregatedOutput: 'out' } });
    write(['event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id } }]);
  };
  const finish = async (turn, status) => {
    write(['event_msg', { type: status ? 'turn_aborted' : 'task_complete', turn_id: turn }]);
    ended(rpc, turn, status);
    await sleep(30);
  };
  await s.send('waited for');
  item(rpc, 'started', 'a', 'a'); over('a', 'a');
  write(['response_item', { type: 'custom_tool_call_output' }]);
  await finish('turn-1');
  assert.deepEqual(told, []);

  await s.send('ends during the last words, then between turns');
  item(rpc, 'started', 'b', 'b'); item(rpc, 'started', 'c', 'c');
  over('b', 'b');
  await finish('turn-2');
  assert.deepEqual(told, ['b']);
  over('c', 'c');
  assert.deepEqual(told, ['b', 'c']);

  await s.send('leaves one');
  item(rpc, 'started', 'd', 'd');
  await finish('turn-3');
  await s.send('stopped, with one of its own');
  item(rpc, 'started', 'e', 'e');
  over('d', 'd');
  await s.interrupt();
  write(['response_item', { type: 'message', role: 'user', content: [{ text: '<turn_aborted>' }] }]);
  await finish('turn-4', 'interrupted');
  over('e', 'e');
  await sleep(30);
  assert.deepEqual(told, ['b', 'c', 'd'], 'what Stop ended is not news');
});

test('Codex is told once when its instructions change, because a conversation keeps its first ones', async () => {
  let rpc = new Rpc();
  let s = await codex(rpc, { projectContext: 'Rules of One' });
  const { told } = s;
  await s.send('one');
  assert.equal(rpc.of('thread/inject_items').length, 0);

  rpc = new Rpc();
  s = await codex(rpc, { projectContext: 'Rules of One', sessionId: 'thr', told });
  await s.send('two');
  assert.equal(rpc.of('thread/inject_items').length, 0, 'nothing new');

  rpc = new Rpc();
  s = await codex(rpc, { projectContext: 'Rules of Two', sessionId: 'thr', told });
  const saved = [];
  s.on('told', (x) => saved.push(x));
  await s.send('three');
  await s.send('four');
  const [{ items }, ...more] = rpc.of('thread/inject_items');
  assert.equal(more.length, 0);
  assert.equal(items[0].role, 'developer');
  assert.match(items[0].content[0].text, /replace all earlier ones[\s\S]*Rules of Two/);
  assert.equal(saved.length, 1);
  const order = rpc.calls.map(([m]) => m);
  assert.ok(order.indexOf('thread/inject_items') < order.indexOf('turn/start'));
});

test('a permission change keeps the rest of what a session was told', async (t) => {
  const tm = manager(t, { memoryMode: 'olympus' });
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  let got;
  const s = last();
  s.setAutonomy = async (next) => { got = next; };
  await tm.setAutonomy(task.id, 'edits');
  assert.equal(got.memoryInstructions, s.task.memoryInstructions);
  assert.equal(got.managedMemory, true);
});

test('Claude: the end of a background report is not the end of the turn your message starts', async () => {
  const s = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [] }, { env: {} });
  const ends = [];
  s.on('turnEnd', (e) => ends.push(e.text));
  await s.send('hello');
  const [uuid] = s.sent;
  const result = (text, extra) => ({ type: 'result', subtype: 'success', result: text, ...extra });
  s.query = (async function* () {
    yield result('', { origin: { kind: 'task-notification' } });
    yield { type: 'user', isReplay: true, uuid, message: { content: 'hello' } };
    yield { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } };
    yield result('hi');
  })();
  await s.read();
  assert.deepEqual(ends, ['hi']);
});

test('Claude: a change of model and effort is made as a whole or not at all, and internal notes stay out', async () => {
  const s = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [], model: 'first' }, { env: {} });
  const models = [];
  s.query = { setModel: async (m) => { models.push(m); }, applyFlagSettings: async () => { throw new Error('no'); } };
  await assert.rejects(s.configure({ ...s.task, model: 'second', effort: 'high' }, ['model', 'effort']), /no/);
  assert.deepEqual(models, ['second', 'first']);
  assert.equal(s.task.model, 'first');

  const { ClaudeParser } = require('../src/main/parsers');
  const result = (errors) => new ClaudeParser().parseLine(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors })).find((e) => e.kind === 'result');
  // What Stop leaves: said in a word, as for Codex, not in the program's name for it.
  assert.equal(result(['[ede_diagnostic] result_type=user']).text, 'Stopped.');
  const ended = (subtype) => new ClaudeParser().parseLine(JSON.stringify({ type: 'result', subtype, is_error: true })).find((e) => e.kind === 'result').text;
  assert.deepEqual([ended('error_max_turns'), ended('error_max_budget_usd'), ended('error_something_new'), ended(7)], ['Stopped: it reached the most steps a turn may take.', 'Stopped: it reached the spending limit.', 'Stopped: something new.', 'Stopped.']);
  assert.equal(result(['No conversation found with session ID: x']).text, 'No conversation found with session ID: x');
});

// ---------- the rest ----------

test('a list of artifacts names only documents of the same project', async (t) => {
  const tm = manager(t);
  const dir = path.join(temp(t), 'shared');
  fs.mkdirSync(dir);
  const [one, two] = ['One', 'Two'].map((name) => tm.projects.save({ name }));
  const mine = { id: 's1', cwd: dir, projectId: one.id, addDirs: [] };
  tm.shelf.items = [one, two].map((p, i) => ({ id: `artifact-${i}`, sessionId: `other${i}`, projectId: p.id, cwd: dir, rel: `${p.name}.md`, title: p.name }));
  for (const p of ['One', 'Two']) fs.writeFileSync(path.join(dir, `${p}.md`), 'x');
  const context = tm.shelf.context(mine) || '';
  assert.match(context, /One\.md/);
  assert.doesNotMatch(context, /Two\.md/);
});

test('a note that is not UTF-8 is never rewritten', (t) => {
  const { Notes } = require('../src/main/notes');
  const folder = temp(t);
  const notes = new Notes({ dataDir: temp(t), folder: () => folder, watch: false, hasProject: () => true });
  const bytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 10]);   // "你好" in GBK
  const file = path.join(folder, 'old.md');
  fs.writeFileSync(file, bytes);
  const [note] = notes.list();
  assert.throws(() => notes.read(note.id), /UTF-8/);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('search gives its memory back when you are done, and starts again', async (t) => {
  const dir = temp(t);
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'events.jsonl'), `${JSON.stringify({ seq: 1, kind: 'user', text: 'find the needle' })}\n`);
  const search = new SessionSearch({ tasks: { dir, list: () => [{ id: 'a' }] }, getEnv: async () => ({}), keep: 30 });
  t.after(() => search.close());
  assert.equal((await search.own('needle')).length, 1);
  await until(() => !search.worker);
  assert.equal((await search.own('needle')).length, 1);
});

test('replies are drawn as they were written', async () => {
  const { renderMarkdown: md } = await import('../src/renderer/md.js');
  const link = (url) => `<a href="${url}" target="_blank" rel="noreferrer">${url}</a>`;
  assert.equal(md('见 https://a.b/c。然后'), `<p>见 ${link('https://a.b/c')}。然后</p>`);
  assert.match(md('[x](https://a.b/Foo_(bar))'), /href="https:\/\/a\.b\/Foo_\(bar\)"/);
  assert.doesNotMatch(md('[j](javascript:alert(1)) <img src=x onerror=1>'), /<img|href/);
  assert.equal(md('- a\n  ```py\n  x = 1\n    y\n  ```\n- b'), '<ul><li>a<pre class="code" data-lang="py"><code>x = 1\n  y</code></pre></li><li>b</li></ul>');
  assert.equal(md('````md\n```js\na\n```\n````\nafter'), '<pre class="code" data-lang="md"><code>```js\na\n```</code></pre>\n<p>after</p>');
  assert.equal(md('> - a\n> - b'), '<blockquote><ul><li>a</li><li>b</li></ul></blockquote>');
  assert.match(md('|a|b|\n|---|---|\n|`x|y`|p \\| q|'), /<td><code>x\|y<\/code><\/td><td>p \| q<\/td>/);
  assert.match(md('so $x^2$ is'), /<span class="math" data-display="false" data-tex="x\^2">/);
  assert.match(md('\\[\nx < 1\n\\]'), /^<div class="math" data-display="true" data-tex="x &lt; 1">/);
  assert.doesNotMatch(md('from $5 to $10, $HOME and $PATH, `$x$`'), /class="math"/);
  const at = performance.now();
  for (const s of ['> ', '[', '*', '$a ', '`', '| ', '1. ', '\\(', 'https://a(']) md(`${s.repeat(8000)}x`);
  assert.ok(performance.now() - at < 3000);
});

test('the files of an archived session can still be shown', async (t) => {
  const { fileStamp, previewRoot } = require('../src/main/workspace-files');
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  fs.writeFileSync(path.join(task.cwd, 'a.md'), '# A');
  tm.update(task.id, { archived: true });
  assert.ok(fileStamp(tm, task.id, 'a.md'));
  assert.ok(!previewRoot(tm, task.id, 'a.md').gone);
});

// ---------- long runs: nothing may pile up, hang or be left running ----------

test('reading notes answers the agent whatever it sends and whatever the disk does', async (t) => {
  const { Notes } = require('../src/main/notes');
  const dir = temp(t);
  let notes;
  const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, idleMinutes: 30 }) }, { sessionFactory: fake.createSession, notes: () => notes });
  t.after(() => tm.stopAll());
  const project = tm.projects.save({ name: 'P', cwd: dir }).id;
  notes = new Notes({ dataDir: dir, folder: () => path.join(dir, 'Notes'), watch: false, hasProject: (id) => !!tm.projects.get(id) });
  const id = notes.create(project, 'Plan');
  notes.write(id, 'x'.repeat(23999) + '😀' + 'tail');
  const task = tm.create({ prompt: 'slow one', projectId: project });
  await working(task);
  const entry = tm.live.get(task.id);
  for (const odd of [null, undefined, 'text', 7, []]) assert.match(tm.readNotes(task, entry, odd), /"Plan"/, String(odd));
  assert.equal(tm.readNotes(task, entry, { id: 5 }), null);
  assert.equal(tm.readNotes(task, entry, { id, offset: -1 }), null);
  // A page never ends between the two halves of a character.
  const first = JSON.parse(tm.readNotes(task, entry, { id }));
  assert.equal(first.offset, 23999);
  assert.equal(first.text + JSON.parse(tm.readNotes(task, entry, { id, offset: first.offset })).text, notes.read(id).text);
  // The step cannot be written down: the agent still gets its answer.
  t.mock.method(console, 'error', () => {});
  const append = tm.appendEvent.bind(tm);
  tm.appendEvent = () => { throw new Error('ENOSPC'); };
  assert.match(tm.readNotes(task, entry, { id }), /"title":"Plan"/);
  tm.appendEvent = append;
});

test('codex: one message that cannot be handled does not hold up the next, and a request is always answered', async (t) => {
  const { CodexRpc } = require('../src/main/sessions/codex-rpc');
  t.mock.method(console, 'error', () => {});
  // A stand-in for the app server: both messages arrive in one chunk, then it prints what it is told.
  const script = `process.stdout.write(JSON.stringify({ id: 9, method: 'ask', params: {} }) + '\\n' + JSON.stringify({ method: 'bad', params: {} }) + '\\n' + JSON.stringify({ method: 'turn/completed', params: {} }) + '\\n');
    process.stdin.on('data', (d) => process.stdout.write(JSON.stringify({ method: 'echo', params: { said: String(d) } }) + '\\n'));`;
  const rpc = new CodexRpc(process.execPath, { args: ['-e', script], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  t.after(() => rpc.close());
  const got = [];
  rpc.on('request', () => { throw new Error('handler failed'); });
  rpc.on('notification', (m, p) => { if (m === 'bad') throw new Error('handler failed'); got.push([m, p.said || '']); });
  await until(() => got.some(([m]) => m === 'echo'));
  assert.equal(got[0][0], 'turn/completed');
  assert.match(got.find(([m]) => m === 'echo')[1], /"id":9,"error":\{"code":-32603/);
});

test('codex: a file change is kept only until it is done, and a tool that fails is still answered', async () => {
  const { CodexMapper } = require('../src/main/sessions/codex-session');
  const mapper = new CodexMapper();
  for (let i = 0; i < 50; i++) {
    mapper.notification('item/started', { item: { type: 'fileChange', id: `f${i}`, changes: [{ path: '/w/a', diff: 'x'.repeat(1000) }] } });
    mapper.notification('item/completed', { item: { type: 'fileChange', id: `f${i}`, status: i % 2 ? 'completed' : 'declined', changes: [] } });
  }
  assert.equal(mapper.changes.size, 0);

  const replies = [];
  const rpc = Object.assign(new EventEmitter(), {
    async initialize() {}, close() {}, reply: (id, r) => replies.push([id, r]), replyError() {},
    async call(method) { return method === 'thread/start' ? { thread: { id: 'thr' } } : method === 'turn/start' ? { turn: { id: 'turn' } } : {}; },
  });
  const s = new CodexSession({ agent: 'codex', cwd: '/w', autonomy: 'ask', addDirs: [] }, { bin: 'codex', env: {}, rpcFactory: () => rpc, readNotes: () => { throw new Error('disk'); } });
  await s.start();
  await s.send('go');
  const error = console.error;
  console.error = () => {};
  try { rpc.emit('request', 'item/tool/call', { threadId: 'thr', turnId: 'turn', tool: 'olympus_notes_read', arguments: null }, 4); } finally { console.error = error; }
  assert.equal(replies.length, 1);
  assert.deepEqual([replies[0][0], replies[0][1].success], [4, false]);
});

test('claude: an error of ours while reading its messages ends the process too', async () => {
  let closed = 0;
  const s = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [] });
  s.query = { async* [Symbol.asyncIterator]() { yield { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }; await sleep(5000); }, close() { closed++; } };
  s.parser.parseEvent = () => { throw new Error('unexpected message'); };
  s.turnActive = true;
  const ended = new Promise((r) => s.once('exit', r));
  s.read();
  assert.match((await ended).error, /unexpected message/);
  assert.equal(closed, 1);
  assert.equal(s.input.closed, true);
});

test('notes: the text of a note that is gone is let go, and the folder is watched again after it was lost', async (t) => {
  const { Notes } = require('../src/main/notes');
  const dir = temp(t);
  const notes = new Notes({ dataDir: dir, folder: () => path.join(dir, 'Notes'), trashItem: async (p) => fs.unlinkSync(p) });
  t.after(() => notes.close());
  const ids = ['a', 'b', 'c'].map((name) => { const id = notes.create(null, name); notes.write(id, name.repeat(1000)); return id; });
  notes.list();
  assert.equal(notes.cache.size, 3);
  fs.unlinkSync(path.join(dir, 'Notes', 'b.md'));   // in another program
  await notes.remove(ids[2]);
  notes.list();
  assert.deepEqual([...notes.cache.keys()], [ids[0]]);
  // What an unplugged disk does to the watcher.
  notes.watcher.emit('error', new Error('gone'));
  assert.equal(notes.watcher, null);
  notes.list();
  assert.ok(notes.watcher);
});

test('a closed terminal whose program ignores the hangup does not stay behind', { skip: process.platform === 'win32' }, async (t) => {
  const { TerminalManager } = require('../src/main/terminals');
  const terms = new TerminalManager({ get: () => ({}) }, { update() {} });
  t.after(() => terms.closeAll());
  const info = await terms.create({ kind: 'shell', cwd: os.tmpdir() });
  const { proc } = terms.terms.get(info.id);
  proc.write("trap '' HUP; exec sh -c \"trap '' HUP; while :; do sleep 1; done\"\n");
  await sleep(700);
  terms.close(info.id);
  const alive = () => { try { process.kill(proc.pid, 0); return true; } catch { return false; } };
  await until(() => !alive(), 6000);
});


test('closed terminals give back their pseudo-terminals, and open ones keep working', { skip: process.platform !== 'darwin' }, async (t) => {
  const { TerminalManager } = require('../src/main/terminals');
  const { execFileSync } = require('child_process');
  const terms = new TerminalManager({ get: () => ({}) }, { update() {} });
  t.after(() => terms.closeAll());
  // The Mac has 511 of them for all apps together.
  const held = () => execFileSync('lsof', ['-p', String(process.pid)], { encoding: 'utf8' }).split('\n').filter((l) => /\/dev\/ptmx|\/dev\/ttys|revoked/.test(l)).length;
  const before = held();
  const kept = await terms.create({ kind: 'shell', cwd: os.tmpdir() });
  let out = '';
  terms.on('data', (id, data) => { if (id === kept.id) out += data; });
  for (let i = 0; i < 4; i++) {
    const info = await terms.create({ kind: 'shell', cwd: os.tmpdir() });
    terms.close(info.id);
  }
  await until(() => held() <= before + 1, 6000);   // only the one still open
  terms.write(kept.id, 'echo still-$((40+2))\n');
  await until(() => out.includes('still-42'), 6000);
  terms.close(kept.id);
  await until(() => held() <= before, 6000);
});

test('what Stop held stays held when the agent goes on by itself, and Send now sends only the one', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  tm.send(task.id, 'first held');
  tm.send(task.id, 'second held');
  await tm.stop(task.id);
  await until(() => task.status === 'stopped');
  assert.ok(task.heldAt);
  const s = last();
  // Claude carries on after a background command ended, with nobody asking.
  s.emit('turnStart');
  await until(() => task.status === 'running');
  s.emit('turnEnd', { isError: false });
  await until(() => task.status === 'done');
  await sleep(150);
  assert.deepEqual(task.pending.map((p) => p.text), ['first held', 'second held']);
  assert.ok(!s.sent.includes('first held'));
  // Send now: that one, and the other stays.
  tm.sendPendingNow(task.id, task.pending[1].id);
  await until(() => s.sent.includes('second held') && task.status === 'done');
  await sleep(150);
  assert.deepEqual(task.pending.map((p) => p.text), ['first held']);
  // A new message goes on its own; what was held still waits.
  tm.send(task.id, 'new words');
  await until(() => s.sent.includes('new words') && task.status === 'done');
  await sleep(150);
  assert.equal(s.sent.at(-1), 'new words');
  assert.ok(!s.sent.includes('first held'));
  assert.deepEqual(task.pending.map((p) => p.text), ['first held']);
  // Taken back, nothing is held any more.
  tm.removePending(task.id, task.pending[0].id);
  assert.equal(task.heldAt, undefined);
});

test('a message the agent never got goes back to the queue, held, also when Codex refuses the turn', async (t) => {
  let refuse = false;
  const tm = manager(t, { setup: (s) => {
    if (refuse) s.send = async () => { throw new Error('turn/start timed out'); };
  } });
  // The agent does not start.
  const a = tm.create({ prompt: 'hello there' });
  const s = last();
  await until(() => a.status === 'done');
  tm.closeSession(a.id);
  refuse = true;
  tm.send(a.id, 'are you there');
  await until(() => a.status === 'failed');
  assert.deepEqual(a.pending.map((p) => p.text), ['are you there']);
  assert.ok(a.heldAt);
  assert.match(texts(tm, a.id, 'note').at(-1), /did not reach the agent/);
  assert.ok(!s.sent.includes('are you there'));
  // It waits for you: nothing goes out on its own.
  await sleep(150);
  assert.equal(a.status, 'failed');
  refuse = false;
  tm.closeSession(a.id);
  // A new message goes on its own; the one that never arrived waits for Send now.
  tm.send(a.id, 'and now');
  await until(() => a.status === 'done');
  assert.deepEqual(last().sent, ['and now']);
  assert.deepEqual(a.pending.map((p) => p.text), ['are you there']);
  tm.sendPendingNow(a.id, a.pending[0].id);
  await until(() => a.status === 'done' && !a.pending.length);
  assert.deepEqual(last().sent, ['and now', 'are you there']);
});

test('a line that could not be finished on a full disk does not swallow the next one', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  const file = path.join(tm.dir, task.id, 'events.jsonl');
  const append = fs.appendFileSync;
  t.mock.method(fs, 'appendFileSync', (f, text, ...rest) => {
    if (f === file && text.includes('torn')) { append(f, text.slice(0, 10)); throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); }
    return append(f, text, ...rest);
  });
  assert.throws(() => tm.appendEvent(task, { kind: 'note', text: 'torn' }), /ENOSPC/);
  tm.appendEvent(task, { kind: 'note', text: 'after the disk had room again' });
  t.mock.restoreAll();
  assert.equal(tm.events(task.id).at(-1).text, 'after the disk had room again');
  const seqs = tm.events(task.id).map((e) => e.seq);
  assert.equal(new Set(seqs).size, seqs.length);
});

test('Stop reaches the agent on a full disk, and the queue behind it moves on', async (t) => {
  const tm = manager(t, { maxParallel: 1 });
  const a = tm.create({ prompt: 'slow one' });
  await working(a);
  const b = tm.create({ prompt: 'two' });
  await until(() => b.status === 'queued');
  const s = last();
  const save = tm.save.bind(tm);
  t.mock.method(console, 'error', () => {});
  tm.save = (task, ...rest) => { if (task === a) throw new Error('ENOSPC'); return save(task, ...rest); };
  await tm.stop(a.id);
  assert.ok(s.turn.stopped, 'the agent was told to stop');
  tm.save = save;
  await until(() => a.status === 'stopped' && b.status === 'done');
});

test('only a few idle agents are kept, the ones used last, and a sleeping one wakes for the next message', async (t) => {
  const tm = manager(t);
  const tasks = [];
  for (let i = 0; i < 7; i++) {
    const task = tm.create({ prompt: `hello ${i}` });
    await until(() => task.status === 'done');
    tasks.push(task);
  }
  assert.ok(tm.live.size <= 4, `${tm.live.size} agents kept`);
  for (const task of tasks.slice(-4)) assert.ok(tm.live.has(task.id), 'the last ones used stay');
  // One with commands in the background is not put to sleep.
  const busy = tasks.at(-1);
  tm.live.get(busy.id).session.background = ['npm run train'];
  for (let i = 0; i < 4; i++) { const x = tm.create({ prompt: `more ${i}` }); await until(() => x.status === 'done'); }
  assert.ok(tm.live.has(busy.id));
  tm.live.get(busy.id).session.background = null;
  // The first one slept; it answers again.
  tm.send(tasks[0].id, 'are you still there');
  await until(() => tasks[0].status === 'done' && tm.events(tasks[0].id).some((e) => e.text === 'Reply to: are you still there'));
});

test('a damaged conversation record comes back from its last good copy, or is reported', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'keep me' });
  await until(() => a.status === 'done');
  tm.update(a.id, { title: 'Kept title' });
  tm.save(a);
  const b = tm.create({ prompt: 'and me' });
  await until(() => b.status === 'done');
  tm.stopAll();
  const files = require('../src/main/files');
  const before = files.problems.length;
  fs.writeFileSync(path.join(tm.dir, a.id, 'task.json'), '{"id": "trunc');           // torn by a crash
  fs.writeFileSync(path.join(tm.dir, b.id, 'task.json'), '');
  fs.rmSync(path.join(tm.dir, b.id, 'task.json.bak'), { force: true });           // and no copy either
  fs.writeFileSync(path.join(tm.dir, '.DS_Store'), 'x');
  const again = tm.load ? tm.load() : null;
  assert.ok(again.tasks.has(a.id), 'restored');
  assert.equal(again.tasks.get(a.id).title, 'Kept title');
  assert.ok(!again.tasks.has(b.id));
  const said = files.problems.slice(before);
  assert.equal(said.length, 2);
  assert.match(said[0] + said[1], /Kept title.*restored|restored.*Kept title/s);
  assert.match(said.join(' '), /could not be read/);
  assert.ok(fs.existsSync(path.join(tm.dir, b.id, 'events.jsonl')), 'its folder is kept');
  again.stopAll();
});

test('a request between turns, from work in the background, leaves the conversation as it was once answered', async (t) => {
  const tm = manager(t, { maxParallel: 1 });
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  const s = last();
  // A background agent of Claude's asks to run something, with no turn of yours going on.
  s.pending.set('r1', async () => {});
  s.emit('request', { id: 'r1', kind: 'approval', tool: 'Bash', summary: 'rm -rf build', detail: { command: 'rm -rf build' } });
  await until(() => a.status === 'waiting');
  tm.send(a.id, 'written meanwhile');
  const b = tm.create({ prompt: 'another' });
  await until(() => b.status === 'queued');
  tm.respond(a.id, 'r1', { decision: 'allow' });
  // Not 'running' with no turn to end: the message written meanwhile goes, and the other one gets its turn.
  await until(() => a.status === 'done' && !a.pending.length && b.status === 'done');
  assert.ok(s.sent.includes('written meanwhile'));
  // Stop on such a request says no to it, and nothing waits 15 seconds.
  s.pending.set('r2', async () => {});
  s.emit('request', { id: 'r2', kind: 'approval', tool: 'Bash', summary: 'make', detail: { command: 'make' } });
  await until(() => a.status === 'waiting');
  await tm.stop(a.id);
  await until(() => a.status === 'done' && !a.openRequests.length);
  assert.equal(tm.live.get(a.id)?.session, s, 'the agent goes on');
});

test('a conversation cut off by quitting says so where it is read, once, and keeps its queue held', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  tm.send(task.id, 'next one');
  // Quit without the turn ending: the record says it was running.
  const record = path.join(tm.dir, task.id, 'task.json');
  const saved = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(saved.status, 'running');
  tm.stopAll();
  const again = tm.load();
  const back = again.tasks.get(task.id);
  assert.equal(back.status, 'stopped');
  assert.ok(back.heldAt);
  assert.deepEqual(back.pending.map((p) => p.text), ['next one']);
  assert.match(texts(again, task.id, 'note').at(-1), /closed while this conversation was working.*queued is kept/);
  again.stopAll();
  const third = tm.load();
  assert.equal(texts(third, task.id, 'note').filter((x) => /closed while/.test(x)).length, 1, 'said once');
  third.stopAll();
});

test('Codex: a command it no longer runs, though it never said it ended, stops counting as background work', async () => {
  const rpc = new Rpc([{ itemId: 'a', processId: 'p1' }]);
  const s = await codex(rpc);
  await s.send('one');
  item(rpc, 'started', 'a', 'npm run serve');
  item(rpc, 'started', 'b', 'sleep 600');
  ended(rpc, 'turn-1');
  assert.equal(s.background, true);
  await s.settleBackground();   // Codex still lists a; b ended without a word
  assert.deepEqual([...s.commands.keys()], ['a']);
  rpc.terminals = [];
  await s.settleBackground();
  assert.equal(s.background, false);
});

test('a message taken back just as the turn before it ends leaves the agent to rest, not alive for good', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one', cwd: temp(t) });
  await working(task);
  tm.send(task.id, 'two');
  assert.equal(task.pending.length, 1);
  // The turn ends with a message waiting, so the next turn is about to start: take it back right then.
  const take = (x) => { if (x.id === task.id && x.status === 'done' && x.pending.length) { tm.off('task', take); tm.removePending(task.id, x.pending[0].id); } };
  tm.on('task', take);
  await until(() => task.status === 'done' && !task.pending.length);
  await new Promise((r) => setTimeout(r, 150));
  const e = tm.live.get(task.id);
  assert.ok(e, 'the agent is still there');
  assert.ok(e.idleTimer && e.idleSince, 'and rests with its timer, so it is closed in time and counted');
});

test('the preview bridge goes right after the doctype, quickly, whatever stands before it', () => {
  const { withBridge } = require('../src/main/preview');
  const mark = (html) => withBridge(html).replace(/<script src="[^"]*bridge\.js"><\/script>/, '[B]');
  assert.equal(mark('<!doctype html><p>a'), '<!doctype html>[B]<p>a');
  assert.equal(mark('\uFEFF<!DOCTYPE html>\n<p>'), '\uFEFF<!DOCTYPE html>[B]\n<p>');
  assert.equal(mark('<!-- a -->\n<!-- b --><!doctype html>'), '<!-- a -->\n<!-- b --><!doctype html>[B]');
  // An XHTML report keeps its declaration first, so it is not drawn in quirks mode.
  assert.equal(mark('<?xml version="1.0"?>\n<!DOCTYPE html PUBLIC "x" "y">\n<html>'), '<?xml version="1.0"?>\n<!DOCTYPE html PUBLIC "x" "y">[B]\n<html>');
  assert.equal(mark('<p>none'), '[B]<p>none');
  assert.equal(mark('<!-- not closed'), '[B]<!-- not closed');
  // Many comments and no doctype took a pattern exponential time, in the main process.
  const t = Date.now();
  assert.equal(mark('<!-- c -->\n'.repeat(5000) + '<p>x').slice(0, 3), '[B]');
  assert.ok(Date.now() - t < 200, `${Date.now() - t} ms`);
});

test('a title made of invisible marks is refused, and direction overrides do not reorder one', async (t) => {
  const { plainTitle, shortTitle } = require('../src/main/titles');
  assert.equal(plainTitle('\u200B\u200B '), '');
  assert.equal(plainTitle('report \u202Egnp.exe'), 'report gnp.exe');
  assert.equal(plainTitle('line\nbreak\ttab'), 'line break tab');
  assert.equal(plainTitle('👨\u200D👩\u200D👧'), '👨\u200D👩\u200D👧', 'joiners stay');
  assert.equal(shortTitle('\u202Eexe.txt please'), 'exe.txt please');
  const tm = manager(t);
  const task = tm.create({ prompt: 'one', cwd: temp(t) });
  assert.throws(() => tm.update(task.id, { title: '\u200B\u2060\uFEFF' }), /session title/);
  assert.equal(tm.update(task.id, { title: ' a\u202Eb ' }).title, 'ab');
});

test('a program path typed in Settings may start with ~ or a space, and a folder is not a program', (t) => {
  const { which } = require('../src/main/env');
  const os = require('node:os');
  const dir = temp(t);
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(which(' ' + bin + ' '), bin);
  assert.equal(which(dir), null, 'a folder');
  assert.equal(which('bin/claude'), null, 'relative to wherever Olympus started');
  assert.equal(which('claude', dir), bin);
  assert.equal(which('  '), null);
  const home = process.env.HOME;
  process.env.HOME = dir;   // os.homedir() reads it
  t.after(() => { process.env.HOME = home; });
  assert.equal(os.homedir(), dir);
  assert.equal(which('~/claude'), bin);
});

test('folders in settings are full paths, so where Olympus was started does not decide where sessions go', (t) => {
  const { Settings, notesFolder } = require('../src/main/settings');
  const os = require('node:os');
  const dir = temp(t);
  const settings = new Settings(dir);
  const before = settings.get().taskRoot;
  // As a person might type them: a relative name, or text pasted with a space in front.
  for (const value of ['1e9', 'Olympus/sessions', './here', '~user/x']) {
    assert.throws(() => settings.set({ taskRoot: value, maxParallel: 5 }), /must be a full path/);
    assert.equal(settings.get().taskRoot, before);
    assert.throws(() => settings.set({ notesRoot: value }), /notes folder must be a full path/);
  }
  assert.equal(settings.get().maxParallel, 3, 'nothing of a refused change is kept');
  assert.equal(settings.set({ taskRoot: '  ~/Work/Olympus ' }).taskRoot, path.join(os.homedir(), 'Work/Olympus'));
  assert.equal(settings.set({ notesRoot: '~' }).notesRoot, os.homedir());
  assert.equal(settings.set({ notesRoot: '' }).notesRoot, '');
  assert.equal(notesFolder(settings.get()), path.join(os.homedir(), 'Work/Olympus', 'Notes'));
  // A file that already holds a relative folder falls back to the default.
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ taskRoot: 'relative/sessions', notesRoot: 'notes' }));
  const loaded = new Settings(dir).get();
  assert.ok(path.isAbsolute(loaded.taskRoot));
  assert.equal(loaded.notesRoot, '');
});

test('a settings file edited by hand or by an older version cannot leave sessions without a slot', async (t) => {
  const { Settings } = require('../src/main/settings');
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ maxParallel: 0, idleMinutes: null, usageCheckMinutes: 'often', taskRoot: 42, claudePath: ['x'] }));
  const s = new Settings(dir).get();
  assert.equal(s.maxParallel, 3);
  assert.equal(s.idleMinutes, 60);
  assert.equal(s.usageCheckMinutes, 10);
  assert.equal(typeof s.taskRoot, 'string');
  assert.equal(s.claudePath, '');
  // And sessions do run with it.
  const tm = new TaskManager(dir, new Settings(dir), { sessionFactory: (task) => fake.createSession(task) });
  t.after(() => tm.stopAll());
  const task = tm.create({ prompt: 'one', cwd: dir });
  await until(() => task.status === 'done');
});

test('a log or record of an older version, with fields of other kinds, is read in shapes the window can draw', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  tm.stopAll();
  const dir = path.join(tm.dir, a.id);
  fs.appendFileSync(path.join(dir, 'events.jsonl'), [
    { kind: 'text', text: 42, seq: 90, t: 1 },
    { kind: 'tool', name: null, summary: { a: 1 }, detail: 'not an object', seq: 91, t: 2 },
    { kind: 'file_change', changes: 'all', seq: 92, t: 3 },
    { kind: 'request', requestKind: 'question', questions: [null, { id: 'q' }], seq: 93, t: 'yesterday' },
    { kind: 5 }, [1], 'text',
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ ...record, title: ['x'], agent: 'gpt', pending: 'none' }));
  const again = tm.load();
  const back = again.tasks.get(a.id);
  assert.equal(back.title, 'Untitled conversation');
  assert.equal(back.agent, 'claude');
  assert.deepEqual(back.pending, []);
  const odd = again.events(a.id).filter((e) => e.seq >= 90);
  assert.deepEqual(odd.map((e) => e.kind), ['text', 'tool', 'file_change', 'request']);
  assert.equal(odd[0].text, '42');
  assert.ok(!('summary' in odd[1]) && !('name' in odd[1]) && !('detail' in odd[1]));
  assert.ok(!('changes' in odd[2]));
  assert.deepEqual(odd[3].questions, [{ id: 'q' }]);
  assert.ok(!('t' in odd[3]));
  again.stopAll();
});

test('a damaged entry in the notes or artifacts index is left out, and the rest still opens', async (t) => {
  const { Notes } = require('../src/main/notes');
  const files = require('../src/main/files');
  const dir = temp(t);
  fs.mkdirSync(path.join(dir, 'Notes'));
  fs.writeFileSync(path.join(dir, 'Notes', 'Good.md'), '# Good');
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify([null, 5, { id: 'x', name: 7 }, { id: 'g', name: 'Good' }]));
  fs.writeFileSync(path.join(dir, 'note-groups.json'), JSON.stringify([null, { id: 'grp', name: 'Group' }]));
  const before = files.problems.length;
  const notes = new Notes({ dataDir: dir, folder: () => path.join(dir, 'Notes'), trashItem: async () => {}, hasProject: () => false, watch: false });
  assert.deepEqual(notes.list().map((n) => n.title), ['Good']);
  assert.deepEqual(notes.groups.map((g) => g.name), ['Group']);
  fs.writeFileSync(path.join(dir, 'artifacts.json'), JSON.stringify([null, { id: 'artifact-a' }, { id: '..', rel: 'x', cwd: dir }, { id: 'artifact-b', rel: 'Notes/Good.md', cwd: dir, sessionId: null }]));
  const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'w'), maxParallel: 1, idleMinutes: 30 }) }, { sessionFactory: (task) => fake.createSession(task) });
  t.after(() => tm.stopAll());
  assert.equal(tm.shelf.list().length, 1);
  assert.equal(files.problems.length - before, 3);
  assert.throws(() => tm.artifacts.dir('..'), /not one of Olympus/);
  assert.throws(() => tm.artifacts.dir(''), /not one of Olympus/);
});

test('a preview page that keeps going elsewhere cannot keep opening the browser', () => {
  const { guardFrames } = require('../src/main/preview');
  const wc = new EventEmitter();
  wc.mainFrame = {}; wc.focusedFrame = {};   // you clicked in the preview
  const opened = [];
  guardFrames(wc, (url) => opened.push(url));
  const go = (url) => { let stopped = false; wc.emit('will-frame-navigate', { isMainFrame: false, url, preventDefault: () => { stopped = true; } }); return stopped; };
  assert.equal(go('https://example.com/a'), true);
  for (let i = 0; i < 20; i++) go('https://example.com/a');   // the same, on a timer
  for (let i = 0; i < 20; i++) go(`https://example.com/${i}`);
  assert.deepEqual(opened, ['https://example.com/a', 'https://example.com/0', 'https://example.com/1']);
  assert.equal(go('olympus-preview://x/y.html'), false, 'its own pages load');
  wc.focusedFrame = wc.mainFrame;   // not clicked in: nothing opens
  assert.equal(go('https://other.example/'), true);
  assert.equal(opened.length, 3);
});

test('a terminal pouring out output sends it to the window in batches, and a new window gets it once', async (t) => {
  const { TerminalManager } = require('../src/main/terminals');
  const terms = new TerminalManager({ get: () => ({}) }, { update() {} });
  t.after(() => terms.closeAll());
  const info = await terms.create({ kind: 'shell', cwd: os.tmpdir() });
  const got = [];
  terms.on('data', (id, data, at) => { if (id === info.id) got.push({ data, at }); });
  await sleep(500);
  got.length = 0;
  terms.write(info.id, 'i=0; while [ $i -lt 20000 ]; do echo "line $i"; i=$((i+1)); done; echo END-OF-IT\n');
  await until(() => got.map((g) => g.data).join('').includes('END-OF-IT\r\n'), 15000);
  assert.ok(got.length < 400, `${got.length} messages for 20,000 lines`);
  // Everything sent, in order, and nothing twice: the positions say how much came before.
  for (let i = 1; i < got.length; i++) assert.equal(got[i].at, got[i - 1].at + got[i].data.length);
  // A window that opens now gets what there is, and only later output after it.
  terms.write(info.id, 'echo LATER\n');
  const [restored] = terms.restore();
  const sentBefore = got.at(-1).at;
  assert.equal(restored.at, sentBefore, 'what it read was all sent before');
  await until(() => got.some((g) => g.at > sentBefore && g.data.includes('LATER')) || restored.text.includes('LATER\r\n'), 6000);
});

test('a conversation record whose id is not its folder is not read, so deleting it can only remove its folder', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  tm.stopAll();
  const record = JSON.parse(fs.readFileSync(path.join(tm.dir, a.id, 'task.json'), 'utf8'));
  for (const bad of ['..', '', '../..', 'someone-else']) {
    fs.writeFileSync(path.join(tm.dir, a.id, 'task.json'), JSON.stringify({ ...record, id: bad }));
    fs.rmSync(path.join(tm.dir, a.id, 'task.json.bak'), { force: true });
    const again = tm.load();
    assert.ok(![...again.tasks.keys()].includes(bad), `not read with id ${JSON.stringify(bad)}`);
    assert.equal(again.tasks.size, 0);
    again.stopAll();
  }
  assert.ok(fs.existsSync(tm.dir));
});

test('a conversation going on in a terminal is not also sent to from Olympus', async (t) => {
  let open = false;
  const dir = temp(t);
  const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'w'), maxParallel: 3, idleMinutes: 30 }) }, {
    sessionFactory: (task) => fake.createSession(task), inTerminal: () => open,
  });
  t.after(() => tm.stopAll());
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done' && task.sessionId);
  tm.releaseForTerminal(task.id);
  open = true;
  assert.throws(() => tm.send(task.id, 'from Olympus too'), /goes on in a terminal/);
  assert.equal(task.pending.length, 0);
  open = false;   // the terminal was closed
  tm.send(task.id, 'back here');
  await until(() => task.status === 'done' && !task.pending.length);
});

test('Codex: what was sent into a turn and not yet taken in when it was stopped is said to be unread', async () => {
  const rpc = new Rpc();
  const s = await codex(rpc);
  const unread = [];
  s.on('unread', (n) => unread.push(n));
  const user = (text) => rpc.emit('notification', 'item/started', { threadId: 'thr', item: { type: 'userMessage', content: [{ type: 'text', text, text_elements: [] }] } });
  await s.send('slow work');
  user('slow work');
  await s.steer('first aside');
  await s.steer('second aside');
  user('first aside');   // Codex took this one in with its next request
  ended(rpc, 'turn-1', 'interrupted');
  assert.deepEqual(unread, [1]);
  // A turn that ends on its own has taken in what was sent into it.
  await s.send('more');
  await s.steer('read in time');
  user('read in time');
  ended(rpc, 'turn-2');
  assert.deepEqual(unread, [1]);
});

test('a folder for sessions, notes, a project or a conversation is a full path and never the whole disk', (t) => {
  const { Settings } = require('../src/main/settings');
  const dir = temp(t);
  const settings = new Settings(dir);
  const before = settings.get().taskRoot;
  assert.throws(() => settings.set({ taskRoot: '/' }), /cannot be the whole disk/);
  assert.throws(() => settings.set({ notesRoot: '/' }), /cannot be the whole disk/);
  assert.throws(() => settings.set({ taskRoot: path.join(dir, 'a\0b') }), /full path/);
  fs.writeFileSync(path.join(dir, 'a file'), 'x');
  assert.throws(() => settings.set({ notesRoot: path.join(dir, 'a file') }), /not a folder/);
  assert.equal(settings.get().taskRoot, before, 'a refused folder changes nothing');
  // One way of writing it, also for a folder that is not there yet.
  assert.equal(settings.set({ taskRoot: `${dir}/x/../sessions/` }).taskRoot, path.join(dir, 'sessions'));
  // A file that already holds the whole disk falls back to the default.
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ taskRoot: '/', notesRoot: '//' }));
  const loaded = new Settings(dir).get();
  assert.notEqual(loaded.taskRoot, '/');
  assert.equal(loaded.notesRoot, '');

  const tm = manager(t);
  const work = path.join(dir, 'Work');
  fs.mkdirSync(path.join(work, 'sub'), { recursive: true });
  assert.throws(() => tm.projects.save({ name: 'Disk', cwd: '/' }), /cannot be the whole disk/);
  assert.equal(tm.projects.save({ name: 'Slash', cwd: work + '/' }).cwd, work, 'files in it are seen as inside it');
  assert.equal(tm.projects.save({ name: 'Dots', cwd: `${work}/sub/..` }).cwd, work);
  // A conversation: a relative folder would be made wherever Olympus was started.
  const here = fs.readdirSync(process.cwd()).length;
  for (const cwd of ['abc', '~', './x', '~/y']) assert.throws(() => tm.create({ prompt: 'hello', cwd }), /must be a full path/, cwd);
  assert.throws(() => tm.create({ prompt: 'hello', cwd: '/' }), /cannot be the whole disk/);
  // Other folders of the wrong kind are passed over, not an error deep inside.
  assert.equal(tm.create({ prompt: 'hello', cwd: work, addDirs: 'not a list' }).cwd, work);
  assert.equal(fs.readdirSync(process.cwd()).length, here, 'nothing was made where the test was started');
  assert.equal(tm.create({ prompt: 'hello', cwd: work }).cwd, work);
});

test('a terminal for a folder that is gone starts at home and says so, instead of ending without a word', { skip: process.platform === 'win32' }, async (t) => {
  const { TerminalManager } = require('../src/main/terminals');
  const terms = new TerminalManager({ get: () => ({}) }, { update() {} });
  t.after(() => terms.closeAll());
  const gone = path.join(temp(t), 'moved away');
  let out = '';
  let ended = null;
  terms.on('data', (id, data) => { out += data; });
  terms.on('exit', (id, code) => { ended = code; });
  const info = await terms.create({ kind: 'shell', cwd: gone, cols: 1e9, rows: 'many' });
  assert.equal(info.cwd, os.homedir());
  await until(() => out.includes('is not there any more'), 4000);
  assert.ok(out.includes(gone));
  terms.write(info.id, 'echo alive-$((40+2))\n');
  await until(() => out.includes('alive-42'), 6000);
  assert.equal(ended, null, 'the shell is running');
  // What is no text is not written, and is nobody's error.
  for (const data of [undefined, null, 7, {}, ['x']]) terms.write(info.id, data);
  for (const size of [[0, 0], [1e9, 5], ['a', 'b'], [NaN, 3], [80.5, 24]]) terms.resize(info.id, ...size);
  // A relative folder is not looked for where Olympus was started.
  const relative = await terms.create({ kind: 'shell', cwd: 'somewhere' });
  assert.equal(relative.cwd, os.homedir());
  // One that is there is used as it is.
  const there = await terms.create({ kind: 'nonsense', cwd: os.tmpdir() });
  assert.equal(there.cwd, os.tmpdir());
  assert.equal(there.kind, 'shell');
});

// ---- What was held goes out only when released

test('a held message is not sent when the one written after it is taken back while the conversation waits for the folder', async (t) => {
  const tm = manager(t);
  const shared = temp(t);
  const a = tm.create({ prompt: 'slow one', cwd: shared });
  await working(a);
  const sa = last();
  tm.send(a.id, 'held one');
  await tm.stop(a.id);
  await until(() => a.status === 'stopped');
  // Another conversation works in the folder now, so what is written here has to wait for it.
  const b = tm.create({ prompt: 'slow two', cwd: shared });
  await working(b);
  tm.send(a.id, 'fresh one');
  assert.equal(a.status, 'queued');
  assert.deepEqual(a.pending.map((p) => p.text), ['fresh one', 'held one']);
  tm.removePending(a.id, a.pending[0].id);
  await until(() => b.status === 'done');
  await sleep(150);
  assert.ok(!sa.sent.includes('held one'), 'what was held went out on its own');
  assert.deepEqual(a.pending.map((p) => p.text), ['held one']);
  // Nothing of it may go by itself, so it does not wait for the folder either.
  assert.equal(a.status, 'stopped');
  assert.ok(!tm.queue.includes(a.id) && !a.queuedFor);
});

test('a held message is not sent when the one before it is taken back just as the turn ends', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  const s = last();
  tm.send(task.id, 'held one');
  await tm.stop(task.id);
  await until(() => task.status === 'stopped');
  tm.send(task.id, 'slow two');
  await working(task, 'slow two');
  tm.send(task.id, 'fresh one');
  assert.deepEqual(task.pending.map((p) => p.text), ['fresh one', 'held one']);
  // The turn ends and the fresh one is about to go: take it back right then.
  const take = (x) => { if (x.id === task.id && x.status === 'done' && x.pending.length === 2) { tm.off('task', take); tm.removePending(task.id, x.pending[0].id); } };
  tm.on('task', take);
  await until(() => task.status === 'done' && task.pending.length === 1);
  await sleep(150);
  assert.ok(!s.sent.includes('held one'), 'what was held went out on its own');
  assert.equal(task.status, 'done');
  assert.deepEqual(task.pending.map((p) => p.text), ['held one']);
  const e = tm.live.get(task.id);
  assert.ok(e?.idleTimer && e.idleSince, 'and the agent rests');
});

test('Send now on a held message that has to wait for the folder sends it first, before what is written after', async (t) => {
  const tm = manager(t);
  const shared = temp(t);
  const a = tm.create({ prompt: 'slow one', cwd: shared });
  await working(a);
  const sa = last();
  tm.send(a.id, 'held one');
  tm.send(a.id, 'held two');
  await tm.stop(a.id);
  await until(() => a.status === 'stopped');
  const b = tm.create({ prompt: 'slow two', cwd: shared });
  await working(b);
  tm.sendPendingNow(a.id, a.pending[1].id);
  assert.equal(a.status, 'queued');
  tm.send(a.id, 'written after');
  await until(() => b.status === 'done' && a.status === 'done' && sa.sent.includes('written after'));
  await sleep(150);
  assert.deepEqual(sa.sent, ['slow one', 'held two', 'written after']);
  assert.deepEqual(a.pending.map((p) => p.text), ['held one']);
  // Stop while a message sent now still waits for the folder holds it again.
  const c = tm.create({ prompt: 'slow three', cwd: shared });
  await working(c);
  tm.sendPendingNow(a.id, a.pending[0].id);
  assert.equal(a.status, 'queued');
  await tm.stop(a.id);
  assert.equal(a.status, 'stopped');
  await until(() => c.status === 'done');
  await sleep(150);
  assert.ok(!sa.sent.includes('held one'));
  assert.deepEqual(a.pending.map((p) => p.text), ['held one']);
});

test('a reply that ends while you are away is unread also when a held message is still in the queue', async (t) => {
  const tm = manager(t);
  tm.isAway = () => true;
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  tm.send(task.id, 'held one');
  await tm.stop(task.id);
  await until(() => task.status === 'stopped');
  tm.send(task.id, 'the other way');
  await until(() => task.status === 'done' && last().sent.includes('the other way'));
  assert.deepEqual(task.pending.map((p) => p.text), ['held one']);
  assert.ok(task.unreadReply, 'nothing goes on by itself, so this reply is the last one');
  assert.equal(tm.dockCount(), 1);
});

// ---- Requests from work in the background

const asks = (s, id) => { s.pending.set(id, async () => {}); s.emit('request', { id, kind: 'approval', tool: 'Bash', summary: 'make', detail: { command: 'make' } }); };

test('a turn the agent starts by itself while work in the background still asks is a turn like any other', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  const s = last();
  asks(s, 'r1');
  assert.equal(a.status, 'waiting');
  // Another command ended and Claude goes on, with the request still open.
  s.emit('turnStart');
  assert.ok(tm.turnInfo.has(a.id), 'a turn is going on');
  assert.equal(a.status, 'waiting');
  tm.respond(a.id, 'r1', { decision: 'allow' });
  assert.equal(a.status, 'running', 'at work: Stop reaches it and the folder stays taken');
  await tm.stop(a.id);
  assert.ok(['stopping', 'stopped'].includes(a.status), 'Stop reached it');
  await until(() => a.status === 'stopped' && !tm.turnInfo.has(a.id));
});

test('what work in the background asked can still be answered after the turn it was asked in', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  const s = last();
  // Asked between turns, then Claude goes on by itself and is done before you answer.
  asks(s, 'r1');
  s.emit('turnStart');
  s.emit('turnEnd', { isError: false });
  await until(() => !tm.turnInfo.has(a.id));
  assert.equal(a.status, 'waiting');
  assert.deepEqual(a.openRequests, ['r1']);
  tm.respond(a.id, 'r1', { decision: 'allow' });
  assert.equal(s.pending.size, 0, 'the agent has its answer');
  assert.equal(a.status, 'done');
  // Asked during your turn and not answered when it ends: the same, and what you wrote meanwhile goes after.
  tm.send(a.id, 'slow two');
  await working(a, 'slow two');
  asks(s, 'r2');
  await until(() => !tm.turnInfo.has(a.id));
  assert.equal(a.status, 'waiting');
  tm.send(a.id, 'three');
  tm.respond(a.id, 'r2', { decision: 'deny' });
  assert.equal(s.pending.size, 0);
  await until(() => a.status === 'done' && s.sent.includes('three'));
});

test('a request between turns on a conversation that waits for the folder never leaves it waiting with nothing to send', async (t) => {
  const tm = manager(t);
  const shared = temp(t);
  const a = tm.create({ prompt: 'one', cwd: shared });
  await until(() => a.status === 'done');
  const sa = last();
  const b = tm.create({ prompt: 'slow two', cwd: shared });
  await working(b);
  tm.send(a.id, 'second');
  assert.equal(a.status, 'queued');
  asks(sa, 'r1');
  assert.equal(a.status, 'waiting');
  tm.removePending(a.id, a.pending[0].id);   // taken back while it asks
  tm.respond(a.id, 'r1', { decision: 'allow' });
  assert.equal(a.status, 'stopped', 'not waiting for the folder with nothing to send');
  assert.ok(!tm.queue.includes(a.id) && !a.queuedFor);
  await until(() => b.status === 'done');
  // What is written next goes out.
  tm.send(a.id, 'third');
  await until(() => a.status === 'done' && sa.sent.includes('third'));
});

test('Stop on a request between turns, on a conversation that waits for the folder, also ends that waiting', async (t) => {
  const tm = manager(t);
  const shared = temp(t);
  const a = tm.create({ prompt: 'one', cwd: shared });
  await until(() => a.status === 'done');
  const sa = last();
  const b = tm.create({ prompt: 'slow two', cwd: shared });
  await working(b);
  tm.send(a.id, 'second');
  assert.equal(a.status, 'queued');
  asks(sa, 'r1');
  await tm.stop(a.id);
  assert.equal(sa.pending.size, 0, 'the request is declined');
  await until(() => b.status === 'done');
  await sleep(150);
  assert.ok(!sa.sent.includes('second'), 'Stop started the turn it was asked to hold');
  assert.equal(a.status, 'stopped');
  assert.ok(!tm.queue.includes(a.id) && !a.queuedFor);
  assert.deepEqual(a.pending.map((p) => p.text), ['second']);
  assert.ok(a.heldAt);
});

test('Stop on a request between turns holds what was written meanwhile', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  const s = last();
  asks(s, 'r1');
  tm.send(a.id, 'written meanwhile');
  await tm.stop(a.id);
  assert.equal(a.status, 'done');
  await sleep(150);
  assert.ok(!s.sent.includes('written meanwhile'), 'Stop sent what was waiting');
  assert.deepEqual(a.pending.map((p) => p.text), ['written meanwhile']);
  assert.ok(a.heldAt);
  // It goes when you send it.
  tm.sendPendingNow(a.id, a.pending[0].id);
  await until(() => a.status === 'done' && s.sent.includes('written meanwhile'));
});

test('a request between turns never leaves the conversation waiting, whatever the disk or the agent does', async (t) => {
  const tm = manager(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.status === 'done');
  const s = last();
  t.mock.method(console, 'error', () => {});
  // The answer cannot be written down (a full disk): the agent has it, and the conversation is as it was.
  asks(s, 'r1');
  tm.appendEvent = () => { throw new Error('ENOSPC'); };
  try { tm.respond(a.id, 'r1', { decision: 'allow' }); } catch { /* said in the window */ }
  delete tm.appendEvent;
  assert.equal(s.pending.size, 0, 'the agent has its answer');
  assert.equal(a.status, 'done');
  // The agent no longer has the request, and nobody said so: Stop still ends the waiting.
  asks(s, 'r2');
  s.pending.delete('r2');
  await tm.stop(a.id);
  assert.equal(a.status, 'done');
  assert.deepEqual(a.openRequests, []);
  tm.send(a.id, 'and on');
  await until(() => a.status === 'done' && s.sent.includes('and on'));
});

// ---- What the agent had not read

test('what was sent into a turn and not read when the agent process ends is said to be unread, before the turn ends', async () => {
  const claude = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [] }, { env: {} });
  const seen = [];
  claude.on('unread', (n) => seen.push(`unread ${n}`));
  claude.on('turnEnd', () => seen.push('turnEnd'));
  let exit;
  claude.query = { async* [Symbol.asyncIterator]() { await new Promise((r) => { exit = r; }); }, close() {} };
  const reading = claude.read();
  claude.send('slow work');
  claude.steer('an aside');
  const unread = claude.unread;
  exit();   // Claude Code is gone: a crash, or ended from outside
  await reading;
  assert.deepEqual(seen, ['unread 1', 'turnEnd']);
  assert.equal(unread, 1);

  const rpc = new Rpc();
  const s = await codex(rpc);
  const told = [];
  s.on('unread', (n) => told.push(`unread ${n}`));
  s.on('turnEnd', () => told.push('turnEnd'));
  await s.send('slow work');
  await s.steer('an aside');
  const before = s.unread;
  rpc.emit('exit', { code: null, error: 'codex app-server was ended by SIGKILL.' });
  assert.deepEqual(told, ['unread 1', 'turnEnd']);
  assert.equal(before, 1);
});

test('what the agent had not read comes back to the queue when Stop has to end the agent', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  await tm.steer(task.id, { turn: 1, text: 'also this' });
  const s = last();
  s.unread = 1;                    // as the sessions say it: sent into the turn and not read
  s.interrupt = async () => {};    // the agent does not answer Stop
  const real = global.setTimeout;
  let giveUp;
  global.setTimeout = (fn, ms, ...rest) => (ms === 15000 ? (giveUp = fn, { unref() {} }) : real(fn, ms, ...rest));
  try { await tm.stop(task.id); } finally { global.setTimeout = real; }
  assert.equal(task.status, 'stopping');
  giveUp();   // 15 seconds later
  assert.equal(task.status, 'stopped');
  assert.deepEqual(task.pending.map((p) => p.text), ['also this']);
  assert.ok(task.heldAt && task.pending[0].t <= task.heldAt, 'held, as written before Stop');
  assert.match(texts(tm, task.id, 'note').at(-1), /back in the queue/);
});

test('what the agent had not read when you quit is in the queue, held, when you come back', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  await tm.steer(task.id, { turn: 1, text: 'and that' });
  last().unread = 1;
  tm.stopAll();
  const again = tm.load();
  const back = again.tasks.get(task.id);
  assert.equal(back.status, 'stopped');
  assert.deepEqual(back.pending.map((p) => p.text), ['and that']);
  assert.ok(back.heldAt && back.pending[0].t <= back.heldAt);
  again.stopAll();
});

test('the start and the end of a long log are read in the same shapes as the whole of it', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  tm.stopAll();
  const file = path.join(tm.dir, task.id, 'events.jsonl');
  const line = (ev) => JSON.stringify(ev) + '\n';
  // Too long to read whole, with events of an older version at its end.
  fs.appendFileSync(file, Array.from({ length: 300 }, (_, i) => line({ kind: 'tool_result', id: 'x', text: 'y'.repeat(4000), seq: 100 + i })).join('')
    + line({ kind: 7, text: 'no kind of event', seq: 500 }) + line({ kind: 'user', text: 123, files: 'a.txt', seq: 501 }));
  assert.ok(fs.statSync(file).size > (64 + 1024) * 1024);
  const events = tm.eventsAround(task.id);
  assert.ok(events.length < 300, 'only the two ends');
  assert.ok(events.every((e) => typeof e.kind === 'string'));
  assert.deepEqual({ kind: events.at(-1).kind, text: events.at(-1).text, files: events.at(-1).files }, { kind: 'user', text: '123', files: undefined });
  // The card of the conversation is still written from it.
  assert.doesNotThrow(() => require('../src/main/session-cards').digest(task, events));
});

test('the traffic watcher of the Live view gives back its pseudo-terminals, and a new terminal does not end it', { skip: process.platform !== 'darwin' }, async (t) => {
  const { Traffic } = require('../src/main/live');
  const { TerminalManager } = require('../src/main/terminals');
  const { execFileSync } = require('child_process');
  const held = () => execFileSync('lsof', ['-p', String(process.pid)], { encoding: 'utf8', maxBuffer: 16 * 1048576 }).split('\n').filter((l) => /\/dev\/ptmx|\/dev\/ttys|revoked/.test(l)).length;
  const terms = new TerminalManager({ get: () => ({}) }, { update() {} });
  const traffic = new Traffic();
  t.after(() => { traffic.stop(); terms.closeAll(); });
  const before = held();
  // Opened and left a few times, as the Live view is: each time everything is given back.
  for (let i = 0; i < 3; i++) {
    traffic.start();
    assert.ok(traffic.proc, 'nettop was started');
    await sleep(250);
    traffic.stop();
    await until(() => held() <= before, 6000);
  }
  // While it runs, a terminal is opened: its end is not one of the spare ones.
  traffic.start();
  let ended = false;
  let heard = 0;
  traffic.proc.onExit(() => { ended = true; });
  traffic.proc.onData(() => { heard++; });
  await sleep(300);
  const info = await terms.create({ kind: 'shell', cwd: os.tmpdir() });
  const was = heard;
  await until(() => heard > was, 5000);   // it goes on reporting
  assert.equal(ended, false);
  terms.close(info.id);
  traffic.stop();
  await until(() => held() <= before, 6000);
});

test('a saved conversation with fields of the wrong kind is brought into shape at the start, and goes on', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  tm.stopAll();
  const file = path.join(tm.dir, task.id, 'task.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  // As a record edited by hand or written by another version might be. What is not known is kept.
  fs.writeFileSync(file, JSON.stringify({ ...saved, status: {}, addDirs: 'none', worktree: 'w', updatedAt: 'now', createdAt: null, turns: 'many', seq: '7', costUsd: {}, inputTokens: 'lots',
    heldAt: 'then', error: { message: 'x' }, finished: 'yes', pending: 'no', openRequests: 'y', fromTheFuture: { keep: 'me' } }));
  t.mock.method(console, 'error', () => {});
  const again = tm.load();
  const back = again.get(task.id);
  assert.equal(back.status, 'stopped');
  assert.deepEqual([back.addDirs, back.worktree, back.pending, back.openRequests, back.error, back.finished, back.heldAt], [[], null, [], [], null, undefined, undefined]);
  for (const k of ['updatedAt', 'createdAt', 'turns', 'seq', 'costUsd', 'inputTokens']) assert.ok(Number.isFinite(back[k]), k);
  assert.doesNotThrow(() => JSON.stringify(again.list()));
  assert.ok(again.list().every((x) => typeof x.status === 'string'));
  // It can be written to and answers, and what this version does not know is still in its file.
  again.send(task.id, 'two');
  await until(() => again.get(task.id).status === 'done');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).fromTheFuture, { keep: 'me' });
  // A status of a later version is nothing this one can be at work on.
  again.stopAll();
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), status: 'hibernating' }));
  assert.equal(tm.load().get(task.id).status, 'stopped');
});

test('a long log that begins with one very long message still has its beginning', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  tm.stopAll();
  const file = path.join(tm.dir, task.id, 'events.jsonl');
  const line = (ev) => JSON.stringify(ev) + '\n';
  // A first message with a large paste, longer than the 64 KB read of the start, in a log too long to read whole.
  fs.writeFileSync(file, line({ kind: 'user', text: 'the paste: ' + 'p'.repeat(100 * 1024), seq: 1 })
    + Array.from({ length: 300 }, (_, i) => line({ kind: 'tool_result', id: 'x', text: 'y'.repeat(4000), seq: 2 + i })).join('')
    + line({ kind: 'text', text: 'the last reply', seq: 400 }));
  assert.ok(fs.statSync(file).size > (64 + 1024) * 1024);
  const events = tm.eventsAround(task.id);
  assert.ok(events[0].text.startsWith('the paste: '), 'the first message is there: ' + JSON.stringify(events[0]).slice(0, 120) + ' of ' + events.length);
  assert.equal(events.at(-1).text, 'the last reply');
  // And one that ends with a reply longer than the megabyte read of its end.
  fs.writeFileSync(file, line({ kind: 'user', text: 'short question', seq: 1 })
    + Array.from({ length: 40 }, (_, i) => line({ kind: 'tool_result', id: 'x', text: 'y'.repeat(4000), seq: 2 + i })).join('')
    + line({ kind: 'text', text: 'a very long reply ' + 'r'.repeat(1100 * 1024), seq: 400 }));
  const whole = tm.eventsAround(task.id);
  assert.equal(whole[0].text, 'short question');
  assert.ok(whole.at(-1).text.startsWith('a very long reply '));
});

test('an agent that tries its API again is shown as trying while that lasts, and it is no part of the conversation', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  const updates = [];
  tm.on('task', (x) => { if (x.id === task.id) updates.push(x.retrying ? `${x.retrying.attempt}/${x.retrying.max}` : '-'); });
  const before = tm.events(task.id).length;
  last().emit('event', { kind: 'retry', attempt: 1, max: 10, status: 0, delayMs: 500 });
  last().emit('event', { kind: 'retry', attempt: 2, max: 10, status: 529, delayMs: 1000 });
  assert.deepEqual(task.retrying, { attempt: 2, max: 10, status: 529 });
  assert.equal(tm.events(task.id).length, before, 'not in the log');
  assert.deepEqual(updates.slice(0, 2), ['1/10', '2/10'], 'the window is told');
  // The reply comes after all: it is no longer trying.
  await until(() => task.status === 'done');
  assert.equal(task.retrying, undefined);
  assert.ok(updates.includes('-'));
  // Stopped while trying: nothing of it is left either, nor after a restart.
  const again = tm.create({ prompt: 'slow two' });
  await working(again);
  last().emit('event', { kind: 'retry', attempt: 4, max: 10, status: 0, delayMs: 4000 });
  assert.ok(again.retrying);
  tm.stop(again.id);
  await until(() => again.status === 'stopped');
  assert.equal(again.retrying, undefined);
  assert.ok(!fs.readFileSync(path.join(tm.dir, again.id, 'task.json'), 'utf8').includes('retrying'));
});

test('trying again is no longer said once the agent is heard again, or some time after the try it announced', async (t) => {
  const tm = manager(t);
  tm.retryShownMs = 150;
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  const before = tm.events(task.id).length;
  // Codex hears from its API again: a message has begun, with nothing of it to show yet.
  last().emit('event', { kind: 'retry', attempt: 1, max: 5, status: 502 });
  assert.ok(task.retrying);
  last().emit('event', { kind: 'alive' });
  assert.equal(task.retrying, undefined);
  assert.equal(tm.events(task.id).length, before, 'neither is part of the conversation');
  // Claude says nothing when a try gets through: after the wait it announced and a while more, it is not shown as trying.
  last().emit('event', { kind: 'retry', attempt: 2, max: 10, status: 529, delayMs: 100 });
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(task.retrying, 'still within the wait it announced');
  await until(() => !task.retrying, 2000);
  // Each new try starts the time again.
  last().emit('event', { kind: 'retry', attempt: 3, max: 10, status: 529, delayMs: 0 });
  await new Promise((r) => setTimeout(r, 100));
  last().emit('event', { kind: 'retry', attempt: 4, max: 10, status: 529, delayMs: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(task.retrying, { attempt: 4, max: 10, status: 529 });
  await until(() => task.status === 'done', 8000);
  // What Codex says while it reconnects: the count from its words, the answer of the API from beside them.
  const { CodexMapper } = require('../src/main/sessions/codex-session');
  const retry = (error) => new CodexMapper().notification('error', { willRetry: true, error })[0];
  assert.deepEqual(retry({ message: 'Reconnecting... 2/5', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } }, additionalDetails: 'unexpected status 502 Bad Gateway' }), { kind: 'retry', attempt: 2, max: 5, status: 502 });
  assert.deepEqual(retry({ message: 'Reconnecting... 1/5', additionalDetails: 'unexpected status 429 Too Many Requests: slow down' }), { kind: 'retry', attempt: 1, max: 5, status: 429 });
  assert.deepEqual(retry({ message: 'Reconnecting... 3/5', codexErrorInfo: 'other' }), { kind: 'retry', attempt: 3, max: 5, status: 0 });
  // Numbers that are no count, and a message made to be slow to read.
  assert.deepEqual(retry({ message: 'stream closed at https://10.0.0.1/2024/v1' }), { kind: 'retry', attempt: 0, max: 0, status: 0 });
  const began = Date.now();
  retry({ message: '1'.repeat(200000) });
  retry({ message: 'Reconnecting ' + '1 / '.repeat(50000), additionalDetails: 'status '.repeat(50000) });
  assert.ok(Date.now() - began < 500, `took ${Date.now() - began} ms`);
});

test('what the second look at the day\'s fixes found: an unknown count stays unknown, trying again is forgotten with the agent', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  // The agent tries its API again, and is ended before it says more: nothing of it is left for the next turn.
  last().emit('event', { kind: 'retry', attempt: 3, max: 10, status: 529, delayMs: 2000 });
  assert.ok(task.retrying);
  tm.closeSession(task.id);
  assert.equal(task.retrying, undefined, 'gone with the agent that was trying');
  assert.ok(!fs.readFileSync(path.join(tm.dir, task.id, 'task.json'), 'utf8').includes('retrying'));
  tm.stopAll();
  // A count of cached tokens that is not known (null) is not none (0) after a restart.
  const file = path.join(tm.dir, task.id, 'task.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...saved, cachedInputTokens: null, inputTokens: 'many' }));
  t.mock.method(console, 'error', () => {});
  const again = tm.load();
  assert.equal(again.get(task.id).cachedInputTokens, null);
  assert.equal(again.get(task.id).inputTokens, 0);
  fs.writeFileSync(file, JSON.stringify({ ...saved, cachedInputTokens: 'x' }));
  assert.equal(tm.load().get(task.id).cachedInputTokens, null, 'anything that is no number is not known');
  // The copy of a damaged index is as private as the index.
  const { keepAsItWas } = require('../src/main/files');
  const index = path.join(tm.dir, 'private.json');
  fs.writeFileSync(index, '[1]', { mode: 0o600 });
  keepAsItWas(index);
  const copy = fs.readdirSync(tm.dir).find((n) => n.startsWith('private.json.damaged-'));
  assert.equal(fs.statSync(path.join(tm.dir, copy)).mode & 0o777, 0o600);
});

test('a first message with a large paste is still the first, also after a short note, without reading the whole log', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  tm.stopAll();
  const file = path.join(tm.dir, task.id, 'events.jsonl');
  const line = (ev) => JSON.stringify(ev) + '\n';
  // A note first (as a queued or worktree conversation has), then the paste, with a character of three
  // bytes just where the first read ends, then a long log.
  const paste = 'the paste: ' + '中'.repeat(40 * 1024);   // 120 KB
  fs.writeFileSync(file, line({ kind: 'note', text: 'Queued behind another conversation.', seq: 1 }) + line({ kind: 'user', text: paste, seq: 2 })
    + Array.from({ length: 600 }, (_, i) => line({ kind: 'tool_result', id: 'x', text: 'y'.repeat(4000), seq: 3 + i })).join('')
    + line({ kind: 'user', text: 'a later question', seq: 700 }) + line({ kind: 'text', text: 'the last reply', seq: 701 }));
  assert.ok(fs.statSync(file).size > 2 * (64 + 1024) * 1024);
  let read = 0;
  const readSync = fs.readSync;
  t.mock.method(fs, 'readSync', (...args) => { const n = readSync(...args); read += n; return n; });
  const events = tm.eventsAround(task.id);
  const first = events.find((e) => e.kind === 'user');
  assert.equal(first.text, paste, 'the first message, whole and with every character');
  assert.equal(events.at(-1).text, 'the last reply');
  assert.ok(read < 2 * 1024 * 1024, `only its two ends were read: ${read} bytes of ${fs.statSync(file).size}`);
});

test('a question of work in the background is taken back when that work has ended without a word', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  const session = last();
  // Between turns, work in the background asks; the conversation waits for you.
  session.pending = new Map([['r1', {}]]);
  session.cancelPending = (why) => { session.cancelled = why; session.pending.clear(); };
  session.emit('background', ['a subagent']);
  session.emit('request', { id: 'r1', requestKind: 'approval', title: 'Run a command?' });
  await until(() => task.status === 'waiting');
  assert.deepEqual(task.openRequests, ['r1']);
  // The list is empty, but the agent does not say that nothing at all is left (Codex never does; Claude
  // has work it does not list): what asked may still wait, and the question stays.
  session.emit('background', []);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(task.status, 'waiting');
  assert.deepEqual(task.openRequests, ['r1']);
  session.emit('background', ['a subagent']);
  // The agent ends that work and says only that none is left. Nobody waits for the answer any more.
  session.emit('background', [], true);
  await until(() => task.status === 'done');
  assert.deepEqual(task.openRequests, []);
  assert.match(session.cancelled, /has ended/);
  assert.equal(task.background, undefined);
  // While work in the background goes on, the question stays.
  session.pending = new Map([['r2', {}]]);
  session.emit('background', ['another one']);
  session.emit('request', { id: 'r2', requestKind: 'approval', title: 'Again?' });
  await until(() => task.status === 'waiting');
  session.emit('background', ['another one', 'and a second']);
  assert.equal(task.status, 'waiting');
  assert.deepEqual(task.openRequests, ['r2']);
  session.emit('background', [], true);
  await until(() => task.status === 'done');
  // Asked during a turn, and the work that asked ended in the same turn: the turn's end does not leave
  // the conversation waiting for you.
  tm.send(task.id, 'slow two');
  await working(task, 'slow two');
  const again = last();
  again.pending = new Map([['r3', {}]]);
  again.cancelPending = (why) => { again.cancelled = why; again.pending.clear(); };
  again.emit('background', ['a third']);
  again.emit('request', { id: 'r3', requestKind: 'approval', title: 'Once more?' });
  await until(() => task.status === 'waiting');
  again.emit('background', [], true);
  assert.deepEqual(task.openRequests, ['r3'], 'not while the turn goes on: the agent itself may still take it back');
  await until(() => task.status === 'done', 8000);
  assert.deepEqual(task.openRequests, []);
  assert.match(again.cancelled, /has ended/);
});

test('what an agent says went wrong is shown as words: no page of markup, nothing of sixty thousand characters', async (t) => {
  const { readable } = require('../src/main/tasks');
  const page = '<!doctype html><html><head><title>502 Bad\n Gateway</title></head><body>' + '<p>The gateway is not well.</p>'.repeat(2000) + '</body></html>';
  assert.equal(readable('unexpected status 502 Bad Gateway: ' + page), 'unexpected status 502 Bad Gateway: (an error page: 502 Bad Gateway)');
  assert.equal(readable('<HTML><body>no title</body></html>'), '(an error page)');
  assert.equal(readable('API Error: Request rejected (429) · This request would exceed your rate limit.'), 'API Error: Request rejected (429) · This request would exceed your rate limit.');
  assert.equal(readable('compare List<T> with x<y and Q&A'), 'compare List<T> with x<y and Q&A', 'only a page is taken for a page');
  // A sentence about a page is no page.
  const about = 'Could not parse index.html: expected <html> at line 1, found <body>. Fix the file and run again.';
  assert.equal(readable(about), about);
  assert.equal(readable('expected <!DOCTYPE html> first'), 'expected <!DOCTYPE html> first');
  assert.equal(readable('502: <html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body><center><h1>502 Bad Gateway</h1></center></body></html>'), '502: (an error page: 502 Bad Gateway)');
  assert.equal(readable('<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title lang="en">Sign in</title></head></html>'), '(an error page: Sign in)');
  const long = readable('e'.repeat(70000));
  assert.ok(long.length < 2100 && long.endsWith('(68,000 more characters)'));
  assert.equal(readable(long), long, 'what was shortened is not cut again');
  // A long text that merely ends as a shortened one does is cut like any other.
  assert.ok(readable('x'.repeat(500000) + '… (1 more characters)').length < 2100);
  // A page as it comes inside a quoted string (its line breaks written out), and pages that begin otherwise.
  assert.equal(readable('unexpected: ' + JSON.stringify('<html>\n<head><title>502 Bad Gateway</title></head>\n<body>x</body></html>')), 'unexpected: " (an error page: 502 Bad Gateway)');
  assert.equal(readable('503 <html><h1>Service Unavailable</h1></html>'), '503 (an error page)');
  assert.equal(readable('<!DOCTYPE html><style>a{}</style><title>Oops</title>'), '(an error page: Oops)');
  // A page made to be slow to read: this runs in the main process.
  const began = Date.now();
  for (const hostile of ['<html><head>' + '<title '.repeat(100000), '<html><head><title>' + 'x'.repeat(500000), '<html '.repeat(100000), '<!doctype html' + ' '.repeat(300000), '<html>' + ' '.repeat(300000) + 'x']) readable(hostile);
  assert.ok(Date.now() - began < 1000, `a hostile page took ${Date.now() - began} ms`);
  assert.equal(readable(undefined), '');
  assert.equal(readable(42), '42');
  // In a conversation: the error line and what the list shows.
  const tm = manager(t);
  const task = tm.create({ prompt: 'slow one' });
  await working(task);
  last().emit('event', { kind: 'error', text: 'unexpected status 502 Bad Gateway: ' + page });
  last().turnActive = false;
  last().emit('turnEnd', { isError: true, text: 'unexpected status 502 Bad Gateway: ' + page });
  await until(() => task.status === 'failed');
  assert.equal(task.error, 'unexpected status 502 Bad Gateway: (an error page: 502 Bad Gateway)');
  assert.ok(tm.events(task.id).every((e) => String(e.text || '').length < 3000));
});

test('Codex ending while a message is being sent into its turn still holds the queue and says that it failed', async (t) => {
  const dir = temp(t);
  const rpcs = [];
  const make = () => {
    const rpc = new Rpc();
    const call = rpc.call.bind(rpc);
    rpc.call = (method, params) => {
      const answer = call(method, params);
      return method === 'turn/steer' ? new Promise((_, reject) => { rpc.refuse = reject; }) : answer;
    };
    rpcs.push(rpc);
    return rpc;
  };
  const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, defaultAutonomy: 'ask', idleMinutes: 30 }) },
    { sessionFactory: (task) => new CodexSession(task, { bin: 'codex', env: {}, rpcFactory: make }) });
  t.after(() => tm.stopAll());
  const attention = [];
  tm.on('attention', (_task, kind) => attention.push(kind));
  const task = tm.create({ prompt: 'one', agent: 'codex' });
  await until(() => rpcs[0]?.of('turn/start').length === 1 && task.status === 'running');
  await tm.turnInfo.get(task.id).ready;
  tm.send(task.id, 'queued before');
  const steering = assert.rejects(tm.steer(task.id, { turn: 1, text: 'also this' }), /gone/);
  await until(() => rpcs[0].refuse);
  // As codex-rpc.js does it: what waits for an answer is refused, then the end is told.
  rpcs[0].refuse(new Error('gone'));
  rpcs[0].emit('exit', { error: 'gone' });
  await steering;
  await until(() => task.status === 'failed');
  assert.equal(task.error, 'gone');
  assert.deepEqual(attention, ['failed']);
  assert.equal(tm.live.has(task.id), false);
  assert.ok(tm.isHeld(task, task.pending[0]), 'what waited is held');
  tm.send(task.id, 'written after');
  await until(() => rpcs[1]?.of('turn/start').length === 1);
  assert.match(rpcs[1].of('turn/start')[0].input[0].text, /written after/);
  assert.deepEqual(task.pending.map((m) => m.text), ['queued before']);
});

test('an agent that ends while it asks between turns holds what waits in the queue', async (t) => {
  const tm = manager(t);
  const task = tm.create({ prompt: 'one' });
  await until(() => task.status === 'done');
  last().emit('request', { id: 'r', kind: 'approval', tool: 'Bash', summary: 'x' });
  tm.send(task.id, 'queued before');
  assert.equal(task.status, 'waiting');
  last().emit('exit', { error: 'gone' });
  assert.equal(task.status, 'failed');
  assert.ok(tm.isHeld(task, task.pending[0]));
});
