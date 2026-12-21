// Find in a conversation with the real app and scripted sessions (src/renderer/find.js).
// Run with: npx electron test/e2e/find.js --out=/tmp/olympus-find
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-find'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-fi-'));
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
  const press = (key, opts = {}, sel) => js(`(() => { const t = ${sel ? `document.querySelector(${JSON.stringify(sel)})` : 'document.activeElement'}; return t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${JSON.stringify(opts)} })); })()`);
  const mod = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  const box = '#composer [data-input]';
  const say = (text) => js(`(() => { const t = document.querySelector('${box}'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const idle = async () => { await waitFor(`document.querySelector('#chat-timeline .ev') && !document.querySelector('#chat-timeline .working')`); await sleep(200); };
  const look = async (text, sel = '.ws-group .find-bar:not([hidden]) input') => { await js(`(() => { const t = document.querySelector('${sel}'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new InputEvent('input')); })()`); await sleep(60); };
  // The bar, the current match and whether it can be read: in view and not under the bar.
  const state = (name = 'find', group = '#primary-group') => js(`(() => {
    const bar = document.querySelector('${group} .find-bar'); const list = document.querySelector('${group} .chat-timeline');
    const r = [...(CSS.highlights.get('${name}-now') || [])][0];
    const at = r?.getBoundingClientRect(), view = list?.getBoundingClientRect(), b = bar.getBoundingClientRect();
    return { open: !bar.hidden, count: bar.querySelector('.find-count').textContent, all: CSS.highlights.get('${name}')?.size ?? null, text: r?.toString(),
      message: r?.startContainer.parentElement.closest('.ev').dataset.key, typing: bar.contains(document.activeElement), top: list && Math.round(list.scrollTop),
      seen: !!at && at.height > 0 && at.top >= view.top && at.bottom <= view.bottom && !(at.bottom > b.top && at.top < b.bottom && at.right > b.left) };
  })()`);
  await sleep(600);

  // Nothing to look through in a new session.
  await press('f', mod, box);
  assert.equal((await state()).open, false);

  await say('long Alpha report'); await idle();
  await say('work on split view');
  const work = created.at(-1);
  for (let i = 0; i < 4; i++) { await sleep(120); work.next(); }
  await idle();
  await say('long beta report'); await idle();

  // Opening it puts the keyboard there; typing goes to a match, not to the message box.
  await press('f', mod, box);
  let s = await state();
  assert.deepEqual([s.open, s.typing, s.count], [true, true, '']);
  await look('paragraph 42 of');
  s = await state();
  assert.deepEqual([s.count, s.all, s.text, s.seen], ['2 / 2', 2, 'Paragraph 42 of', true]);
  await shot('1-found');
  const second = s;
  await press('Enter');
  s = await state();
  assert.deepEqual([s.count, s.seen], ['1 / 2', true], 'wraps around to the first');
  assert.notEqual(s.message, second.message);
  await press('Enter', { shiftKey: true });
  assert.equal((await state()).message, second.message);
  await press('g', mod);
  assert.equal((await state()).count, '1 / 2');
  await look('nowhere to be found');
  s = await state();
  assert.deepEqual([s.count, s.all], ['No matches', 0]);

  // A half-typed word from an input method does not search, and its Enter does not jump.
  await look('paragraph 42 of');
  const before = await state();
  await js(`(() => { const t = document.activeElement; t.dispatchEvent(new CompositionEvent('compositionstart')); t.value = 'jixian'; t.dispatchEvent(new InputEvent('input', { isComposing: true })); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })); })()`);
  assert.deepEqual(await state(), before);
  await js(`(() => { const t = document.activeElement; t.value = 'ALPHA report'; t.dispatchEvent(new CompositionEvent('compositionend')); })()`);
  assert.match((await state()).count, /^\d+ \/ 61$/);

  // A note folded away with the steps of its turn opens; commands and their output are not searched.
  assert.equal(await js(`document.querySelectorAll('#chat-timeline .work:not(.open)').length`), 1);
  await look('tabs come back');
  s = await state();
  assert.deepEqual([s.count, s.seen], ['1 / 1', true]);
  assert.equal(await js(`document.querySelectorAll('#chat-timeline .work.open').length`), 1);
  await shot('2-folded');
  await look('npm test');
  assert.equal((await state()).count, 'No matches');

  // The agent answers and the conversation is drawn again while you read a match: it stays put.
  await look('paragraph 7 of long alpha');
  const reading = await state();
  assert.deepEqual([reading.count, reading.seen], ['1 / 1', true]);
  const offset = () => js(`Math.round([...CSS.highlights.get('find-now')][0].getBoundingClientRect().top)`);
  const was = await offset();
  await js(`window.olympus.tasks.send(document.querySelector('[data-session].selected')?.dataset.session || [...document.querySelectorAll('[data-session]')][0].dataset.session, 'slow paragraph 7 of long alpha')`);
  await waitFor(`document.querySelector('#primary-group .find-count').textContent === '1 / 2'`);
  await idle();
  s = await state();
  assert.deepEqual([s.count, s.message, s.typing, s.seen], ['1 / 3', reading.message, true, true]);
  assert.ok(Math.abs(await offset() - was) <= 2, `moved from ${was} to ${await offset()}`);

  // Escape closes it, from either place, without stopping the agent.
  await say('work on tabs');
  await waitFor(`document.querySelector('#composer [data-send][data-icon=stop]')`);
  await js(`document.querySelector('${box}').focus()`);
  await press('Escape');
  s = await state();
  assert.deepEqual([s.open, s.all], [false, null]);
  await press('f', mod, box);
  assert.equal((await state()).typing, true);
  await press('Escape');
  assert.equal((await state()).open, false);
  assert.equal(await js(`document.activeElement.matches('${box}')`), true);
  assert.ok(await js(`!!document.querySelector('#composer [data-send][data-icon=stop]')`), 'still working');
  for (let i = 0; i < 4; i++) { await sleep(120); created.at(-1).next(); }
  await idle();

  // Side by side, each conversation is searched on its own.
  await js(`document.querySelector('#primary-group [data-ws=new]').click(); document.querySelector('.add-menu [data-add=session]').click()`);
  await js(`document.querySelector('#primary-group .ws-tab.active').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 30 }));
    [...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === 'Move to other group').click()`);
  await waitFor(`document.querySelector('#side #right-composer [data-input]')`);
  await js(`(() => { const t = document.querySelector('#right-composer [data-input]'); t.focus(); t.value = 'long gamma'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await waitFor(`document.querySelector('#side .chat-timeline .ev.text') && !document.querySelector('#side .working')`);
  await sleep(200);
  await press('f', mod, '#right-composer [data-input]');
  await look('paragraph 30 of', '#side .find-bar input');
  s = await state('find-right', '#side');
  assert.deepEqual([s.open, s.count, s.seen], [true, '1 / 1', true]);
  assert.equal((await state()).open, false);
  nativeTheme.themeSource = 'dark';
  await shot('3-split-dark');

  // Another tab: the bar goes, and leaves no marks behind.
  await js(`document.querySelector('#side [data-ws=new]').click(); document.querySelector('.add-menu [data-add=session]').click()`);
  await sleep(300);
  assert.deepEqual([(await state('find-right', '#side')).open, (await state('find-right', '#side')).all], [false, null]);

  assert.deepEqual(errors, []);
  assert.equal(win.isFocused(), false);
  console.log('PASS: find in a conversation');
  app.exit(0);
}

require('../../src/main/main.js');
