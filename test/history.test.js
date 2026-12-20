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

test('reading a session shows what was said, not the steps, scaffolding or side work', () => {
  assert.deepStrictEqual(history.messages(claudeFile, 'claude').map((m) => [m.role, m.text]), [['user', 'Why does expert dispatch hang?'], ['assistant', 'Looking.']]);
  assert.deepStrictEqual(history.messages(codexFile, 'codex').map((m) => [m.role, m.text]), [['user', 'Add PDF sync scrolling'], ['assistant', 'Implemented via synctex.']]);
  const s = history.open(codexFile, 'codex');
  assert.deepStrictEqual([s.title, s.cwd, s.start, s.total, s.messages.length], ['Add PDF sync scrolling', '/Users/mao/latex', 0, 2, 2]);
});

test('a long session opens around the message that was found, or at its end', () => {
  const file = path.join(tmp, 'long.jsonl');
  jsonl(file, Array.from({ length: 1000 }, (_, i) => ({ type: 'user', sessionId: 'long', cwd: '/w', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: `message ${i}` } })));
  const at = (n) => { const s = history.open(file, 'claude', n); return [s.start, s.messages.length, s.messages[(n ?? 999) - s.start].text]; };
  assert.deepStrictEqual([at(5), at(500), at(null)], [[0, 400, 'message 5'], [460, 400, 'message 500'], [600, 400, 'message 999']]);
});

test('missing directories are fine', () => {
  const r = history.listSessions({ CLAUDE_CONFIG_DIR: '/nope', CODEX_HOME: '/nope2' });
  assert.deepStrictEqual(r.sessions, []);
});

test('a transcript with lines of shapes the reader does not know still opens, without them', () => {
  const fsx = require('fs'), osx = require('os'), px = require('path');
  const { messages, sessionMeta } = require('../src/main/history');
  const dir = fsx.mkdtempSync(px.join(osx.tmpdir(), 'olympus-hist-odd-'));
  const claude = px.join(dir, 'c.jsonl');
  fsx.writeFileSync(claude, [
    { type: 'user', sessionId: 's', cwd: '/w', message: { content: 'First question' } },
    { type: 'assistant', message: { content: { type: 'text', text: 'not a list' } } },
    { type: 'assistant', message: { content: [null, { type: 'text', text: 5 }, { type: 'text', text: 'An answer' }] } },
    [1, 2], 'just a string', null,
    { type: 'user', message: { content: [{ type: 'text', text: { odd: true } }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  assert.deepEqual(messages(claude, 'claude').map((m) => m.text), ['First question', 'An answer']);
  assert.equal(sessionMeta(claude, 'claude').title, 'First question');
  const codex = px.join(dir, 'x.jsonl');
  fsx.writeFileSync(codex, [
    { type: 'session_meta', payload: { id: 'c', cwd: '/w' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Add sync' } },
    { type: 'event_msg', payload: { type: 'user_message', message: { odd: true } } },
    { type: 'event_msg', payload: { type: 'agent_message', message: ['x'] } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Done' } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  assert.deepEqual(messages(codex, 'codex').map((m) => m.text), ['Add sync', 'Done']);
  fsx.rmSync(dir, { recursive: true, force: true });
});
