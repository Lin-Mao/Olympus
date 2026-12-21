const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Notes, cleanTitle, brief, todosLeft } = require('../src/main/notes');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-notes-'));
  const dir = path.join(root, 'Notes');
  const trash = [];
  const make = () => new Notes({ dataDir: root, folder: () => dir, watch: false, hasProject: (id) => id !== 'gone', trashItem: async (p) => { trash.push(path.basename(p)); fs.unlinkSync(p); } });
  return { root, dir, trash, make, notes: make(), files: () => fs.readdirSync(dir).sort() };
}

test('a note is a file named after its title, and untouched new notes are not kept', () => {
  const { notes, dir, files, make } = setup();
  const a = notes.create('p1'), b = notes.create();
  assert.deepEqual(files(), ['Untitled 1.md', 'Untitled.md']);
  notes.write(a, '# Plan\n\n- [ ] one\n* [ ] two\n- [x] three\n');
  assert.equal(notes.leave(a), false);
  assert.equal(notes.leave(b), true);
  assert.deepEqual(files(), ['Untitled.md']);
  const [row] = notes.list();
  assert.deepEqual([row.title, row.projectId, row.left, row.brief], ['Untitled', 'p1', 2, 'Plan']);
  assert.equal(notes.rename(a, 'Ideas: a/b'), 'Ideas- a-b');
  assert.equal(notes.rename(a, 'ideas- A-b'), 'ideas- A-b', 'only the case changes');
  assert.equal(notes.rename(a, '\u200B\u202E'), 'Untitled', 'invisible marks alone are no name');
  assert.equal(notes.rename(a, 'ideas- \u202EA-b'), 'ideas- A-b');
  assert.equal(fs.readFileSync(path.join(dir, 'ideas- A-b.md'), 'utf8').slice(0, 6), '# Plan');
  const left = notes.create();
  const again = make();   // quit without closing it
  assert.ok(!again.items.some((n) => n.id === left));
  assert.equal(again.list()[0].id, a);
});

test('files changed by other programs are followed, and neither version is lost', () => {
  const { notes, dir, files } = setup();
  const id = notes.create('p1');
  const { hash } = notes.write(id, 'mine');
  notes.pin(id, true);
  fs.renameSync(path.join(dir, 'Untitled.md'), path.join(dir, '会议.md'));
  fs.writeFileSync(path.join(dir, 'From Obsidian.md'), 'hello');
  const rows = notes.list();
  assert.deepEqual(rows.map((r) => [r.title, r.pinned, r.projectId]), [['会议', true, 'p1'], ['From Obsidian', false, null]]);
  assert.equal(rows[0].id, id);
  fs.writeFileSync(path.join(dir, '会议.md'), 'theirs');
  const saved = notes.write(id, 'mine, longer', hash);
  assert.equal(saved.other, '会议 (other version)');
  assert.equal(notes.read(id).text, 'mine, longer');
  assert.equal(fs.readFileSync(path.join(dir, '会议 (other version).md'), 'utf8'), 'theirs');
  assert.equal(notes.write(id, 'mine, longer still', saved.hash).other, null);
  assert.deepEqual(files().filter((f) => f.startsWith('.')), []);
});

test('searching looks at titles and text, and deleting goes to the Trash', async () => {
  const { notes, trash } = setup();
  const a = notes.create(null, 'Groceries'), b = notes.create('gone', 'Work');
  notes.write(a, 'milk');
  notes.write(b, 'Routing ablation');
  assert.deepEqual(notes.list('ABLATION').map((r) => [r.title, r.projectId]), [['Work', null]]);
  assert.deepEqual(notes.list('grocer').map((r) => r.title), ['Groceries']);
  await notes.remove(a);
  assert.deepEqual(trash, ['Groceries.md']);
  assert.throws(() => notes.read(a), /no longer/);
  // A new note of the same name starts clean.
  const c = notes.create(null, 'Groceries');
  assert.notEqual(c, a);
});

