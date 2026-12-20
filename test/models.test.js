'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ModelCatalog } = require('../src/main/models');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a saved list of models of any shape never keeps Olympus from starting', (t) => {
  const dir = temp(t);
  const good = { agent: 'claude', at: 5, models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'high'], speeds: [] }] };
  const odd = [
    '', 'null', '42', '"text"', '[]', '{"claude":null}', '{"claude":5,"codex":"x"}', '{"claude":{"models":"many"}}',
    '{"claude":{"models":[null,7,"x",{"id":9},{"name":"no id"}]}}', '{"tail":null,"status":{},"claude":{"agent":"claude","at":"then","models":[{"id":"m","efforts":"all","speeds":7,"name":{}}]}}',
    JSON.stringify({ claude: good, codex: null, somethingElse: { models: null } }),
  ];
  for (const text of odd) {
    fs.writeFileSync(path.join(dir, 'model-catalog.json'), text);
    let catalog;
    assert.doesNotThrow(() => { catalog = new ModelCatalog({ dataDir: dir }); }, text);
    // Whatever is kept can be listed and drawn: a list of models with names, and efforts in a list.
    for (const [agent, c] of Object.entries(catalog.cache)) {
      assert.ok(['claude', 'codex'].includes(agent), text);
      assert.ok(c.models.length > 0 && c.models.every((m) => typeof m.id === 'string' && typeof m.name === 'string' && Array.isArray(m.efforts) && Array.isArray(m.speeds)), text);
      assert.equal(typeof c.at, 'number');
    }
  }
  // What is sound is kept as it was.
  const kept = new ModelCatalog({ dataDir: dir }).cache;
  assert.deepEqual(Object.keys(kept), ['claude']);
  assert.deepEqual(kept.claude.models, good.models);
});
