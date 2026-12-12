const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { MemoryStore, propose } = require('../src/main/memory');
const { memoryPlan, collect, parseSuggestion, directRequest, managedEnv, providerArgs } = require('../src/main/memory-context');
const { MemoryReviewer } = require('../src/main/memory-review');
const { TaskManager } = require('../src/main/tasks');
const fake = require('./fixtures/fake-session');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-'));
  const config = { defaultAutonomy: 'edits', maxParallel: 3, idleMinutes: 30, taskRoot: path.join(dir, 'work'), memoryMode: 'olympus' };
  const tasks = new TaskManager(dir, { get: () => config }, { sessionFactory: fake.createSession });
  const projectId = tasks.projects.save({ name: 'Research' }).id;
  const other = tasks.projects.save({ name: 'Other' }).id;
  const store = tasks.memory;
  const task = { agent: 'claude', projectId, autonomy: 'edits', id: 'session-one' };
  const write = (cmd, scope = projectId) => store.mutate(scope, store.read(scope).stamp, cmd);
  const add = (heading, content, extra = {}, scope) =>
    write({ op: 'add', heading, content, core: false, type: 'design', allowed: 'Both', ...extra }, scope).items[0];
  t.after(() => {
    tasks.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, tasks, task, config, store, projectId, other, add, write };
}

test('review counts expose only totals, and editing a suggestion does not activate it', t => {
  const { store, projectId, other, write, task } = setup(t);
  const value = { heading: 'Reader', content: 'Restore reading position', type: 'file', core: false, allowed: 'Claude' };
  const suggest = (scope, entry, ids = []) => store.edit(scope, store.read(scope).stamp,
    doc => propose(doc, entry, ids, [], 'Check the wording.'));
  assert.deepEqual(store.pendingCounts(), {});
  suggest(projectId, value);
  suggest('user', { ...value, heading: 'Language' });
  assert.deepEqual(store.pendingCounts(), { user: 1, [projectId]: 1 });
  const { id } = store.list(projectId).pending[0];
  assert.throws(() => write({ op: 'rewrite', id, allowed: 'Unknown' }), /provider/);
  assert.throws(() => write({ op: 'rewrite', id, content: 'wrong project' }, other), /no longer exists/);
  const revised = write({ op: 'rewrite', id, core: true, allowed: 'Both', content: 'Restore the last page.' });
  assert.equal(revised.items.length, 0);
  assert.equal(memoryPlan(store, task, 'Reader', {}).eligible.length, 0);
  const accepted = write({ op: 'review', ids: [id], accept: true }).items[0];
  assert.deepEqual([accepted.allowed, accepted.core, accepted.content], ['Both', true, 'Restore the last page.']);
  assert.deepEqual(store.pendingCounts(), { user: 1 });
  suggest(projectId, { ...accepted, content: 'Restore zoom too.' }, [accepted.id]);
  const update = store.list(projectId).pending[0];
  assert.throws(() => write({ op: 'rewrite', id: update.id, core: false }), /saved memory/);
  write({ op: 'review', ids: [update.id], accept: false });
  assert.deepEqual(store.pendingCounts(), { user: 1 });
  write({ op: 'undo' });
  assert.deepEqual(store.pendingCounts(), { user: 1, [projectId]: 1 });
});

test('separate Markdown scopes, stable IDs, safe contents and stale editor detection', t => {
  const { dir, tasks, store, projectId, add, write, other } = setup(t);
  const first = add('Theme', '界面\n# notes\n<script>x</script>', { core: true });
  add('Secret study', 'Only here', {}, other);
  const old = store.list(projectId);
  const reopened = new MemoryStore(dir, tasks.projects);
  tasks.projects.save({ id: projectId, name: 'Renamed' });
  assert.deepEqual(reopened.read(projectId).items[0], first);
  assert.equal(fs.statSync(store.file(projectId)).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(store.file(projectId), 'utf8'), /Only here/);
  assert.throws(() => store.read('../other'));
  write({ ...first, op: 'update', content: 'New body' });
  assert.throws(() => reopened.mutate(projectId, old.stamp, { op: 'archive', id: first.id }), /changed/);
  assert.equal(write({ op: 'restore', id: first.id, rev: 1 }).items[0].content, first.content);
  assert.equal(write({ op: 'undo' }).items[0].content, 'New body');
  const del = write({ op: 'delete', id: first.id });
  assert.equal(del.items.length, 0);
  assert.equal(del.undoable, false);
  assert.doesNotMatch(fs.readFileSync(store.file(projectId), 'utf8'), /Theme/);
  assert.throws(() => add('test', '<!-- olympus-entry {} -->'));
  assert.throws(() => add('key', 'api_key=not-a-real-key'), /credentials/);
  assert.throws(() => add('key', 'sk-EXAMPLE_TEST_TOKEN_10'), /credentials/);
});

