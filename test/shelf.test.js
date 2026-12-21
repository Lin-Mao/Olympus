// Artifacts: the documents a user asked to keep (src/main/shelf.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskManager } = require('../src/main/tasks');
const { takeMarks } = require('../src/main/shelf');
const { previewRoot } = require('../src/main/workspace-files');
const { claudeOptions, codexPolicy } = require('../src/main/sessions/policy');
const fake = require('./fixtures/fake-session');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-shelf-'));
  const cwd = path.join(dir, 'Work');
  fs.mkdirSync(cwd);
  const load = () => {
    const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, defaultAutonomy: 'edits' }) }, { sessionFactory: fake.createSession });
    t.after(() => tm.stopAll());
    return tm;
  };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, cwd, load, tm: load() };
}
async function done(tm, task) {
  for (let i = 0; tm.get(task.id).status !== 'done' && i < 400; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(tm.get(task.id).status, 'done');
  return task;
}
const read = (tm, a, n) => fs.readFileSync(tm.artifacts.versionPath(a.id, a.rel, n), 'utf8');
const notes = (tm, t) => tm.events(t.id).filter((e) => e.kind === 'note').map((e) => e.text);

test('the request is only read at the very end of a reply and never shown', () => {
  assert.deepEqual(takeMarks('Done.\n\n<!-- olympus-artifact: a b.md -->\n<!-- olympus-artifact: `c.pdf` -->\n'), { text: 'Done.', files: ['a b.md', 'c.pdf'] });
  const code = 'Write:\n```\n<!-- olympus-artifact: a.md -->\n```\nat the end.';
  assert.deepEqual(takeMarks(code), { text: code, files: [] });
  assert.deepEqual(takeMarks('Plain'), { text: 'Plain', files: [] });
  assert.deepEqual(takeMarks('Done.\n<!-- olympus-deliver: a b.pdf -->\n<!-- olympus-artifact: report.xlsx -->\n<!-- olympus-deliver: `report.xlsx` -->'),
    { text: 'Done.', files: ['report.xlsx'], deliveries: ['a b.pdf', 'report.xlsx'] });
  const example = 'Example:\n```html\n<!-- olympus-deliver: draft.md -->\n```';
  assert.deepEqual(takeMarks(example), { text: example, files: [] });
});

test('a file is added when the user asks for it, and not because the agent wants to', async (t) => {
  const { tm, cwd } = setup(t);
  fs.writeFileSync(path.join(cwd, 'report.md'), 'one');
  const task = await done(tm, tm.create({ cwd, prompt: 'mark report.md after writing a report' }));
  assert.deepEqual(tm.shelf.list(), []);
  assert.match(notes(tm, task)[0], /^Not added to Artifacts: report\.md\. To keep it/);
  assert.ok(tm.events(task.id).every((e) => !/olympus-artifact/.test(e.text || '') || e.kind === 'user'));

  tm.send(task.id, 'mark report.md: put it in Artifacts');
  await new Promise((r) => setTimeout(r, 20));
  await done(tm, task);
  const [a] = tm.shelf.list();
  assert.deepEqual([a.rel, a.sessionId, a.versions, a.missing], ['report.md', task.id, [1], false]);
  assert.equal(notes(tm, task).at(-1), 'Added to Artifacts: report.md');
  assert.equal(notes(tm, task).length, 2);

  tm.send(task.id, 'mark nothing.md for Artifacts');
  await new Promise((r) => setTimeout(r, 20));
  await done(tm, task);
  assert.match(notes(tm, task).at(-1), /nothing\.md was not found/);
});

test('a memory proposal and a request for Artifacts can end the same reply, in either order', async (t) => {
  const { tm, cwd } = setup(t);
  fs.writeFileSync(path.join(cwd, 'a.md'), 'a');
  fs.writeFileSync(path.join(cwd, 'b.md'), 'b');
  const task = await done(tm, tm.create({ cwd, prompt: 'Put both in Artifacts' }));
  const entry = tm.live.get(task.id);
  entry.memoryInstructions = require('../src/main/memory-context').suggestionRules;
  tm.turnInfo.set(task.id, { writes: new Map(), captured: new Set() });
  const memory = '<olympus-memory>{"heading":"h","content":"c"}</olympus-memory>';
  entry.session.emit('event', { kind: 'text', text: `One.\n<!-- olympus-artifact: a.md -->\n${memory}` });
  entry.session.emit('event', { kind: 'text', text: `Two.\n${memory}\n<!-- olympus-artifact: b.md -->` });
  tm.turnInfo.delete(task.id);
  assert.deepEqual(tm.events(task.id).slice(-4).map((e) => e.text), ['One.', 'Added to Artifacts: a.md', 'Two.', 'Added to Artifacts: b.md']);
});

test('it keeps the versions from before it was added, and all of them when its session is deleted', async (t) => {
  const { tm, cwd, load } = setup(t);
  const task = await done(tm, tm.create({ cwd, prompt: 'make one' }));
  tm.send(task.id, 'make two');
  await new Promise((r) => setTimeout(r, 40));
  await done(tm, task);
  const { item } = tm.shelf.add(task.id, path.join(cwd, 'report.html'));
  assert.equal(tm.shelf.add(task.id, path.join(cwd, 'report.html')).added, false);
  assert.deepEqual([read(tm, item, 1), read(tm, item, 2)], ['<h1>make one</h1>', '<h1>make two</h1>']);
  tm.remove(task.id);
  const again = load();
  const [a] = again.shelf.list();
  assert.deepEqual([a.sessionId, a.versions], [null, [1, 2]]);
  assert.equal(read(again, a, 1), '<h1>make one</h1>');
  // The file can go too: the saved versions can still be read.
  fs.rmSync(path.join(cwd, 'report.html'));
  assert.equal(again.shelf.list()[0].missing, true);
  assert.equal(previewRoot(again, a.id, a.rel).cwd, cwd);
  again.shelf.remove(a.id);
  assert.equal(fs.existsSync(path.dirname(again.artifacts.dir(a.id))), false);
});

test('a change from another session is pointed out and the version before it kept', async (t) => {
  const { tm, cwd } = setup(t);
  const own = await done(tm, tm.create({ cwd, prompt: 'make mine', title: 'Owner' }));
  const { item } = tm.shelf.add(own.id, path.join(cwd, 'report.html'));
  const other = await done(tm, tm.create({ cwd, prompt: 'make theirs', title: 'Other' }));
  assert.deepEqual(tm.shelf.list()[0].notice, { by: 'Other' });
  assert.deepEqual([read(tm, item, 1), read(tm, item, 2)], ['<h1>make mine</h1>', '<h1>make theirs</h1>']);
  tm.shelf.opened(item.id);
  assert.equal(tm.shelf.list()[0].notice, undefined);
  fs.writeFileSync(path.join(cwd, 'report.html'), 'typed by hand');
  assert.deepEqual(tm.shelf.list()[0].notice, { by: null });
  tm.send(own.id, 'make mine again');
  await new Promise((r) => setTimeout(r, 40));
  await done(tm, own);
  assert.equal(tm.shelf.list()[0].notice, undefined);

  // Every agent knows the rule; only the others are told to leave the file alone.
  const file = JSON.stringify(path.join(cwd, 'report.html'));
  assert.ok(tm.shelf.context(other).includes(file) && !tm.shelf.context(own).includes(file));
  for (const text of [claudeOptions({ ...other, shelfContext: tm.shelf.context(other) }).append, codexPolicy({ ...other, shelfContext: tm.shelf.context(other) }).developerInstructions]) {
    assert.ok(text.includes('olympus-artifact') && text.includes(file));
  }
  tm.shelf.move(item.id, other.id);
  assert.ok(tm.shelf.context(own).includes(file) && !tm.shelf.context(other).includes(file));
});

test('files Olympus cannot preview are kept too, and nothing outside the session’s folders', async (t) => {
  const { tm, cwd, dir } = setup(t);
  fs.writeFileSync(path.join(cwd, 'talk.pptx'), 'slides');
  fs.writeFileSync(path.join(dir, 'private.md'), 'no');
  const task = await done(tm, tm.create({ cwd, prompt: 'hello' }));
  tm.shelf.add(task.id, path.join(cwd, 'talk.pptx'));
  assert.deepEqual(tm.shelf.list().map((a) => [a.rel, a.kind, a.versions]), [['talk.pptx', null, [1]]]);
  assert.throws(() => tm.shelf.add(task.id, path.join(dir, 'private.md')), /not found in this session/);
});

test('after a worktree is merged and removed, the document is found in the original folder', async (t) => {
  const { tm, cwd, dir } = setup(t);
  const root = path.join(dir, 'tree');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'docs'));
  for (const base of [root, cwd]) fs.writeFileSync(path.join(base, 'docs', 'plan.md'), 'plan');
  const task = await done(tm, tm.create({ cwd: root, prompt: 'hello' }));
  tm.shelf.add(task.id, path.join(root, 'docs', 'plan.md'));
  task.worktree = { root, source: cwd, removed: true };
  fs.rmSync(root, { recursive: true });
  const [a] = tm.shelf.list();
  assert.deepEqual([a.cwd, a.missing], [cwd, false]);
});

