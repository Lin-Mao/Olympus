const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { TaskManager } = require('../src/main/tasks');
const { SessionCards, digest, parseCard, smallCodexModel, runCodex } = require('../src/main/session-cards');
const fake = require('./fixtures/fake-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(10); }
  throw new Error('timed out waiting');
}
const reply = (goal, title = '') => JSON.stringify({ title, goal, progress: 'Working', next: '' });
const naming = (prompt) => prompt.includes('The agent has not answered yet.');
// run answers card requests; name answers the request for a title when a session starts.
function setup(run, extra = {}, name = async () => reply('x')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-cards-'));
  const data = { taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, defaultAutonomy: 'read', idleMinutes: 30, sessionCards: true, ...extra };
  const settings = { get: () => ({ ...data }) };
  const tm = new TaskManager(dir, settings, { sessionFactory: fake.createSession });
  return { dir, settings, tm, cards: new SessionCards({ tasks: tm, settings, run: (agent, prompt, signal) => (naming(prompt) ? name : run)(agent, prompt, signal), settleMs: 60 }) };
}

test('a finished turn gets a card, which is saved without moving the session up the list', async () => {
  const prompts = [];
  const { dir, settings, tm } = setup(async (agent, prompt) => { prompts.push([agent, prompt]); return reply('Add a cache'); });
  const t = tm.create({ prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done' && tm.get(t.id).context);
  const before = tm.get(t.id).updatedAt;
  await until(() => tm.get(t.id).card);
  assert.strictEqual(tm.get(t.id).card.goal, 'Add a cache');
  assert.strictEqual(tm.get(t.id).card.turn, 1);
  assert.strictEqual(tm.get(t.id).updatedAt, before);
  assert.strictEqual(prompts.length, 1);
  assert.strictEqual(prompts[0][0], 'claude');
  assert.match(prompts[0][1], /Reply to: hello/);
  assert.strictEqual(new TaskManager(dir, settings).get(t.id).card.goal, 'Add a cache');
});

test('messages that follow right away share one card', async () => {
  let calls = 0;
  const { tm } = setup(async () => reply(`card ${++calls}`));
  const t = tm.create({ prompt: 'one' });
  tm.send(t.id, 'two');
  await until(() => tm.get(t.id).card);
  await sleep(150);
  assert.strictEqual(calls, 1);
  assert.strictEqual(tm.get(t.id).card.turn, 2);
});

test('turned off, cards are only written on request', async () => {
  let calls = 0;
  const { tm, cards } = setup(async () => { calls++; return reply('By hand'); }, { sessionCards: false });
  const t = tm.create({ prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  await sleep(150);
  assert.strictEqual(calls, 0);
  await Promise.all([cards.refresh(t.id), cards.refresh(t.id)]);
  assert.strictEqual(calls, 1);
  assert.strictEqual(tm.get(t.id).card.goal, 'By hand');
});

test('an error keeps the old card and pauses automatic cards, not manual ones', async (c) => {
  c.mock.method(console, 'error', () => {});
  let calls = 0; let fail = false;
  const { tm, cards } = setup(async () => { calls++; if (fail) throw new Error('limit reached'); return reply(`card ${calls}`); });
  const t = tm.create({ prompt: 'one' });
  await until(() => tm.get(t.id).card);
  fail = true;
  tm.send(t.id, 'two');
  await until(() => calls === 2);
  await sleep(20);
  assert.strictEqual(tm.get(t.id).card.goal, 'card 1');
  tm.send(t.id, 'three');
  await until(() => tm.get(t.id).turns === 3 && tm.get(t.id).status === 'done');
  await sleep(150);
  assert.strictEqual(calls, 2);
  await assert.rejects(cards.refresh(t.id), /limit reached/);
  fail = false;
  await cards.refresh(t.id);
  assert.strictEqual(tm.get(t.id).card.turn, 3);
});

test('a session deleted while its card is being written stays deleted', async () => {
  let finish;
  const { tm, cards } = setup(() => new Promise((r) => { finish = r; }), { sessionCards: false });
  const t = tm.create({ prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const job = cards.refresh(t.id);
  await until(() => finish);
  tm.remove(t.id);
  finish(reply('Gone'));
  assert.strictEqual(await job, null);
  assert.ok(!fs.existsSync(path.join(tm.dir, t.id)));
});

test('the excerpt stays small and keeps what matters in a long session', () => {
  const events = [{ kind: 'user', text: 'Build the importer' }];
  for (let i = 0; i < 200; i++) events.push({ kind: 'text', text: 'x'.repeat(5000) }, { kind: 'user', text: `step ${i} ${'y'.repeat(3000)}` });
  events.push({ kind: 'tool', id: 1, name: 'Edit', summary: 'src/a.js' }, { kind: 'file_change', changes: [{ path: 'src/b.js' }] });
  events.push({ kind: 'text', text: `${'z'.repeat(9000)} Which format do you want?` });
  const text = digest({ title: 'Importer', status: 'done' }, events);
  assert.ok(text.length < 9000, String(text.length));
  for (const part of ['Build the importer', 'step 199', 'src/a.js', 'src/b.js', 'Which format do you want?']) assert.ok(text.includes(part), part);
  assert.ok(!text.includes('step 100 '));
  assert.strictEqual(digest({ title: 'x', status: 'failed' }, [{ kind: 'user', text: 'hi' }, { kind: 'error', text: 'no CLI' }]), null);
});

test('card replies are checked and trimmed', () => {
  assert.deepStrictEqual(parseCard('```json\n{"goal":" a\\n b ","progress":"c","next":null}\n```'), { title: '', goal: 'a b', progress: 'c', next: '' });
  assert.strictEqual(parseCard(JSON.stringify({ goal: 'g'.repeat(500), progress: '', next: '' })).goal.length, 160);
  for (const bad of ['', 'Sorry, no.', '{"goal":""}', '{oops}']) assert.throws(() => parseCard(bad), /did not return/);
});

test('Codex cards use a small current model in a thread that is not saved', async () => {
  const models = [{ id: 'gpt-6.3-astra', description: 'Best' }, { id: 'gpt-5.6-luna', description: 'Legacy fast model' }, { id: 'gpt-6-luna', description: 'Fast', efforts: ['low'] }];
  assert.strictEqual(smallCodexModel(models).id, 'gpt-6-luna');
  assert.strictEqual(smallCodexModel([models[0]]), null);
  const calls = [];
  const rpc = new EventEmitter();
  Object.assign(rpc, {
    initialize: async () => {}, close: () => { rpc.closed = true; }, replyError: () => {},
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'turn/start') setImmediate(() => {
        rpc.emit('notification', 'item/completed', { item: { type: 'agentMessage', text: reply('Ship it') } });
        rpc.emit('notification', 'turn/completed', { turn: { status: 'completed' } });
      });
      return { thread: { id: 'th' } };
    },
  });
  assert.strictEqual(parseCard(await runCodex('excerpt', { bin: 'codex', models, rpcFactory: () => rpc })).goal, 'Ship it');
  assert.ok(rpc.closed);
  const [, start] = calls.find(([m]) => m === 'thread/start');
  assert.deepStrictEqual([start.model, start.ephemeral, start.sandbox, start.approvalPolicy], ['gpt-6-luna', true, 'read-only', 'never']);
});

test('a session is named while its first turn runs, and the card may rename it later', async () => {
  const asked = [];
  let title = 'Sidebar search';
  const { dir, settings, tm } = setup(async (_a, prompt) => { asked.push(prompt); return reply('Goal', title); }, {}, async (_a, prompt) => { asked.push(prompt); return reply('Goal', 'Search speed'); });
  const seen = [];
  tm.on('task', (t) => { if (seen.at(-1) !== t.title) seen.push(t.title); });
  const t = tm.create({ prompt: '能不能帮我看看侧栏搜索为什么这么慢？' });
  assert.strictEqual(tm.get(t.id).title, '看看侧栏搜索为什么这么慢');
  await until(() => tm.get(t.id).card);
  assert.deepStrictEqual(seen, ['看看侧栏搜索为什么这么慢', 'Search speed', 'Sidebar search']);
  assert.match(asked[0], /能不能帮我看看侧栏搜索/);
  assert.match(asked[1], /Current title: Search speed/);
  assert.strictEqual(asked.length, 2);
  title = '';   // nothing usable: keep the one it has
  tm.send(t.id, 'next');
  await until(() => tm.get(t.id).card.turn === 2);
  assert.strictEqual(asked.length, 3);
  assert.strictEqual(new TaskManager(dir, settings).get(t.id).title, 'Sidebar search');
});

test('a title the user wrote is never replaced', async () => {
  let named = 0;
  const { tm } = setup(async () => reply('Goal', 'From the model'), {}, async () => { named++; return reply('Goal', 'From the model'); });
  const mine = tm.create({ prompt: 'hello', title: 'My title' });
  await until(() => tm.get(mine.id).card);
  assert.strictEqual(named, 0);
  assert.strictEqual(tm.get(mine.id).title, 'My title');
  const renamed = tm.create({ prompt: 'hello' });
  tm.update(renamed.id, { title: 'Renamed' });
  await until(() => tm.get(renamed.id).card);
  assert.strictEqual(tm.get(renamed.id).title, 'Renamed');
  // Saving the dialog without touching the title is not a rename.
  const pinned = tm.create({ prompt: 'hello' });
  tm.update(pinned.id, { title: tm.get(pinned.id).title, pinned: true });
  await until(() => tm.get(pinned.id).card);
  assert.strictEqual(tm.get(pinned.id).title, 'From the model');
});

test('with cards off, a session keeps the short title made from its first message', async () => {
  let calls = 0;
  const { tm } = setup(async () => { calls++; return reply('x', 'Y'); }, { sessionCards: false }, async () => { calls++; return reply('x', 'Y'); });
  const t = tm.create({ prompt: 'Please fix the login page. It fails on Safari.' });
  await until(() => tm.get(t.id).status === 'done');
  await sleep(100);
  assert.strictEqual(calls, 0);
  assert.strictEqual(tm.get(t.id).title, 'Fix the login page');
});
