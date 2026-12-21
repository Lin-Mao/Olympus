const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { folderKeywords, slugify } = require('../src/main/folder-name');
const { TaskManager } = require('../src/main/tasks');
const { DEFAULTS } = require('../src/main/settings');
const fake = require('./fixtures/fake-session');

test('new sessions default to the Olympus folder in the user home', () => {
  assert.equal(DEFAULTS.taskRoot, path.join(os.homedir(), 'Olympus'));
});

function setup(t, suggestTitle) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-naming-'));
  const taskRoot = path.join(dir, 'sessions');
  const settings = { get: () => ({ taskRoot, maxParallel: 3 }) };
  const load = () => new TaskManager(dir, settings, { sessionFactory: fake.createSession, suggestTitle });
  const tm = load();
  t.after(() => { tm.stopAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { tm, load, dir, taskRoot };
}

async function finished(tm, task) {
  while (task.status === 'running') await once(tm, 'task');
  assert.equal(task.status, 'done');
}

test('English labels have two to five short words and cannot contain a path', async () => {
  assert.equal(slugify('   Olympus Feature Design\n'), 'olympus-feature-design');
  assert.equal(slugify('A Short Five Word Title'), 'a-short-five-word-title');
  assert.equal(slugify('paper-analysis'), 'paper-analysis');
  for (const invalid of [null, '', 'test', 'one two three four five six', '分析论文', '../private/data',
    '/tmp/abc', 'Hello\nOther', 'foo--bar', '1st try', 'a'.repeat(32) + ' notes']) {
    assert.equal(slugify(invalid), 'session');
  }
  let calls = 0;
  const generate = () => { calls++; return 'unexpected content'; };
  assert.equal(await folderKeywords('Please review my Code!', generate), 'review-code');
  assert.equal(await folderKeywords('Review log files\nprivate user instructions', generate), 'review-log-files');
  for (const sensitive of ['Email alice@example.org', 'Read /Users/alice/code', 'password: hello', '🔍']) {
    assert.equal(await folderKeywords(sensitive, generate), 'session');
  }
  assert.equal(calls, 0);
});

test('an unavailable, failing or malformed local model falls back to session', async () => {
  for (const generate of [() => '', async () => { throw new Error('timeout'); }, () => '../unsafe', () => '仍是中文']) {
    assert.equal(await folderKeywords('帮我分析论文', generate), 'session');
  }
});

test('an automatic folder uses an English topic while the original title and path survive rename and sleep', async (t) => {
  const inputs = [];
  const { tm, taskRoot } = setup(t, (text) => { inputs.push(text); return 'Paper Analysis'; });
  const task = await tm.start({ prompt: '帮我分析这篇论文\n这里是内容' });
  await finished(tm, task);
  const { id, cwd } = task;
  assert.deepEqual(inputs, ['帮我分析这篇论文']);
  assert.equal(task.title, '分析这篇论文');
  const made = new Date(task.createdAt);
  const day = [made.getFullYear(), String(made.getMonth() + 1).padStart(2, '0'), String(made.getDate()).padStart(2, '0')].join('-');
  assert.equal(cwd, path.join(taskRoot, day + '-paper-analysis-' + id.slice(0, 4)));
  tm.update(id, { title: '新的名称' });
  tm.closeSession(id);
  assert.ok(!fs.existsSync(cwd));
  tm.send(id, 'continue');
  await finished(tm, task);
  assert.ok(fs.statSync(cwd).isDirectory());
  assert.equal(task.cwd, cwd);
  assert.equal(inputs.length, 1);
});

test('custom titles take precedence. Explicit folders and project defaults bypass naming', async (t) => {
  const inputs = [];
  const { tm, dir } = setup(t, (text) => { inputs.push(text); return 'Model Inference Optimization'; });
  const cwd = path.join(dir, '原有目录');
  fs.mkdirSync(cwd);
  const projectId = tm.projects.save({ name: 'Research', cwd }).id;
  for (const opts of [{ cwd }, { projectId }]) {
    const task = await tm.start({ ...opts, prompt: '检查代码' });
    await finished(tm, task);
    assert.equal(task.cwd, cwd);
    assert.equal(task.ownFolder, false);
  }
  const own = await tm.start({ projectId, folderMode: 'separate', title: '优化模型推理性能', prompt: '开始吧' });
  await finished(tm, own);
  assert.deepEqual(inputs, ['优化模型推理性能']);
  assert.equal(own.title, '优化模型推理性能');
  assert.match(path.basename(own.cwd), /-model-inference-optimization-[a-f0-9]{4}$/);
});

test('attachment-only inputs preserve the displayed filename without using it in a folder name', async (t) => {
  const { tm } = setup(t, () => 'unexpected label');
  const task = await tm.start({ attachments: [{ name: '客户名单.txt', data: Buffer.from('test').toString('base64') }] });
  await finished(tm, task);
  assert.equal(task.title, '客户名单.txt');
  assert.match(path.basename(task.cwd), /-session-[a-f0-9]{4}$/);
  assert.ok(fs.existsSync(path.join(task.uploadsDir, task.title)), 'kept with the session, not in the work folder');
});

test('a file saved during idle folder cleanup survives the empty-directory check', async (t) => {
  const { tm } = setup(t);
  const task = await tm.start({ prompt: 'Late draft' });
  await finished(tm, task);
  const draft = path.join(task.cwd, 'draft.md');
  const list = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...args) => {
    const names = list(dir, ...args);
    if (dir === task.cwd && !names.length) fs.writeFileSync(draft, 'keep me');
    return names;
  });
  tm.closeSession(task.id);
  assert.equal(fs.readFileSync(draft, 'utf8'), 'keep me');
});

