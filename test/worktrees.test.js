const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { TaskManager } = require('../src/main/tasks');
const { Settings } = require('../src/main/settings');
const fake = require('./fixtures/fake-session');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const write = (cwd, text) => fs.writeFileSync(path.join(cwd, 'docs', 'paper.md'), text);
const read = (cwd) => fs.readFileSync(path.join(cwd, 'docs', 'paper.md'), 'utf8');

function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-worktrees-')));
  const cwd = path.join(dir, 'Local repo');
  const trash = path.join(dir, 'Trash');
  const settings = new Settings(dir);
  settings.set({ taskRoot: path.join(dir, 'sessions') });
  const managers = [];
  const load = () => {
    const tm = new TaskManager(dir, settings, {
      sessionFactory: fake.createSession,
      trashItem: async (folder) => fs.renameSync(folder, trash),
    });
    managers.push(tm);
    return tm;
  };
  t.after(() => {
    for (const manager of managers) manager.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(cwd, 'docs'), { recursive: true });
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'commit.gpgSign', 'false');
  write(cwd, 'original\n');
  git(cwd, 'add', 'docs');
  git(cwd, 'commit', '-qm', 'Initial');
  return { tm: load(), settings, cwd, dir, load, trash };
}

async function wait(task, status = 'done') {
  for (let i = 0; i < 400 && task.status !== status; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(task.status, status, task.error || task.status);
}

test('Auto gives concurrent Claude and Codex writers private branches and keeps read-only and resumed sessions in place', async (t) => {
  const { cwd, dir, tm, settings } = setup(t);
  assert.equal(settings.get().worktreeMode, 'auto');
  const project = tm.projects.save({ name: 'Paper', cwd });
  const alias = path.join(dir, 'alias');
  fs.symlinkSync(cwd, alias, 'dir');
  const [first, second, third] = await Promise.all([
    tm.start({ projectId: project.id, prompt: 'approve first' }),
    tm.start({ cwd: alias, agent: 'codex', prompt: 'approve second' }),
    tm.start({ cwd, prompt: 'approve third' }),
  ]);
  assert.equal(first.cwd, cwd);
  assert.equal(first.worktree, null);
  assert.match(second.worktreeBranch, /^olympus\/codex-[\da-f]{8}$/);
  assert.match(third.worktreeBranch, /^olympus\/claude-[\da-f]{8}$/);
  assert.notEqual(second.cwd, third.cwd);
  assert.equal(second.worktree.source, cwd);
  assert.equal(git(cwd, 'branch', '--show-current'), 'main');
  assert.equal(git(third.cwd, 'branch', '--show-current'), third.worktreeBranch);
  await Promise.all([first, second, third].map((task) => wait(task, 'waiting')));
  const reader = await tm.start({ cwd, autonomy: 'read', prompt: 'read' });
  assert.equal(reader.cwd, cwd);
  await wait(reader);
  const resumed = await tm.start({ cwd, prompt: 'next', sessionId: 'saved', worktreeMode: 'always' });
  assert.equal(resumed.status, 'queued');
  assert.equal(resumed.cwd, cwd);
  await assert.rejects(tm.worktreeAction(second.id, 'discard'), /Finish/);
  await tm.stop(first.id);
  await wait(resumed);
  assert.equal(resumed.cwd, cwd);
});

test('An ignored .local/worktrees keeps checkouts in the repo without making the parent dirty', async (t) => {
  const { cwd, tm } = setup(t);
  const parent = path.join(cwd, '.local', 'worktrees');
  fs.mkdirSync(parent, { recursive: true });
  fs.writeFileSync(path.join(cwd, '.gitignore'), '/.local/\n');
  git(cwd, 'add', '.gitignore');
  git(cwd, 'commit', '-qm', 'Ignore private folders');
  const task = await tm.start({ cwd: path.join(cwd, 'docs'), prompt: 'hello', worktreeMode: 'always' });
  await wait(task);
  assert.equal(path.dirname(task.worktree.root), parent);
  assert.equal(task.cwd, path.join(task.worktree.root, 'docs'));
  write(task.worktree.root, 'new draft\n');
  assert.equal(git(cwd, 'status', '--porcelain'), '');
  const review = await tm.worktreeAction(task.id, 'review');
  assert.equal(review.blocked, '');
  await tm.worktreeAction(task.id, 'commit-merge', review.token);
  assert.equal(read(cwd), 'new draft\n');
  assert.equal(fs.existsSync(cwd + '-worktrees'), false);
});

test('An idle parent session allows nested checkout cleanup, but users of the checkout stay protected', async (t) => {
  const { cwd, tm } = setup(t);
  fs.mkdirSync(path.join(cwd, '.local', 'worktrees'), { recursive: true });
  fs.appendFileSync(path.join(cwd, '.git', 'info', 'exclude'), '\n/.local/\n');
  const original = await tm.start({ cwd, prompt: 'approve first' });
  await wait(original, 'waiting');
  const isolated = await tm.start({ cwd, prompt: 'another task' });
  await wait(isolated);
  assert.equal(path.dirname(isolated.cwd), path.join(cwd, '.local', 'worktrees'));
  const { token } = await tm.worktreeAction(isolated.id, 'review');
  const discard = () => tm.worktreeAction(isolated.id, 'discard', token);
  await assert.rejects(discard(), /Another session/);
  await tm.stop(original.id);
  await wait(original, 'stopped');
  const dependent = await tm.start({ cwd: path.join(isolated.cwd, 'docs'), prompt: 'another session' });
  await wait(dependent);
  await assert.rejects(discard(), /Another session/);
  tm.remove(dependent.id);
  await discard();
  assert.equal(fs.existsSync(isolated.cwd), false);
  assert.equal(read(cwd), 'original\n');
  assert.equal(tm.get(original.id).cwd, cwd);
});

test('A visible or symlinked .local/worktrees never receives checkouts', async (t) => {
  const { cwd, tm, dir } = setup(t);
  const parent = path.join(cwd, '.local', 'worktrees');
  const start = async () => {
    const task = await tm.start({ cwd, prompt: 'hello', worktreeMode: 'always' });
    await wait(task);
    assert.equal(path.dirname(task.cwd), cwd + '-worktrees');
  };
  fs.mkdirSync(parent, { recursive: true });
  await start();
  fs.appendFileSync(path.join(cwd, '.git', 'info', 'exclude'), '\n/.local/\n');
  const outside = path.join(dir, 'outside');
  fs.renameSync(parent, outside);
  fs.symlinkSync(outside, parent, 'dir');
  await start();
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('Queue persists, Auto can override it per session, and extra shared folders and writer limits still apply', async (t) => {
  const { cwd, dir, tm, settings } = setup(t);
  const extra = path.join(dir, 'references');
  fs.mkdirSync(extra);
  settings.set({ worktreeMode: 'queue', maxParallel: 1 });
  assert.equal(new Settings(dir).get().worktreeMode, 'queue');
  const options = { cwd, prompt: 'approve writing', addDirs: [extra] };
  await tm.start(options);
  const queued = await tm.start({ cwd, prompt: 'next' });
  assert.equal(queued.status, 'queued');
  assert.equal(queued.cwd, cwd);
  const shared = await tm.start({ ...options, worktreeMode: 'auto' });
  assert.equal(shared.cwd, cwd);
  assert.equal(shared.status, 'queued');
  const isolated = await tm.start({ cwd, prompt: 'next', worktreeMode: 'auto' });
  assert.notEqual(isolated.cwd, cwd);
  assert.equal(isolated.status, 'queued');
  assert.equal(settings.set({ worktreeMode: 'bad' }).worktreeMode, 'auto');
});

test('Auto queues ordinary folders and empty Git repos without initializing or copying them', async (t) => {
  const { dir, tm } = setup(t);
  for (const name of ['notes', 'empty']) {
    const cwd = path.join(dir, name);
    fs.mkdirSync(cwd);
    if (name === 'empty') git(cwd, 'init', '-q');
    await tm.start({ cwd, prompt: 'approve first' });
    const other = await tm.start({ cwd, prompt: 'next' });
    assert.equal(other.status, 'queued');
    assert.equal(other.cwd, cwd);
    assert.equal(fs.existsSync(path.join(cwd, '.git')), name === 'empty');
    assert.equal(fs.existsSync(cwd + '-worktrees'), false);
  }
  const standalone = await tm.start({ prompt: 'standalone' });
  assert.ok(standalone.ownFolder);
  await wait(standalone);
});

test('Auto lets a user cancel, queue, or isolate dirty projects and retains the selected subfolder', async (t) => {
  const { cwd, tm } = setup(t);
  const opts = { cwd: path.join(cwd, 'docs'), prompt: 'approve editing' };
  await tm.start(opts);
  write(cwd, 'uncommitted');
  assert.equal(await tm.start(opts, () => 'cancel'), null);
  assert.equal(tm.list().length, 1);
  const queued = await tm.start(opts, () => 'queue');
  assert.equal(queued.status, 'queued');
  assert.equal(queued.cwd, opts.cwd);
  const isolated = await tm.start(opts, (info) => {
    assert.equal(info.source, cwd);
    return 'isolate';
  });
  assert.equal(isolated.cwd, path.join(isolated.worktree.root, 'docs'));
  assert.equal(read(isolated.worktree.root), 'original\n');
  assert.equal(read(cwd), 'uncommitted');
  await wait(isolated, 'waiting');
});

test('Freshly checked out documents are not reported as new output from the agent', async (t) => {
  const { cwd, tm } = setup(t);
  const task = await tm.start({ cwd, prompt: 'script make chart', worktreeMode: 'always' });
  await wait(task);
  assert.deepEqual(tm.events(task.id).filter((ev) => ev.kind === 'artifact').map((ev) => ev.rel), ['chart.svg']);
  assert.deepEqual(tm.files(task.id).filter((file) => file.newer).map((file) => file.rel), ['chart.svg']);
});

test('Review detects changes even to a new file, requires approval, and preserves the transcript after disposal', async (t) => {
  const { cwd, tm, load, trash } = setup(t);
  const task = await tm.start({ cwd, prompt: 'hello', worktreeMode: 'always' });
  await wait(task);
  const { id, worktreeBranch: branch } = task;
  const wt = task.cwd;
  write(wt, 'updated\n');
  const newFile = path.join(wt, 'new [results].csv');
  fs.writeFileSync(newFile, 'initial');
  const review = await tm.worktreeAction(id, 'review');
  assert.match(review.diff, /\+updated/);
  assert.match(review.changes, /new \[results\].csv/);
  await assert.rejects(tm.worktreeAction(id, 'merge', review.token), /uncommitted/);
  fs.writeFileSync(newFile, 'final data');
  await assert.rejects(tm.worktreeAction(id, 'commit-merge', review.token), /changed/);
  assert.equal(read(cwd), 'original\n');
  const refreshed = await tm.worktreeAction(id, 'review');
  await assert.rejects(tm.worktreeAction(id, 'commit-merge', refreshed.token, [{ cwd }]), /terminal/);
  const pending = tm.worktreeAction(id, 'commit-merge', refreshed.token);
  assert.throws(() => tm.send(id, 'one more change'), /unavailable/);
  await assert.rejects(tm.start({ cwd, prompt: 'another' }), /operation/);
  await pending;
  assert.equal(read(cwd), 'updated\n');
  assert.equal(fs.readFileSync(path.join(cwd, path.basename(newFile)), 'utf8'), 'final data');
  assert.equal(git(cwd, 'status', '--porcelain'), '');
  const again = load();
  const merged = await again.worktreeAction(id, 'review');
  assert.equal(merged.merged, true);
  assert.match(merged.blocked, /No changes/);
  await again.worktreeAction(id, 'discard', merged.token);
  assert.equal(fs.existsSync(wt), false);
  assert.equal(read(trash), 'updated\n');
  assert.equal(git(cwd, 'branch', '--list', branch), '');
  assert.ok(!git(cwd, 'worktree', 'list').includes(wt));
  const archived = load();
  assert.equal(archived.get(id).worktree.removed, true);
  assert.throws(() => archived.send(id, 'more'), /unavailable/);
  assert.ok(archived.events(id).some((ev) => ev.kind === 'user' && ev.text === 'hello'));
});

test('Merge protects the destination from dirty files, branch switches and conflicting changes', async (t) => {
  const { cwd, tm } = setup(t);
  const { id, cwd: wt } = await tm.start({ cwd, prompt: 'hello', worktreeMode: 'always' });
  await wait(tm.get(id));
  write(wt, 'branch\n');
  git(wt, 'commit', '-qam', 'Worktree edit');
  write(cwd, 'local\n');
  const dirty = await tm.worktreeAction(id, 'review');
  assert.match(dirty.blocked, /stash/);
  await assert.rejects(tm.worktreeAction(id, 'merge', dirty.token), /stash/);
  git(cwd, 'commit', '-qam', 'Original edit');
  git(cwd, 'checkout', '-qb', 'other');
  const other = await tm.worktreeAction(id, 'review');
  assert.match(other.blocked, /branch/);
  git(cwd, 'checkout', '-q', 'main');
  const review = await tm.worktreeAction(id, 'review');
  await assert.rejects(tm.worktreeAction(id, 'merge', review.token), /conflicts/);
  assert.equal(read(cwd), 'local\n');
  assert.equal(git(cwd, 'status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(cwd, '.git', 'MERGE_HEAD')), false);
  assert.equal(read(wt), 'branch\n');
});

test('Discard refuses a switched or locked checkout and keeps an unmerged branch and local files recoverable', async (t) => {
  const { cwd, tm, trash, settings } = setup(t);
  settings.set({ worktreeMode: 'always' });
  const task = await tm.start({ cwd, prompt: 'hello', branch: 'paper/review' });
  await wait(task);
  const { id, cwd: wt, worktreeBranch: branch } = task;
  write(wt, 'branch\n');
  git(wt, 'commit', '-qam', 'Independent change');
  write(wt, 'unsaved draft\n');
  const review = await tm.worktreeAction(id, 'review');
  git(cwd, 'worktree', 'lock', wt);
  await assert.rejects(tm.worktreeAction(id, 'discard', review.token), /locked/);
  git(cwd, 'worktree', 'unlock', wt);
  git(wt, 'checkout', '-qb', 'other');
  await assert.rejects(tm.worktreeAction(id, 'discard', review.token), /branch/);
  git(wt, 'checkout', '-q', branch);
  const latest = await tm.worktreeAction(id, 'review');
  await tm.worktreeAction(id, 'discard', latest.token);
  assert.equal(git(cwd, 'show', branch + ':docs/paper.md'), 'branch');
  assert.equal(read(trash), 'unsaved draft\n');
  assert.equal(read(cwd), 'original\n');
});

test('The worktree state says what is left to do, and checking for conflicts leaves everything as it was', async (t) => {
  const { cwd, tm } = setup(t);
  const { id, cwd: wt } = await tm.start({ cwd, prompt: 'hello', worktreeMode: 'always' });
  await wait(tm.get(id));
  const state = () => tm.worktreeAction(id, 'state');
  assert.deepEqual(await state(), { state: 'none', files: 0 });
  assert.equal((await tm.worktreeAction(id, 'review')).untouched, true);
  write(wt, 'mine\n');
  fs.writeFileSync(path.join(wt, 'new file.csv'), '1');
  assert.deepEqual(await state(), { state: 'changed', files: 2 });
  const review = await tm.worktreeAction(id, 'review');
  assert.deepEqual(review.files, [{ path: 'docs/paper.md', added: 1, removed: 1 }, { path: 'new file.csv', untracked: true }]);
  assert.equal(review.blocked, '');

  // The original moves on, first elsewhere and then in the same lines.
  fs.writeFileSync(path.join(cwd, 'other.md'), 'x');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'Other file');
  const before = [git(wt, 'status', '--porcelain'), git(wt, 'rev-parse', 'HEAD'), git(cwd, 'for-each-ref')];
  assert.deepEqual(await state(), { state: 'changed', files: 2 });
  write(cwd, 'theirs\n');
  git(cwd, 'commit', '-qam', 'Same lines');
  assert.deepEqual(await state(), { state: 'conflict', files: 2 });
  const clash = await tm.worktreeAction(id, 'review');
  assert.deepEqual(clash.conflicts, ['docs/paper.md']);
  assert.match(clash.blocked, /conflicts with main/);
  await assert.rejects(tm.worktreeAction(id, 'commit-merge', clash.token), /conflicts/);
  assert.deepEqual([git(wt, 'status', '--porcelain'), git(wt, 'rev-parse', 'HEAD')], before.slice(0, 2));
  assert.equal(git(cwd, 'for-each-ref').split('\n').length, before[2].split('\n').length);

  // Resolved by the session, committed, then merged.
  git(wt, 'add', '.');
  git(wt, 'commit', '-qm', 'Mine');
  assert.equal((await state()).state, 'conflict');
  git(wt, 'merge', '-q', '-X', 'ours', '--no-edit', 'main');
  assert.deepEqual(await state(), { state: 'ready', files: 2 });
  await tm.worktreeAction(id, 'merge', (await tm.worktreeAction(id, 'review')).token);
  assert.deepEqual(await state(), { state: 'merged', files: 0 });
});

test('A folder and the ones inside it are one place to write, but worktrees kept inside are not', async (t) => {
  const { cwd: repo, dir, tm } = setup(t);
  // A plain folder holding a repository, as in a project with code beside its data.
  const outer = path.join(dir, 'Project');
  const code = path.join(outer, 'code');
  fs.mkdirSync(path.join(outer, 'data'), { recursive: true });
  fs.renameSync(repo, code);

  const above = await tm.start({ cwd: outer, prompt: 'approve above' });
  await wait(above, 'waiting');
  // The repository inside gets its own worktree, which runs at once although it lies in the same folder.
  const inside = await tm.start({ cwd: code, prompt: 'approve inside' });
  assert.ok(inside.worktree.root.startsWith(outer + path.sep));
  await wait(inside, 'waiting');
  // Without Git there is only waiting, and the reason names who is in the way.
  const data = await tm.start({ cwd: path.join(outer, 'data'), prompt: 'data' });
  assert.equal(data.status, 'queued');
  assert.deepEqual(data.queuedFor, { kind: 'folder', id: above.id });
  const extra = await tm.start({ cwd: dir + '/sessions', addDirs: [path.join(outer, 'data')], prompt: 'extra', worktreeMode: 'queue' });
  assert.equal(extra.status, 'queued');
  await tm.stop(extra.id);
  const reader = await tm.start({ cwd: code, autonomy: 'read', prompt: 'read' });
  await wait(reader);
  await tm.stop(above.id);
  await wait(data);

  // The other way round: the outer folder waits for the repository, not for worktrees or look-alike names.
  const low = await tm.start({ cwd: path.join(code, 'docs'), prompt: 'approve low' });
  await wait(low, 'waiting');
  fs.mkdirSync(path.join(outer, 'code-old'));
  await wait(await tm.start({ cwd: path.join(outer, 'code-old'), prompt: 'beside' }));
  tm.send(above.id, 'again');
  assert.deepEqual(above.queuedFor, { kind: 'folder', id: low.id });
  await tm.stop(low.id);
  await wait(above);
  assert.equal(inside.status, 'waiting', 'its worktree never held anyone up');

  // A worktree made by hand, kept inside its repository.
  const own = path.join(code, '.local', 'worktrees', 'mine');
  git(code, 'worktree', 'add', '-q', '-b', 'mine', own);
  const main = await tm.start({ cwd: code, prompt: 'approve main' });
  await wait(main, 'waiting');
  assert.equal(main.worktree, null);
  const mine = await tm.start({ cwd: own, prompt: 'approve mine' });
  await wait(mine, 'waiting');
  assert.equal(mine.cwd, own);
  // Two folders of one worktree do share files.
  const part = await tm.start({ cwd: path.join(own, 'docs'), prompt: 'part', worktreeMode: 'queue' });
  assert.deepEqual(part.queuedFor, { kind: 'folder', id: mine.id });
});

test('merging is held back for files still in conflict and for a repository inside the worktree, and discarding keeps submodule history', async (t) => {
  const { cwd, tm, trash } = setup(t);
  const task = await tm.start({ cwd, prompt: 'hello', worktreeMode: 'always' });
  await wait(task);
  const root = task.worktree.root;
  for (const r of [root]) { git(r, 'config', 'user.name', 'Test'); git(r, 'config', 'user.email', 'test@example.com'); git(r, 'config', 'commit.gpgSign', 'false'); }
  // A popped stash that conflicted: no merge in progress, but the file has markers.
  write(root, 'agent edit\n');
  git(root, 'stash');
  write(root, 'other edit\n');
  git(root, 'commit', '-qam', 'other');
  try { git(root, 'stash', 'pop'); } catch { /* conflicts, as meant */ }
  let review = await tm.worktreeAction(task.id, 'review');
  assert.match(review.blocked, /still in conflict: docs\/paper.md/);
  await assert.rejects(tm.worktreeAction(task.id, 'commit-merge', review.token), /still in conflict/);
  assert.equal(read(cwd), 'original\n', 'nothing with markers reached the original');
  git(root, 'checkout', '--theirs', '--', 'docs/paper.md');
  git(root, 'reset', '-q');
  git(root, 'stash', 'drop');
  // A folder that is a repository of its own.
  const tool = path.join(root, 'tool');
  fs.mkdirSync(tool);
  git(tool, 'init', '-q');
  fs.writeFileSync(path.join(tool, 'a.txt'), 'code');
  review = await tm.worktreeAction(task.id, 'review');
  assert.match(review.blocked, /tool\/ is a Git repository of its own/);
  fs.rmSync(tool, { recursive: true, force: true });
  // Submodule history lives in the worktree's own Git folder: it goes to the Trash with the checkout.
  const own = git(root, 'rev-parse', '--absolute-git-dir');
  fs.mkdirSync(path.join(own, 'modules', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(own, 'modules', 'lib', 'HEAD'), 'ref: refs/heads/main\n');
  const trashed = [];
  tm.trashItem = async (folder) => { const to = `${trash}-${trashed.length}`; fs.renameSync(folder, to); trashed.push(to); };
  review = await tm.worktreeAction(task.id, 'review');
  await tm.worktreeAction(task.id, 'discard', review.token);
  assert.equal(trashed.length, 2);
  assert.ok(fs.existsSync(path.join(trashed[1], 'lib', 'HEAD')), 'the submodule history is in the Trash');
});
