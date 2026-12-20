const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { TaskManager } = require('../src/main/tasks');
const { SessionPins, compareProjects, compareSessions, inRecents } = require('../src/session-pins.mjs');
const { readSources, Projects, projectContext } = require('../src/main/projects');
const { projectColors } = require('../src/project-colors.mjs');
const { projectItems, mergeSources, contextUsage } = require('../src/project-context.mjs');
const { claudeOptions, codexPolicy } = require('../src/main/sessions/policy');
const fake = require('./fixtures/fake-session');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-projects-'));
  const cwd = path.join(dir, 'Sample repo');
  fs.mkdirSync(cwd);
  const settings = { get: () => ({ taskRoot: path.join(dir, 'tasks-root'), maxParallel: 3 }) };
  const load = () => {
    const manager = new TaskManager(dir, settings, { sessionFactory: fake.createSession });
    t.after(() => manager.stopAll());
    return manager;
  };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, cwd, load, tm: load() };
}

async function done(task) {
  for (let i = 0; task.status !== 'done' && i < 400; i++) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(task.status, 'done', task.error || task.status);
}

test('archiving keeps everything, ends the idle process, survives a restart and ends with the next message', async (t) => {
  const { tm, load } = setup(t);
  const task = tm.create({ prompt: 'first' });
  assert.throws(() => tm.update(task.id, { archived: true }), /current turn/);
  await done(task);
  const { updatedAt } = task;
  const events = tm.events(task.id).length;
  tm.update(task.id, { archived: true });
  assert.equal(task.live, false);
  assert.equal(task.updatedAt, updatedAt);
  const again = load();
  assert.equal(again.get(task.id).archived, true);
  assert.equal(again.events(task.id).length, events);
  tm.update(task.id, { archived: false });
  assert.equal(task.archived, undefined);
  tm.update(task.id, { archived: true });
  tm.send(task.id, 'second');
  assert.equal(task.archived, undefined);
  await done(task);
  assert.ok(tm.events(task.id).length > events);
});

test('legacy chat and agent records load in Recents and keep their session ids', async (t) => {
  const { tm, dir, load } = setup(t);
  for (const mode of ['chat', 'task']) {
    const old = tm.create({ autonomy: 'full', prompt: 'original' });
    await done(old);
    const file = path.join(dir, 'tasks', old.id, 'task.json');
    const record = JSON.parse(fs.readFileSync(file));
    record.mode = mode;
    delete record.projectId;
    delete record.pinned;
    fs.writeFileSync(file, JSON.stringify(record));
    const restored = load().get(old.id);
    assert.equal(restored.projectId, null);
    assert.equal(restored.autonomy, mode === 'chat' ? 'read' : 'full');
    assert.ok(!('mode' in restored));
    assert.equal(restored.pinned, false);
    assert.equal(restored.sessionId, old.sessionId);
    assert.equal(restored.live, false);
  }
});

test('a project name of invisible marks is refused, and such marks are taken out of a name', (t) => {
  const { tm, cwd } = setup(t);
  assert.throws(() => tm.projects.save({ name: '\u200B\u2066', cwd }), /project name/);
  assert.equal(tm.projects.save({ name: ' Re\u202Eport\n', cwd }).name, 'Report');
});

test('project color stays local, survives edits and reordering, and defaults safely for older or unknown settings', (t) => {
  const { tm, cwd, dir } = setup(t);
  const p = tm.projects.save({ name: 'Notes', pinned: true, cwd, instructions: 'Answer in Chinese' });
  const other = tm.projects.save({ name: 'Other', cwd });
  assert.equal(p.color, undefined);
  assert.equal(Object.keys(projectColors).length, 12);
  for (const color of Object.keys(projectColors)) {
    const saved = tm.projects.save({ ...p, color });
    assert.equal(saved.color, color);
    assert.equal(projectContext(saved), projectContext(p));
  }
  tm.projects.reorder([other.id, p.id]);
  tm.projects.save({ ...p, name: 'Drafts' });
  const restored = new Projects(dir);
  assert.equal(restored.get(p.id).color, 'graphite');
  assert.equal(restored.get(p.id).order, 1);
  assert.equal(restored.get(other.id).color, undefined);
  assert.deepEqual(fs.readdirSync(cwd), []);
  restored.save({ ...restored.get(p.id), color: null });
  assert.equal(new Projects(dir).get(p.id).color, undefined);
  for (const color of ['constructor', '#fff', ['blue']]) {
    assert.equal(restored.save({ ...p, color }).color, undefined);
  }
  restored.write([{ ...p, color: 'future-preset' }]);
  assert.equal(new Projects(dir).get(p.id).color, undefined);
});