test('a document from a removed worktree follows a merge that changed it, and an unmerged one is read once', async (t) => {
  const { tm, cwd, dir } = setup(t);
  const root = path.join(dir, 'tree');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'plan.md'), 'plan from the worktree');
  fs.writeFileSync(path.join(cwd, 'plan.md'), 'the merge joined it with other changes');
  const task = await done(tm, tm.create({ cwd: root, prompt: 'hello' }));
  tm.shelf.add(task.id, path.join(root, 'plan.md'));
  fs.rmSync(root, { recursive: true });
  // Discarded without a merge: the file in the original folder is another one. It is compared once,
  // not at every look at the list.
  task.worktree = { root, source: cwd, removed: true };
  let reads = 0;
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => { if (String(file).endsWith(path.join('Work', 'plan.md'))) reads++; return readFileSync(file, ...rest); });
  for (let i = 0; i < 5; i++) assert.equal(tm.shelf.list()[0].missing, true);
  assert.equal(reads, 1);
  // It changes: looked at again, once.
  fs.writeFileSync(path.join(cwd, 'plan.md'), 'changed again, and longer');
  for (let i = 0; i < 3; i++) assert.equal(tm.shelf.list()[0].missing, true);
  assert.equal(reads, 2);
  // Its branch was merged when the worktree was put away. A file Git does not keep did not come over
  // with the merge: the one of that name in the original folder is still another file.
  const git = (...args) => require('child_process').execFileSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgSign=false', ...args], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(cwd, '.gitignore'), 'plan.md\n');
  git('add', '.gitignore'); git('commit', '-qm', 'ignore the plan');
  task.worktree.merged = true;
  fs.writeFileSync(path.join(cwd, 'plan.md'), 'ignored, and changed once more to be looked at');
  assert.equal(tm.shelf.list()[0].missing, true, 'not the older file that Git does not keep');
  // Kept by Git, it is the merged file: the document is found there.
  fs.writeFileSync(path.join(cwd, '.gitignore'), '');
  git('add', '-A'); git('commit', '-qm', 'the merge brought the plan');
  fs.writeFileSync(path.join(cwd, 'plan.md'), 'the merge joined it with other changes, for good');
  const [a] = tm.shelf.list();
  assert.deepEqual([a.cwd, a.missing], [cwd, false]);
});

