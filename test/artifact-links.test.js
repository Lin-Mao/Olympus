const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Notes } = require('../src/main/notes');
const { Shelf } = require('../src/main/shelf');
const { ArtifactStore } = require('../src/main/artifacts');
const { artifactId, artifactURL, artifactMarkdown, matchingArtifacts } = require('../src/renderer/artifact-ref.mjs');
const { artifactWidget } = require('../src/renderer/note-artifacts.js');
const { noteState, insertArtifact } = require('../src/renderer/note-editor.js');

const key = 'artifact-' + randomUUID();
test('note links accept only the complete local artifact URL', () => {
  const url = artifactURL(key);
  assert.equal(artifactId(url), key);
  for (const bad of [null, 'file:///report', url + '?v=3', url + '/other', url + '#x', 'olympus://artifact/../test',
    'olympus://artifact/' + randomUUID(), url.replace('artifact/', 'another/'), url.slice(0,-1)]) {
    assert.equal(artifactId(bad), undefined);
  }
});

test('the global list includes unattached files and narrows by both project and filename', () => {
  const a = { projectId: 'one', rel: 'Reports/Plan.pdf', updatedAt: 5 };
  const b = { projectId: 'two', rel: 'report.html', updatedAt: 2 };
  const c = { projectId: null, rel: 'plan.md', updatedAt: 6 };
  const rows = [a,b,c];
  assert.deepEqual(matchingArtifacts(rows, '', ''), [c,a,b]);
  assert.deepEqual(matchingArtifacts(rows, 'none', ''), [c]);
  assert.deepEqual(matchingArtifacts(rows, '', ' PLAN '), [c,a]);
  assert.deepEqual(matchingArtifacts(rows, 'one', 'plan'), [a]);
  assert.deepEqual(matchingArtifacts(rows, 'two', 'plan'), []);
  assert.deepEqual(rows, [a,b,c]);
});

test('menu insertion creates a separate card, while pasting between words gives an inline link', async () => {
  const { syntaxTree } = await import('@codemirror/language');
  const view = { state: noteState('前后', {}), focus() {}, dispatch(tx) { this.state = this.state.update(tx).state; } };
  insertArtifact(view, key, { from: 1, to: 1 });
  const md = artifactMarkdown(key);
  assert.equal(view.state.doc.toString(), '前' + md + '后');
  const inline = artifactWidget(view, 1, md.length+1, artifactURL(key));
  assert.equal(inline.card, false);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  insertArtifact(view, key);
  assert.equal(view.state.doc.toString(), '前' + md + '后\n' + md + '\n');
  const line = view.state.doc.line(2);
  assert.ok(artifactWidget(view, line.from, line.to, artifactURL(key)).card);
  assert.equal(artifactWidget(view, line.from, line.to, 'https://example.com'), null);
  assert.equal((syntaxTree(view.state).toString().match(/Link\(/g) || []).length, 2);
  const fenced = noteState('```md\n' + md + '\n```', {});
  assert.doesNotMatch(syntaxTree(fenced).toString(), /Link\(/);
});

test('a shared note references a stable id, never copies a different project’s path, title or contents', t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-link-'));
  t.after(() => fs.rmSync(dataDir, { recursive:true, force:true }));
  const cwd = path.join(dataDir, 'private-project');
  fs.mkdirSync(cwd);
  const file = path.join(cwd, 'private-name.md');
  fs.writeFileSync(file, 'private-contents');
  const tasks = { tasks: new Map(), artifacts: new ArtifactStore(path.join(dataDir, 'tasks')), projects: { items: [{ id:'p2', cwd }] },
    get: id => id === 's' ? { id, projectId:'p2', cwd } : null };
  const shelf = new Shelf(dataDir, tasks);
  const { item } = shelf.add('s', file);
  const opts = { dataDir, folder: () => path.join(dataDir,'Notes'), watch:false, hasProject: () => true };
  const notes = new Notes(opts);
  const id = notes.create('p1','My plan');
  const link = artifactMarkdown(item.id);
  notes.write(id, link);
  assert.equal(new Notes(opts).read(id).text, link);
  assert.doesNotMatch(notes.forProject('p1',{id}).text, /private-/);
  assert.equal(notes.forProject('p2',{id}), null);
  assert.ok(!shelf.context({id:'t',projectId:'p1',cwd}).includes('private-'));
  fs.writeFileSync(file, 'second edition');
  assert.equal(shelf.list()[0].versions.length, 2);
  shelf.release('s');
  assert.equal(shelf.get(item.id).sessionId,null);
  notes.write(id,'');
  assert.equal(shelf.list()[0].versions.length, 2);
  notes.write(id,link);
  shelf.remove(item.id);
  assert.equal(shelf.get(item.id),null);
  assert.equal(notes.read(id).text,link);
  assert.equal(fs.readFileSync(file,'utf8'),'second edition');
});