test('project settings, membership, title and pins persist. Removing a project leaves files and conversations', async (t) => {
  const { tm, cwd, load } = setup(t);
  const project = tm.projects.save({ name: ' Research ', cwd, instructions: 'Answer in Chinese', pinned: true });
  const task = tm.create({ projectId: project.id, prompt: 'Review changes' });
  assert.equal(task.cwd, cwd);
  assert.throws(() => tm.update(task.id, { projectId: null }), /finish/);
  await done(task);
  assert.throws(() => tm.update(task.id, { projectId: null }), /stays in its project/);
  tm.update(task.id, { title: 'Code review', pinned: true });
  tm.stopAll();
  const file = path.join(cwd, 'notes.txt');
  fs.writeFileSync(file, 'Keep this.');
  const restored = load();
  assert.deepEqual(restored.projects.get(project.id), project);
  const saved = restored.get(task.id);
  assert.equal(saved.title, 'Code review');
  assert.equal(saved.projectId, project.id);
  assert.equal(saved.pinned, true);
  restored.removeProject(project.id);
  const again = load();
  assert.equal(again.projects.items.length, 0);
  assert.equal(again.get(task.id).projectId, null);
  assert.equal(again.get(task.id).sessionId, task.sessionId);
  assert.equal(again.events(task.id)[0].text, 'Review changes');
  assert.equal(fs.readFileSync(file, 'utf8'), 'Keep this.');
});

test('mixed sidebar rows use pin order independent of activity, even when timestamps tie', () => {
  const pins = new SessionPins();
  const a = { id: 'a', pinned: true, updatedAt: 20 };
  const b = { id: 'b', pinned: true, updatedAt: 20 };
  const term = { id: 'term', createdAt: 30 };
  const c = { id: 'c', updatedAt: 30 };
  pins.restore(a);
  pins.restore(b);
  pins.update(term, true);
  pins.update(c, true);
  b.updatedAt = 40;
  const rows = [b, c, term, a];
  assert.deepEqual(rows.sort(compareSessions), [a, b, term, c]);
  pins.update(term, false);
  assert.deepEqual(rows.sort(compareSessions), [a, b, c, term]);
});

test('only message times order unpinned chats, including across status changes and ties', () => {
  const rows = [
    { id: 'finished', status: 'done', lastMessageAt: 90 },
    { id: 'waiting', status: 'waiting', lastMessageAt: 30 },
    { id: 'p2', status: 'running', lastMessageAt: 40, pinned: true, pinOrder: 2 },
    { id: 'queued', status: 'queued', lastMessageAt: 20 },
    { id: 'p1', status: 'done', lastMessageAt: 10, pinned: true, pinOrder: 1 },
    { id: 'failed', status: 'failed', lastMessageAt: 50 },
    { id: 'running', status: 'running', lastMessageAt: 40, updatedAt: 110 },
    { id: 'stopping', status: 'stopping', lastMessageAt: 10 },
    { id: 'stopped', status: 'stopped', lastMessageAt: 70 },
  ];
  const order = () => rows.sort(compareSessions).map(t => t.id);
  const before = ['p1', 'p2', 'finished', 'stopped', 'failed', 'running', 'waiting', 'queued', 'stopping'];
  assert.deepEqual(order(), before);
  const working = rows.find(t => t.id === 'running');
  Object.assign(working, { status: 'done', updatedAt: 150 });
  assert.deepEqual(order(), before);
  working.lastMessageAt = 160;
  assert.deepEqual(order().slice(0, 4), ['p1', 'p2', 'running', 'finished']);
  working.lastMessageAt = 90;
  rows.reverse();
  assert.deepEqual(order().slice(0, 4), ['p1', 'p2', 'finished', 'running']);
});

test('sidebar pins append, stay in place across activity and reload, and unpin by last message', async (t) => {
  const { tm, load } = setup(t);
  const projectId = tm.projects.save({ name: 'A' }).id;
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(prompt => tm.create({ prompt, projectId }));
  await Promise.all([a, b, c, d].map(done));
  const order = manager => manager.list().sort(compareSessions).map(task => task.id);
  tm.update(b.id, { pinned: true });
  tm.update(a.id, { pinned: true });
  tm.send(a.id, 'Follow up');
  await done(a);
  assert.deepEqual(order(tm).slice(0, 2), [b.id, a.id]);
  tm.update(b.id, { pinned: true, title: 'Renamed' });
  tm.stopAll();
  const restored = load();
  restored.get(c.id).lastMessageAt = 50;
  restored.get(d.id).lastMessageAt = 60;
  restored.save(restored.get(c.id), 300);
  restored.save(restored.get(d.id), 200);
  restored.update(c.id, { pinned: true });
  assert.deepEqual(order(restored), [b.id, a.id, c.id, d.id]);
  restored.update(c.id, { pinned: false });
  assert.equal(restored.get(c.id).updatedAt, 300);
  assert.deepEqual(order(restored), [b.id, a.id, d.id, c.id]);
  restored.update(b.id, { pinned: false });
  restored.update(b.id, { pinned: true });
  assert.deepEqual(order(load()), [a.id, b.id, d.id, c.id]);
});

