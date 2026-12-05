const test = require('node:test');
const assert = require('node:assert/strict');

test('abbreviations carry into the next unit after rounding and stop at billions', async () => {
  const { tokensText, sessionTokens } = await import('../src/renderer/session-tokens.js');
  for (const [n, text] of [
    [null, '?'], [999, '999'], [1000, '1.0k'], [999_949, '999.9k'], [999_950, '1M'],
    [999_949_999, '999.9M'], [999_950_000, '1B'], [1_000_000_000, '1B'],
    [1_049_999_999, '1B'], [1_050_000_000, '1.1B'], [1_000_000_000_000, '1000B'],
  ]) assert.equal(tokensText(n), text, String(n));
  assert.deepEqual(sessionTokens({ inputTokens: 1_199_833_600, cachedInputTokens: 1_000_000_000, outputTokens: 166_400 }), {
    short: '1.2B', input: '199,833,600', cached: '1,000,000,000', output: '166,400', total: '1,200,000,000',
  });
});

test('session total uses original counts before rounding and excludes API price', async () => {
  const { sessionTokens } = await import('../src/renderer/session-tokens.js');
  assert.deepEqual(sessionTokens({ inputTokens: 53000000, cachedInputTokens: 42100000, outputTokens: 166400, costUsd: 25.16 }), {
    short: '53.2M', input: '10,900,000', cached: '42,100,000', output: '166,400', total: '53,166,400',
  });
  assert.equal(sessionTokens({ inputTokens: 1040000, outputTokens: 40000 }).short, '1.1M');
  assert.equal(sessionTokens({ inputTokens: 980, outputTokens: 270 }).short, '1.3k');
});

test('no token readout before usage arrives, and either direction can be zero', async () => {
  const { sessionTokens } = await import('../src/renderer/session-tokens.js');
  assert.equal(sessionTokens({ costUsd: 1 }), null);
  assert.equal(sessionTokens({ inputTokens: 0, outputTokens: 0 }), null);
  assert.deepEqual(sessionTokens({ outputTokens: 9 }), { short: '9', input: '0', cached: null, output: '9', total: '9' });
  assert.equal(sessionTokens({ inputTokens: 1000000 }).short, '1M');
});

test('missing or invalid cache data keeps the input total, while real zeros stay visible', async () => {
  const { sessionTokens } = await import('../src/renderer/session-tokens.js');
  const split = cachedInputTokens => sessionTokens({ inputTokens: 200, outputTokens: 20, cachedInputTokens });
  for (const value of [undefined, null, -1, 201, 1.2]) {
    assert.deepEqual(split(value), { short: '220', input: '200', cached: null, output: '20', total: '220' });
  }
  assert.deepEqual(split(0), { short: '220', input: '200', cached: '0', output: '20', total: '220' });
  assert.deepEqual(split(200), { short: '220', input: '0', cached: '200', output: '20', total: '220' });
});