test('a name with brackets in it is that name to Git, not a pattern another file answers to', async (t) => {
  const { tm, cwd, dir } = setup(t);
  const root = path.join(dir, 'tree');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'report[1].html'), 'the report from the worktree');
  const task = await done(tm, tm.create({ cwd: root, prompt: 'hello' }));
  tm.shelf.add(task.id, path.join(root, 'report[1].html'));
  fs.rmSync(root, { recursive: true });
  // In the original folder Git keeps report1.html, and ignores report[1].html, an older one.
  const git = (...args) => require('child_process').execFileSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgSign=false', ...args], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(cwd, '.gitignore'), 'report\\[1\\].html\n');
  fs.writeFileSync(path.join(cwd, 'report1.html'), 'another report, kept by Git');
  fs.writeFileSync(path.join(cwd, 'report[1].html'), 'an older report that Git does not keep');
  git('add', '-A'); git('commit', '-qm', 'reports');
  assert.equal(require('child_process').execFileSync('git', ['-C', cwd, 'ls-files'], { encoding: 'utf8' }).includes('report[1]'), false, 'the test: the file is ignored');
  task.worktree = { root, source: cwd, removed: true, merged: true };
  assert.equal(tm.shelf.list()[0].missing, true, 'the document became the older file that Git does not keep');
});