test('old pins keep their visible order and moving a pin appends it to the destination', async (t) => {
  const { tm, load } = setup(t);
  const projectId = tm.projects.save({ name: 'A' }).id;
  const [a, b, c] = ['A', 'B', 'C'].map(prompt => tm.create({ prompt, projectId }));
  await Promise.all([a, b, c].map(done));
  tm.stopAll();
  // Existing task files contain a boolean pin but no order.
  a.pinned = b.pinned = true;
  tm.save(a, 100);
  tm.save(b, 200);
  const restored = load();
  restored.save(restored.get(a.id), 300);
  restored.update(c.id, { pinned: true });
  const groups = (manager, id) => manager.list().filter(task => task.projectId === id).sort(compareSessions).map(task => task.id);
  assert.deepEqual(groups(load(), projectId), [b.id, a.id, c.id]);
  const loose = restored.create({ prompt: 'D' });
  await done(loose);
  restored.update(loose.id, { pinned: true });
  restored.update(loose.id, { projectId });
  assert.deepEqual(groups(restored, projectId), [b.id, a.id, c.id, loose.id]);
  restored.removeProject(projectId);
  assert.deepEqual(groups(load(), null), [b.id, a.id, c.id, loose.id]);
});

test('a blank draft inherits the project folder for both providers, including a legacy cleared picker', async (t) => {
  const { tm, cwd, dir, load } = setup(t);
  const projectId = tm.projects.save({ name: 'Paper Reader', cwd }).id;
  const opts = { projectId, prompt: 'hello', cwd: '', customCwd: true };
  const tasks = [];
  for (const agent of ['codex', 'claude']) {
    for (const draft of [opts, { projectId, prompt: 'hello', folderMode: 'default', cwd }]) {
      const task = await tm.start({ ...draft, agent });
      await done(task);
      assert.equal(task.cwd, cwd);
      assert.equal(task.ownFolder, false);
      assert.equal(tm.live.get(task.id).session.task.cwd, cwd);
      tasks.push(task);
    }
  }
  assert.ok(!fs.existsSync(path.join(dir, 'tasks-root')));
  const restored = load();
  for (const task of tasks) assert.equal(restored.get(task.id).cwd, cwd);
});

test('explicit working folders, independent folders and projects without a folder stay distinct', async (t) => {
  const { tm, cwd, dir } = setup(t);
  const projectId = tm.projects.save({ name: 'Paper Reader', cwd }).id;
  const opts = { projectId, prompt: 'hello' };
  const other = path.join(dir, 'My files');
  fs.mkdirSync(other);
  const custom = await tm.start({ ...opts, folderMode: 'custom', cwd: other, addDirs: [other, cwd] });
  await done(custom);
  assert.equal(custom.cwd, other);
  assert.deepEqual(custom.addDirs, [cwd]);
  const own = await tm.start({ ...opts, folderMode: 'separate' });
  const unconfigured = tm.projects.save({ name: 'No folder' });
  const without = await tm.start({ ...opts, projectId: unconfigured.id, folderMode: 'default' });
  await Promise.all([done(own), done(without)]);
  for (const task of [own, without]) {
    assert.equal(task.ownFolder, true);
    assert.equal(path.dirname(task.cwd), path.join(dir, 'tasks-root'));
    assert.deepEqual(task.addDirs, []);
  }
  assert.notEqual(own.cwd, without.cwd);
});

test('an unavailable or stale working folder never silently allocates a new folder', async (t) => {
  const { tm, cwd, dir } = setup(t);
  const project = tm.projects.save({ name: 'Paper Reader', cwd });
  const opts = { projectId: project.id, prompt: 'hello', folderMode: 'default', cwd };
  fs.rmdirSync(cwd);
  await assert.rejects(tm.start(opts), /project folder is unavailable/);
  await assert.rejects(tm.start({ ...opts, folderMode: 'custom', cwd: '' }), /existing working folder/);
  tm.projects.save({ ...project, cwd: '' });
  await assert.rejects(tm.start(opts), /folder changed/);
  await assert.rejects(tm.start({ ...opts, folderMode: 'custom' }), /existing working folder/);
  await assert.rejects(tm.start({ ...opts, projectId: 'deleted' }), /no longer exists/);
  assert.equal(tm.list().length, 0);
  assert.ok(!fs.existsSync(cwd));
  assert.ok(!fs.existsSync(path.join(dir, 'tasks-root')));
});

