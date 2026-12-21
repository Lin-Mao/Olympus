// What you are doing survives what the agent does meanwhile, and drawing again and again leaves nothing behind.
// Run with: npx electron test/e2e/stable.js --out=/tmp/olympus-stable
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-stable'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-sb-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false }));
process.env.OLYMPUS_SESSION_FACTORY = path.join(__dirname, '..', 'fixtures', 'fake-session.js');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
app.setPath('userData', userData);
nativeTheme.themeSource = 'light';
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const { created } = require('../fixtures/fake-session');
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { const level = e.level ?? e.params?.level; if (level === 'error' || level === 3) errors.push(e.message || e.params?.message); });
  win.webContents.once('did-finish-load', () => {
    if (started) return;
    started = true;
    drive(win).catch((err) => { console.error(err, errors); app.exit(1); });
  });
});

async function drive(win) {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = (code) => wc.executeJavaScript(code);
  const shot = async (name) => { await sleep(300); fs.writeFileSync(path.join(outDir, `${name}.png`), (await wc.capturePage()).toPNG()); };
  const waitFor = async (expr) => {
    for (const end = Date.now() + 10000; Date.now() < end; await sleep(60)) if (await js(`!!(${expr})`)) return;
    throw new Error(`timed out: ${expr}\n${await js(`document.querySelector('#view-chat:not([hidden]) #chat-timeline .ev.text:last-of-type, .settings')?.innerHTML.slice(0, 1500)`)}`);
  };
  const write = (text) => js(`(() => { const t = document.querySelector('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const send = async (text) => { await write(text); await js(`document.querySelector('#composer [data-input]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`); };
  const idle = () => waitFor(`document.querySelector('#chat-timeline .ev.text') && !document.querySelector('#chat-timeline .working')`);
  await sleep(600);

  // Writing the next message while a turn ends: the same box, the same caret, the same selected text.
  await send('slow first');
  await waitFor(`document.querySelector('#chat-timeline .working')`);
  await write('half a sentence');
  await js(`(() => { const t = window.box = document.querySelector('#composer [data-input]'); t.setSelectionRange(2, 6);
    const n = document.querySelector('#chat-timeline .ev.user'); n.dataset.probe = 1; })()`);
  await idle();
  await sleep(200);
  assert.deepEqual(await js(`[box.isConnected, box.value, box.selectionStart, box.selectionEnd, document.activeElement === box]`), [true, 'half a sentence', 2, 6, true]);
  assert.ok(await js(`!!document.querySelector('#chat-timeline [data-probe]')`), 'the conversation was not drawn again');

  // Text being selected in the conversation stays selected through the next turn.
  await write('');
  await send('slow second');
  await waitFor(`document.querySelector('#chat-timeline .working')`);
  await js(`getSelection().selectAllChildren(document.querySelector('#chat-timeline .ev.text .md'))`);
  await waitFor(`!document.querySelector('#chat-timeline .working')`);
  assert.match(await js('getSelection().toString()'), /Reply to: slow first/);

  // A file made in the last turn stays in view, also when you come back while the agent is at work again.
  await send('make page'); await idle();
  const cards = `document.querySelectorAll('#chat-timeline .output-card').length`;
  await waitFor(`${cards} === 1`);
  const maker = created.at(-1);
  maker.emit('turnStart');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', metaKey: true, bubbles: true }))`);
  await waitFor(`!document.querySelector('#view-chat #chat-timeline')`);
  await js(`document.querySelector('[data-session="${maker.task.id}"] .session-open').click()`);
  await waitFor(`document.querySelector('#chat-timeline .working')`);
  maker.emit('event', { kind: 'text', text: 'Tests passed.' });
  maker.emit('event', { kind: 'result', text: 'Tests passed.', isError: false });
  maker.emit('turnEnd', {});
  await waitFor(`!document.querySelector('#chat-timeline .working') && ${cards} === 1`);

  // A command that was left running is mentioned, and gone when it is done.
  const session = created.at(-1);
  session.background = true;
  session.emit('background', ['npm run build']);
  await waitFor(`document.querySelector('.chat-facts .left-running')?.textContent.includes('Running in the background')`);
  assert.equal(await js(`document.querySelector('.left-running').title`), 'npm run build');

  // Its report is a reply of its own, without a message you never wrote.
  const bubbles = `document.querySelectorAll('#chat-timeline .ev.user').length`, replies = `document.querySelectorAll('#chat-timeline .ev.text').length`;
  const [wrote, read] = [await js(bubbles), await js(replies)];
  session.emit('finished', [{ command: 'npm run build', exitCode: 0, durationMs: 61000, output: 'built' }]);
  await waitFor(`${replies} === ${read + 1} && !document.querySelector('#chat-timeline .working')`);
  assert.equal(await js(bubbles), wrote);

  // Formulas.
  const rich = ['The norm $\\|x\\|_2$ stays below $\\frac{a}{b}$, from $5 to $10.', '$$\n\\sum_{i=1}^{n} \\frac{x_i^2}{\\sqrt{1 + \\alpha_i}} = \\int_0^1 f(t)\\,dt\n$$', 'A broken one: $\\frac{a$ stays as written.',
    '1. Install:\n   ```sh\n   npm install\n   ```\n2. Run it, see https://example.com/docs。', '> - quoted\n> - list'].join('\n\n');
  session.emit('turnStart');
  session.emit('event', { kind: 'text', text: rich });
  session.emit('event', { kind: 'result', text: rich, isError: false });
  session.emit('turnEnd', {});
  await waitFor(`document.querySelectorAll('#chat-timeline .math .katex').length >= 3`);
  assert.ok(await js(`document.fonts.ready.then(() => [...document.fonts].some((f) => /KaTeX/.test(f.family) && f.status === 'loaded'))`));
  await js(`(() => { const l = document.querySelector('#chat-timeline'); l.scrollTop = l.scrollHeight; })()`);
  await shot('1-light');
  nativeTheme.themeSource = 'dark';
  await shot('2-dark');
  nativeTheme.themeSource = 'light';
  win.setSize(900, 700);
  await shot('3-narrow');
  // Nothing without spaces in it, nor a wide table, makes the conversation scroll sideways.
  const long = '/private/var/' + 'averylongfoldername'.repeat(12);
  const wide = `| ${Array.from({ length: 14 }, (_, i) => `column ${i}`).join(' | ')} |\n|${'---|'.repeat(14)}\n| ${'value | '.repeat(14)}\n\n\`${long}\``;
  for (const ev of [{ kind: 'user', text: long }, { kind: 'text', text: wide }, { kind: 'note', text: long }, { kind: 'error', text: long },
    { kind: 'request', id: 'x', requestKind: 'approval', tool: 'Bash', summary: long, reason: long }]) session.emit('event', ev);
  await waitFor(`document.querySelector('#chat-timeline .req-reason')`);
  assert.equal(await js(`(() => { const l = document.querySelector('#chat-timeline'); return l.scrollWidth - l.clientWidth; })()`), 0);
  win.setSize(1400, 900);
  session.background = false;
  session.emit('background', []);
  await waitFor(`!document.querySelector('.left-running')`);

  // Drawing a conversation many times leaves nothing behind.
  wc.debugger.attach('1.3');
  const nodes = async () => { await wc.debugger.sendCommand('HeapProfiler.collectGarbage'); return (await wc.debugger.sendCommand('Memory.getDOMCounters')).nodes; };
  const id = session.task.id;
  for (let i = 0; i < 4; i++) { await js(`window.olympus.tasks.configure('${id}', { effort: '${i % 2 ? 'low' : 'high'}' })`); await sleep(40); }
  const before = await nodes();
  for (let i = 0; i < 40; i++) { await js(`window.olympus.tasks.configure('${id}', { effort: '${i % 2 ? 'low' : 'high'}' })`); await sleep(20); }
  await sleep(300);
  const after = await nodes();
  assert.ok(after < before + 400, `${before} nodes, then ${after}`);

  // A memory you were writing is still there after a look at another page, and can be saved although
  // something else was remembered meanwhile.
  await openMemory();
  await js(`document.querySelector('[data-do=add]').click()`);
  await js(`(() => { const f = document.querySelector('#mm-form'); f.elements.heading.value = 'Reading order'; f.elements.content.value = 'Newest first.'; f.elements.content.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await js(`window.olympus.memory.list('user').then((d) => window.olympus.memory.change('user', d.stamp, { op: 'add', heading: 'Another', content: 'From another session.', type: 'person', core: false, allowed: 'Both' }))`);
  await js(`document.querySelector('.settings-tabs [data-tab]:not([data-tab=Memory])').click()`);
  await sleep(200);
  await openMemory();
  await waitFor(`document.querySelector('#mm-form')`);
  assert.deepEqual(await js(`[document.querySelector('#mm-form').elements.heading.value, document.querySelector('#mm-form').elements.content.value]`), ['Reading order', 'Newest first.']);
  await shot('4-memory');
  await js(`(() => { const f = document.querySelector('#mm-form'); const c = f.querySelector('input[type=checkbox]'); if (c) c.checked = true; f.requestSubmit(); })()`);
  await waitFor(`!document.querySelector('#mm-form')`);
  assert.deepEqual((await js(`window.olympus.memory.list('user')`)).items.map((m) => m.heading).sort(), ['Another', 'Reading order']);

  assert.deepEqual(errors, []);
  console.log('stable: passed');
  app.exit(0);

  async function openMemory() {
    await js(`document.querySelector('[data-view=settings]').click()`);
    await waitFor(`document.querySelector('.settings-tabs [data-tab=Memory]')`);
    await js(`document.querySelector('.settings-tabs [data-tab=Memory]').click()`);
    await waitFor(`document.querySelector('#mm-main [data-do], #mm-form')`);
  }
}

require('../../src/main/main.js');
