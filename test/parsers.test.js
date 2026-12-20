const test = require('node:test');
// (the test of api_retry is at the end of this file)
const assert = require('node:assert');
const { ClaudeParser, LineBuffer } = require('../src/main/parsers');

const claudeStream = [
  { type: 'system', subtype: 'init', session_id: 'S1', model: 'claude-opus', cwd: '/w', tools: [] },
  { type: 'assistant', session_id: 'S1', message: { content: [{ type: 'text', text: 'Planning.' }, { type: 'tool_use', id: 't0', name: 'TodoWrite', input: { todos: [{ content: 'Read', status: 'completed' }, { content: 'Write', status: 'in_progress' }] } }] } },
  { type: 'assistant', session_id: 'S1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls -la' } }] } },
  { type: 'user', session_id: 'S1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'a.txt' }], is_error: false }] } },
  { type: 'assistant', session_id: 'S1', parent_tool_use_id: 'x', message: { content: [{ type: 'text', text: 'subagent noise' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: 'Done. Wrote a.txt', session_id: 'S1', total_cost_usd: 0.12, num_turns: 3, duration_ms: 5000, usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 20 } },
];

test('claude stream-json is normalised', () => {
  const p = new ClaudeParser();
  const evs = claudeStream.flatMap((e) => p.parseLine(JSON.stringify(e)));
  const kinds = evs.map((e) => e.kind);
  assert.deepStrictEqual(kinds, ['session', 'text', 'todo', 'tool', 'tool_result', 'usage', 'result', 'session']);
  assert.strictEqual(evs[2].items[1].active, true);
  assert.strictEqual(evs[3].summary, 'ls -la');
  assert.strictEqual(evs[4].text, 'a.txt');
  assert.strictEqual(evs[5].inputTokens, 100);
  assert.strictEqual(evs[5].cachedInputTokens, 90);
  assert.strictEqual(evs[5].costUsd, 0.12);
  assert.strictEqual(evs[6].isError, false);
});

test('Claude cache writes count as fresh input and only reads are cache hits', () => {
  const p = new ClaudeParser();
  const parse = usage => p.parseEvent({ type: 'result', usage })[0];
  const row = parse({ input_tokens: 10, cache_creation_input_tokens: 40, cache_read_input_tokens: 150, output_tokens: 20 });
  assert.deepStrictEqual([row.inputTokens, row.cachedInputTokens, row.outputTokens], [200, 150, 20]);
  assert.strictEqual(parse({ input_tokens: 10, cache_read_input_tokens: 0 }).cachedInputTokens, 0);
  assert.strictEqual(parse({ input_tokens: 10 }).cachedInputTokens, undefined);
});

test('claude error result is flagged', () => {
  const p = new ClaudeParser();
  const [, res] = p.parseLine(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, session_id: 'S' }));
  assert.strictEqual(res.kind, 'result');
  assert.strictEqual(res.isError, true);
});

test('non-JSON lines become raw events', () => {
  assert.deepStrictEqual(new ClaudeParser().parseLine('hello'), [{ kind: 'raw', text: 'hello' }]);
  assert.deepStrictEqual(new ClaudeParser().parseLine('   '), []);
});

test('LineBuffer splits across chunks', () => {
  const lines = [];
  const b = new LineBuffer((l) => lines.push(l));
  b.push('{"a":1}\n{"b"');
  b.push(':2}\r\npartial');
  b.flush();
  assert.deepStrictEqual(lines, ['{"a":1}', '{"b":2}', 'partial']);
});

test('SDK messages parse the same way, plus rate-limit events', () => {
  const p = new ClaudeParser();
  const [ev] = p.parseEvent({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.3 } });
  assert.strictEqual(ev.kind, 'rate_limit');
  assert.strictEqual(ev.info.utilization, 0.3);
  assert.deepStrictEqual(p.parseEvent({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }), [{ kind: 'text', text: 'hi' }]);
});

test('what a tool was given is kept short in the log, as what it returned is', () => {
  const { ClaudeParser } = require('../src/main/parsers');
  const big = 'x'.repeat(300000);
  const [ev] = new ClaudeParser().parseEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Write',
    input: { file_path: '/w/big.txt', content: big, edits: Array.from({ length: 80 }, () => ({ old_string: big, new_string: 'y' })) } }] } });
  assert.equal(ev.summary, '/w/big.txt');
  assert.equal(ev.detail.file_path, '/w/big.txt');
  assert.ok(JSON.stringify(ev.detail).length < 120000);
  assert.match(ev.detail.content, /more characters\)$/);
  assert.equal(ev.detail.edits.length, 51);
});

test('messages of a shape the parser does not know are passed over, and a result always ends the turn', () => {
  const p = new ClaudeParser();
  const odd = [
    { type: 'assistant', message: { content: { type: 'text', text: 'not a list' } } },
    { type: 'assistant', message: { content: [null, 5, { type: 'text', text: 7 }, { type: 'text', text: 'kept' }, { type: 'tool_use', id: 't', name: 'Bash', input: null }, { type: 'tool_use', id: 'u', name: 'Bash', input: { command: ['ls', '-l'] } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [null, { content: 'one', status: 'completed' }] } }] } },
    { type: 'user', message: { content: [null, { type: 'tool_result', tool_use_id: 't', content: { weird: true } }] } },
  ];
  const out = odd.flatMap((ev) => p.parseEvent(ev));
  assert.deepEqual(out.filter((e) => e.kind === 'text').map((e) => e.text), ['kept']);
  assert.deepEqual(out.filter((e) => e.kind === 'tool').map((e) => e.summary), ['', '']);
  assert.deepEqual(out.find((e) => e.kind === 'todo').items, [{ text: 'one', done: true, active: false }]);
  for (const result of [{ type: 'result', errors: 'not a list', is_error: true, subtype: 'error_during_execution' }, { type: 'result', result: { odd: 1 }, usage: 5 }]) {
    assert.ok(p.parseEvent(result).some((e) => e.kind === 'result'), JSON.stringify(result));
  }
});

test('Claude Code trying its API again is passed on as that, with numbers that are numbers', () => {
  const { ClaudeParser } = require('../src/main/parsers');
  const parse = (msg) => new ClaudeParser().parseLine(JSON.stringify(msg));
  assert.deepEqual(parse({ type: 'system', subtype: 'api_retry', attempt: 3, max_retries: 10, retry_delay_ms: 2224.4, error_status: 529, error: 'overloaded' }),
    [{ kind: 'retry', attempt: 3, max: 10, status: 529, delayMs: 2224 }]);
  assert.deepEqual(parse({ type: 'system', subtype: 'api_retry', attempt: 'x', max_retries: null, error_status: null }), [{ kind: 'retry', attempt: 0, max: 0, status: 0, delayMs: 0 }]);
  assert.deepEqual(parse({ type: 'system', subtype: 'something_else' }), []);
});
