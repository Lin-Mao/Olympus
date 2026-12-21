const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Workspace, fileKey } = require('../src/renderer/workspace-state.mjs');
const { browse, fileStamp, previewRoot, retainTabs, releaseTabs } = require('../src/main/workspace-files');

test('default sidebars grow with the window and leave room for two panes', () => {
  const w = new Workspace();
  assert.deepEqual(w.sidebarWidths(1280), { rail: 256, files: 246 });
  assert.deepEqual(w.sidebarWidths(1400), { rail: 256, files: 246 });
  assert.deepEqual(w.sidebarWidths(1425), { rail: 278, files: 248 });
  assert.deepEqual(w.sidebarWidths(1450), { rail: 300, files: 250 });
  assert.deepEqual(w.sidebarWidths(1920), { rail: 300, files: 250 });
  let previous = 898;
  for (let width = 1400; width <= 1450; width++) {
    const { rail, files } = w.sidebarWidths(width);
    assert.ok(width - rail - files >= previous);
    previous = width - rail - files;
  }
});

test('old defaults adapt, custom widths persist, and each divider resets independently', () => {
  const old = new Workspace({ rail: 256, width: 246 });
  assert.deepEqual(old.sidebarWidths(1600), { rail: 300, files: 250 });
  const w = new Workspace({ rail: 320, width: 246 });
  assert.deepEqual(w.sidebarWidths(1600), { rail: 320, files: 250 });
  assert.deepEqual(new Workspace({ rail: 256, width: 280 }).sidebarWidths(1600), { rail: 300, files: 280 });
  w.filesWidth = 246;
  const restored = new Workspace(JSON.parse(JSON.stringify(w)));
  assert.deepEqual(restored.sidebarWidths(1600), { rail: 320, files: 246 });
  restored.railWidth = undefined;
  assert.deepEqual(restored.sidebarWidths(1600), { rail: 300, files: 246 });
  restored.filesWidth = undefined;
  assert.deepEqual(new Workspace(JSON.parse(JSON.stringify(restored))).sidebarWidths(1450), { rail: 300, files: 250 });
});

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
  assert.equal(w.current(1), second);
  assert.ok(w.bar(1).includes(first));
  const reading = w.openPin(first);
  assert.equal(w.current(1), reading);
  assert.notEqual(reading, first);
  reading.scroll = { y: 240 };
  w.openChat('a');
  assert.equal(w.current(1), first);
  w.openChat('b');
  assert.equal(w.current(1), reading);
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

test('tree previews share a temporary slot only within their session', () => {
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
  assert.equal(w.current(1), undefined);
  const next = preview('next.pdf');
  assert.equal(w.current(1), next);
  assert.equal(w.openFile({ key: 'new' }, { group: 1, auto: true }), null);
  w.openChat('a');
  assert.equal(w.current(1), c);
});

test('a replaced preview opens again where it was, unless it belongs to another session', () => {
  const w = new Workspace();
  w.openChat('a');
  const preview = key => w.openFile({ key, scope: 'a' }, { group: 1, temporary: true });
  const paper = preview('paper.pdf');
  Object.assign(paper, { scroll: { y: 900 }, v: 2 });
  preview('chart.png');
  assert.deepEqual(w.group(1).map(t => t.key), ['chart.png']);
  assert.equal(preview('paper.pdf'), paper);
  assert.deepEqual([paper.scroll, paper.v, paper.temporary], [{ y: 900 }, null, true]);
  assert.deepEqual(w.group(1).map(t => t.key), ['paper.pdf']);
  // Moving it, like a double click, keeps it.
  w.move(paper, 1);
  preview('chart.png');
  assert.deepEqual(w.group(1).map(t => t.key), ['paper.pdf', 'chart.png']);
  preview('notes.md');
  w.openChat('b');
  assert.equal(preview('chart.png').scroll, undefined);
});

test('switching from a tree PDF to a message HTML restores the right file, layout and collapsed state', () => {
  let w = new Workspace({ files: true });
  w.openChat('a');
  w.openFile({ key: 'main.pdf' }, { group: 1, temporary: true });
  w.files = false;
  w.ratio = .37;
  w.left = false;
  w.zoom = 0;
  w.openChat('b');
  assert.deepEqual([w.files, w.ratio, w.left, w.zoom, w.current(1)], [true, .5, false, null, undefined]);
  w.openFile({ key: 'report.html', owner: 'b' }, { group: 1 });
  w = new Workspace(JSON.parse(JSON.stringify(w)));
  w.activate(w.tab('chat:a'));
  assert.deepEqual([w.files, w.ratio, w.zoom, w.current(1).key], [false, .37, 0, 'main.pdf']);
  w.openChat('b');
  assert.deepEqual([w.files, w.ratio, w.zoom, w.current(1).key], [true, .5, null, 'report.html']);
  w.close(w.current(1));
  w.openChat('a');
  w.pin(w.current(1));
  w.openChat('b');
  assert.equal(w.current(1), undefined);
  assert.ok(w.bar(0).some(t => t.key === 'main.pdf'));
  w.openChat('a');
  assert.equal(w.current(1).key, 'main.pdf');
  assert.equal(w.zoom, 0);
});

