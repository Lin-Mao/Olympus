const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DraftStore } = require('../src/main/drafts');
const { saveUploads } = require('../src/main/attachments');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-drafts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tasks = new Map([['a', {}], ['b', {}]]);
  const drafts = new DraftStore(dir, tasks);
  return { dir, tasks, drafts, root: path.join(dir, 'drafts') };
}
const draft = (tail, attachments = []) => ({ parts: [], tail, attachments });

test('one file per existing session, no history and no resurrection after removal', t => {
  const { root, drafts, tasks } = fixture(t);
  assert.deepEqual(drafts.list(), []);
  drafts.write('new:project', draft('unsent'));
  drafts.write('a', draft('  '));
  assert.ok(!fs.existsSync(root));
  for (let i = 0; i < 12; i++) drafts.write('a', draft('reply ' + i));
  assert.deepEqual(fs.readdirSync(root), ['a.json']);
  assert.equal(drafts.read('a').tail, 'reply 11');
  const file = path.join(root, 'a.json');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('reply 10'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
  drafts.write('b', { ...draft(''), parts: [{ quote: true, source: 'report.md', text: 'excerpt' }] });
  drafts.write('a', draft('\n '));
  assert.deepEqual(drafts.list(), ['b']);
  drafts.write('a', draft('next'));
  assert.ok(fs.existsSync(file));
  tasks.delete('a');
  drafts.discard('a');
  drafts.write('a', draft('late edit'));
  assert.deepEqual(fs.readdirSync(root), ['b.json']);
});

test('a restart recovers quotes, replies, long pastes and immutable pasted bytes', t => {
  const { root, dir, tasks, drafts } = fixture(t);
  const file = { blob: randomUUID(), type: 'image/png', name: 'image.png', data: Buffer.from('pixels').toString('base64') };
  const paste = { name: 'paste.txt', text: '長'.repeat(2001) };
  const original = { ...draft('tail', [file, paste]), parts: [{ quote: true, text: 'source' }, { text: 'answer' }] };
  drafts.write('a', original);
  const binary = path.join(root, 'a', file.blob);
  const before = fs.statSync(binary);
  const restarted = new DraftStore(dir, tasks);
  const restored = restarted.read('a');
  assert.deepEqual(restored.parts, original.parts);
  assert.equal(restored.attachments[0].data, file.data);
  assert.equal(Buffer.from(restored.attachments[1].data, 'base64').toString(), paste.text);
  restored.attachments[0].data = undefined;
  restarted.write('a', { ...restored, tail: 'new' });
  assert.equal(fs.statSync(binary).ino, before.ino);
  assert.ok(!fs.readFileSync(path.join(root, 'a.json'), 'utf8').includes(file.data));
  restarted.write('a', draft('', [paste]));
  assert.ok(!fs.existsSync(binary));
  restarted.write('a', null);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('restored file references reject changes and never delete the source', t => {
  const { dir, drafts } = fixture(t);
  const file = path.join(dir, 'report.md');
  const uploads = path.join(dir, 'uploads');
  fs.writeFileSync(file, 'first');
  drafts.write('a', draft('', [{ name: 'report.md', path: file, size: 5 }]));
  const recovered = drafts.read('a');
  assert.equal(recovered.attachments[0].data, undefined);
  assert.equal(saveUploads(uploads, recovered.attachments).length, 1);
  fs.writeFileSync(file, 'replacement');
  drafts.write('a', { ...recovered, tail: 'edited' });
  assert.throws(() => saveUploads(uploads, drafts.read('a').attachments), /changed or is missing/);
  drafts.clear('a');
  assert.equal(fs.readFileSync(file, 'utf8'), 'replacement');
  assert.throws(() => saveUploads(uploads, [{ path: path.join(dir, 'missing') }]), /missing/);
});

test('failed submission, a newer draft and an accepted message have distinct outcomes', async t => {
  const { drafts } = fixture(t);
  drafts.write('a', draft('first'));
  await assert.rejects(drafts.submit('a', () => { throw Error('try again'); }));
  assert.equal(drafts.read('a').tail, 'first');
  let accept;
  const sending = drafts.submit('a', () => new Promise(done => { accept = done; }));
  drafts.write('a', draft('next'));
  accept('ok');
  await sending;
  assert.equal(drafts.read('a').tail, 'next');
  await drafts.submit('a', () => 'queued');
  assert.deepEqual(drafts.list(), []);
});

test('unreadable drafts are isolated and file references cannot escape the draft directory', t => {
  const { dir, drafts, tasks, root } = fixture(t);
  tasks.set('../outside', {});
  drafts.write('../outside', draft('skip'));
  assert.ok(!fs.existsSync(path.join(dir, 'outside.json')));
  assert.throws(() => drafts.write('a', draft('', [{ name: 'image', blob: '../escape' }])));
  drafts.write('b', draft('good'));
  fs.writeFileSync(path.join(root, 'a.json'), 'private broken content');
  assert.throws(() => drafts.read('a'), err => !err.message.includes('private'));
  assert.equal(drafts.read('b').tail, 'good');
});
