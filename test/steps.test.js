const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../src/renderer/steps.js');
const tool = (name, summary, detail) => ({ kind: 'tool', name, summary, detail });

test('a step is described in words, or by its command without the shell around it', async () => {
  const { describe, shellCommand } = await load();
  assert.equal(shellCommand(`/bin/zsh -lc "echo \\"hi\\" \\$HOME"`), 'echo "hi" $HOME');
  assert.equal(shellCommand(`/bin/zsh -lc 'ls -la'`), 'ls -la');
  assert.equal(shellCommand(`/bin/zsh -lc 'echo '"'"'a'"'"''`), "echo 'a'");
  assert.equal(shellCommand('make -j8'), 'make -j8');
  const said = describe(tool('Bash', 'cd /w && npm test', { command: 'cd /w && npm test', description: 'Run the tests' }));
  assert.deepEqual([said.label, said.code], ['Run the tests', false]);
  const bare = describe(tool('Shell', `/bin/zsh -lc 'cd "/a b" && npm test\necho done'`));
  assert.deepEqual([bare.label, bare.code, bare.input], ['npm test', true, 'cd "/a b" && npm test\necho done']);
  const read = describe({ ...tool('Shell', 'sed -n 1,9p src/a.js'), actions: [{ type: 'read', name: 'a.js', path: 'src/a.js' }] });
  assert.deepEqual([read.type, read.label, read.input], ['read', 'Read a.js', 'sed -n 1,9p src/a.js']);
  assert.equal(describe({ ...tool('Shell', 'ls; make'), actions: [{ type: 'listFiles' }, { type: 'unknown' }] }).label, 'ls; make');
  assert.equal(describe({ kind: 'file_change', changes: [{ path: '/w/a.js', change: 'add' }] }).label, 'Created a.js');
});

test('neighbouring steps share one line that counts files once', async () => {
  const { describe, summarize } = await load();
  const steps = [tool('Edit', '/w/a.js'), tool('Edit', '/w/a.js'), tool('Write', '/w/b.js'), tool('Bash', 'make'), { kind: 'thinking', text: 'Hm' }, tool('Read', '/w/c.js')].map(describe);
  assert.equal(summarize(steps), 'Edited 2 files, ran 1 command, read 1 file');
  assert.equal(summarize(steps.slice(3, 5)), 'Ran 1 command');
  assert.equal(summarize(steps.slice(4)), 'Read c.js');
  assert.equal(summarize([steps[4]]), 'Thought');
});

test('progress notes fold with the steps; answers, your messages and the reply to them stay', async () => {
  const { foldRuns, isAnswer, spent } = await load();
  const steps = { role: 'steps' };
  const text = (t) => ({ role: 'text', text: t });
  const keep = { role: 'keep' };
  assert.equal(isAnswer('测试通过了，接着检查重启恢复。'), false);
  assert.equal(isAnswer('长'.repeat(301)), true);
  assert.equal(isAnswer('word '.repeat(200)), false);
  assert.equal(isAnswer('See:\n\n| a | b |\n|---|---|\n| 1 | 2 |'), true);
  assert.equal(isAnswer('Run:\n```\nls\n```'), true);
  assert.deepEqual(foldRuns([text('Looking.'), steps, text('Passed.'), steps, text('Done.')]), [[0, 1, 2, 3]]);
  assert.deepEqual(foldRuns([steps, text('长'.repeat(301)), steps, text('Done.')]), [[0], [2]]);
  assert.deepEqual(foldRuns([steps, { role: 'steer' }, text('Yes, both.'), text('Next.'), steps, text('Done.')]), [[0], [3, 4]]);
  assert.deepEqual(foldRuns([steps, { role: 'aside' }, steps, keep, text('Done.')]), [[0, 1, 2]]);
  assert.deepEqual(foldRuns([steps, { role: 'aside' }, text('Done.')]), [[0, 1]]);
  assert.deepEqual(foldRuns([{ role: 'aside' }, text('Done.')]), []);
  assert.deepEqual(foldRuns([text('Hello.'), text('Done.')]), []);
  assert.deepEqual([400, 45e3, 482e3, 3.9e6, 3.6e6, NaN].map(spent), ['', '45s', '8m', '1h 5m', '1h', '']);
});

test('Codex passes on which commands only read', () => {
  const { CodexMapper } = require('../src/main/sessions/codex-session');
  const started = (commandActions) => new CodexMapper().notification('item/started', { item: { type: 'commandExecution', id: 'c', command: 'cat a', commandActions } })[0];
  assert.deepEqual(started([{ type: 'read', name: 'a', path: '/w/a', command: 'cat a' }]).actions, [{ type: 'read', name: 'a', path: '/w/a', query: undefined }]);
  assert.equal('actions' in started(undefined), false);
});
