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

test('find takes a word as it was typed, whatever its spelling, and makes the pattern of a query once', async () => {
  const { matches } = await import('../src/text-match.mjs');
  // A path with one folder written in one piece and the next as letter and mark: neither of the two
  // spellings of the whole, and still found as it stands.
  const e = String.fromCodePoint(0xe9);
  const mixed = `/Users/x/caf${e}/r${e.normalize('NFD')}sum${e.normalize('NFD')}.pdf`;
  assert.notEqual(mixed, mixed.normalize('NFC'));
  assert.notEqual(mixed, mixed.normalize('NFD'));
  assert.deepEqual(matches(`see ${mixed} here`, mixed), [[4, 4 + mixed.length]]);
  // A query that is more than a pattern can hold fails once, not again for every text it is looked for in.
  const huge = Array(3000).fill('words').join(' ');
  const began = Date.now();
  for (let i = 0; i < 20000; i++) matches('some words here', huge);
  assert.ok(Date.now() - began < 1500, `looked for in 20,000 texts in ${Date.now() - began} ms`);
  // The same with a curly quote in the query and a dash in the texts: for such text the engine makes
  // the pattern apart from the one for plain letters, and that making must not be tried again each time either.
  const curly = huge + ' it' + String.fromCodePoint(0x2019) + 's';
  const dashed = 'some words ' + String.fromCodePoint(0x2014) + ' here';
  const again = Date.now();
  for (let i = 0; i < 20000; i++) matches(dashed, curly);
  assert.ok(Date.now() - again < 1500, `with other letters: 20,000 texts in ${Date.now() - again} ms`);
  const accented = Array(800).fill('caf' + e).join(' ');
  const third = Date.now();
  for (let i = 0; i < 20000; i++) matches(dashed, accented);
  assert.ok(Date.now() - third < 1500, `accented words: 20,000 texts in ${Date.now() - third} ms`);
  // One query after another, and back: each finds what it should.
  assert.deepEqual(matches('alpha beta', 'beta'), [[6, 10]]);
  assert.deepEqual(matches('alpha beta', 'alpha'), [[0, 5]]);
  assert.deepEqual(matches('alpha beta alpha', 'alpha'), [[0, 5], [11, 16]]);
  assert.deepEqual(matches('alpha beta alpha', 'alpha'), [[0, 5], [11, 16]], 'the same pattern used again starts from the beginning');
});
