// Run: npx electron test/e2e/odd-logs.js
// Conversations whose logs hold events of every kind, then the same with fields of odd kinds:
// each must still be drawn, with no error on the page.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const root = require('node:path').resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-odd-'));
fs.mkdirSync(path.join(tmp, 'data', 'tasks'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false }));
let seed = 11; const r = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const pick = (a) => a[Math.floor(r() * a.length)];
const base = [
  { kind: 'user', text: 'Please look at the routing', files: ['__uploads/a.png'] },
  { kind: 'thinking', text: 'Thinking about it' },
  { kind: 'text', text: 'Looking at it now. See `notes.md`.' },
  { kind: 'tool', id: 't1', name: 'Bash', summary: 'npm test', detail: { command: 'npm test', description: 'Run tests' } },
  { kind: 'tool_result', id: 't1', text: 'ok', isError: false },
  { kind: 'todo', items: [{ text: 'one', done: true }, { text: 'two', active: true }] },
  { kind: 'file_change', id: 'f1', changes: [{ path: '/w/a.js', change: 'modify' }] },
  { kind: 'request', id: 'r1', requestKind: 'approval', tool: 'Bash', summary: 'rm -rf build', reason: 'clean', detail: { command: 'rm -rf build' } },
  { kind: 'request_resolved', id: 'r1', decision: 'allow' },
  { kind: 'request', id: 'q1', requestKind: 'question', questions: [{ id: 'Which?', header: 'Which', question: 'Which?', multiSelect: false, options: [{ label: 'A', description: 'a' }] }] },
  { kind: 'request_resolved', id: 'q1', decision: 'answered', answers: { 'Which?': 'A' } },
  { kind: 'artifact', rel: 'notes.md', fileKind: 'markdown', version: 1, size: 10 },
  { kind: 'note', text: 'Session ended: something', keep: true },
  { kind: 'error', text: 'The agent reported an error.' },
  { kind: 'usage', inputTokens: 100, outputTokens: 10, costUsd: 0.01 },
  { kind: 'result', text: 'done', isError: false },
  { kind: 'user', text: 'and steer', steered: true },
  { kind: 'text', text: '```mermaid\ngraph LR\n A-->B\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |' },
  { kind: 'remembered', text: 'x' }, { kind: 'unknown-kind-from-the-future', payload: 1 },
];
const odd = [null, undefined, 0, -1, 1e21, NaN, '', 'x'.repeat(5000), [], {}, [null], { a: 1 }, true, '<img src=x onerror=alert(1)>', '‮ reversed'];
const mutate = (e) => { const c = JSON.parse(JSON.stringify(e)); const keys = Object.keys(c).filter((k) => k !== 'kind'); for (const k of keys) if (r() < 0.35) c[k] = pick(odd); if (r() < 0.1) c.kind = pick(['user', 'text', 'tool', 'request', 'todo', 'artifact']); return c; };
const ids = [];
for (let n = 0; n < 40; n++) {
  const id = crypto.randomUUID(); ids.push(id);
  const dir = path.join(tmp, 'data', 'tasks', id); fs.mkdirSync(dir);
  let seq = 0, t = Date.now() - 1e7;
  const events = (n === 0 ? base : Array.from({ length: 25 }, () => mutate(pick(base)))).map((e) => ({ ...e, t: t += 1000, seq: ++seq }));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ id, title: n % 7 === 3 ? pick(odd) : `Odd ${n}`, agent: n % 5 === 4 ? pick(['claude', 'codex', 'gpt', null]) : 'claude', cwd: path.join(tmp, 'work', 'x' + n), ownFolder: true, projectId: null, autonomy: 'ask', addDirs: [], status: 'done', createdAt: t, turns: 3, pending: [], openRequests: [], chatFiles: [], updatedAt: t, seq }));
}
app.setPath('userData', path.join(tmp, 'data'));
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.join(root, 'test/fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex') });
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require(root + '/src/main/live');
LiveMonitor.prototype.discover = async () => {}; Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents; wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', (e) => { if (e.level === 'error') errors.push(`${e.message} @${String(e.sourceId).split('/').pop()}:${e.lineNumber}`); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  wc.once('did-finish-load', async () => {
    try {
      for (let i = 0; i < 200 && !await js(`return all('#session-list [data-session]').length > 0`); i++) await sleep(50);
      const listed = await js(`return (await api.tasks.list()).map(t => t.id)`);
      console.log(`${listed.length} of ${ids.length} conversations listed`);
      const report = [];
      for (const id of ids) {
        if (!listed.includes(id)) { report.push(`${id.slice(0, 6)}: not listed`); continue; }
        const before = errors.length;
        win.webContents.send('app:open', { id });
        let drawn = false;
        for (let i = 0; i < 60 && !(drawn = await js(`return !!$('#composer, .worktree-archived') && $('#session-list .session-row.selected')?.dataset.session === ${JSON.stringify(id)}`)); i++) await sleep(50);
        const evs = await js(`return $('#chat-timeline')?.children.length ?? -1`);
        if (!drawn || errors.length > before) report.push(`${id.slice(0, 6)}: drawn ${drawn}, timeline children ${evs}, errors: ${errors.slice(before).join(' | ').slice(0, 300)}`);
      }
      console.log(report.length ? report.join('\n') : 'every conversation drawn without page errors');
      if (report.length) process.exitCode = 1;
      const shown = await js(`return document.body.innerText.includes('onerror') ? 'markup shown as text' : ''`);
      const made = await js(`return all('img[src="x"]').length`);
      if (made) process.exitCode = 1;
      console.log('injection check:', made ? 'AN IMG WAS CREATED FROM TEXT' : 'no element from text', shown);
    } catch (err) { console.error(err); }
    app.exit(process.exitCode || 0);
  });
});
require(root + '/src/main/main');
