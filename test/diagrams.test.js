const test = require('node:test');
const assert = require('node:assert/strict');

test('diagrams are recognized by language or content, and only web pages keep a card', async () => {
  const { blockKind, pageBlocks } = await import('../src/renderer/preview.js');
  const { renderMarkdown } = await import('../src/renderer/md.js');
  const svg = '<svg viewBox="0 0 1 1"></svg>';
  assert.deepEqual([['mermaid', 'a'], ['mmd', 'a'], ['svg', 'a'], ['xml', svg], ['', svg], ['xml', '<a/>'], ['js', svg], ['', 'graph LR'], ['html', 'a']].map(([l, c]) => blockKind(l, c)),
    ['mermaid', 'mermaid', 'svg', 'svg', 'svg', null, null, null, 'html']);
  const page = `<!doctype html><title>Report</title><p>${'x'.repeat(40)}</p>`;
  const text = `\`\`\`mermaid\ngraph LR\n  A[${'long '.repeat(20)}] --> B\n\`\`\`\n\n\`\`\`html\n${page}\n\`\`\`\n\n\`\`\`html\n<b>short</b>\n\`\`\``;
  assert.deepEqual(pageBlocks(text).map((b) => b.title), ['Report']);
  assert.match(renderMarkdown('```Mermaid title\na\n```'), /<pre class="code" data-lang="mermaid">/);
  assert.match(renderMarkdown('```"onclick=x\na\n```'), /data-lang="&quot;onclick=x"/);
});
