const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TaskManager } = require('../src/main/tasks');
const { ArtifactStore, relInside, resolveInside, kindOf, changedSince } = require('../src/main/artifacts');
const { saveUploads, withAttachmentNote } = require('../src/main/attachments');
const { claudeOptions } = require('../src/main/sessions/policy');
const fake = require('./fixtures/fake-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(10); }
  throw new Error('timed out waiting');
}
function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-art-'));
  const data = { taskRoot: path.join(dir, 'Olympus'), maxParallel: 2, defaultAutonomy: 'edits', idleMinutes: 30 };
  return new TaskManager(dir, { get: () => ({ ...data }) }, { sessionFactory: fake.createSession });
}
const artifacts = (tm, id) => tm.events(id).filter((e) => e.kind === 'artifact');

test('files the agent writes become versioned artifacts', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'make a report' });
  await until(() => tm.get(t.id).status === 'done');
  assert.deepStrictEqual(artifacts(tm, t.id).map((a) => [a.rel, a.fileKind, a.version]), [['report.html', 'html', 1]]);

  tm.send(t.id, 'make it better');
  await until(() => artifacts(tm, t.id).length === 2 && tm.get(t.id).status === 'done');
  assert.strictEqual(artifacts(tm, t.id)[1].version, 2);
  const versions = tm.artifactVersions(t.id, 'report.html');
  assert.deepStrictEqual(versions.map((v) => v.n), [1, 2]);
  assert.match(fs.readFileSync(tm.artifacts.versionPath(t.id, 'report.html', 1), 'utf8'), /make a report/);
  assert.match(fs.readFileSync(path.join(tm.get(t.id).cwd, 'report.html'), 'utf8'), /make it better/);

  // The same content again is not a new version.
  assert.strictEqual(tm.artifacts.snapshot(t.id, tm.get(t.id).cwd, 'report.html'), null);
});

test('documents made without a tool call are picked up when the turn ends', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'script a chart' });
  await until(() => tm.get(t.id).status === 'done');
  assert.deepStrictEqual(artifacts(tm, t.id).map((a) => a.rel), ['chart.svg']);
});

test('attachments are read-only copies kept with the session, never in the work folder', async () => {
  const tm = manager();
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-src-')), 'paper.pdf');
  fs.writeFileSync(src, '%PDF-1.4 fake');
  const t = tm.create({ autonomy: 'read', prompt: 'summarize this', attachments: [{ name: 'paper.pdf', path: src }, { name: 'shot.png', data: Buffer.from('png').toString('base64') }] });
  await until(() => tm.get(t.id).status === 'done');
  const task = tm.get(t.id);
  const user = tm.events(t.id).find((e) => e.kind === 'user');
  assert.deepStrictEqual(user.files, ['__uploads/paper.pdf', '__uploads/shot.png']);
  // Stored with the session, read-only, and nothing written into the work folder.
  const shot = path.join(task.uploadsDir, 'shot.png');
  assert.strictEqual(fs.readFileSync(shot, 'utf8'), 'png');
  assert.strictEqual(fs.statSync(shot).mode & 0o222, 0, 'read-only');
  assert.ok(!fs.existsSync(path.join(task.cwd, 'attachments')));
  assert.ok(!fs.existsSync(task.cwd) || fs.readdirSync(task.cwd).length === 0);
  // The agent gets full paths and read access to the uploads folder.
  const session = fake.created.filter((s) => s.task.id === t.id)[0];
  assert.ok(session.sent[0].includes(path.join(task.uploadsDir, 'paper.pdf')));
  assert.ok(require('../src/main/sessions/policy').claudeOptions(task).additionalDirectories.includes(task.uploadsDir));
  // Uploads are listed with the session's files.
  assert.deepStrictEqual(tm.files(t.id).filter((f) => f.upload).map((f) => f.rel).sort(), ['__uploads/paper.pdf', '__uploads/shot.png']);
  // A second file with the same name does not overwrite the first.
  assert.deepStrictEqual(saveUploads(task.uploadsDir, [{ name: 'paper.pdf', path: src }]), ['__uploads/paper (2).pdf']);
  assert.strictEqual(withAttachmentNote('hi', [], task), 'hi');
});

