const test = require('node:test');
const assert = require('node:assert/strict');

test('a file gets its preview where it is first mentioned by name', async () => {
  const { mentions } = await import('../src/renderer/thumbs.js');
  const at = (texts, files) => mentions(texts, files).map((m) => [m.at, m.rel]);
  assert.deepEqual(at(['Intro', '见 report.html，和 a.csv。', 'report.html again'], ['out/report.html', 'a.csv', 'b.csv']), [[1, 'out/report.html'], [1, 'a.csv']]);
  assert.deepEqual(at(['[x](/w/out/report.html) (a.csv) “b.csv”.'], ['b.csv', 'a.csv', 'out/report.html']).map((m) => m[1]), ['out/report.html', 'a.csv', 'b.csv']);
  // Part of another name is not a mention.
  assert.deepEqual(at(['my-report.html report.html.bak old.report.html report.html5'], ['report.html']), []);
  assert.deepEqual(at(['图表(最终).png 已更新'], ['图表(最终).png']), [[0, '图表(最终).png']]);
  // The same name in two folders needs its path.
  assert.deepEqual(at(['index.html', 'b/index.html'], ['a/index.html', 'b/index.html']), [[1, 'b/index.html']]);
});

test("Codex's mark for showing a file becomes a place for it, anything odd stays text", async () => {
  const { renderMarkdown } = await import('../src/renderer/md.js');
  const mark = (json) => `Look:\nvisualize${json}\nNext`;
  assert.equal(renderMarkdown(mark('{"path":"/w/a \\"b\\" & c.html","mode":"wide"}')),
    '<p>Look:</p>\n<div class="file-slot" data-path="/w/a &quot;b&quot; &amp; c.html">a &quot;b&quot; &amp; c.html</div>\n<p>Next</p>');
  assert.ok(!renderMarkdown(mark('{"path":"<img src=x>"}')).includes('<img'));
  for (const bad of ['{oops', '{"path":5}', '{}']) assert.ok(!renderMarkdown(mark(bad)).includes('file-slot'));
});

test('plain visualize markers work next to prose and lists, in order, including old screenshot replies', async () => {
  const { renderMarkdown } = await import('../src/renderer/md.js');
  const { previewPath } = await import('../src/renderer/thumbs.js');
  const local = p => previewPath('/work', p);
  const files = Array.from({ length: 11 }, (_, i) => '.local/shots/' + (i + 1) + '.png');
  const lines = files.map(path => 'visualize' + JSON.stringify({ path }));
  const html = renderMarkdown(['Screenshots', lines[0], lines[1], '1. More', '  ' + lines[2], ...lines.slice(3)].join('\r\n'), local);
  assert.deepEqual([...html.matchAll(/class="file-slot" data-path="([^"]+)"/g)].map(m => m[1]), files);
  assert.doesNotMatch(html, /visualize/);
  const json = JSON.stringify({ path: './图 "1" & <test>.html', mode: 'wide' });
  assert.equal(renderMarkdown('visualize ' + json, local), renderMarkdown('\ue200visualize\ue202' + json + '\ue201', local));
  assert.match(renderMarkdown('visualize' + json, local), /图 &quot;1&quot; &amp; &lt;test&gt;\.html/);
  assert.equal(previewPath('/work', './image.png'), 'image.png');
  assert.equal(previewPath('/work', '/work/image.png'), 'image.png');
  assert.equal(previewPath('/var/work/', '/private/var/work/image.png'), 'image.png');
});

test('examples, malformed markers and plain paths outside a chat remain text', async () => {
  const { renderMarkdown, renderMessage } = await import('../src/renderer/md.js');
  const { previewPath } = await import('../src/renderer/thumbs.js');
  const local = p => previewPath('/work', p);
  const mark = 'visualize{"path":"img.png"}';
  for (const text of [
    'Example: ' + mark, mark + ' afterwards', '`' + mark + '`', '```text\n' + mark + '\n```',
    'visualize{}', 'visualize{bad}', 'visualize{"path":3}', 'visualize{"path":"   "}', 'visualize{"path":"img.png"',
  ]) assert.doesNotMatch(renderMarkdown(text, local), /file-slot/);
  for (const path of ['../img.png', 'a/../img.png', '/work2/other.png', '/else/work/other.png', 'https://outside/img.png',
    'file:///work/img.png', 'screenshot.png\u0000.png', 'script.app']) {
    assert.doesNotMatch(renderMarkdown('visualize' + JSON.stringify({ path }), local), /file-slot/, path);
  }
  assert.doesNotMatch(renderMessage(mark), /file-slot/);
});
