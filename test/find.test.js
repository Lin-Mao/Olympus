const test = require('node:test');
const assert = require('node:assert/strict');

const found = async (text, query) => {
  const { matches } = await import('../src/renderer/find.js');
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
