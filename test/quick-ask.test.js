const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { QuickAsk } = require('../src/main/quick-ask');
const { runCodex } = require('../src/main/ephemeral');
const { TaskManager } = require('../src/main/tasks');
const fake = require('./fixtures/fake-session');

function setup(t, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-ask-test-'));
  const taskRoot = path.join(root, 'folders');
  const settings = { get: () => ({ taskRoot, maxParallel: 1, idleMinutes: 10 }) };
  const load = () => new TaskManager(root, settings, { sessionFactory: fake.createSession });
  const tm = load();
  const quick = new QuickAsk(tm, settings, run);
  t.after(() => { quick.discard(); tm.stopAll(); fs.rmSync(root, { recursive: true, force: true }); });
  return { quick, tm, taskRoot, load };
}

test('temporary questions stay out of the task, event, card and memory paths', async t => {
  const prompts = [];
  const { quick, tm, taskRoot } = setup(t, async (agent, prompt) => { prompts.push(prompt); return 'reply ' + prompts.length; });
  tm.projects.save({ name: 'A', instructions: 'private instructions' });
  const changes = [];
  for (const name of ['task', 'event', 'remembered']) tm.on(name, () => changes.push(name));
  await quick.ask('claude', 'first question');
  await assert.rejects(quick.ask('codex', 'second'), /provider/);
  await quick.ask('claude', 'then what?');
  assert.equal(prompts[0], 'first question');
  assert.match(prompts[1], /first question.*reply 1/s);
  assert.doesNotMatch(prompts[1], /private instructions/);
  quick.discard();
  assert.throws(() => quick.save(), /answer/);
  await quick.ask('codex', 'unrelated');
  assert.equal(prompts[2], 'unrelated');
  assert.deepEqual(changes, []);
  assert.deepEqual(tm.list(), []);
  assert.deepEqual(fs.readdirSync(tm.dir), []);
  assert.equal(fs.existsSync(taskRoot), false);
});

test('discard rejects a late reply without disturbing a new request', async t => {
  const pending = [];
  const { quick, tm } = setup(t, (_agent, _prompt, signal) => new Promise(resolve => pending.push({ resolve, signal })));
  const first = quick.ask('codex', 'old');
  await assert.rejects(quick.ask('codex', 'duplicate'), /in progress/);
  assert.throws(() => quick.save(), /answer/);
  quick.discard();
  assert.ok(pending[0].signal.aborted);
  const second = quick.ask('claude', 'new');
  pending[0].resolve('discard this');
  await assert.rejects(first, /aborted/);
  assert.throws(() => quick.save(), /answer/);
  pending[1].resolve('keep this');
  await second;
  const id = quick.save();
  assert.deepEqual(tm.events(id).map(e => e.text), ['new', 'keep this']);
});

test('save is explicit, retryable, project-free, and restores context on the next normal message only', async t => {
  const { quick, tm, load, taskRoot } = setup(t, async (_agent, prompt) => prompt.endsWith('second') ? 'two' : 'one');
  await quick.ask('codex', 'first');
  await quick.ask('codex', 'second');
  fs.writeFileSync(taskRoot, 'blocks folder creation');
  assert.throws(() => quick.save());
  assert.equal(tm.list().length, 0);
  fs.unlinkSync(taskRoot);
  const id = quick.save();
  assert.throws(() => quick.save(), /answer/);
  const restored = load();
  const record = restored.get(id);
  assert.equal(record.agent, 'codex');
  assert.equal(record.projectId, null);
  assert.equal(record.sessionId, null);
  assert.equal(record.status, 'done');
  assert.equal(record.turns, 2);
  assert.equal(restored.live.size, 0);
  assert.deepEqual(restored.events(id).map(e => [e.seq, e.text]), [[1,'first'], [2,'one'], [3,'second'], [4,'two']]);
  const follow = async text => {
    restored.send(id, text);
    for (let i = 0; i < 200 && record.status !== 'done'; i++) await new Promise(r => setTimeout(r, 15));
    assert.equal(record.status, 'done');
    return restored.live.get(id).session.sent.at(-1);
  };
  try {
    assert.match(await follow('third'), /first.*one.*second.*two.*third/s);
    assert.equal(await follow('fourth'), 'fourth');
    assert.deepEqual(restored.events(id).filter(e => e.kind === 'user').map(e => e.text), ['first','second','third','fourth']);
  } finally { restored.stopAll(); }
});

test('Codex must confirm ephemeral mode before the question can be sent', async () => {
  for (const ephemeral of [false, true]) {
    const calls = [];
    const rpc = Object.assign(new EventEmitter(), {
      initialize: async () => {}, close() { this.closed = true; },
      async call(method, params) {
        calls.push(method);
        if (method === 'thread/start') {
          assert.equal(params.ephemeral, true);
          assert.deepEqual(params.environments, []);
          assert.equal(params.sandbox, 'read-only');
          assert.ok(!JSON.stringify(params).includes('my question'));
          return { thread: { id: 't', ephemeral } };
        }
        assert.equal(params.input[0].text, 'my question');
        assert.ok(!params.outputSchema);
        this.emit('notification','item/completed',{ item: { type: 'agentMessage', text: 'Hello' } });
        this.emit('notification','turn/completed',{ turn: { status: 'completed' } });
      },
    });
    const answer = runCodex('my question', { bin: 'codex', system: 'Answer', isolated: true, rpcFactory: () => rpc });
    if (ephemeral) assert.equal(await answer, 'Hello');
    else await assert.rejects(answer, /temporary thread/);
    assert.equal(calls.includes('turn/start'), ephemeral);
    assert.ok(rpc.closed);
  }
});
