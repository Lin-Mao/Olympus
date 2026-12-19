const test = require('node:test');
const assert = require('node:assert/strict');

test('draft presence includes replies, quoted text and attachments but skips whitespace', async () => {
  const { hasDraft } = await import('../src/renderer/draft.js');
  assert.equal(hasDraft(), false);
  assert.equal(hasDraft({ tail: '  \n ', parts: [{ quote: true, source: 'paper.md', text: ' ' }] }, []), false);
  assert.equal(hasDraft({ tail: 'draft' }), true);
  assert.equal(hasDraft({ parts: [{ text: 'reply' }] }), true);
  assert.equal(hasDraft({ parts: [{ quote: true, text: 'quoted text' }] }), true);
  assert.equal(hasDraft(undefined, [{ name: 'diagram.svg' }]), true);
});

test('quoted lines in a sent message look like a quote and everything stays escaped', async () => {
  const { renderMessage } = await import('../src/renderer/md.js');
  assert.equal(renderMessage('plain <b>\n\ntext'), 'plain &lt;b&gt;\n\ntext');
  assert.equal(renderMessage('> one <i>\n>\n> two\n\nWhy?\n\n> three\n\nAnd\nthis'),
    '<blockquote>one &lt;i&gt;\n\ntwo</blockquote><div>Why?</div><blockquote>three</blockquote><div>And\nthis</div>');
  assert.equal(renderMessage('a >b\n>c'), 'a &gt;b\n&gt;c');
  assert.equal(renderMessage('> only'), '<blockquote>only</blockquote>');
  assert.equal(renderMessage(undefined), '');
});

test('draft quotes serialize in order and preserve blank lines, file attribution and plain text', async () => {
  const { draftText } = await import('../src/renderer/draft.js');
  const parts = [
    { quote: true, text: 'one\n\n<two>', source: 'paper.md', reply: 'My first reply' },
    { quote: true, text: 'three', reply: '' },
  ];
  assert.equal(draftText({ parts, tail: 'My second reply' }),
    'In paper.md:\n> one\n>\n> <two>\n\nMy first reply\n\n> three\n\nMy second reply');
  assert.equal(draftText({ parts: [{ quote: true, text: '   ', source: 'paper.md' }], tail: ' ok ' }), 'ok');
  assert.equal(draftText({ tail: 'literal > sign\n> manual quote' }), 'literal > sign\n> manual quote');
});

test('drafts saved before chips become chips, and a queued message taken back does too', async () => {
  const { draftText, normalize, fromText } = await import('../src/renderer/draft.js');
  const old = { parts: [
    { text: 'Existing draft' },
    { quote: true, text: 'first' }, { text: 'answer one' },
    { quote: true, text: 'second', source: 'notes.md' }, { text: 'answer two' },
    { quote: true, text: 'third' },
  ], tail: 'last' };
  const now = normalize(old);
  assert.deepEqual(now.parts.map(c => [c.text, c.source, c.reply]), [['first', undefined, 'answer one'], ['second', 'notes.md', 'answer two'], ['third', undefined, '']]);
  assert.equal(now.tail, 'Existing draft\n\nlast');
  assert.equal(old.parts.length, 6, 'the saved draft is left as it was');
  const sent = draftText(now);
  assert.equal(sent, '> first\n\nanswer one\n\nIn notes.md:\n> second\n\nanswer two\n\n> third\n\nExisting draft\n\nlast');
  const back = fromText('Before\n\n' + sent);
  assert.equal(back.rest, 'Before');
  assert.deepEqual(back.parts.map(c => [c.text, c.source, c.reply]), [['first', undefined, 'answer one'], ['second', 'notes.md', 'answer two'], ['third', undefined, 'Existing draft\n\nlast']]);
  assert.equal(draftText({ parts: back.parts, tail: back.rest }), sent + '\n\nBefore');
  assert.deepEqual(fromText('In notes.md: not a quote'), { parts: [], rest: 'In notes.md: not a quote' });
});

test('lists keep the numbers they were written with, and the lists under them', async () => {
  const { renderMarkdown } = await import('../src/renderer/md.js');
  assert.equal(renderMarkdown('1. one\n\n2. two'), '<ol><li>one</li></ol>\n<ol start="2"><li>two</li></ol>');
  assert.equal(renderMarkdown('1. A\n   - x\n     - deep\n   - y\n2. B'),
    '<ol><li>A<ul><li>x<ul><li>deep</li></ul></li><li>y</li></ul></li><li>B</li></ol>');
  assert.equal(renderMarkdown('- a\n  more\n- [x] b'), '<ul><li>a more</li><li class="check done">b</li></ul>');
  assert.equal(renderMarkdown('1. A\n- x'), '<ol><li>A</li></ol>\n<ul><li>x</li></ul>');
});