test('an existing legacy directory stays in place on load', async (t) => {
  const { tm, dir, load } = setup(t);
  const task = tm.create({ prompt: 'test' });
  await finished(tm, task);
  tm.closeSession(task.id);
  const cwd = path.join(dir, '2025-03-01-旧会话-1234');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'keep'), 'untouched');
  fs.writeFileSync(path.join(tm.dir, task.id, 'task.json'), JSON.stringify({ ...task, cwd }));
  assert.equal(load().get(task.id).cwd, cwd);
  assert.equal(fs.readFileSync(path.join(cwd, 'keep'), 'utf8'), 'untouched');
});

test('short ID collisions skip existing directories and sleeping sessions', (t) => {
  const { tm, taskRoot } = setup(t);
  const ids = ['aaaa', 'bbbb', 'cccc'];
  t.mock.method(crypto, 'randomUUID', () => ids.shift() + '-1234-1234-1234-123456789012');
  const now = new Date();
  const prefix = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-') + '-paper-analysis-';
  fs.mkdirSync(path.join(taskRoot, prefix + 'aaaa'), { recursive: true });
  tm.tasks.set('sleeping', { cwd: path.join(taskRoot, prefix + 'bbbb') });
  const result = tm.allocateFolder(taskRoot, 'paper-analysis');
  assert.equal(result.cwd, path.join(taskRoot, prefix + 'cccc'));
  assert.ok(fs.statSync(result.cwd).isDirectory());
});

test('the folder of a session is named for the day it is here, not in Greenwich', (t) => {
  const { tm, taskRoot } = setup(t);
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  // Five in the afternoon in California is one in the morning of the next day in Greenwich.
  process.env.TZ = 'America/Los_Angeles';
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 21, 1, 0, 0) });
  assert.equal(new Date().getDate(), 20, 'the test: the zone is taken');
  assert.match(path.basename(tm.allocateFolder(taskRoot, 'evening').cwd), /^2026-12-20-/);
  // And seven in the morning in Shanghai is still the day before there.
  process.env.TZ = 'Asia/Shanghai';
  t.mock.timers.setTime(Date.UTC(2026, 11, 20, 23, 0, 0));
  assert.match(path.basename(tm.allocateFolder(taskRoot, 'morning').cwd), /^2026-12-21-/);
});
