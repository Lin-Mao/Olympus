const test = require('node:test');
const assert = require('node:assert/strict');

test('quoted lines in a sent message look like a quote and everything stays escaped', async () => {
  const { renderMessage } = await import('../src/renderer/md.js');
  assert.equal(renderMessage('plain <b>\n\ntext'), 'plain &lt;b&gt;\n\ntext');
  assert.equal(renderMessage('> one <i>\n>\n> two\n\nWhy?\n\n> three\n\nAnd\nthis'),
    '<blockquote>one &lt;i&gt;\n\ntwo</blockquote><div>Why?</div><blockquote>three</blockquote><div>And\nthis</div>');
  assert.equal(renderMessage('a >b\n>c'), 'a &gt;b\n&gt;c');
  assert.equal(renderMessage('> only'), '<blockquote>only</blockquote>');
  assert.equal(renderMessage(undefined), '');
});