test('where Git cannot say whether a file came over with the merge, it is asked again less and less often', async (t) => {
  const { tm, cwd, dir } = setup(t);
  const root = path.join(dir, 'tree');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'plan.md'), 'plan from the worktree');
  fs.writeFileSync(path.join(cwd, 'plan.md'), 'another text under the same name');
  const task = await done(tm, tm.create({ cwd: root, prompt: 'hello' }));
  tm.shelf.add(task.id, path.join(root, 'plan.md'));
  fs.rmSync(root, { recursive: true });
  // Merged, but the original folder is no checkout: Git has no answer.
  task.worktree = { root, source: cwd, removed: true, merged: true };
  const cp = require('child_process');
  let asked = 0;
  const execFileSync = cp.execFileSync;
  t.mock.method(cp, 'execFileSync', (cmd, args, ...rest) => { if (cmd === 'git' && args.includes('ls-files')) asked++; return execFileSync(cmd, args, ...rest); });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const look = (after) => { now += after; return tm.shelf.list()[0].missing; };
  assert.equal(look(0), true);
  assert.equal(asked, 1);
  for (let i = 0; i < 5; i++) look(5000);          // 25 s on: not yet
  assert.equal(asked, 1);
  look(10000);                                     // 35 s: again
  assert.equal(asked, 2);
  for (let i = 0; i < 5; i++) look(20000);         // 100 s after that: not yet, the wait is two minutes now
  assert.equal(asked, 2);
  look(30000);
  assert.equal(asked, 3);
  // The file changes: asked again after half a minute, not after two more minutes, and not at every look.
  fs.writeFileSync(path.join(cwd, 'plan.md'), 'changed, and longer than before');
  look(1000);
  assert.equal(asked, 3);
  look(31000);
  assert.equal(asked, 4);
  for (let i = 0; i < 5; i++) { fs.appendFileSync(path.join(cwd, 'plan.md'), ' and more'); look(2000); }
  assert.equal(asked, 4, 'a file that grows at every look');
});

test('a document whose saved versions cannot be read does not take the list down with it', async (t) => {
  const { tm, cwd } = setup(t);
  for (const name of ['good.md', 'bad.md']) fs.writeFileSync(path.join(cwd, name), name);
  const task = await done(tm, tm.create({ cwd, prompt: 'hello' }));
  const good = tm.shelf.add(task.id, path.join(cwd, 'good.md')).item;
  const bad = tm.shelf.add(task.id, path.join(cwd, 'bad.md')).item;
  const index = path.join(tm.artifacts.dir(bad.id), 'index.json');
  fs.writeFileSync(index, '{"files":{"bad.md":[{"n":1');
  fs.rmSync(index + '.bak', { force: true });
  t.mock.method(console, 'error', () => {});
  const rows = tm.shelf.list();
  assert.deepEqual(rows.map((r) => [r.rel, r.versions.length > 0]).sort(), [['bad.md', false], ['good.md', true]]);
  // The others go on as before, and the damaged one can be taken out.
  fs.writeFileSync(path.join(cwd, 'good.md'), 'changed');
  assert.equal(tm.shelf.list().find((r) => r.id === good.id).versions.length, 2);
  tm.shelf.opened(good.id);
  tm.shelf.remove(bad.id);
  assert.deepEqual(tm.shelf.list().map((r) => r.rel), ['good.md']);
});

test('when the Trash refuses, the saved versions of a removed document stay where they are', async (t) => {
  const { cwd, dir } = setup(t);
  const trashed = [];
  let refuse = true;
  const tm = new TaskManager(dir, { get: () => ({ taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, defaultAutonomy: 'edits' }) }, {
    sessionFactory: fake.createSession,
    trashItem: async (p) => { if (refuse) throw new Error('Failed to move item to Trash'); trashed.push(p); fs.rmSync(p, { recursive: true }); },
  });
  t.after(() => tm.stopAll());
  t.mock.method(console, 'error', () => {});
  for (const name of ['one.md', 'two.md']) fs.writeFileSync(path.join(cwd, name), name);
  const task = await done(tm, tm.create({ cwd, prompt: 'hello' }));
  const one = tm.shelf.add(task.id, path.join(cwd, 'one.md')).item;
  const two = tm.shelf.add(task.id, path.join(cwd, 'two.md')).item;
  const versions = (a) => path.dirname(tm.artifacts.dir(a.id));
  assert.ok(fs.existsSync(versions(one)) && fs.existsSync(versions(two)));
  tm.shelf.remove(one.id);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(tm.shelf.list().map((r) => r.rel), ['two.md'], 'it is out of the list');
  assert.ok(fs.existsSync(versions(one)), 'its versions were not deleted for good');
  assert.ok(fs.readdirSync(path.join(versions(one), 'versions')).length > 0);
  // With a Trash that takes them, they go there.
  refuse = false;
  tm.shelf.remove(two.id);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(trashed, [versions(two)]);
  assert.ok(fs.existsSync(path.join(cwd, 'two.md')), 'the file itself is never touched');
});
