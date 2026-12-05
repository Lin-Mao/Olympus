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