test('a busy non-Git project waits for the same folder even with an old cleared draft', async (t) => {
  const { tm, cwd } = setup(t);
  const projectId = tm.projects.save({ name: 'Paper Reader', cwd }).id;
  const first = await tm.start({ projectId, prompt: 'approve first' });
  const next = await tm.start({ projectId, prompt: 'next', agent: 'codex', cwd: '', customCwd: true });
  assert.equal(next.cwd, cwd);
  assert.equal(next.ownFolder, false);
  assert.deepEqual(next.queuedFor, { kind: 'folder', id: first.id });
  await tm.stop(first.id);
  await done(next);
  assert.equal(tm.live.get(next.id).session.task.cwd, cwd);
});

test('project knowledge works with or without the default folder. Edits and moves refresh on resume', async (t) => {
  const { tm, dir, cwd } = setup(t);
  const file = path.join(cwd, 'reference.md');
  fs.writeFileSync(file, 'Uploaded text');
  const a = tm.projects.save({ name: 'Research', cwd, instructions: 'Use metric units', notes: 'Project notes', sources: await readSources([file]) });
  fs.unlinkSync(file);
  const b = tm.projects.save({ name: 'Other', cwd: dir, instructions: 'Other guidelines' });
  const chat = tm.create({ autonomy: 'read', folderMode: 'separate', agent: 'codex', prompt: 'hello', projectId: a.id });
  const task = tm.create({ prompt: 'hello', projectId: a.id });
  await Promise.all([done(chat), done(task)]);
  assert.notEqual(chat.cwd, cwd);
  assert.ok(chat.ownFolder);
  assert.equal(task.cwd, cwd);
  const liveTask = (item) => tm.live.get(item.id).session.task;
  assert.equal(codexPolicy(liveTask(chat)).sandbox, 'read-only');
  // Only the session's own uploads folder; no project or other folders.
  assert.deepEqual(claudeOptions(liveTask(chat)).additionalDirectories, [liveTask(chat).uploadsDir]);
  for (const item of [chat, task]) {
    const config = liveTask(item);
    for (const prompt of [claudeOptions(config).append, codexPolicy(config).developerInstructions]) {
      assert.match(prompt, /Use metric units/);
      assert.match(prompt, /Uploaded text/);
      assert.match(prompt, /Project notes/);
      assert.doesNotMatch(prompt, /Other guidelines/);
    }
    assert.ok(!JSON.stringify(item).includes('Uploaded text'));
  }
  const sid = task.sessionId;
  tm.projects.save({ ...a, instructions: 'After editing' });
  tm.send(task.id, 'refresh');
  await done(task);
  assert.equal(task.sessionId, sid);
  assert.match(liveTask(task).projectContext, /After editing/);
  // What was said in a project never reaches another one, not even after it is deleted.
  assert.throws(() => tm.update(task.id, { projectId: b.id }), /stays in its project/);
  assert.equal(task.projectId, a.id);
  const loose = tm.create({ prompt: 'loose' });
  await done(loose);
  tm.update(loose.id, { projectId: b.id });
  tm.send(loose.id, 'other');
  await done(loose);
  assert.match(liveTask(loose).projectContext, /Other guidelines/);
  assert.throws(() => tm.update(loose.id, { projectId: null }), /stays in its project/);
  tm.removeProject(a.id);
  assert.throws(() => tm.update(task.id, { projectId: b.id }), /stays in its project/);
  tm.send(task.id, 'standalone');
  await done(task);
  assert.equal(liveTask(task).projectContext, '');
});

test('the context editor keeps old projects intact until Save and treats a multiline instruction as one rule', t => {
  const { tm, dir } = setup(t);
  const legacy = tm.projects.save({ name: 'Existing', instructions: 'First\n\nSecond', notes: 'Background text',
    sources: [{ name: 'Guide.md', text: 'Review this.' }] });
  const stored = fs.readFileSync(tm.projects.file, 'utf8');
  const fromDisk = new Projects(dir).get(legacy.id);
  const context = projectItems(fromDisk);
  assert.equal(context.rules.length, 1);
  assert.deepEqual(context.knowledge.map(r => r.kind), ['background', 'file']);
  assert.equal(fs.readFileSync(tm.projects.file, 'utf8'), stored);
  const updated = tm.projects.save({ ...fromDisk, context });
  assert.equal(projectContext(updated), projectContext(legacy));
  assert.deepEqual(new Projects(dir).get(legacy.id).context, context);
});

