'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ModelCatalog } = require('../src/main/models');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a saved list of models of any shape never keeps Olympus from starting', (t) => {
  const dir = temp(t);
  const good = { agent: 'claude', at: 5, models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'high'], speeds: [] }] };
  const odd = [
    '', 'null', '42', '"text"', '[]', '{"claude":null}', '{"claude":5,"codex":"x"}', '{"claude":{"models":"many"}}',
    '{"claude":{"models":[null,7,"x",{"id":9},{"name":"no id"}]}}', '{"tail":null,"status":{},"claude":{"agent":"claude","at":"then","models":[{"id":"m","efforts":"all","speeds":7,"name":{}}]}}',
    JSON.stringify({ claude: good, codex: null, somethingElse: { models: null } }),
  ];
  for (const text of odd) {
    fs.writeFileSync(path.join(dir, 'model-catalog.json'), text);
    let catalog;
    assert.doesNotThrow(() => { catalog = new ModelCatalog({ dataDir: dir }); }, text);
    // Whatever is kept can be listed and drawn: a list of models with names, and efforts in a list.
    for (const [agent, c] of Object.entries(catalog.cache)) {
      assert.ok(['claude', 'codex'].includes(agent), text);
      assert.ok(c.models.length > 0 && c.models.every((m) => typeof m.id === 'string' && typeof m.name === 'string' && Array.isArray(m.efforts) && Array.isArray(m.speeds)), text);
      assert.equal(typeof c.at, 'number');
    }
  }
  // What is sound is kept as it was.
  const kept = new ModelCatalog({ dataDir: dir }).cache;
  assert.deepEqual(Object.keys(kept), ['claude']);
  assert.deepEqual(kept.claude.models, good.models);
});

test('what the disk refused is said in words', () => {
  const { inWords } = require('../src/main/files');
  const sys = (code, text, p) => Object.assign(new Error(`${code}: ${text}${p ? `, open '${p}'` : ''}`), { code, ...(p ? { path: p } : {}) });
  assert.equal(inWords(sys('ENOSPC', 'no space left on device', '/data/tasks/x/task.json.tmp')), 'The disk is full. Free some space, then try again.');
  assert.equal(inWords(sys('EROFS', 'read-only file system', '/abc')), 'This disk cannot be written to.');
  assert.equal(inWords(sys('EACCES', 'permission denied', '/Volumes/Disk/Notes')), 'Olympus is not allowed to change /Volumes/Disk/Notes.');
  assert.equal(inWords(sys('ENOENT', 'no such file or directory', '/gone/x.md')), '/gone/x.md is not there.');
  // Said as what was tried.
  const tried = (syscall) => inWords(Object.assign(sys('EACCES', 'permission denied', '/a/locked.txt'), { syscall }));
  assert.equal(tried('copyfile'), 'Olympus is not allowed to copy /a/locked.txt.');
  assert.equal(tried('scandir'), 'Olympus is not allowed to read /a/locked.txt.');
  assert.equal(tried('open'), 'Olympus is not allowed to read or change /a/locked.txt.');
  // As the system really says it when a save is refused.
  let refused;
  const fs = require('fs'), os = require('os'), path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-words-'));
  fs.chmodSync(dir, 0o500);
  try { fs.writeFileSync(path.join(dir, 'note.md'), 'x'); } catch (err) { refused = inWords(err); }
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
  if (process.getuid?.() !== 0) assert.match(refused, /^Olympus is not allowed to read or change .*note\.md\.$/);   // root is refused nothing
  assert.equal(tried('rename'), 'Olympus is not allowed to change /a/locked.txt.');
  // What was written for a person already, and anything else, stays as it is.
  assert.equal(inWords(Object.assign(new Error('Choose an existing folder using its full path.'), { code: 'ENOENT' })), 'Choose an existing folder using its full path.');
  assert.equal(inWords(new Error('This note is no longer in its folder.')), 'This note is no longer in its folder.');
  assert.equal(inWords(sys('EMFILE', 'too many open files')), 'EMFILE: too many open files');
  assert.equal(inWords('just text'), 'just text');
  assert.equal(inWords(null), 'null');
});
