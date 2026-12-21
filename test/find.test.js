const test = require('node:test');
const assert = require('node:assert/strict');

const found = async (text, query) => {
  const { matches } = await import('../src/text-match.mjs');
  return matches(text, query).map(([a, b]) => text.slice(a, b));
};

test('find ignores case and takes the query literally', async () => {
  assert.deepEqual(await found('MoE, moe and Moët', 'moe'), ['MoE', 'moe']);
  assert.deepEqual(await found('a.b axb a.b', 'a.b'), ['a.b', 'a.b']);
  for (const q of ['f(x)', '[1]', '$E=mc^2$', 'a-b', 'C:\\tmp', 'a/b', '{k}', '*', '|', '#', '&']) assert.deepEqual(await found(`see ${q} here`, q), [q]);
});

test('find matches Chinese, emoji and text broken over lines, but not across paragraphs', async () => {
  assert.deepEqual(await found('基线已冻结，基线 v3 不再修改', '基线'), ['基线', '基线']);
  assert.deepEqual(await found('done 🎉 İstanbul moe', 'MOE'), ['moe']);
  assert.deepEqual(await found('ring\n  hop\u00a0count', 'ring hop count'), ['ring\n  hop\u00a0count']);
  assert.deepEqual(await found('ring\u0000hop', 'ring hop'), []);
  assert.deepEqual(await found('anything', '   '), []);
});

test('find takes a letter with a mark in either of its two spellings, and a pasted text for nothing', async () => {
  // Built from code points: the two spellings look the same in a source file.
  const one = 'caf' + String.fromCodePoint(0xe9), two = one.normalize('NFD');   // in one piece, and as the letter and its mark
  assert.deepEqual([one.length, two.length], [4, 5]);
  assert.deepEqual(await found(`a ${two} here`, one), [two]);
  assert.deepEqual(await found(`a ${one} here`, two), [one]);
  assert.deepEqual(await found(`${one} and ${two}`, one), [one, two]);
  // As the Finder writes Japanese and Korean names, and as they are typed.
  const guide = String.fromCodePoint(0x30ac, 0x30a4, 0x30c9), hangul = String.fromCodePoint(0xd55c, 0xae00);
  assert.equal(guide.normalize('NFD').length, 5);
  assert.deepEqual(await found(guide.normalize('NFD') + '.pdf', guide), [guide.normalize('NFD')]);
  assert.deepEqual(await found(hangul.normalize('NFD') + '.txt', hangul), [hangul.normalize('NFD')]);
  assert.deepEqual(await found(hangul + '.txt', hangul.normalize('NFD')), [hangul]);
  assert.deepEqual(await found('plain words stay as they were', 'words stay'), ['words stay']);
  // More than a pattern can hold: nothing is found, and nothing is thrown.
  assert.deepEqual(await found('some words here', Array(3000).fill('words').join(' ')), []);
  assert.deepEqual(await found('some words here', 'x'.repeat(300000)), []);
});