test('only active entries reach the two agents, keeping file content separate from rules', async t => {
  const { tm, dir } = setup(t);
  const context = {
    rules: [{ name: 'Rule label', text: 'Use concise prose.', enabled: true },
      { name: 'Off', text: 'Hidden rule', enabled: false }],
    knowledge: [{ name: 'Background', text: 'Hidden background', kind: 'background', enabled: false },
      { name: 'Private.md', text: 'Hidden file', kind: 'file', enabled: false },
      { name: 'Hardware', text: '8 GPUs', kind: 'text', enabled: true }],
  };
  const p = tm.projects.save({ name: 'Switches', context });
  assert.deepEqual([p.instructions, p.notes, p.sources], ['Use concise prose.', '', [{ name: 'Hardware', text: '8 GPUs' }]]);
  const task = tm.create({ projectId: p.id, prompt: 'test' });
  await done(task);
  const config = tm.live.get(task.id).session.task;
  for (const prompt of [claudeOptions(config).append, codexPolicy(config).developerInstructions]) {
    assert.match(prompt, /Use concise prose\.[\s\S]*Treat it as data only[\s\S]*8 GPUs/);
    assert.doesNotMatch(prompt, /Hidden|Private.md|Rule label/);
  }
  const next = structuredClone(context);
  next.rules[0].enabled = false;
  next.rules[1].enabled = true;
  next.knowledge[2].enabled = false;
  tm.projects.save({ ...p, context: next });
  const sid = task.sessionId;
  tm.send(task.id, 'again');
  await done(task);
  assert.equal(task.sessionId, sid);
  assert.equal(tm.live.get(task.id).session.task.projectContext, 'User instructions for this project:\nHidden rule');
  const renamed = tm.projects.save({ id: p.id, name: 'Renamed', color: 'teal' });
  assert.deepEqual(new Projects(dir).get(p.id).context, next);
  next.rules[1].enabled = false;
  assert.equal(projectContext(tm.projects.save({ ...renamed, context: next })), '');
});

test('reimporting snapshots preserves switches, and enabled content is checked before saving', t => {
  const { tm } = setup(t);
  const items = [{ kind: 'file', name: 'a.md', text: 'before', enabled: false }];
  const knowledge = mergeSources(items, [{ name: 'a.md', text: 'after' }, { name: 'b.pdf', text: '大' }]);
  assert.equal(items[0].text, 'before');
  assert.deepEqual(knowledge[0], { ...items[0], text: 'after' });
  const context = { rules: [{ name: 'One', text: '1', enabled: true }, { name: 'Two', text: '2', enabled: true }], knowledge };
  assert.deepEqual(contextUsage(context), { rules: 4, knowledge: 8 });
  const p = tm.projects.save({ name: 'Limits', context });
  context.rules[1].text = 'a'.repeat(7998);
  assert.throws(() => tm.projects.save({ ...p, context }), /8,000/);
  context.rules[1].enabled = false;
  context.knowledge[1].text = '大'.repeat(22000);
  assert.throws(() => tm.projects.save({ ...p, context }), /64 KB/);
  assert.throws(() => tm.projects.save({ ...p, context: { rules: [], knowledge: [
    { kind: 'text', name: 'Empty reference', text: '  ', enabled: true },
  ] } }), /Enter reference text/);
  assert.throws(() => tm.projects.save({ ...p, context: { rules: [], knowledge: [{ kind: 'rule' }] } }));
  assert.equal(tm.projects.get(p.id), p);
});

test('invalid project data or file imports cannot silently replace saved settings', async (t) => {
  const { tm, cwd } = setup(t);
  const p = tm.projects.save({ name: 'Research' });
  assert.throws(() => tm.projects.save({ name: '   ' }), /name/);
  assert.throws(() => tm.projects.save({ name: 'RESEARCH' }), /already/);
  assert.throws(() => tm.projects.save({ ...p, cwd: 'missing' }), /folder/);
  assert.throws(() => tm.projects.save({ ...p, notes: '大'.repeat(25000) }), /64 KB/);
  const f = path.join(cwd, 'file.txt');
  fs.writeFileSync(f, Buffer.from([255, 0, 1]));
  await assert.rejects(readSources([f]), /UTF-8/);
  const pdf = path.join(cwd, 'bad.pdf');
  fs.writeFileSync(pdf, 'not a PDF');
  await assert.rejects(readSources([pdf]), /bad.pdf/);
  assert.deepEqual(tm.projects.get(p.id), p);
  const task = tm.create({ prompt: 'one' });
  await done(task);
  assert.throws(() => tm.update(task.id, { title: 'new title', projectId: 'missing' }), /no longer/);
  assert.equal(task.title, 'one');
});