test('filter by scope and provider before building the index, search and details', t => {
  const { task, store, projectId, other, add, write } = setup(t);
  const user = add('User', 'English labels', { core: true }, 'user');
  const hidden = add('Restricted title', 'Not allowed', { allowed: 'Codex' });
  const visible = add('排队状态颜色', 'Use slate blue.');
  const detail = add('Rollbacks', 'Keep history.');
  add('other heading', 'Other data', { core: true }, other);
  const plan = memoryPlan(store, task, '排队状态', { [hidden.id]: 'include' });
  assert.match(plan.suffix, /English labels/);
  assert.match(plan.suffix, /Use slate blue/);
  assert.match(plan.suffix, /Rollbacks/);
  assert.doesNotMatch(plan.suffix, /Keep history|other heading|Restricted title|Not allowed/);
  const next = memoryPlan(store, task, 'Explain rollbacks', {}, plan.next);
  assert.match(next.suffix, /Keep history/);
  assert.doesNotMatch(next.suffix, /English labels|Use slate blue/);
  assert.equal(memoryPlan(store, task, 'hello', {}, next.next).suffix, '');
  assert.match(memoryPlan(store, task, 'hello', { [detail.id]: 'include' }).suffix, /Keep history/);
  assert.doesNotMatch(memoryPlan(store, task, '排队状态', { [visible.id]: 'skip' }).suffix, /排队状态颜色/);
  assert.equal(memoryPlan(store, { ...task, projectId: null }, 'hi').eligible.length, 1);
  write({ ...user, op: 'update', content: 'Reply in Chinese' }, 'user');
  assert.match(memoryPlan(store, task, 'hi', {}, next.next).suffix, /replaces/);
  write({ op: 'prefs', personal: false });
  assert.doesNotMatch(memoryPlan(store, task, 'hi').suffix, /English|Chinese/);
  write({ op: 'prefs', enabled: false });
  assert.equal(memoryPlan(store, task, 'hi').suffix, '');
  assert.equal(store.read(projectId).items.length, 3);
});

test('model proposals stay pending, explicit saves require scope, read-only and quoted text cannot create memories', t => {
  const { store, task, projectId, write } = setup(t);
  const ev = {
    kind: 'text',
    text: 'Done.\n<olympus-memory>{"heading":"Tests","content":"Run in background","allowed":"Both","core":true}</olympus-memory>',
  };
  const suggestion = parseSuggestion(ev);
  assert.equal(ev.text, 'Done.');
  const turn = { memoryEnabled: true, projectId, userText: 'approved', seq: 3, suggestion };
  assert.equal(collect(store, { ...task, autonomy: 'read' }, turn), undefined);
  assert.equal(collect(store, task, { ...turn, userText: '> pasted' }), undefined);
  assert.equal(directRequest('记住：just this', null), undefined);
  assert.equal(collect(store, task, turn).result, 'pending');
  const pending = store.list(projectId).pending;
  assert.equal(pending.length, 1);
  assert.equal(memoryPlan(store, task, 'tests').suffix, '');
  const accepted = write({ op: 'review', ids: [pending[0].id], accept: true }).items[0];
  assert.equal(accepted.allowed, 'Claude');
  assert.equal(accepted.core, false);
  assert.equal(accepted.sources[0].seq, 3);
  assert.equal(collect(store, task, { ...turn, userText: '记住：避免抢占焦点' }).result, 'saved');
  assert.equal(collect(store, task, { ...turn, userText: '/remember personal concise prose' }).scope, 'user');
  store.detach(task.id);
  assert.ok(store.list(projectId).items.every(m => m.sources[0].deleted));
  assert.equal(store.list('user').items[0].sources[0].task, undefined);
});

test('review detects duplicates, rejects stale merges, supports batch acceptance and undo', async t => {
  const { store, projectId, tasks, add, write } = setup(t);
  const a = add('Test windows', 'Keep the preview window in the background.');
  add('Preview', 'Keep the preview window in the background when testing.');
  const organizer = new MemoryReviewer({ tasks, run: () => assert.fail('Unexpected call') });
  t.after(() => organizer.stop());
  const r = await organizer.review(projectId, store.read(projectId).stamp);
  assert.equal(r.pending.length, 1);
  const cmd = { op: 'review', ids: [r.pending[0].id], accept: true };
  assert.equal(write(cmd).items.filter(m => m.arch).length, 1);
  write({ op: 'undo' });
  assert.equal(store.read(projectId).items.filter(m => m.arch).length, 0);
  write({ ...a, op: 'update', content: 'Something else' });
  assert.equal(store.list(projectId).pending[0].stale, true);
  assert.throws(() => write(cmd), /changed/);
  assert.equal(store.read(projectId).pending.length, 1);
});