test('grouping existing notes survives pins, an external rename and a restart without editing Markdown', () => {
  const { notes, dir, files, make, trash } = setup();
  const id = notes.create('research', 'Compare');
  notes.write(id, 'Original text');
  const stamp = notes.list()[0].updatedAt;
  const grouped = make();
  assert.deepEqual(grouped.groups, []);
  assert.equal(grouped.list()[0].groupId, null);
  const work = grouped.saveGroup(null, '  Work   /  review ');
  const personal = grouped.saveGroup(null, 'Personal');
  assert.equal(work.name, 'Work / review');
  grouped.moveToGroup(id, work.id);
  grouped.pin(id, true);
  grouped.moveToGroup(id, personal.id);
  grouped.saveGroup(personal.id, '旅行');
  grouped.reorderGroups([personal.id, work.id]);
  assert.deepEqual(files(), ['Compare.md']);
  fs.renameSync(path.join(dir, 'Compare.md'), path.join(dir, 'Review.md'));
  const reopened = make();
  assert.deepEqual(reopened.groups, [{ ...personal, name: '旅行' }, work]);
  const [row] = reopened.list('original');
  assert.deepEqual([row.id, row.pinned, row.groupId, row.projectId, row.updatedAt],
    [id, true, personal.id, 'research', stamp]);
  reopened.pin(id, false);
  assert.equal(reopened.list()[0].groupId, personal.id);
  reopened.moveToGroup(id, null);
  assert.equal(make().list()[0].groupId, null);
  assert.equal(fs.readFileSync(path.join(dir, 'Review.md'), 'utf8'), 'Original text');
  assert.deepEqual(trash, []);
});

test('deleting a group preserves all files, pins, projects and other groups', () => {
  const { notes, files, make, trash } = setup();
  const a = notes.saveGroup(null, 'A'), b = notes.saveGroup(null, 'B');
  const one = notes.create('p', 'First', a.id);
  const two = notes.create(null, 'Second', a.id);
  const three = notes.create(null, 'Third', b.id);
  for (const id of [one, two, three]) notes.write(id, 'Body');
  notes.pin(one, true);
  notes.removeGroup(a.id);
  const again = make();
  assert.deepEqual(again.groups, [b]);
  const rows = new Map(again.list().map(r => [r.id, r]));
  assert.equal(rows.get(one).pinned, true);
  assert.equal(rows.get(one).projectId, 'p');
  assert.equal(rows.get(one).groupId, null);
  assert.equal(rows.get(two).groupId, null);
  assert.equal(rows.get(three).groupId, b.id);
  assert.deepEqual(files(), ['First.md', 'Second.md', 'Third.md']);
  assert.deepEqual(trash, []);
});

test('invalid group changes cannot orphan notes or overwrite other groups', () => {
  const { notes, make, files } = setup();
  const a = notes.saveGroup(null, 'A'), b = notes.saveGroup(null, 'B');
  const id = notes.create(null, 'First', a.id);
  notes.write(id, 'Body');
  for (const name of ['   ', 'pinned', 'Ungrouped', ' All groups ', 'a']) assert.throws(() => notes.saveGroup(null, name));
  assert.throws(() => notes.saveGroup(a.id, 'b'));
  assert.throws(() => notes.saveGroup('missing', 'Other'));
  assert.throws(() => notes.moveToGroup(id, 'missing'));
  assert.throws(() => notes.create(null, 'Missing', 'missing'));
  for (const order of [[a.id], [a.id, a.id], ['missing', b.id]]) assert.throws(() => notes.reorderGroups(order));
  const again = make();
  assert.deepEqual(again.groups, [a, b]);
  assert.equal(again.list()[0].groupId, a.id);
  assert.deepEqual(files(), ['First.md']);
});