test('agents in the same folder queue across projects, including symlink aliases. Other folders run concurrently', async (t) => {
  const { tm, dir, cwd } = setup(t);
  const project = tm.projects.save({ name: 'A', cwd });
  const alias = path.join(dir, 'alias');
  fs.symlinkSync(cwd, alias, 'dir');
  const first = tm.create({ prompt: 'slow one', projectId: project.id });
  const second = tm.create({ prompt: 'two', cwd: alias });
  const third = tm.create({ prompt: 'three' });
  assert.equal(first.status, 'running');
  assert.equal(second.status, 'queued');
  assert.deepEqual(second.queuedFor, { kind: 'folder', id: first.id });
  assert.equal(third.status, 'running');
  await Promise.all([done(first), done(second), done(third)]);
  assert.equal(second.queuedFor, undefined);
});

test('a queued session says what it waits for, and the reason follows the sessions ahead of it', async (t) => {
  const { tm, dir, cwd } = setup(t);
  const base = tm.settings.get();
  tm.settings = { get: () => ({ ...base, maxParallel: 1 }) };
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  const first = tm.create({ prompt: 'slow one', cwd });
  const second = tm.create({ prompt: 'slow two', cwd: other });
  const third = tm.create({ prompt: 'three', cwd });
  const fourth = tm.create({ prompt: 'four', cwd: other });
  assert.deepEqual([second, third, fourth].map((x) => x.queuedFor), [{ kind: 'slots' }, { kind: 'folder', id: first.id }, { kind: 'slots' }]);
  const queuedAt = third.updatedAt;
  await done(first);
  assert.equal(second.status, 'running');
  assert.deepEqual(third.queuedFor, { kind: 'slots' });
  assert.deepEqual(fourth.queuedFor, { kind: 'folder', id: second.id });
  assert.equal(third.updatedAt, queuedAt, 'a new reason does not reorder the session list');
  await Promise.all([done(second), done(third), done(fourth)]);
});

test('a queued session can change to read only, and then starts without waiting', async (t) => {
  const { tm, cwd } = setup(t);
  const first = tm.create({ prompt: 'slow one', cwd });
  const second = tm.create({ prompt: 'slow two', cwd });
  await tm.setAutonomy(second.id, 'edits');
  assert.equal(second.status, 'queued');
  await tm.setAutonomy(second.id, 'read');
  assert.deepEqual([first.status, second.status, second.queuedFor], ['running', 'running', undefined]);
  await assert.rejects(() => tm.setAutonomy(second.id, 'edits'), /current turn/);
  await Promise.all([done(first), done(second)]);
  // The other way round, with a process that is still open from the turn before.
  const third = tm.create({ prompt: 'slow three', cwd });
  tm.send(second.id, 'slow four');
  assert.equal(second.status, 'running', 'reading waits for nobody');
  await Promise.all([done(third), done(second)]);
});

test('a queued message can be taken back for editing, with its files', async (t) => {
  const { tm, cwd } = setup(t);
  const first = tm.create({ prompt: 'slow one', cwd });
  const second = tm.create({ prompt: 'two', cwd, attachments: [{ name: 'data.csv', data: Buffer.from('a,b').toString('base64') }] });
  const [{ id }] = second.pending;
  const msg = tm.removePending(second.id, id);
  assert.equal(second.status, 'stopped');
  assert.deepEqual([msg.text, msg.files.map((f) => [f.name, f.size])], ['two', [['data.csv', 3]]]);
  assert.throws(() => tm.removePending(second.id, id), /sent already/);
  tm.send(second.id, 'two, edited', msg.files);
  assert.deepEqual(second.pending[0].files, ['__uploads/data.csv'], 'no second copy');
  await Promise.all([done(first), done(second)]);
  assert.equal(tm.events(second.id).find((e) => e.kind === 'user').text, 'two, edited');
});

test('optional worktree starts on a new branch at HEAD and keeps uncommitted work isolated', async (t) => {
  const { tm, cwd } = setup(t);
  const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git(cwd, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(cwd, 'tracked'), 'committed');
  git(cwd, 'add', 'tracked');
  git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(cwd, 'tracked'), 'local');
  const p = tm.projects.save({ name: 'Sample', cwd });
  const opts = { prompt: 'hello', projectId: p.id, cwd, folderMode: 'default', worktree: true, branch: 'feat/test' };
  await assert.rejects(tm.start({ ...opts, branch: '-f' }), /branch/);
  await assert.rejects(tm.start({ ...opts, branch: '../outside' }));
  const task = await tm.start(opts);
  await done(task);
  assert.equal(git(task.cwd, 'branch', '--show-current'), opts.branch);
  assert.equal(git(cwd, 'branch', '--show-current'), 'main');
  assert.equal(fs.readFileSync(path.join(task.cwd, 'tracked'), 'utf8'), 'committed');
  assert.equal(fs.readFileSync(path.join(cwd, 'tracked'), 'utf8'), 'local');
  await assert.rejects(tm.start(opts), /already exists/);
  tm.remove(task.id);
  assert.ok(fs.existsSync(task.cwd));
});

