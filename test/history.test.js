const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const history = require('../src/main/history');

function jsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-hist-'));
const env = { CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex') };

const claudeFile = path.join(env.CLAUDE_CONFIG_DIR, 'projects', '-Users-mao-proj', 'aaaa-bbbb.jsonl');
jsonl(claudeFile, [
  { type: 'summary', summary: 'Fix MoeSim routing bug', leafUuid: 'x' },
  { type: 'user', sessionId: 'aaaa-bbbb', cwd: '/Users/mao/proj', gitBranch: 'main', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: '<command-name>/init</command-name>' } },
  { type: 'user', sessionId: 'aaaa-bbbb', cwd: '/Users/mao/proj', timestamp: '2026-12-01T10:00:05Z', message: { role: 'user', content: 'Why does expert dispatch hang?' } },
  { type: 'assistant', sessionId: 'aaaa-bbbb', timestamp: '2026-12-01T10:00:09Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/Users/mao/proj/sim.py' } }] } },
  { type: 'user', sessionId: 'aaaa-bbbb', timestamp: '2026-12-01T10:00:10Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'code' }] } },
  { type: 'assistant', sessionId: 'aaaa-bbbb', isSidechain: true, message: { content: [{ type: 'text', text: 'side' }] } },
]);

const codexFile = path.join(env.CODEX_HOME, 'sessions', '2026', '12', '02', 'rollout-2026-12-02T09-00-00-0199aaaa-1111-2222-3333-444455556666.jsonl');
jsonl(codexFile, [
  { timestamp: '2026-12-02T09:00:00Z', type: 'session_meta', payload: { id: '0199aaaa-1111-2222-3333-444455556666', cwd: '/Users/mao/latex', timestamp: '2026-12-02T09:00:00Z' } },
  { timestamp: '2026-12-02T09:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
  { timestamp: '2026-12-02T09:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add PDF sync scrolling' }] } },
  { timestamp: '2026-12-02T09:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'Add PDF sync scrolling' } },
  { timestamp: '2026-12-02T09:00:02Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'rg synctex'] }) } },
  { timestamp: '2026-12-02T09:00:03Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Implemented via synctex.' } },
]);
fs.writeFileSync(path.join(env.CODEX_HOME, 'sessions', '2026', '12', '02', 'rollout-empty.jsonl'), '');

test('lists Claude and Codex sessions with metadata', () => {
  const { sessions } = history.listSessions(env);
  assert.strictEqual(sessions.length, 2);
  const c = sessions.find((s) => s.agent === 'claude');
  assert.strictEqual(c.title, 'Fix MoeSim routing bug');
  assert.strictEqual(c.cwd, '/Users/mao/proj');
  assert.strictEqual(c.sessionId, 'aaaa-bbbb');
  assert.strictEqual(c.firstMessage, 'Why does expert dispatch hang?');
  assert.strictEqual(c.gitBranch, 'main');
  const x = sessions.find((s) => s.agent === 'codex');
  assert.strictEqual(x.sessionId, '0199aaaa-1111-2222-3333-444455556666');
  assert.strictEqual(x.cwd, '/Users/mao/latex');
  assert.strictEqual(x.title, 'Add PDF sync scrolling');
});

test('transcripts skip scaffolding and sidechains', () => {
  const c = history.transcript(claudeFile, 'claude');
  assert.deepStrictEqual(c.map((i) => i.role), ['user', 'assistant', 'tool']);
  assert.strictEqual(c[2].text, 'Read: /Users/mao/proj/sim.py');
  const x = history.transcript(codexFile, 'codex');
  assert.deepStrictEqual(x.map((i) => i.role), ['user', 'tool', 'assistant']);
  assert.strictEqual(x[1].text, 'shell: bash -lc rg synctex');
});

test('full-text search finds content', async () => {
  const hits = await history.searchContent([claudeFile, codexFile], 'SYNCTEX');
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].file, codexFile);
});

test('missing directories are fine', () => {
  const r = history.listSessions({ CLAUDE_CONFIG_DIR: '/nope', CODEX_HOME: '/nope2' });
  assert.deepStrictEqual(r.sessions, []);
});
