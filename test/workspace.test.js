const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Workspace, fileKey } = require('../src/renderer/workspace-state.mjs');
const { browse, fileStamp, previewRoot, retainTabs, releaseTabs } = require('../src/main/workspace-files');

test('pinning across sessions then unpinning restores both previews and leaves chat B selected', () => {
  const w = new Workspace();
  w.openChat('a');
  const first = w.openFile({ key: 'paper', owner: 'a', scroll: { y: 51 } }, { group: 1 });
  w.openChat('b');
  assert.equal(w.current(1), undefined);
  const second = w.openFile({ key: 'plot', owner: 'b' }, { group: 1 });
  w.openChat('a');
  w.pin(first);
  w.openChat('b');
  assert.equal(w.current(1), first);
  w.pin(first);
  assert.equal(w.chat, 'b');
  assert.equal(w.current(1), second);
  w.openChat('a');
  assert.equal(w.current(1).scroll.y, 51);
  w.close(first);
  w.openChat('b');
  w.openChat('a');
  assert.equal(w.current(1), undefined);
});

test('tree previews share a temporary slot, respect pins, and keep the same tab when reopened', () => {
  const w = new Workspace();
  w.openChat('a');
  const preview = key => w.openFile({ key }, { group: 1, temporary: true });
  preview('a.pdf');
  const b = preview('b.pdf');
  assert.equal(w.tab('a.pdf'), undefined);
  w.pin(b);
  w.pin(b);
  const c = preview('c.pdf');
  assert.equal(w.group(1).length, 2);
  assert.equal(w.openFile({ key: 'c.pdf' }, { group: 0 }), c);
  w.openChat('b');
  assert.equal(w.current(1), c);
  assert.equal(w.openFile({ key: 'new' }, { group: 1, auto: true }), null);
  assert.equal(w.current(1), c);
});

test('two chat groups maintain independent selections across reorder, close and restore', () => {
  const w = new Workspace();
  const a = w.openChat('a');
  const b = w.openChat('b');
  w.move(b, 0, a);
  assert.deepEqual(w.group(0), [b, a]);
  w.move(b, 1);
  const after = new Workspace(JSON.parse(JSON.stringify(w)));
  assert.equal(after.current(0).chat, 'a');
  assert.equal(after.current(1).chat, 'b');
  after.close(after.current(1));
  assert.equal(after.current().chat, 'a');
  assert.equal(after.closed[0].chat, 'b');
});

test('file keys distinguish checkout roots and independent session attachments', () => {
  const key = (root, id) => fileKey(root, 'docs/article.md', id);
  assert.equal(key('/paper/', 'a'), key('/paper', 'b'));
  assert.notEqual(key('/paper', 'a'), key('/worktree', 'a'));
  assert.notEqual(fileKey('/r', '__uploads/a.pdf', '1'), fileKey('/r', '__uploads/a.pdf', '2'));
});

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-explorer-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const cwd = path.join(temp, 'project');
  const id = randomUUID(), task = { id, cwd };
  fs.mkdirSync(path.join(cwd,'sub'), { recursive: true });
  fs.writeFileSync(path.join(cwd,'sub','paper.md'), 'version one');
  fs.writeFileSync(path.join(cwd,'sample.txt'), 'reference');
  fs.writeFileSync(path.join(cwd,'.private'), 'hidden');
  fs.symlinkSync(temp, path.join(cwd, 'escape'));
  const tasks = { projects: { items: [{ id, cwd }] }, get: key => key === id ? task : undefined };
  return { tasks, id, cwd };
}

test('a project without a chat browses and searches authorized directories only', async t => {
  const { tasks, id } = fixture(t);
  const p = 'project-' + id;
  assert.deepEqual((await browse(tasks, p)).rows.map(r => r.name), ['sub', 'sample.txt']);
  assert.equal((await browse(tasks, p, { query: 'PAPER' })).rows[0].rel, 'sub/paper.md');
  assert.equal((await browse(tasks, p, { hidden: true })).rows.length, 3);
  assert.ok(fileStamp(tasks, p, 'sub/paper.md'));
  await assert.rejects(browse(tasks, p, { dir: '../' }));
  await assert.rejects(browse(tasks, p, { dir: 'escape' }));
  await assert.rejects(browse(tasks, randomUUID()));
  tasks.projects.items.length = 0;
  assert.equal(fileStamp(tasks, p, 'sub/paper.md'), null);
});

test('a deleted session can only leave the exact retained document available', async t => {
  const { tasks, id } = fixture(t);
  retainTabs(tasks, id, ['sub/paper.md']);
  tasks.get = () => undefined;
  assert.ok(previewRoot(tasks, id, 'sub/paper.md'));
  assert.equal(previewRoot(tasks, id, 'sample.txt'), null);
  await assert.rejects(browse(tasks, id));
  releaseTabs(id);
  assert.equal(previewRoot(tasks, id, 'sub/paper.md'), null);
});
