const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { TaskManager } = require('../src/main/tasks');
const { createSession } = require('./fixtures/fake-session');
const { replyReader } = require('../src/renderer/reply-read.mjs');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-badge-'));
  const settings = { get: () => ({ taskRoot: path.join(dir, 'work'), maxParallel: 6, notifications: false }) };
  const user = { away: true };
  const load = () => new TaskManager(dir, settings, { sessionFactory: createSession, isAway: () => user.away });
  const tm = load();
  t.after(() => { tm.stopAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { tm, user, load };
}
async function until(condition) {
  for (let i = 0; i < 300; i++) { if (condition()) return; await sleep(10); }
  assert.fail('Timed out waiting for session');
}

test('two completed chats and a waiting approval count 3, 2, 1, then 0 as they are handled', async t => {
  const { tm, user } = setup(t);
  const a = tm.create({ prompt: 'first' });
  const b = tm.create({ prompt: 'second' });
  const c = tm.create({ prompt: 'approve this' });
  await until(() => a.status === 'done' && b.status === 'done' && c.status === 'waiting');
  assert.equal(tm.dockCount(), 3);
  assert.equal(tm.waitingCount(), 1);
  assert.equal(tm.readReply(a.id, a.unreadReply), false);
  user.away = false;
  assert.equal(tm.dockCount(), 3);
  const time = a.updatedAt;
  assert.equal(tm.readReply(a.id, a.unreadReply), true);
  assert.equal(a.updatedAt, time);
  assert.equal(tm.dockCount(), 2);
  assert.equal(tm.readReply(b.id, b.unreadReply), true);
  assert.equal(tm.readReply(c.id, c.seq), false);
  assert.equal(tm.dockCount(), 1);
  tm.respond(c.id, c.openRequests[0], { decision: 'allow' });
  await until(() => c.status === 'done');
  assert.equal(tm.dockCount(), 0);
});

test('a session counts once across replies and requests, including a stale read racing a new reply', async t => {
  const { tm, user } = setup(t);
  const a = tm.create({ prompt: 'one' });
  await until(() => a.unreadReply);
  const old = a.unreadReply;
  tm.send(a.id, 'two');
  await until(() => a.unreadReply !== old && a.status === 'done');
  user.away = false;
  assert.equal(tm.readReply(a.id, old), false);
  tm.send(a.id, 'ask me');
  await until(() => a.status === 'waiting');
  assert.equal(tm.dockCount(), 1);
  assert.equal(tm.readReply(a.id, a.unreadReply), true);
  assert.equal(tm.dockCount(), 1);
  await tm.stop(a.id);
  await until(() => a.status === 'stopped');
  assert.equal(tm.dockCount(), 0);
});

test('a queued follow-up or running background command defers the badge until the final reply', async t => {
  const { tm } = setup(t);
  const a = tm.create({ prompt: 'hello' });
  tm.send(a.id, 'second');
  const counts = [];
  tm.on('attention', (task, kind) => { if (kind === 'done') counts.push(tm.dockCount()); });
  await until(() => counts.length === 2);
  assert.deepEqual(counts, [0, 1]);
  const b = tm.create({ prompt: 'work in stages' });
  await until(() => tm.live.get(b.id)?.session.next);
  const session = tm.live.get(b.id).session;
  session.emit('background', ['building']);
  session.emit('turnEnd', { isError: false });
  assert.equal(tm.dockCount(), 1);
  session.emit('background', []);
  session.emit('turnStart');
  session.emit('event', { kind: 'text', text: 'Finished' });
  session.emit('turnEnd', { isError: false });
  assert.equal(tm.dockCount(), 2);
});

test('unread survives restart, but archiving or deleting clears it and failures never add one', async t => {
  const { tm, load } = setup(t);
  const a = tm.create({ prompt: 'first' });
  const b = tm.create({ prompt: 'work in stages' });
  await until(() => a.status === 'done' && tm.live.get(b.id)?.session.next);
  tm.live.get(b.id).session.emit('turnEnd', { isError: true, text: 'error' });
  assert.equal(tm.dockCount(), 1);
  tm.stopAll();
  const again = load();
  assert.equal(again.dockCount(), 1);
  again.update(a.id, { archived: true });
  assert.equal(again.dockCount(), 0);
  again.update(a.id, { archived: false });
  assert.equal(again.dockCount(), 0);
  again.send(a.id, 'new');
  await until(() => again.dockCount() === 1);
  again.remove(a.id);
  assert.equal(again.dockCount(), 0);
  assert.equal(again.readReply(a.id, a.unreadReply), false);
  again.stopAll();
});

test('only viewing a rendered reply acknowledges it, not automatic scroll, old history, or a hidden pane', async () => {
  const calls = [], frames = [];
  let focused = false, seq = 5;
  const box = { top: 260, bottom: 360, height: 100 };
  const el = {
    isConnected: true, clientHeight: 200, scrollHeight: 1000, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
    querySelectorAll: () => [{ dataset: { eventSeq: '4' }, getBoundingClientRect: () => box }],
  };
  const current = { el, id: 'a', renderedThrough: 5 };
  const check = replyReader({
    thread: () => current, unread: () => seq, viewing: () => focused,
    frame: callback => frames.push(callback), read: (id, token) => calls.push([id, token]),
  });
  check({ type: 'scrollend' });
  assert.equal(frames.length, 0);
  check(); await frames.shift()();
  focused = true;
  check(); await frames.shift()();
  box.top = 160; box.bottom = 260;
  check(); seq = 6; await frames.shift()();
  check(); await frames.shift()();
  current.renderedThrough = 6;
  check(); focused = false; await frames.shift()();
  assert.deepEqual(calls, []);
  focused = true;
  check(); check();
  assert.equal(frames.length, 1);
  await frames.shift()();
  assert.deepEqual(calls, [['a', 6]]);
});