test('stopping during startup never sends the cancelled turn and frees the project folder', async (t) => {
  const { tm, cwd } = setup(t);
  const first = tm.create({ cwd, prompt: 'cancel before the agent starts' });
  const next = tm.create({ cwd, prompt: 'go next' });
  assert.equal(next.status, 'queued');
  await tm.stop(first.id);
  assert.equal(next.status, 'running');
  await done(next);
  assert.equal(first.status, 'stopped');
  assert.ok(!fake.created.some((s) => s.task.id === first.id && s.sent.length));
});

test('continuing a project chat in a terminal restores its empty chat folder and preserves its session', async (t) => {
  const { tm, cwd } = setup(t);
  const project = tm.projects.save({ name: 'Work', cwd });
  const chat = tm.create({ projectId: project.id, autonomy: 'read', folderMode: 'separate', prompt: 'hello' });
  await done(chat);
  const sid = chat.sessionId;
  tm.closeSession(chat.id);
  assert.ok(!fs.existsSync(chat.cwd));
  assert.equal(tm.releaseForTerminal(chat.id), chat.cwd);
  assert.ok(fs.statSync(chat.cwd).isDirectory());
  assert.notEqual(chat.cwd, cwd);
  assert.equal(chat.sessionId, sid);
  assert.equal(chat.projectId, project.id);
});

test('a slow agent startup cannot take over a new turn after stop and retry', async (t) => {
  const { tm, cwd } = setup(t);
  let rejectStart;
  let first;
  const starting = new Promise((resolve) => {
    tm.createSession = (task) => {
      first = fake.createSession(task);
      first.start = () => new Promise((_, reject) => {
        rejectStart = reject;
        resolve();
      });
      return first;
    };
  });
  const task = tm.create({ cwd, prompt: 'first turn' });
  await starting;
  assert.throws(() => tm.releaseForTerminal(task.id), /finish/);
  await tm.stop(task.id);
  assert.ok(first.closed);
  // The agent never had it: back in the queue, held, and said so.
  assert.deepEqual(task.pending.map((p) => p.text), ['first turn']);
  assert.ok(task.heldAt);
  assert.match(tm.events(task.id).at(-1).text, /back in the queue/);
  tm.createSession = fake.createSession;
  tm.send(task.id, 'second turn');   // what you write now goes; the held one waits for Send now
  await done(task);
  rejectStart(new Error('aborted startup'));
  await new Promise((resolve) => setImmediate(resolve));
  await done(task);
  assert.deepEqual(task.pending.map((p) => p.text), ['first turn']);
  tm.sendPendingNow(task.id, task.pending[0].id);
  for (let i = 0; i < 100 && task.pending.length; i++) await new Promise((r) => setTimeout(r, 20));
  await done(task);
  assert.equal(task.status, 'done');
  assert.deepEqual(first.sent, []);
  assert.deepEqual(tm.live.get(task.id).session.sent, ['second turn', 'first turn']);
});

test('a session can start without a folder and add one after discussion while preserving its folder and id', async (t) => {
  const { tm, cwd, load } = setup(t);
  const session = tm.create({ prompt: 'Explain this idea' });
  assert.equal(session.autonomy, 'ask');
  assert.equal(session.ownFolder, true);
  assert.ok(!('mode' in session));
  await done(session);
  const { id, sessionId, cwd: original } = session;
  assert.throws(() => tm.update(id, { addDirs: ['missing'] }), /existing folder/);
  assert.ok(session.live);
  tm.update(id, { addDirs: [original, cwd, cwd] });
  assert.deepEqual(load().get(id).addDirs, [cwd]);
  tm.send(id, 'Review the new folder');
  assert.throws(() => tm.update(id, { addDirs: [] }), /finish/);
  await assert.rejects(tm.setAutonomy(id, 'read'), /finish/);
  await done(session);
  const resumed = tm.live.get(id).session;
  assert.equal(resumed.resumed, true);
  assert.equal(session.sessionId, sessionId);
  assert.equal(session.cwd, original);
  assert.deepEqual(claudeOptions(resumed.task).additionalDirectories, [cwd, resumed.task.uploadsDir]);
  assert.deepEqual(codexPolicy(resumed.task).sandboxPolicy.writableRoots, [cwd]);
  assert.ok(codexPolicy(resumed.task).developerInstructions.includes(cwd));
  tm.update(id, { addDirs: [] });
  tm.send(id, 'Continue');
  await done(session);
  assert.deepEqual(tm.live.get(id).session.task.addDirs, []);
  assert.equal(session.sessionId, sessionId);
});