test('same physical file can have independent history, reading positions and close actions', () => {
  const w = new Workspace();
  w.openChat('a');
  const a = w.openFile({ key: 'shared', scope: 'a', v: 1, scroll: { y: 20 } }, { group: 1, temporary: true });
  w.openChat('b');
  const b = w.openFile({ key: 'shared', scope: 'b', v: 2, scroll: { y: 10 } }, { group: 1, temporary: true });
  assert.notEqual(a, b);
  w.openChat('a');
  assert.equal(w.current(1), a);
  assert.deepEqual([a.scope, a.v, a.scroll.y], ['a', 1, 20]);
  w.close(a);
  w.openChat('b');
  assert.equal(w.current(1), b);
  w.openChat('a');
  assert.equal(w.current(1), undefined);
});

test('a draft hands its layout, private files and pins to its first real session', () => {
  const w = new Workspace();
  w.openChat('new');
  const tab = w.openFile({ key: 'draft.pdf', scope: 'project-id' }, { group: 1 });
  w.pin(tab);
  w.files = false;
  w.started('sent');
  assert.equal(tab.owner, 'sent');
  assert.equal(tab.scope, 'project-id');
  assert.equal(w.current(1), tab);
  w.openChat('new');
  assert.equal(w.files, true);
  assert.equal(w.current(1), undefined);
  w.openChat('sent');
  assert.equal(w.current(1), tab);
  assert.equal(w.files, false);
});

test('migrating a project layout prefers the recorded HTML, with old unowned tabs kept locally', () => {
  const w = new Workspace({
    chat: 'b', files: false, ratio: .6, active: ['chat:b', 'pdf'],
    tabs: [{ key: 'chat:a', chat: 'a', group: 0 }, { key: 'chat:b', chat: 'b', group: 0 },
      { key: 'pdf', group: 1, owner: null }, { key: 'html', group: 1, owner: 'b' },
      { key: 'guide', group: 1, pinned: true, owner: 'a' }],
    follow: { b: 'html', a: 'guide' },
  });
  assert.equal(w.current(1).key, 'html');
  assert.equal(w.tab('pdf').owner, 'b');
  w.openChat('a');
  assert.equal(w.tab('pdf'), undefined);
  assert.deepEqual([w.current(1).key, w.files, w.ratio], ['guide', false, .6]);
  w.openChat('b');
  assert.equal(w.current(1).key, 'html');
});

test('another chat, note or terminal in the adjacent pane survives a chat switch', () => {
  for (const type of ['chat', 'note', 'term']) {
    const w = new Workspace();
    w.openChat('a');
    w.openFile({ key: 'a.pdf' }, { group: 1 });
    w.openChat('b');
    const peer = type === 'chat' ? w.openChat('other', 1) : w.openFile({ key: type, [type]: 'other' }, { group: 1 });
    w.openChat('a');
    assert.equal(w.current(1), peer);
  }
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

test('a conversation in a subfolder of a project lists that folder from its own root', async t => {
  const { tasks, id, cwd } = fixture(t);
  fs.mkdirSync(path.join(cwd, 'sub', 'deep'));
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(cwd, 'sub'), old, old);   // settled: its listing is kept
  const inner = '22222222-2222-4222-8222-222222222222';
  const get = tasks.get;
  tasks.get = key => (key === inner ? { id: inner, cwd: path.join(cwd, 'sub') } : get(key));
  assert.deepEqual((await browse(tasks, 'project-' + id, { dir: 'sub' })).rows.map(r => r.rel), ['sub/deep', 'sub/paper.md']);
  // The same folder on disk, asked for by the conversation that works in it.
  const own = await browse(tasks, inner);
  assert.deepEqual(own.rows.map(r => r.rel), ['deep', 'paper.md']);
  assert.deepEqual((await browse(tasks, inner, { dir: own.rows[0].rel })).rows, []);
  // And the project still gets its own.
  assert.deepEqual((await browse(tasks, 'project-' + id, { dir: 'sub' })).rows.map(r => r.rel), ['sub/deep', 'sub/paper.md']);
});

test('Find files reaches every name of a folder too large to list', async t => {
  const { tasks, id, cwd } = fixture(t);
  const many = path.join(cwd, 'frames');
  fs.mkdirSync(many);
  for (let i = 0; i < 26000; i++) fs.writeFileSync(path.join(many, `f${String(i).padStart(5, '0')}.png`), '');
  // Wherever the disk keeps them in its own order: the first, one in the middle and the last.
  for (const name of ['f00000.png', 'f13131.png', 'f25999.png']) {
    const found = await browse(tasks, 'project-' + id, { query: name });
    assert.deepEqual(found.rows.map(r => r.rel), ['frames/' + name], name);
  }
  // Many matches are still cut at 500, and say so.
  const cut = await browse(tasks, 'project-' + id, { query: 'f1' });
  assert.equal(cut.rows.length, 500);
  assert.equal(cut.truncated, true);
});

test('a folder of thousands of files shows the first ones, its folders first, and says how many more', async t => {
  const { tasks, id, cwd } = fixture(t);
  for (let i = 0; i < 2100; i++) fs.writeFileSync(path.join(cwd, `frame_${String(i).padStart(4, '0')}.png`), '');
  const listed = await browse(tasks, 'project-' + id);
  assert.equal(listed.rows.length, 2000);
  assert.equal(listed.rows[0].name, 'sub', 'folders first');
  assert.equal(listed.more, 2100 + 1 - 2000 + 1);   // with sample.txt and sub, less the 2000 shown
  assert.equal((await browse(tasks, 'project-' + id, { query: 'frame_2099' })).rows[0].name, 'frame_2099.png', 'Find files reaches the rest');
  // Asked for again (the tree does, every few seconds), a new file is there, also right after a change.
  const sub = { dir: 'sub' };
  assert.deepEqual((await browse(tasks, 'project-' + id, sub)).rows.map((r) => r.name), ['paper.md']);
  fs.writeFileSync(path.join(cwd, 'sub', 'notes.md'), 'x');
  assert.deepEqual((await browse(tasks, 'project-' + id, sub)).rows.map((r) => r.name), ['notes.md', 'paper.md']);
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(cwd, 'sub'), old, old);   // settled: now the listing is kept
  await browse(tasks, 'project-' + id, sub);
  fs.writeFileSync(path.join(cwd, 'sub', 'more.md'), 'x');
  assert.deepEqual((await browse(tasks, 'project-' + id, sub)).rows.map((r) => r.name), ['more.md', 'notes.md', 'paper.md']);
});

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