test('pictures stay inside the notes folder', () => {
  const { notes, root, dir } = setup();
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const one = notes.addImage('image/png', png), two = notes.addImage('image/png', png);
  assert.notEqual(one, two);
  assert.match(one, /^assets\/image-\d{8}-\d{6}\.png$/);
  assert.equal(notes.image(one), `data:image/png;base64,${png}`);
  fs.writeFileSync(path.join(root, 'secret.png'), 'x');
  fs.symlinkSync(path.join(root, 'secret.png'), path.join(dir, 'link.png'));
  for (const bad of ['../secret.png', 'link.png', '/etc/hosts', 'missing.png', 'x.svg']) assert.equal(notes.image(bad), null);
  assert.throws(() => notes.addImage('image/svg+xml', png), /PNG/);
});

test('titles make safe file names, and the list shows plain words', () => {
  assert.equal(cleanTitle('  ../../etc:passwd \n'), '-..-etc-passwd');
  assert.equal(cleanTitle('...'), 'Untitled');
  assert.ok(Buffer.byteLength(cleanTitle('长'.repeat(300))) <= 200);
  assert.equal(brief('\n![](a.png)\n> **Read** [this](https://x.y) `now`\n'), 'Read this now');
  assert.equal(brief('```js\nlet a\n```'), 'let a');
  assert.equal(todosLeft('- [ ] a\n  * [ ] b\n1. [ ] c\n- [x] d\n- [ ]e\ntext - [ ] f'), 3);
});

test('Markdown table cells retain their source ranges, escaped pipes, empty slots and alignment', () => {
  const { markdownLanguage } = require('@codemirror/lang-markdown');
  const { Text } = require('@codemirror/state');
  const { cells, alignment } = require('../src/renderer/note-tables.js');
  const lines = ['Before', '', '甲 | 乙 | 丙', ':--- | :---: | ---:', '| a\\|b || c |', '|   | **你好** |  |', 'one|two|three'];
  const doc = Text.of(lines);
  const table = markdownLanguage.parser.parse(doc.toString()).topNode.getChild('Table');
  const values = row => cells(row).map(c => doc.sliceString(c.from, c.to));
  assert.deepEqual(alignment(doc, table), ['left', 'center', 'right']);
  assert.deepEqual(values(table.getChild('TableHeader')), ['甲', '乙', '丙']);
  const rows = table.getChildren('TableRow');
  assert.deepEqual(rows.map(values), [['a\\|b', '', 'c'], ['', '**你好**', ''], ['one', 'two', 'three']]);
  const gap = cells(rows[0])[1];
  assert.equal(doc.sliceString(gap.from - 1, gap.to + 1), '||');
});