test('a writable extra folder queues other writers while allowing read-only work', async (t) => {
  const { tm, cwd } = setup(t);
  const a = tm.create({ prompt: 'slow one', addDirs: [cwd] });
  const b = tm.create({ prompt: 'next', cwd });
  const c = tm.create({ prompt: 'read', cwd, autonomy: 'read' });
  assert.equal(a.status, 'running');
  assert.equal(b.status, 'queued');
  assert.equal(c.status, 'running');
  await Promise.all([done(a), done(b), done(c)]);
});

test('one session with Full access never changes the default for the next session', async (t) => {
  const { tm } = setup(t);
  const first = tm.create({ autonomy: 'full', prompt: 'first' });
  const second = tm.create({ prompt: 'second' });
  assert.equal(first.autonomy, 'full');
  assert.equal(second.autonomy, 'ask');
  await Promise.all([done(first), done(second)]);
});

test('sessions of projects outside the sidebar stay in Recents while they matter', () => {
  const now = Date.now(), day = 24 * 60 * 60 * 1000;
  const at = (days, more = {}) => inRecents({ status: 'done', updatedAt: now - days * day, ...more }, now);
  assert.deepEqual([at(0), at(6.9), at(7.1)], [true, true, false]);
  for (const more of [{ status: 'waiting' }, { status: 'running' }, { status: 'queued' }, { status: 'live' }, { pinned: true }]) assert.equal(at(30, more), true);
  assert.equal(at(0, { lastMessageAt: now - 8 * day }), false, 'a tool event does not extend the seven-day window');
  assert.equal(inRecents({ status: 'done', createdAt: now - day }, now), true);
});

test('projects keep the order they were dragged into, also after editing and a restart', (t) => {
  const { tm, load } = setup(t);
  const [a, b, c] = ['A', 'B', 'C'].map((name) => tm.projects.save({ name, pinned: true }));
  const names = (manager) => [...manager.projects.items].sort(compareProjects).map((p) => p.name);
  assert.deepEqual(names(tm), ['A', 'B', 'C']);
  tm.projects.reorder([c.id, a.id, b.id]);
  tm.projects.save({ ...tm.projects.get(a.id), notes: 'edited' });
  assert.deepEqual(names(tm), ['C', 'A', 'B']);
  tm.projects.save({ name: 'AA', pinned: true });
  assert.deepEqual(names(load()), ['C', 'A', 'B', 'AA']);
});

test('a project entry without its id or name is left out and reported, and the others can still be saved', (t) => {
  const { Projects } = require('../src/main/projects');
  const files = require('../src/main/files');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-proj-odd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const written = JSON.stringify([{ id: 'a', name: 'Good', cwd: dir }, { id: 'b', instructions: 'Answer in Chinese' }, null, { name: 'No id' }, { id: 'c', name: 'Odd folder', cwd: 5 }, { id: 'd', name: '  ' }]);
  fs.writeFileSync(path.join(dir, 'projects.json'), written);
  const before = files.problems.length;
  const p = new Projects(dir);
  // One that only lost its name is kept, with what it holds: its conversations stay in it.
  assert.deepEqual(p.items.map((x) => [x.id, x.name]), [['a', 'Good'], ['b', 'Untitled project'], ['c', 'Odd folder'], ['d', 'Untitled project']]);
  assert.equal(p.get('b').instructions, 'Answer in Chinese');
  assert.equal(p.get('c').cwd, '');
  assert.match(files.problems.slice(before).join(' '), /2 projects in projects.json could not be read and are left out\. The file as it was is kept as projects\.json\.damaged-[0-9a-f]{12}\./);
  assert.equal(p.save({ name: 'Another', cwd: dir }).name, 'Another');
  p.save({ name: 'Once more', cwd: dir });
  // What was left out is not lost with the second save, and starting again does not copy it again.
  const kept = () => fs.readdirSync(dir).filter((n) => n.startsWith('projects.json.damaged-'));
  assert.equal(kept().length, 1);
  assert.equal(fs.readFileSync(path.join(dir, kept()[0]), 'utf8'), written);
  fs.writeFileSync(path.join(dir, 'projects.json'), written);
  new Projects(dir);
  assert.equal(kept().length, 1);
});
