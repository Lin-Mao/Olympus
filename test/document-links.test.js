const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { openDocumentLink, forgetLinks } = require('../src/main/document-links');
const { workspaceRoot, previewRoot, fileStamp } = require('../src/main/workspace-files');
const { kindOf } = require('../src/main/artifacts');

test('local Markdown links preserve labels, Chinese, parentheses, spaces and encoded delimiters', async () => {
  const { renderMarkdown } = await import('../src/renderer/md.js');
  const md = text => renderMarkdown(text, () => true);
  const target = 'file:///Users/example/Workspace/Olympus/.local/design/Olympus.html';
  const result = md('[查看设计手册](' + target + ')');
  assert.match(result, /data-local-path="\/Users\/example\/Workspace\/Olympus\/\.local\/design\/Olympus.html">查看设计手册<\/button>/);
  assert.doesNotMatch(result, /href|file:\/\/|\[查看/);
  assert.match(md('![](./图表 (2).png)'), /data-local-path="\.\/图表 \(2\)\.png" data-image-link/);
  assert.match(md('[读我](<file://localhost/tmp/A & B%20%231.md#intro>)'), /data-local-path="\/tmp\/A &amp; B #1.md"/);
  assert.match(md('> - [说明](..\/文档 (A (2)).pdf?page=2)'), /data-local-path="..\/文档 \(A \(2\)\).pdf"/);
  assert.match(md('[代码](src/a.ts#L8) 和 [输出](/tmp/%E7%BB%93%E6%9E%9C.csv "data")'), /src\/a.ts".*\/tmp\/结果.csv"/);
  assert.match(md('<file:///tmp/a%2520.html>'), /data-local-path="\/tmp\/a%20.html"/);
  assert.match(md('| a | b |\n| --- | --- |\n| [文档](~/note.md) | [工具](file:/tmp/tool.m) |'), /~\/note.md".*\/tmp\/tool.m"/);
  assert.match(md('[报告](report%22%20onclick=%22x.html)'), /data-local-path="report&quot; onclick=&quot;x.html"/);
});

test('untrusted URLs, code examples, user text and web links never become local preview buttons', async () => {
  const { renderMarkdown, renderMessage } = await import('../src/renderer/md.js');
  for (const dest of ['https://example.com/img.png', 'file://server/x.html', '//server/x.html', 'file:////x.html',
    'javascript:alert(1)', 'data:text/html,foo', 'ftp://example.org/x.csv', 'file:///bad%00.html', 'x%0D.html', '#a', 'file:///x%xx.png']) {
    assert.doesNotMatch(renderMarkdown('[info](' + dest + ')', () => true), /data-local-path/, dest);
  }
  const link = '[doc](file:///tmp/x.html)';
  for (const str of ['`' + link + '`', '```md\n' + link + '\n```', 'x.html']) {
    assert.doesNotMatch(renderMarkdown(str, () => true), /data-local-path/);
  }
  assert.doesNotMatch(renderMessage(link), /data-local-path/);
  assert.doesNotMatch(renderMarkdown(link), /data-local-path/); // No managed session, no working directory.
  assert.match(renderMarkdown('[Web](https://example.org/a_(b))', () => true), /href="https:\/\/example.org\/a_\(b\)"/);
});

test('file links, the preview protocol and file browser use the same types', async () => {
  const { kindOf: renderer } = await import('../src/renderer/preview.js');
  const { previewPath } = await import('../src/renderer/thumbs.js');
  for (const [file, kind] of Object.entries({ 'x.ts': 'code', 'main.M': 'code', 'icon.ico': 'image',
    'a.htm': 'html', 'folder/test.RST': 'text', 'pitch.pptx': null, 'a.html/file': null, 'constructor': null })) {
    assert.equal(renderer(file), kind);
    assert.equal(kindOf(file), kind);
  }
  for (const path of ['~/file.txt', '../file.txt', '/work/../file.txt', 'a/../../file.txt']) {
    assert.equal(previewPath('/work', path), null);
  }
});

function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-document-link-')));
  const cwd = path.join(dir, 'working');
  const uploadsDir = path.join(dir, 'uploads');
  fs.mkdirSync(cwd);
  fs.mkdirSync(uploadsDir);
  const id = '01999999-2222-3333-4444-555555555555';
  const task = { id, cwd, uploadsDir };
  const tasks = { get: key => key === id ? task : null };
  const calls = [];
  const resolve = (target, allow = false) => openDocumentLink(tasks, id, target, {
    confirm: (question, detail) => { calls.push(detail); return allow; },
    open: file => { calls.push('open ' + file); },
    reveal: file => { calls.push('show ' + file); },
  });
  t.after(() => { forgetLinks(id); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, cwd, uploadsDir, id, tasks, resolve, calls };
}

test('links to existing files and session uploads use the original scope, missing files report an error', async t => {
  const { cwd, uploadsDir, id, resolve, calls } = setup(t);
  const file = path.join(cwd, 'report.html');
  fs.writeFileSync(file, 'html');
  fs.writeFileSync(path.join(uploadsDir, 'image.png'), '');
  for (const ref of [file, './report.html', 'report.html']) {
    assert.deepEqual(await resolve(ref), { rel: 'report.html', scope: id, kind: 'html' });
  }
  assert.equal((await resolve(path.join(uploadsDir, 'image.png'))).rel, '__uploads/image.png');
  await assert.rejects(resolve('unavailable.md'), /not found/);
  for (const dest of ['//host/doc.md', 'https://host/doc.md', 'bad\n.md']) await assert.rejects(resolve(dest), /Invalid/);
  assert.deepEqual(calls, []);
});

test('outside files and escaping symlinks require approval for one file, never a folder grant', async t => {
  const { cwd, dir, id, tasks, resolve, calls } = setup(t);
  const file = path.join(dir, 'manual.html');
  fs.writeFileSync(file, 'manual');
  fs.writeFileSync(path.join(dir, 'secret.html'), 'other');
  fs.symlinkSync(file, path.join(cwd, 'alias.html'));
  assert.equal(await resolve('alias.html'), null);
  assert.ok(calls[0].includes(file));
  const link = await resolve('../manual.html', true);
  assert.match(link.scope, /^linked-/);
  assert.equal(workspaceRoot(tasks, link.scope), null);
  assert.ok(fileStamp(tasks, link.scope, 'manual.html'));
  for (const rel of ['secret.html', './manual.html', '../manual.html', '__view/manual.html']) {
    assert.equal(previewRoot(tasks, link.scope, rel), null);
  }
  assert.deepEqual(await resolve(file), link);
  assert.equal(calls.length, 2);
  fs.unlinkSync(file);
  fs.symlinkSync('secret.html', file);
  assert.equal(previewRoot(tasks, link.scope, link.rel), null);
  fs.unlinkSync(file);
  fs.writeFileSync(file, 'again');
  forgetLinks(id);
  assert.equal(previewRoot(tasks, link.scope, link.rel), null);
});

test('Office opens only on confirmation, unknown types and app bundles can only be revealed', async t => {
  const { cwd, resolve, calls } = setup(t);
  const doc = path.join(cwd, 'report.docx');
  const app = path.join(cwd, 'example.app');
  fs.writeFileSync(doc, 'example');
  fs.mkdirSync(app);
  await resolve('report.docx');
  await resolve('report.docx', true);
  await resolve('example.app', true);
  assert.deepEqual(calls, [doc, doc, 'open ' + doc, app, 'show ' + app]);
});

test('a file name is shown without the marks that turn its letters around, and on one line', async () => {
  const { fileName } = await import('../src/renderer/md.js');
  // Written "report" + U+202E + "gnp.exe": drawn with the mark it reads "reportexe.png".
  assert.equal(fileName('work/report\u202Egnp.exe'), 'reportgnp.exe');
  assert.equal(fileName('a\u2066b\u2069\u200F.md'), 'ab.md');
  assert.equal(fileName('two\nlines\tand a tab.md'), 'two lines and a tab.md');
  // What belongs to the name stays: other scripts, joined emoji, and names that begin with dots.
  for (const name of ['中文 文件.md', 'café.md', 'emoji 👨‍👩‍👧.md', '..dots.md', 'a#b?c&d.md', 'مرحبا.md']) assert.equal(fileName('dir/' + name), name);
  assert.equal(fileName(''), '');
  assert.equal(fileName(null), '');
});