test('closing a chat goes to the chat beside it, not to its own files or an empty session', async () => {
  const { Workspace, chatKey } = await import('../src/renderer/workspace-state.mjs');
  for (const group of [0, 1]) {
    const w = new Workspace();
    w.openChat('other');
    w.openChat('done', 0);
    for (const n of ['a', 'b']) w.openFile({ key: `file:${n}`, rel: n, scope: 'done', kind: 'html' }, { group });
    w.activate(w.tab(chatKey('done')));
    w.close(w.tab(chatKey('done')));
    assert.equal(w.chat, 'other');
    assert.equal(w.current(0)?.chat, 'other');
    assert.deepEqual(w.group(1), []);
    w.openChat('done', 0);
    assert.deepEqual(w.group(group).filter((t) => t.rel).map((t) => t.rel), ['a', 'b'], 'its files come back with it');
  }
});

test('after the window stopped twice in a row a workspace shows the new session alone, and keeps its tabs', () => {
  const again = (w) => new Workspace(JSON.parse(JSON.stringify(w)));   // as it is saved and read at the next start
  const file = (rel) => ({ key: fileKey('/p', rel, 'project-p'), cwd: '/p', rel, scope: 'project-p' });
  // The page of a new session with a file open beside it: both were shown, and the file may be what stopped the window.
  let w = new Workspace();
  w.openChat('new');
  w.openFile(file('big.html'), { group: 1 });
  assert.equal(w.active.filter(Boolean).length, 2, 'the test: the file is beside the new session');
  w = again(w);
  w.plain();
  assert.deepEqual(w.active.map((k) => w.tab(k)?.chat || (k ? 'a file' : null)), ['new', null]);
  assert.ok(w.tabs.some((t) => t.rel === 'big.html'), 'the file is still a tab');
  // And in a bar that is drawn: a group with nothing shown in it is hidden, its bar with it.
  const drawn = [0, 1].filter((i) => w.active[i]);
  assert.ok(drawn.some((i) => w.bar(i).some((t) => t.rel === 'big.html')), 'the tab of the file is in a bar that is not shown');
  // A conversation was shown with its own file, while the new session had an older file of its own.
  w = new Workspace();
  w.openChat('new');
  w.openFile(file('old.md'), { group: 1 });
  w.openChat('s1');
  w.openFile({ ...file('report.md'), key: fileKey('/p', 'report.md', 's1'), scope: 's1' }, { group: 1 });
  w = again(w);
  w.plain();
  assert.equal(w.chat, 'new');
  assert.deepEqual(w.active.map((k) => w.tab(k)?.chat || (k ? 'a file' : null)), ['new', null]);
  assert.ok(w.tabs.some((t) => t.chat === 's1'), 'the conversation is still a tab');
  // Shown again by one click, with what was beside it.
  w.activate(w.tabs.find((t) => t.chat === 's1'));
  assert.equal(w.chat, 's1');
  // A zoomed group, and the new session in the right group.
  w = new Workspace();
  w.openChat('s1', 0);
  w.openChat('new', 1);
  w.zoom = 1;
  w = again(w);
  w.plain();
  assert.equal(w.zoom, null);
  assert.equal(w.tab(w.active[w.focused])?.chat, 'new');
  assert.equal(w.active.filter(Boolean).length, 1);
  // Nothing at all before.
  w = new Workspace();
  w.plain();
  assert.deepEqual([w.chat, w.tabs.length, w.active.filter(Boolean).length], ['new', 1, 1]);
});
