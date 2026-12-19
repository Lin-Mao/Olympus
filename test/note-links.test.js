const test = require('node:test');
const assert = require('node:assert/strict');

test('note links keep only a kind, an id and a message', async () => {
  const { parseRef, refURL, refMarkdown, artifactId } = await import('../src/renderer/artifact-ref.mjs');
  const id = '0b6f2c1e-1111-4222-8333-944455556666';
  assert.deepEqual(parseRef(refURL('note', id)), { kind: 'note', id });
  assert.deepEqual(parseRef(refURL('session', id, 42)), { kind: 'session', id, at: 42 });
  assert.equal(refURL('note', id, 3), `olympus://note/${id}`, 'only sessions have messages');
  assert.equal(refMarkdown('session', id), `[Session](olympus://session/${id})`);
  assert.equal(artifactId(`olympus://artifact/artifact-${id}`), `artifact-${id}`);
  assert.equal(artifactId(refURL('note', id)), undefined);
  for (const bad of [`olympus://note/${id}#3`, `olympus://session/${id}#x`, `olympus://note/../${id}`, `olympus://task/${id}`, `https://x/${id}`]) {
    assert.equal(parseRef(bad), undefined, bad);
  }
});