test('editing a table in place changes only the cells, rows and columns concerned', () => {
  const { markdownLanguage } = require('@codemirror/lang-markdown');
  const { Text, ChangeSet } = require('@codemirror/state');
  const t = require('../src/renderer/note-tables.js');
  const apply = (lines, edit) => {
    const doc = Text.of(lines), table = markdownLanguage.parser.parse(doc.toString()).topNode.getChild('Table');
    const result = edit(doc, table);
    const spec = Array.isArray(result) || !result.changes ? result : result.changes;
    return ChangeSet.of(spec, doc.length).apply(doc).toString().split('\n');
  };
  const piped = ['Before', '', '| A  |  B |', '| :-- | --: |', '| a\\|b | **x** |', '|  | z |', '', 'After'];
  // A cell: only what differs, pipes escaped, and lines as <br>.
  assert.deepEqual(apply(piped, (d, tb) => t.fill(d, tb, 1, 0, [['a|c']])), [...piped.slice(0, 4), '| a\\|c | **x** |', ...piped.slice(5)]);
  assert.deepEqual(apply(piped, (d, tb) => t.fill(d, tb, 2, 0, [['one\ntwo']]))[5], '| one<br>two | z |');
  assert.deepEqual(apply(piped, (d, tb) => t.fill(d, tb, 0, 1, [['Bee']]))[2], '| A  |  Bee |');
  // A block wider and longer than the table adds a column, aligned left, and rows.
  assert.deepEqual(apply(piped, (d, tb) => t.fill(d, tb, 2, 1, [['1', '2'], ['3', '4']])),
    ['Before', '', '| A  |  B |  |', '| :-- | --: | --- |', '| a\\|b | **x** |  |', '|  | 1 | 2 |', '|  | 3 | 4 |', '', 'After']);
  // Rows and columns, before and after, keep the formatting of the lines around them.
  assert.deepEqual(apply(piped, (d, tb) => t.insertRow(d, tb, 1)).slice(2, 7), ['| A  |  B |', '| :-- | --: |', '|  |  |', '| a\\|b | **x** |', '|  | z |']);
  assert.deepEqual(apply(piped, (d, tb) => t.insertRow(d, tb, 3)).slice(5, 8), ['|  | z |', '|  |  |', '']);
  assert.deepEqual(apply(piped, (d, tb) => t.deleteRow(d, tb, 1)).slice(2, 6), ['| A  |  B |', '| :-- | --: |', '|  | z |', '']);
  assert.deepEqual(apply(piped, (d, tb) => t.insertColumn(d, tb, 1)).slice(2, 6), ['| A  |  |  B |', '| :-- | --- | --: |', '| a\\|b |  | **x** |', '|  |  | z |']);
  assert.deepEqual(apply(piped, (d, tb) => t.insertColumn(d, tb, 2)).slice(2, 4), ['| A  |  B |  |', '| :-- | --: | --- |']);
  assert.deepEqual(apply(piped, (d, tb) => t.deleteColumn(d, tb, 0)).slice(2, 6), ['|  B |', '| --: |', '| **x** |', '| z |']);
  // Lines without outer pipes are given them when a column changes, so none can swallow another.
  const bare = ['甲 | 乙', '--- | :-:', 'one | two', 'short'];
  assert.deepEqual(apply(bare, (d, tb) => t.deleteColumn(d, tb, 0)), ['| 乙 |', '| :-: |', '| two |', '|  |']);
  assert.deepEqual(apply(bare, (d, tb) => t.insertColumn(d, tb, 0)), ['|  | 甲 | 乙 |', '| --- | --- | :-: |', '|  | one | two |', '|  | short |']);
  // A short row gets the cells it lacks up to the one written.
  assert.deepEqual(apply(bare, (d, tb) => t.fill(d, tb, 2, 1, [['x']]))[3], 'short | x');
  assert.equal(t.escapeCell('a|b\\|c'), 'a\\|b\\\\\\|c');
  for (const s of ['a \\| b', '`x\\|y`', '\\\\\\|']) assert.equal(t.escapeCell(t.unescapeCell(s)), s);
});

test('inserting a note table preserves surrounding text and selects just the first label', () => {
  const { noteState, insertTable } = require('../src/renderer/note-editor.js');
  for (const [text, at] of [['', 0], ['A\n\nB', 2], ['AB', 1], ['A\n\nB', 3]]) {
    const view = { state: noteState(text, {}), focus() {}, dispatch(tr) { this.state = this.state.update(tr).state; } };
    view.dispatch({ selection: { anchor: at } });
    insertTable(view);
    const { doc, selection } = view.state;
    const { from, to } = selection.main;
    assert.equal(doc.sliceString(from, to), 'Column 1');
    assert.equal(doc.toString(), (text ? 'A\n\n' : '') + '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n\n' + (text ? 'B' : ''));
  }
});

test('the page allows exactly the import map it has, and every package in it exists', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
  const [, map] = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html);
  const hash = require('node:crypto').createHash('sha256').update(map).digest('base64');
  assert.ok(html.includes(`script-src 'self' 'sha256-${hash}';`), `put 'sha256-${hash}' in the policy`);
  for (const file of Object.values(JSON.parse(map).imports)) assert.ok(fs.existsSync(path.join(root, 'src/renderer', file)), file);
});

