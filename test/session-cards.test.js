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
const reply = (goal, title = '', topic = 'same') => JSON.stringify({ topic, title, goal, progress: 'Working' });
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
  assert.deepStrictEqual(parseCard('```json\n{"goal":" a\\n b ","progress":"c","extra":1}\n```'), { title: '', goal: 'a b', progress: 'c' });
  assert.strictEqual(parseCard(JSON.stringify({ goal: 'g'.repeat(500), progress: null })).goal.length, 160);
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

test('a session is named while its first turn runs and the completed card keeps that title', async () => {
  const asked = [];
  let title = 'Sidebar search';
  const { dir, settings, tm } = setup(async (_a, prompt) => { asked.push(prompt); return reply('Goal', title); }, {}, async (_a, prompt) => { asked.push(prompt); return reply('Goal', 'Search speed'); });
  const seen = [];
  tm.on('task', (t) => { if (seen.at(-1) !== t.title) seen.push(t.title); });
  const t = tm.create({ prompt: '能不能帮我看看侧栏搜索为什么这么慢？' });
  assert.strictEqual(tm.get(t.id).title, '看看侧栏搜索为什么这么慢');
  await until(() => tm.get(t.id).card);
  assert.deepStrictEqual(seen, ['看看侧栏搜索为什么这么慢', 'Search speed']);
  assert.match(asked[0], /能不能帮我看看侧栏搜索/);
  assert.match(asked[1], /Current title: Search speed/);
  assert.strictEqual(asked.length, 2);
  title = '';   // nothing usable: keep the one it has
  tm.send(t.id, 'next');
  await until(() => tm.get(t.id).card.turn === 2);
  assert.strictEqual(asked.length, 3);
  assert.strictEqual(new TaskManager(dir, settings).get(t.id).title, 'Search speed');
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
  const pinned = tm.create({ prompt: 'Explain the cache' });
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

test('two distinct relevant turns confirm a candidate across refresh, routine turns and restart', async t => {
  const prompts = [];
  let answer = reply('Start', '工作区与分屏');
  const run = async (_agent, prompt) => { prompts.push(prompt); return answer; };
  const first = setup(run, {}, async () => reply('Design', '工作区与分屏'));
  const task = first.tm.create({ prompt: '设计工作区，支持分屏。' });
  const id = task.id;
  t.after(() => { first.cards.stop(); first.tm.stopAll(); });
  await until(() => task.card);
  answer = reply('把分屏加入工具栏', '分屏按钮', 'same');
  first.tm.send(id, '把分屏放在工具栏');
  await until(() => task.card.turn === 2);
  assert.equal(task.title, '工作区与分屏');
  assert.equal(task.card.goal, '把分屏加入工具栏');
  assert.equal(task.pendingTitle, undefined);
  answer = reply('讨论聊天标题', '会话标题优化', 'candidate');
  first.tm.send(id, '现在每次回复都会换聊天标题，有什么折中做法？');
  await until(() => task.card.turn === 3);
  assert.equal(task.title, '工作区与分屏');
  assert.deepEqual(task.pendingTitle, { title: '会话标题优化', turn: 3 });
  answer = reply('更新摘要', '自动命名规则', 'confirm');
  await first.cards.refresh(id);
  assert.equal(task.title, '工作区与分屏');
  assert.equal(task.card.goal, '更新摘要');
  first.tm.send(id, '> 原有的引用\n好的，继续。');
  await until(() => task.card.turn === 4);
  assert.equal(task.pendingTitle.turn, 3);
  first.cards.stop();
  first.tm.stopAll();

  const tm = new TaskManager(first.dir, first.settings, { sessionFactory: fake.createSession });
  const cards = new SessionCards({ tasks: tm, settings: first.settings, run, settleMs: 10 });
  t.after(() => { cards.stop(); tm.stopAll(); });
  tm.send(id, '自动命名应该等几轮？');
  await until(() => tm.get(id).card.turn === 5);
  assert.match(prompts.at(-1), /Pending topic: 会话标题优化/);
  assert.equal(tm.get(id).title, '会话标题优化');
  assert.deepEqual(tm.get(id).titleAliases, ['工作区与分屏']);
  assert.equal(tm.get(id).pendingTitle, undefined);
  assert.equal(prompts.length, 6); // five cards and one manual refresh
  assert.equal(new TaskManager(first.dir, first.settings).get(id).title, '会话标题优化');
  assert.deepEqual(new TaskManager(first.dir, first.settings).get(id).titleAliases, ['工作区与分屏']);
});

test('a vague opener is clarified once, explicit switches take effect and manual renames clear aliases', async t => {
  let answer = reply('No details', '问候', 'unclear');
  const { tm, cards } = setup(async () => answer);
  t.after(() => { cards.stop(); tm.stopAll(); });
  const task = tm.create({ prompt: '你好' });
  await until(() => task.card);
  assert.equal(task.autoTitle, 'message');
  answer = reply('Read paper', '论文阅读');
  tm.send(task.id, '请帮我分析这篇论文');
  await until(() => task.card.turn === 2);
  assert.equal(task.title, '论文阅读');
  answer = reply('Switch', '显存优化', 'switch');
  tm.send(task.id, '先不看论文了，接下来专门讨论显存优化。');
  await until(() => task.card.turn === 3);
  assert.equal(task.title, '显存优化');
  assert.deepEqual(task.titleAliases, ['论文阅读']);
  answer = reply('Another task', '自动命名', 'candidate');
  tm.send(task.id, '聊聊自动命名');
  await until(() => task.pendingTitle);
  tm.update(task.id, { title: '私人笔记' });
  assert.equal(task.titleAliases, undefined);
  assert.equal(task.pendingTitle, undefined);
  answer = reply('Next topic', '其他设置', 'switch');
  tm.send(task.id, '接下来换个话题，聊聊其他设置');
  await until(() => task.card.turn === 5);
  assert.equal(task.title, '私人笔记');
  assert.equal(task.card.goal, 'Next topic');
});

test('a slow result cannot rename a newer turn or swallow its card', async t => {
  let finish;
  const { tm, cards } = setup((_a, prompt) => prompt.includes('Latest message from the user:')
    ? reply('Current', 'Title from current card', 'same')
    : new Promise(resolve => { finish = resolve; }), {}, async () => reply('Start', 'File viewer'));
  t.after(() => { cards.stop(); tm.stopAll(); });
  const task = tm.create({ prompt: 'Design file viewer' });
  await until(() => finish);
  tm.send(task.id, 'Add a pin button to the viewer');
  await until(() => task.turns === 2 && task.status === 'done');
  await sleep(100);
  finish(reply('Stale', 'Wrong title', 'switch'));
  await until(() => task.card?.turn === 2);
  assert.equal(task.title, 'File viewer');
  assert.equal(task.card.goal, 'Current');
  assert.equal(task.pendingTitle, undefined);
});

test('a card of a long conversation reads only the start and the end of its log', async (t) => {
  const { TaskManager } = require('../src/main/tasks');
  const { digest } = require('../src/main/session-cards');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-around-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'w'), maxParallel: 1, idleMinutes: 30 }) }, { sessionFactory: () => { throw Error('not needed'); } });
  const id = 'long-one';
  fs.mkdirSync(path.join(tm.dir, id), { recursive: true });
  const lines = [];
  let seq = 0;
  const add = (e) => lines.push(JSON.stringify({ ...e, seq: ++seq, t: seq }));
  add({ kind: 'user', text: 'Build the routing simulator — 路由' });
  for (let i = 0; i < 3000; i++) { add({ kind: 'user', text: `step ${i}` }); add({ kind: 'tool', name: 'Bash', summary: 'make', id: 'b' + i }); add({ kind: 'tool_result', id: 'b' + i, text: 'x'.repeat(900) }); add({ kind: 'text', text: `done ${i} ✓` }); }
  add({ kind: 'user', text: 'and now the last thing' });
  add({ kind: 'tool', name: 'Write', summary: '/w/final.py', id: 'w' });
  add({ kind: 'text', text: 'Wrote final.py. Shall I run it?' });
  fs.writeFileSync(path.join(tm.dir, id, 'events.jsonl'), lines.join('\n') + '\n');
  const around = tm.eventsAround(id);
  const all = tm.events(id);
  assert.ok(all.length > 12000 && around.length < all.length / 3);
  assert.equal(around[0].text, 'Build the routing simulator — 路由');
  assert.deepEqual(around.slice(-3).map((e) => e.kind), ['user', 'tool', 'text']);
  for (let i = 1; i < around.length; i++) assert.ok(around[i].seq > around[i - 1].seq, 'in order, nothing twice');
  const task = { title: 'x', autoTitle: null, turns: 3002 };
  const a = digest(task, around), b = digest(task, all);
  for (const part of ['First message from the user:\nBuild the routing simulator — 路由', 'Latest message from the user:\nand now the last thing', 'Files changed in the last turn: /w/final.py']) {
    assert.ok(a.includes(part) && b.includes(part), part);
  }
});

test('a turn that ends with only a held message in the queue gets its card', async () => {
  const cards = [];
  const { tm } = setup(async (agent, prompt) => { cards.push(prompt); return reply(`card ${cards.length}`); });
  const t = tm.create({ prompt: 'slow one' });
  const mine = () => fake.created.findLast((x) => x.task.id === t.id);
  await until(() => t.status === 'running' && mine()?.turn);
  tm.send(t.id, 'held one');
  await tm.stop(t.id);
  await until(() => t.status === 'stopped');
  // What is written after Stop goes alone. The held message stays, and nothing follows this turn by itself.
  tm.send(t.id, 'the other way');
  await until(() => t.status === 'done' && mine().sent.includes('the other way'));
  assert.deepStrictEqual(t.pending.map((p) => p.text), ['held one']);
  await until(() => t.card?.turn === 2, 1000);
  assert.match(cards.at(-1), /the other way/);
});
