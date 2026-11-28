const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TaskManager } = require('../src/main/tasks');
const { ArtifactStore, relInside, resolveInside, kindOf, changedSince } = require('../src/main/artifacts');
const { saveAttachments, withAttachmentNote } = require('../src/main/attachments');
const { claudeOptions } = require('../src/main/sessions/policy');
const fake = require('./fixtures/fake-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(10); }
  throw new Error('timed out waiting');
}
function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-art-'));
  const data = { taskRoot: path.join(dir, 'Agora'), maxParallel: 2, defaultAutonomy: 'edits', idleMinutes: 30 };
  return new TaskManager(dir, { get: () => ({ ...data }) }, { sessionFactory: fake.createSession });
}
const artifacts = (tm, id) => tm.events(id).filter((e) => e.kind === 'artifact');

test('files the agent writes become versioned artifacts', async () => {
  const tm = manager();
  const t = tm.create({ mode: 'task', prompt: 'make a report' });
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
  const t = tm.create({ mode: 'task', prompt: 'script a chart' });
  await until(() => tm.get(t.id).status === 'done');
  assert.deepStrictEqual(artifacts(tm, t.id).map((a) => a.rel), ['chart.svg']);
});

test('attachments are copied into the folder and named in the message', async () => {
  const tm = manager();
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agora-src-')), 'paper.pdf');
  fs.writeFileSync(src, '%PDF-1.4 fake');
  const t = tm.create({ mode: 'chat', prompt: 'summarize this', attachments: [{ name: 'paper.pdf', path: src }, { name: 'shot.png', data: Buffer.from('png').toString('base64') }] });
  await until(() => tm.get(t.id).status === 'done');
  const user = tm.events(t.id).find((e) => e.kind === 'user');
  assert.deepStrictEqual(user.files, ['attachments/paper.pdf', 'attachments/shot.png']);
  assert.strictEqual(fs.readFileSync(path.join(tm.get(t.id).cwd, 'attachments/shot.png'), 'utf8'), 'png');
  const sent = fake.created.filter((s) => s.task.id === t.id)[0].sent[0];
  assert.match(sent, /summarize this[\s\S]*attachments\/paper\.pdf[\s\S]*attachments\/shot\.png/);
  // A second file with the same name does not overwrite the first.
  assert.deepStrictEqual(saveAttachments(tm.get(t.id).cwd, [{ name: 'paper.pdf', path: src }]), ['attachments/paper (2).pdf']);
  assert.strictEqual(withAttachmentNote('hi', []), 'hi');
});

test('a plain chat leaves no folder behind, and switching to Cowork restarts the agent with file tools', async () => {
  const tm = manager();
  const t = tm.create({ mode: 'chat', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const cwd = tm.get(t.id).cwd;
  assert.ok(tm.get(t.id).ownFolder);
  assert.deepStrictEqual(claudeOptions(tm.get(t.id)).disallowedTools.includes('Write'), true);

  tm.setMode(t.id, 'task');
  assert.strictEqual(tm.get(t.id).mode, 'task');
  assert.ok(!fs.existsSync(cwd), 'empty folder removed when the chat session closed');
  assert.deepStrictEqual(claudeOptions(tm.get(t.id)).disallowedTools, []);

  tm.send(t.id, 'make the report');
  await until(() => tm.get(t.id).status === 'done' && artifacts(tm, t.id).length === 1);
  const sessions = fake.created.filter((s) => s.task.id === t.id);
  assert.strictEqual(sessions.length, 2, 'a new session for the new mode');
  assert.strictEqual(sessions[1].resumed, true, 'and it resumes the same conversation');
  assert.ok(fs.existsSync(path.join(cwd, 'report.html')));

  // Deleting keeps folders that have files in them.
  tm.closeSession(t.id);
  tm.remove(t.id);
  assert.ok(fs.existsSync(path.join(cwd, 'report.html')));
});

test('paths cannot escape the conversation folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-out-'));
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-inl-'));
  const store = new ArtifactStore(dir);
  const a = store.inline('conv', 'html', '<h1>Hi</h1>');
  assert.match(a.rel, /^__inline\/[0-9a-f]{16}\.html$/);
  assert.ok(store.inlinePath('conv', a.rel.slice(9)));
  assert.strictEqual(store.inlinePath('conv', '../../etc/passwd'), null);
  assert.throws(() => store.inline('conv', 'exe', 'x'));
  assert.deepStrictEqual(['a.HTML', 'b.md', 'c.pdf', 'd.csv', 'e.py', 'f.bin'].map(kindOf), ['html', 'markdown', 'pdf', 'csv', 'code', null]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-chg-'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', 'x.html'), '');
  fs.writeFileSync(path.join(root, 'a.html'), '');
  fs.writeFileSync(path.join(root, 'a.py'), '');
  assert.deepStrictEqual(changedSince(root, 0).map((p) => path.basename(p)), ['a.html']);
});