test('agents read only notes linked to their project, and the folder is closed to them', () => {
  const { notes, root, dir } = setup();
  const mine = notes.create('p1', 'Mine'), loose = notes.create(null, 'Loose'), other = notes.create('p2', 'Other');
  for (const id of [mine, loose, other]) notes.write(id, `text ${'x'.repeat(30000)} end`);
  notes.create('p1', 'Still empty');
  const list = (project) => JSON.parse(notes.forProject(project).text).notes.map((n) => n.title);
  assert.deepEqual(list('p1'), ['Mine']);
  assert.equal(notes.forProject('p1', { id: loose }), null);
  assert.equal(notes.forProject('p1', { id: other }), null);
  for (const nobody of [null, undefined, 'gone']) assert.equal(notes.forProject(nobody), null);
  const first = JSON.parse(notes.forProject('p1', { id: mine }).text);
  const rest = JSON.parse(notes.forProject('p1', { id: mine, offset: first.offset }).text);
  assert.equal(first.text + rest.text, notes.read(mine).text);
  assert.equal(rest.offset, undefined);

  notes.link(mine, null);
  notes.link(loose, 'p1');
  assert.deepEqual(list('p1'), ['Loose']);
  assert.equal(notes.forProject('p1', { id: mine }), null);
  assert.throws(() => notes.link(mine, 'gone'), /no longer exists/);

  const closed = notes.closedTo([root]);
  assert.ok(closed.includes(dir) && closed.includes(path.join(root, 'notes.json')));
  assert.deepEqual(notes.closedTo([path.join(dir)]), [], 'a folder you chose for the session yourself');
});

test('a note removed or renamed by another program while it is written in keeps what was written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-notes-gone-'));
  const notes = new Notes({ dataDir: dir, folder: () => path.join(dir, 'Notes'), trashItem: async (p) => fs.rmSync(p), hasProject: () => false });
  try {
    const id = notes.create(null, 'Draft', null);
    notes.write(id, 'first words', notes.read(id).hash);
    const base = notes.read(id).hash;
    fs.rmSync(path.join(dir, 'Notes', 'Draft.md'));
    const r = notes.write(id, 'first words and more', base);
    assert.equal(r.restored, true);
    assert.equal(fs.readFileSync(path.join(dir, 'Notes', 'Draft.md'), 'utf8'), 'first words and more');
    assert.equal(notes.read(id).text, 'first words and more');
    // Renamed elsewhere: found by what it is, and written there.
    const b = notes.read(id).hash;
    fs.renameSync(path.join(dir, 'Notes', 'Draft.md'), path.join(dir, 'Notes', 'Moved.md'));
    const r2 = notes.write(id, 'after the move', b);
    assert.ok(!r2.restored);
    assert.equal(fs.readFileSync(path.join(dir, 'Notes', 'Moved.md'), 'utf8'), 'after the move');
    assert.ok(!fs.existsSync(path.join(dir, 'Notes', 'Draft.md')));
    // Nothing written: nothing brought back.
    fs.rmSync(path.join(dir, 'Notes', 'Moved.md'));
    assert.throws(() => notes.write(id, '  ', notes.items.find((n) => n.id === id).hash), /no longer/);
  } finally { notes.watcher?.close?.(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a note whose file is gone is still known for a month, then forgotten', () => {
  const { notes, root, dir, make } = setup();
  const kept = notes.create('p1'), moved = notes.create(), deleted = notes.create();
  notes.write(kept, 'stays'); notes.write(moved, 'will be renamed'); notes.write(deleted, 'will be deleted');
  notes.rename(kept, 'Stays'); notes.rename(moved, 'Moves'); notes.rename(deleted, 'Goes');
  notes.pin(moved, true);
  // Another program deletes one file and takes another out of the folder for a while.
  fs.unlinkSync(path.join(dir, 'Goes.md'));
  fs.renameSync(path.join(dir, 'Moves.md'), path.join(root, 'Moves elsewhere.md'));
  assert.deepEqual(notes.list().map((n) => n.title), ['Stays']);
  const index = () => JSON.parse(fs.readFileSync(path.join(root, 'notes.json'), 'utf8'));
  assert.equal(index().length, 3, 'both are still known');
  assert.ok(index().filter((n) => n.goneAt).length === 2);
  // It comes back under another name within the month: the same note, with its pin.
  fs.renameSync(path.join(root, 'Moves elsewhere.md'), path.join(dir, 'Moved back.md'));
  const back = notes.list().find((n) => n.title === 'Moved back');
  assert.deepEqual([back.id, back.pinned], [moved, true]);
  assert.equal(index().find((n) => n.id === moved).goneAt, undefined);
  // A month and a day after its file went, the deleted one is forgotten; also after a restart.
  const saved = index();
  saved.find((n) => n.id === deleted).goneAt = Date.now() - 31 * 24 * 3600 * 1000;
  fs.writeFileSync(path.join(root, 'notes.json'), JSON.stringify(saved));
  const again = make();
  assert.deepEqual(again.list().map((n) => n.title).sort(), ['Moved back', 'Stays']);
  assert.deepEqual(index().map((n) => n.id).sort(), [kept, moved].sort());
  // A time that is no time (an edited file) does not make it forgotten at once, nor kept for good.
  const odd = index();
  odd.push({ id: 'x1', name: 'Never was', goneAt: 'long ago' });
  fs.writeFileSync(path.join(root, 'notes.json'), JSON.stringify(odd));
  const third = make();
  third.list();
  assert.ok(Number.isFinite(index().find((n) => n.id === 'x1').goneAt));
});

