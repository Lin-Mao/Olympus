const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFileAtomic, readJson } = require('../src/main/files');
const { ArtifactStore } = require('../src/main/artifacts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-files-'));

test('a write that fails leaves the previous file whole', () => {
  const file = path.join(tmp, 'task.json');
  writeFileAtomic(file, '{"a":1}');
  const { writeFileSync } = fs;
  fs.writeFileSync = (p, text, o) => { writeFileSync(p, String(text).slice(0, 3), o); throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
  try { assert.throws(() => writeFileAtomic(file, '{"a":2}'), /full/); } finally { fs.writeFileSync = writeFileSync; }
  assert.deepEqual(readJson(file), { a: 1 });
  assert.deepEqual(fs.readdirSync(tmp), ['task.json']);
});

test('a damaged file is named, a missing one is not an error', () => {
  const file = path.join(tmp, 'projects.json');
  assert.deepEqual(readJson(file, []), []);
  fs.writeFileSync(file, '[{');
  assert.throws(() => readJson(file, []), /Could not read projects\.json/);
});

test('versions past the limit give their space back, unless something still uses them', () => {
  const store = new ArtifactStore(path.join(tmp, 'tasks'));
  const cwd = path.join(tmp, 'work');
  fs.mkdirSync(cwd);
  const save = (name, text) => { fs.writeFileSync(path.join(cwd, name), text); store.snapshot('t', cwd, name); };
  save('b.md', 'version 1');
  for (let i = 1; i <= 53; i++) save('a.md', `version ${i}`);
  const versions = store.versions('t', 'a.md');
  assert.deepEqual([versions.length, versions[0].n], [50, 4]);
  assert.equal(fs.readFileSync(store.versionPath('t', 'b.md', 1), 'utf8'), 'version 1');
  assert.equal(fs.readFileSync(store.versionPath('t', 'a.md', 4), 'utf8'), 'version 4');
  assert.equal(fs.readdirSync(store.dir('t')).filter((f) => f.endsWith('.md')).length, 51);
});

test('the login shell is shared, and asked again after it did not answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  delete require.cache[require.resolve('../src/main/env')];
  const { getEnv } = require('../src/main/env');
  let reads = 0;
  const read = async () => ({ env: { PATH: `/bin${++reads}` }, ok: reads > 1 });
  const [a, b] = await Promise.all([getEnv(read), getEnv(read)]);
  assert.equal(a, b);
  assert.equal(reads, 1);
  await getEnv(read);
  assert.equal(reads, 1);
  t.mock.timers.tick(61000);
  await getEnv(read);
  await new Promise((r) => setImmediate(r));
  assert.match((await getEnv(read)).PATH, /^\/bin2:/);
  t.mock.timers.tick(61000);
  await getEnv(read);
  assert.equal(reads, 2);
});

test('a damaged list of versions is not taken for an empty one, and a blob cut short is written again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-versions-'));
  const store = new ArtifactStore(path.join(dir, 'tasks'));
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  const save = (text) => { fs.writeFileSync(path.join(cwd, 'a.md'), text); return store.snapshot('t1', cwd, 'a.md'); };
  save('one'); save('two'); save('three');
  const index = path.join(store.dir('t1'), 'index.json');
  fs.writeFileSync(index, '{"files": {"a.md": [');   // torn by a crash
  assert.deepEqual(store.versions('t1', 'a.md').map((v) => v.n), [1, 2], 'its last good copy');
  fs.rmSync(index + '.bak');
  fs.writeFileSync(index, 'garbage');
  assert.throws(() => save('four'), /could not be read/);
  assert.equal(fs.readFileSync(index, 'utf8'), 'garbage', 'left as it is');
  // A blob of the same contents that a crash left short is not reused as it is.
  fs.rmSync(index);
  const big = 'x'.repeat(10000);
  save(big);
  const blob = path.join(store.dir('t1'), JSON.parse(fs.readFileSync(index, 'utf8')).files['a.md'].at(-1).blob);
  fs.writeFileSync(blob, 'x'.repeat(100));
  save('other'); save(big);
  assert.equal(fs.statSync(blob).size, 10000);
  fs.rmSync(dir, { recursive: true, force: true });
});