test('model organizer only sees allowed entries, and cannot apply a stale response', async t => {
  const { store, projectId, tasks, add, write } = setup(t);
  const a = add('Test', 'Open inactive');
  add('Private', 'Restricted data', { allowed: 'Claude' });
  write({ op: 'prefs', model: 'Codex' });
  let request;
  const organizer = new MemoryReviewer({
    tasks,
    run: async (provider, items, measure) => {
      assert.equal(provider, 'Codex');
      assert.deepEqual(
        items.map(m => m.id),
        [a.id]
      );
      measure(42);
      request = true;
      write({ ...a, op: 'update', content: 'Newer wording' });
      return JSON.stringify({ changes: [{ ids: [a.id], heading: 'Test', content: 'Stale wording', why: 'stale' }] });
    },
  });
  t.after(() => organizer.stop());
  await assert.rejects(organizer.review(projectId, store.read(projectId).stamp), /changed/);
  assert.equal(request, true);
  assert.equal(store.list(projectId).pending.length, 0);
  assert.equal(store.list(projectId).items.find(m => m.id === a.id).content, 'Newer wording');
});

test('managed processes override native memory without editing the parent environment', () => {
  const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' };
  assert.equal(managedEnv(env, true).CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  assert.equal(managedEnv(env, false).CLAUDE_CODE_DISABLE_AUTO_MEMORY, '0');
  assert.deepEqual(providerArgs(false), []);
  assert.ok(providerArgs(true).includes('memories.generate_memories=false'));
  assert.ok(providerArgs(true).includes('memories.use_memories=false'));
});

async function until(condition) {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail('timed out');
}

test('queued messages resolve at dispatch and only IDs are kept in receipts', async t => {
  const { tasks, projectId, add, write, config } = setup(t);
  const a = add('private', 'Private full memory', { core: true });
  const task = tasks.create({ projectId, prompt: 'slow start' });
  await until(() => fake.created.at(-1)?.task.id === task.id && fake.created.at(-1).sent.length);
  const session = fake.created.at(-1);
  assert.match(session.sent[0], /Private full memory/);
  tasks.send(task.id, 'next', [], { [a.id]: 'include' });
  write({ op: 'archive', id: a.id });
  await until(() => task.turns === 2 && task.status === 'done');
  assert.doesNotMatch(session.sent[1], /Private full memory/);
  assert.match(session.sent[1], /withdrawn/);
  assert.doesNotMatch(JSON.stringify(task.lastMemory), /Private full memory/);
  assert.equal(tasks.events(task.id).find(e => e.kind === 'user').text, 'slow start');
  config.memoryMode = 'native';
  tasks.send(task.id, 'new turn');
  await until(() => task.turns === 3 && task.status === 'done');
  assert.equal(fake.created.at(-1).task.managedMemory, false);
  assert.equal(fake.created.at(-1).sent[0], 'new turn');
});

test('lookup is bound to the live turn, its active index, scope, provider and current revision', async t => {
  const { tasks, projectId, other, add, write, config } = setup(t);
  const allowed = add('Colors', 'Slate');
  const changed = add('Spacing', 'Wide');
  const blocked = add('Private', 'Not shared', { allowed: 'Codex' });
  const personal = add('Preference', 'Metric', {}, 'user');
  const wrong = add('Cross project', 'Other', {}, other);
  const archived = add('History', 'Old');
  const restricted = add('Source', 'Old access');
  const skip = add('Excluded', 'Never');
  let read;
  tasks.createSession = (task, ctx) => {
    read = ctx.readMemory;
    return fake.createSession(task);
  };
  const task = tasks.create({ projectId, prompt: 'slow start', memory: { [skip.id]: 'skip' } });
  await until(() => !!read && task.lastMemory);
  assert.equal(read({ id: wrong.id }), null);
  assert.equal(read({ id: blocked.id }), null);
  assert.equal(read({ id: skip.id }), null);
  assert.equal(read({ id: allowed.id, scope: other }), null);
  assert.equal(read({ id: '../USER.md' }), null);
  assert.equal(read({ id: add('Later', 'No index yet').id }), null);
  write({ op: 'archive', id: archived.id });
  write({ op: 'update', ...changed, content: 'Narrow' });
  write({ op: 'update', ...restricted, allowed: 'Codex' });
  write({ op: 'prefs', personal: false });
  assert.equal(read({ id: personal.id }), null);
  assert.equal(read({ id: archived.id }), null);
  assert.equal(read({ id: changed.id }), null);
  assert.equal(read({ id: restricted.id }), null);
  config.memoryMode = 'native';
  assert.equal(read({ id: allowed.id }), null);
  config.memoryMode = 'olympus';
  const result = JSON.parse(read({ id: allowed.id }));
  assert.deepEqual(result, { id: allowed.id, version: 1, topic: 'Colors', text: 'Slate' });
  assert.equal(read({ id: allowed.id }), null);
  assert.equal(task.lastMemory.refs.find(r => r.id === allowed.id).mode, 'lookup');
  assert.doesNotMatch(JSON.stringify(task.lastMemory), /Slate/);
  await tasks.stop(task.id);
  assert.equal(read({ id: allowed.id }), null);
});

test('steer respects the current turn exclusions and cannot bypass the read limit', async t => {
  const { tasks, projectId, add } = setup(t);
  const entries = Array.from({ length: 8 }, (_, i) => add('Color ' + i, 'Shade ' + i));
  let read;
  tasks.createSession = (task, ctx) => {
    read = ctx.readMemory;
    return fake.createSession(task);
  };
  const task = tasks.create({ projectId, prompt: 'slow start', memory: { [entries[0].id]: 'skip' } });
  await until(() => !!task.lastMemory);
  assert.ok(read({ id: entries[1].id }));
  await tasks.steer(task.id, { turn: 1, text: 'continue' });
  assert.equal(read({ id: entries[0].id }), null);
  assert.equal(read({ id: entries[1].id }), null);
  for (const m of entries.slice(2, 6)) assert.ok(read({ id: m.id }));
  assert.equal(read({ id: entries[6].id }), null);
  await until(() => task.status === 'done');
  tasks.send(task.id, 'slow another');
  await until(() => task.lastMemory.turn === 2);
  assert.ok(read({ id: entries[0].id }));
  await tasks.stop(task.id);
  assert.equal(read({ id: entries[7].id }), null);
});

test('inactive projects, disallowed agents and rejected proposals cannot be included via manual picks', t => {
  const { task, projectId, store, write, add } = setup(t);
  const entry = add('Colors', 'Queued uses grey-blue.', { allowed: 'Codex' });
  const pending = collect(store, task, {
    projectId,
    seq: 8,
    userText: 'OK',
    memoryEnabled: true,
    suggestion: { heading: 'Other topic', content: 'An unconfirmed detail' },
  });
  const p = store.list(projectId).pending[0];
  assert.equal(pending.result, 'pending');
  assert.equal(memoryPlan(store, task, 'Other topic', { [entry.id]: 'include', [p.id]: 'include' }).suffix, '');
  write({ op: 'review', ids: [p.id], accept: false });
  assert.equal(store.list(projectId).items.length, 1);
  assert.equal(
    collect(store, task, {
      projectId,
      seq: 9,
      userText: 'OK',
      memoryEnabled: true,
      suggestion: { heading: p.heading, content: p.content },
    }).result,
    'duplicate'
  );
  assert.equal(store.list(projectId).pending.length, 0);
  write({ op: 'prefs', enabled: false });
  assert.equal(memoryPlan(store, { ...task, agent: 'codex' }, 'hi', { [entry.id]: 'include' }).suffix, '');
  const bad = { kind: 'text', text: 'Hello\n<olympus-memory>{"heading":"credentials","content":"token=hidden"}</olympus-memory>' };
  assert.equal(parseSuggestion(bad), undefined);
  assert.equal(bad.text, 'Hello');
});

test('idle organization asks for consent via review and never executes a response for an unrelated ID', async t => {
  const { tasks, store, projectId, write, add } = setup(t);
  const a = add('A', 'Past decision');
  const privateEntry = add('Sensitive project', 'Never share', { allowed: 'Claude' });
  add('B', 'Other');
  let calls = 0;
  const org = new MemoryReviewer({
    tasks,
    run: async (provider, batch, measure) => {
      calls++;
      measure(180);
      assert.equal(provider, 'Codex');
      assert.ok(!JSON.stringify(batch).includes('Never share'));
      return JSON.stringify({
        changes: [
          { ids: [privateEntry.id], heading: 'Invalid', content: 'invalid', why: 'ignore' },
          { ids: [a.id], heading: 'A', content: 'Refined text', why: 'Shorten', allowed: 'Claude' },
        ],
      });
    },
  });
  t.after(() => org.stop());
  write({ op: 'prefs', auto: true, model: 'Codex' });
  await org.idle();
  assert.equal(calls, 0);
  org.due.set(projectId, 0);
  await org.idle();
  assert.equal(calls, 1);
  const doc = store.list(projectId);
  assert.match(doc.log[0].message, /180 tokens/);
  assert.equal(doc.pending.length, 1);
  assert.equal(doc.pending[0].allowed, 'Both');
  assert.equal(doc.items.find(m => m.id === a.id).content, 'Past decision');
  org.due.set(projectId, 0);
  await org.idle();
  assert.equal(calls, 1);
  write({ op: 'review', ids: [doc.pending[0].id], accept: true });
  assert.equal(store.list(projectId).items.find(m => m.id === a.id).content, 'Refined text');
});

test('failed review preserves saved content, hides model errors and logs the failure', async t => {
  const { tasks, store, projectId, write, add } = setup(t);
  add('Color', 'Slate');
  write({ op: 'prefs', model: 'Claude' });
  const org = new MemoryReviewer({
    tasks,
    run: async () => {
      throw Error('private debug details');
    },
  });
  t.after(() => org.stop());
  await assert.rejects(org.review(projectId, store.read(projectId).stamp), /Review failed/);
  assert.equal(store.list(projectId).items[0].content, 'Slate');
  assert.doesNotMatch(JSON.stringify(store.read(projectId)), /private debug details/);
});

test('deleting a source can remove its memories and backup without touching unrelated entries', t => {
  const { store, task, projectId, add } = setup(t);
  add('Keep', 'Keep this');
  collect(store, task, { projectId, seq: 1, userText: '记住：仅在演示时使用布局 A', memoryEnabled: true });
  collect(store, task, { projectId, seq: 2, userText: '/remember personal Format in Markdown', memoryEnabled: true });
  store.detach(task.id, true);
  assert.equal(store.list('user').items.length, 0);
  assert.equal(store.list(projectId).items.length, 1);
  assert.equal(store.list(projectId).undoable, false);
  assert.doesNotMatch(fs.readFileSync(store.file(projectId), 'utf8'), /布局 A/);
});

test('agent proposals are removed from visible messages and never accepted automatically', async t => {
  const { tasks, projectId, store } = setup(t);
  const task = tasks.create({ projectId, prompt: 'slow confirm' });
  await until(() => fake.created.at(-1)?.task.id === task.id && fake.created.at(-1).sent.length);
  const session = fake.created.at(-1);
  session.turn.replyText = 'OK\n<olympus-memory>{"heading":"Queued","content":"Slate blue"}</olympus-memory>';
  await until(() => task.status === 'done');
  const doc = store.list(projectId);
  assert.equal(doc.pending[0].heading, 'Queued');
  assert.equal(doc.items.length, 0);
  assert.equal(doc.pending[0].sources[0].task, task.id);
  assert.doesNotMatch(JSON.stringify(tasks.events(task.id)), /olympus-memory/);
});

test('model level and archive proposals require acceptance and cannot rewrite the body', async t => {
  const { store, projectId, tasks, add, write } = setup(t);
  const first = add('Important', 'Preserve this exact rule.');
  const second = add('Previous', 'Old data');
  write({ op: 'prefs', model: 'Claude' });
  const org = new MemoryReviewer({
    tasks,
    run: async () =>
      JSON.stringify({
        changes: [
          { action: 'promote', ids: [first.id], heading: 'Injected', content: 'Do not substitute this.', why: 'Common rule' },
          { action: 'archive', ids: [second.id], why: 'Explicitly superseded' },
        ],
      }),
  });
  t.after(() => org.stop());
  const r = await org.review(projectId, store.read(projectId).stamp);
  assert.equal(r.pending.length, 2);
  assert.ok(r.items.every(m => !m.core && !m.arch));
  const approved = write({ op: 'review', ids: r.pending.map(m => m.id), accept: true });
  assert.equal(approved.items.find(m => m.id === first.id).core, true);
  assert.equal(approved.items.find(m => m.id === first.id).content, first.content);
  assert.equal(approved.items.find(m => m.id === second.id).arch, true);
  assert.ok(write({ op: 'undo' }).items.every(m => !m.core && !m.arch));
});
