// Search in what was said (src/main/search.js), through its worker thread.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SessionSearch, plain } = require('../src/main/search');

const jsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); };
const claude = (id, cwd, rows) => rows.map(([type, text, more]) => ({ type, sessionId: id, cwd, timestamp: '2026-12-01T10:00:00Z', message: { role: type, content: typeof text === 'string' ? [{ type: 'text', text }] : text }, ...more }));

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-search-'));
  const own = [{ id: 'one', sessionId: 'cli-own' }, { id: 'two', sessionId: null }];
  const env = { CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex') };
  const search = new SessionSearch({ tasks: { dir: path.join(dir, 'tasks'), list: () => own }, getEnv: async () => env });
  t.after(() => { search.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const outside = (name) => path.join(env.CLAUDE_CONFIG_DIR, 'projects', 'p', `${name}.jsonl`);
  return { dir, env, search, outside };
}

test('finds your words and the replies, with the message they are in, but not what commands printed', async (t) => {
  const { dir, search } = setup(t);
  const file = path.join(dir, 'tasks', 'one', 'events.jsonl');
  jsonl(file, [
    { kind: 'user', seq: 1, text: 'Why is decoding slow?' },
    { kind: 'tool', seq: 2, summary: 'grep hops', detail: { command: 'grep hops' } }, { kind: 'tool_result', seq: 3, text: 'hops hops hops' },
    { kind: 'text', seq: 4, text: 'The **ring\nhop** count doubles.' },
    { kind: 'result', seq: 5, text: 'The **ring\nhop** count doubles.' },
  ]);
  const [hit, ...more] = await search.own('RING HOP');
  assert.deepEqual([more.length, hit.id, hit.count, hit.at, hit.snippet], [0, 'one', 1, 4, ['The ', 'ring hop', ' count doubles.']]);
  assert.deepEqual(await search.own('hops'), []);
  // New messages are found at once; a conversation without any is no problem.
  fs.appendFileSync(file, JSON.stringify({ kind: 'user', seq: 6, text: '那跳数呢' }) + '\n');
  assert.deepEqual((await search.own('跳数')).map((h) => h.at), [6]);
  assert.equal(plain('## See [the notes](a.md) and `code`'), 'See the notes and code');
});

test('sessions outside Olympus leave out its own, sub-agents and tool output', async (t) => {
  const { env, search, outside } = setup(t);
  jsonl(outside('cli-own'), claude('cli-own', '/w', [['user', 'latency here']]));
  jsonl(outside('side'), claude('side', '/w', [['user', 'latency in a sub-agent', { isSidechain: true }]]));
  jsonl(outside('a'), claude('a', '/w/serving', [['user', 'Throughput'], ['assistant', 'Queue latency grows.'], ['user', [{ type: 'tool_result', tool_use_id: 'x', content: 'secretoutput' }]]]));
  jsonl(outside('b'), claude('b', '/w/ring', [['user', 'Latency of the ring']]));
  jsonl(path.join(env.CODEX_HOME, 'sessions', '2026', '12', '01', 'rollout-x.jsonl'), [
    { type: 'session_meta', payload: { id: 'x', cwd: '/w', source: { subagent: { other: 1 } } } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'latency for a codex sub-agent' } }]);
  fs.utimesSync(outside('b'), new Date(1e12), new Date(1e12));   // older, but in its title
  const rows = await search.outside('latency');
  assert.deepEqual(rows.map((r) => [path.basename(r.file), r.inTitle, r.at]), [['b.jsonl', true, 0], ['a.jsonl', false, 1]]);
  assert.deepEqual(await search.outside('secretoutput'), []);
  assert.deepEqual((await search.outside('')).map((r) => path.basename(r.file)), ['a.jsonl', 'b.jsonl']);
});