test('deleting a session sends its uploads to the Trash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-trash-'));
  const trashed = [];
  const data = { taskRoot: path.join(dir, 'Olympus'), maxParallel: 2, defaultAutonomy: 'read', idleMinutes: 30 };
  const tm = new TaskManager(dir, { get: () => ({ ...data }) }, { sessionFactory: fake.createSession, trashItem: async (p) => { trashed.push(p); } });
  const t = tm.create({ autonomy: 'read', prompt: 'look', attachments: [{ name: 'shot.png', data: Buffer.from('png').toString('base64') }] });
  await until(() => tm.get(t.id).status === 'done');
  tm.closeSession(t.id);
  tm.remove(t.id);
  assert.strictEqual(trashed.length, 1);
  assert.match(path.basename(trashed[0]), /^Olympus uploads - /);
  assert.strictEqual(fs.readFileSync(path.join(trashed[0], 'shot.png'), 'utf8'), 'png');
  assert.ok(!fs.existsSync(path.join(dir, 'tasks', t.id)));
});

test('read-only to Ask me resumes the same session with file tools and restores an empty folder', async () => {
  const tm = manager();
  const t = tm.create({ autonomy: 'read', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const cwd = tm.get(t.id).cwd;
  assert.ok(tm.get(t.id).ownFolder);
  assert.ok(!claudeOptions(t).tools.includes('Write'));

  await tm.setAutonomy(t.id, 'ask');
  assert.strictEqual(t.autonomy, 'ask');
  assert.ok(!fs.existsSync(cwd), 'empty folder removed when the chat session closed');
  assert.strictEqual(claudeOptions(t).tools, undefined);

  tm.send(t.id, 'make the report');
  await until(() => tm.get(t.id).status === 'done' && artifacts(tm, t.id).length === 1);
  const sessions = fake.created.filter((s) => s.task.id === t.id);
  assert.strictEqual(sessions.length, 2, 'restart with the new tool list');
  assert.strictEqual(sessions[1].resumed, true, 'and it resumes the same conversation');
  assert.ok(fs.existsSync(path.join(cwd, 'report.html')));

  // Deleting keeps folders that have files in them.
  tm.closeSession(t.id);
  tm.remove(t.id);
  assert.ok(fs.existsSync(path.join(cwd, 'report.html')));
});

test('paths cannot escape the conversation folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-out-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  fs.writeFileSync(path.join(root, 'ok.md'), '# hi');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  assert.ok(resolveInside(root, 'ok.md'));
  assert.strictEqual(resolveInside(root, '../' + path.basename(outside) + '/secret.txt'), null);
  assert.strictEqual(resolveInside(root, 'link.txt'), null);
  assert.strictEqual(resolveInside(root, path.join(outside, 'secret.txt')), null);
  assert.strictEqual(relInside(root, path.join(root, 'ok.md')), 'ok.md');
  assert.strictEqual(relInside(root, path.join(outside, 'secret.txt')), null);
});

test('inline previews and kinds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-inl-'));
  const store = new ArtifactStore(dir);
  const a = store.inline('conv', 'html', '<h1>Hi</h1>');
  assert.match(a.rel, /^__inline\/[0-9a-f]{16}\.html$/);
  assert.ok(store.inlinePath('conv', a.rel.slice(9)));
  assert.strictEqual(store.inlinePath('conv', '../../etc/passwd'), null);
  assert.throws(() => store.inline('conv', 'exe', 'x'));
  assert.deepStrictEqual(['a.HTML', 'b.md', 'c.pdf', 'd.csv', 'e.py', 'f.bin'].map(kindOf), ['html', 'markdown', 'pdf', 'csv', 'code', null]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-chg-'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', 'x.html'), '');
  fs.writeFileSync(path.join(root, 'a.html'), '');
  fs.writeFileSync(path.join(root, 'a.py'), '');
  assert.deepStrictEqual(changedSince(root, 0).map((p) => path.basename(p)), ['a.html']);
});
