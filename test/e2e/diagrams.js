// Diagrams shown inside a reply, with the real app and a scripted session (src/renderer/diagrams.js).
// Run with: npx electron test/e2e/diagrams.js --out=/tmp/olympus-diagrams
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-diagrams'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-di-'));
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
    throw new Error(`timed out: ${expr}`);
  };
  const box = '#composer [data-input]';
  const say = (text) => js(`(() => { const t = document.querySelector('${box}'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const idle = async () => { await waitFor(`document.querySelector('#chat-timeline .ev') && !document.querySelector('#chat-timeline .working')`); await sleep(200); };
  const drawn = (n) => waitFor(`document.querySelectorAll('#chat-timeline .figure').length === ${n} && !document.querySelector('.figure.waiting')`);
  const figures = () => js(`[...document.querySelectorAll('#chat-timeline .figure')].map((f) => { const i = f.querySelector('img'); const b = i.getBoundingClientRect(); return { kind: f.classList[1], label: f.querySelector('.figure-open').ariaLabel, ok: i.complete && i.naturalWidth > 0, w: Math.round(b.width), h: Math.round(b.height), scale: b.width / i.naturalWidth, box: f.offsetHeight, cut: f.classList.contains('cut'), column: f.clientWidth, after: f.previousElementSibling.textContent }; })`);
  await sleep(600);

  // Each diagram is drawn where it was written; one that cannot be drawn stays as its code.
  await say('chart one'); await idle(); await drawn(3); await sleep(200);
  const all = await figures();
  assert.deepEqual(all.map((f) => [f.kind, f.ok]), [['mermaid', true], ['mermaid', true], ['svg', true]]);
  assert.deepEqual(all.map((f) => f.label.split(':')[0]), ['Writing memory', 'Deleting', 'Two boxes']);
  assert.deepEqual(all.map((f) => f.after), ['Sessions share it.', 'Deleting', 'Drawing']);
  for (const f of all) assert.ok(f.box <= 392 && f.h > 40 && f.w <= f.column, JSON.stringify(f));
  // A diagram too tall to read whole shows its top at a readable size; the others are whole.
  assert.deepEqual(all.map((f) => f.cut), [false, false, false]);
  assert.deepEqual(await js(`[...document.querySelectorAll('#chat-timeline .md > pre.code')].map((p) => [p.hidden, p.textContent.includes('never closed')])`), [[false, true]]);
  // No cards repeating them under the reply, and no preview pane opening by itself.
  assert.equal(await js(`document.querySelectorAll('#chat-timeline .artifact-card').length`), 0);
  assert.equal(await js(`!!document.querySelector('.pv-frame iframe')`), false);
  // Nothing in a drawing runs or reaches the page.
  assert.equal(await js(`window.hacked ?? null`), null);
  assert.equal(await js(`document.querySelector('.diagram-drawer').getAttribute('sandbox')`), 'allow-scripts');

  // A reply longer than the screen is shown from its start, also after its diagrams got their size.
  const top = (sel) => js(`Math.round(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().top - document.querySelector('#chat-timeline').getBoundingClientRect().top)`);
  assert.equal(await top('#chat-timeline .ev.text'), 14);
  await shot('1-light');

  // Code and back, without moving the diagram.
  const at = await top('.figure');
  await js(`document.querySelector('.figure [data-code]').click()`); await sleep(80);
  assert.deepEqual(await js(`(() => { const f = document.querySelector('.figure'); return [f.querySelector('pre').innerText.startsWith('graph LR'), f.querySelector('.figure-open').getBoundingClientRect().height]; })()`), [true, 0]);
  assert.equal(await top('.figure'), at);
  await shot('2-code');
  await js(`document.querySelector('.figure [data-code]').click()`);

  // ⌘F does not count the code behind a picture.
  await js(`document.querySelector('${box}').dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true, ${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}: true }))`);
  const look = async (q) => { await js(`(() => { const t = document.querySelector('.find-bar input'); t.value = ${JSON.stringify(q)}; t.dispatchEvent(new InputEvent('input')); })()`); return js(`document.querySelector('.find-count').textContent`); };
  assert.equal(await look('flowchart'), 'No matches');
  assert.equal(await look('never closed'), '1 / 1');
  await js(`document.querySelector('.find-close').click()`);

  // Drawn again when the theme changes, in the dark colors, while you read on undisturbed.
  await js(`(() => { const l = document.querySelector('#chat-timeline'); l.scrollTop += [...l.querySelectorAll('.md p')].find((p) => p.textContent === 'Second line 5.').getBoundingClientRect().top - l.getBoundingClientRect().top - 40; })()`);
  await sleep(150);
  const line = () => js(`Math.round([...document.querySelectorAll('#chat-timeline .md p')].find((p) => p.textContent === 'Second line 5.').getBoundingClientRect().top)`);
  const where = await line();
  const light = await js(`document.querySelector('.figure img').src`);
  nativeTheme.themeSource = 'dark';
  await waitFor(`[...document.querySelectorAll('.figure.mermaid img')].every((i) => decodeURIComponent(i.src).includes('#232a38'))`);
  assert.ok(!light.includes('232a38'));
  await sleep(150);
  assert.ok(Math.abs(await line() - where) <= 1, 'the theme did not move the text');
  await shot('3-dark');

  // A click opens it large, in a tab named after it.
  await js(`document.querySelectorAll('.figure-open')[1].click()`);
  await waitFor(`document.querySelector('.pv-frame iframe')`);
  assert.ok(await js(`[...document.querySelectorAll('.ws-tab')].some((t) => t.textContent.includes('Deleting'))`));
  await sleep(1500);
  await shot('4-opened');

  // Coming back to the session shows the pictures at once, without drawing them again.
  await js(`document.querySelector('#new-session').click()`); await sleep(300);
  await say('hello'); await idle();
  await js(`[...document.querySelectorAll('.session-row')].find((r) => r.textContent.includes('chart one')).querySelector('[data-action=open]').click()`);
  await waitFor(`document.querySelector('#chat-timeline .figure')`);
  assert.equal(await js(`document.querySelectorAll('.figure').length === 3 && !document.querySelector('.figure.waiting')`), true);

  // One too tall to read whole shows its top at a readable size.
  await say('tall chart'); await idle(); await drawn(4); await sleep(200);
  const tall = (await figures()).at(-1);
  assert.ok(tall.cut && Math.abs(tall.scale - 0.75) < 0.01 && tall.h > 400 && tall.box <= 392, JSON.stringify(tall));
  await shot('5-tall');

  assert.deepEqual(errors.filter((e) => !/inline event handler/.test(e)), []);   // the drawing's onload, refused
  assert.equal(win.isFocused(), false);
  console.log('PASS: diagrams in replies');
  app.exit(0);
}

require('../../src/main/main.js');