test('notes pointed at another folder for more than a month are the same notes when you come back', () => {
  const { notes, root, dir } = setup();
  const kept = notes.create('p1');
  notes.write(kept, 'in the first folder');
  notes.rename(kept, 'Home');
  notes.pin(kept, true);
  notes.list();
  const index = () => JSON.parse(fs.readFileSync(path.join(root, 'notes.json'), 'utf8'));
  assert.equal(index()[0].seenIn, dir, 'where its file was last seen');
  // The same index, the notes folder set to another place.
  const other = path.join(root, 'Elsewhere');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'Visitor.md'), 'a note of the other folder');
  const there = new Notes({ dataDir: root, folder: () => other, watch: false, hasProject: () => true, trashItem: async () => {} });
  assert.deepEqual(there.list().map((n) => n.title), ['Visitor']);
  assert.equal(index().find((n) => n.id === kept).goneAt, undefined, 'it did not go from this folder: no month runs for it');
  // Even with a time on it from before, long past: not forgotten here.
  const saved = index();
  saved.find((n) => n.id === kept).goneAt = Date.now() - 90 * 24 * 3600 * 1000;
  fs.writeFileSync(path.join(root, 'notes.json'), JSON.stringify(saved));
  const still = new Notes({ dataDir: root, folder: () => other, watch: false, hasProject: () => true, trashItem: async () => {} });
  still.list();
  assert.ok(index().some((n) => n.id === kept));
  // Back in the first folder: the same note, with its pin and project.
  const home = new Notes({ dataDir: root, folder: () => dir, watch: false, hasProject: () => true, trashItem: async () => {} });
  const back = home.list().find((n) => n.title === 'Home');
  assert.deepEqual([back.id, back.pinned, back.projectId], [kept, true, 'p1']);
});

test('what would make a note too large to save is counted in bytes, without what a paste replaces', () => {
  const { noteState, tooLarge } = require('../src/renderer/note-editor.js');
  const view = (text) => ({ state: noteState(text, { change() {} }) });
  const MB = 1024 * 1024;
  const plain = view('a'.repeat(3.5 * MB));
  assert.equal(tooLarge(plain, 0.4 * MB), false);
  assert.equal(tooLarge(plain, 1.2 * MB), true);
  assert.equal(tooLarge(plain, 1.2 * MB, 0, MB), false, 'a megabyte of the note is replaced by it');
  assert.equal(tooLarge(plain, 1.2 * MB, 0, 0.5 * MB), true);
  // A note in Chinese is three times its length in the file: 3.6 MB here.
  const chinese = view(String.fromCodePoint(0x6587).repeat(1.2 * MB));
  assert.equal(tooLarge(chinese, 0.3 * MB), false);
  assert.equal(tooLarge(chinese, 0.7 * MB), true, 'counted as the file has it');
  assert.equal(tooLarge(chinese, 0.7 * MB, 0, 0.2 * MB), false);
});
