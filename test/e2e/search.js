// Search in sessions from the sidebar, and reading one run outside Olympus: the real app with scripted
// sessions (test/fixtures/fake-session.js) and a few saved by the CLIs. Run with:
//   npx electron test/e2e/search.js --out=/tmp/olympus-search
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-search'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-se-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false }));
process.env.OLYMPUS_SESSION_FACTORY = path.join(__dirname, '..', 'fixtures', 'fake-session.js');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
// Two sessions the CLIs saved on their own, one in the project's folder.
const cwd = path.join(tmp, 'CPU notes');
fs.mkdirSync(cwd);
const cli = (name, dir, rows) => {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p', `${name}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(([type, text], i) => JSON.stringify({ type, sessionId: name, cwd: dir, timestamp: new Date(Date.now() - 1e6 + i).toISOString(), message: { role: type, content: [{ type: 'text', text }] } })).join('\n') + '\n');
};
cli('11111111-0000-4000-8000-000000000001', cwd, [['user', 'Profile the ring'], ...Array.from({ length: 40 }, (_, i) => ['assistant', `Step ${i}.\n\nMore about it.`]), ['assistant', 'The **decode latency** comes from ring hops.'], ...Array.from({ length: 40 }, (_, i) => ['assistant', `Then ${i}.\n\nMore about it.`])]);
cli('11111111-0000-4000-8000-000000000002', '/somewhere/serving', [['user', 'Tune the server'], ['assistant', 'Throughput went up.']]);
app.setPath('userData', userData);
nativeTheme.themeSource = 'light';
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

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
  const $ = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = async (sel) => { await waitFor($(sel)); await js(`${$(sel)}.click()`); };
  const say = (text) => js(`(() => { const t = [...document.querySelectorAll('#composer [data-input], #right-composer [data-input]')].find((x) => x.offsetWidth); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const tasks = () => js('window.olympus.tasks.list()');
  const idle = async (n) => { for (let i = 0; i < 200; i++) { const l = await tasks(); if (l.length === n && l.every((t) => t.status === 'done')) return l; await sleep(50); } throw new Error('not idle'); };
  const rightClick = (sel) => js(`${$(sel)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 }))`);
  const choose = (label) => js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const idleIn = (title) => waitFor(`window.olympus && [...document.querySelectorAll('#session-list .session-row')].some((r) => r.textContent.includes(${JSON.stringify(title)}) && !r.querySelector('.session-dot'))`);
  const texts = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((n) => n.offsetWidth).map((n) => n.textContent.trim().replace(/\\s+/g, ' '))`);
  const fill = (sel, value) => js(`(() => { const f = ${$(sel)}; f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const side = () => js(`[...document.querySelectorAll('#session-list > .session-row')].map((r) => [r.querySelector('.session-title').firstChild.textContent, r.querySelector('small')?.textContent || ''])`);
  const doIn = (what) => js(`document.querySelector('.project-page [data-do=${what}]').click()`);
  const pick = (label) => js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const colors = async (selector = '.project-block .project-row') => {
    await (selector.endsWith('.project-row') ? rightClick(selector) : click(selector)); await pick('Project color');
    await waitFor(`document.querySelectorAll('.project-colors button').length === 13`);
  };
  const theme = () => js(`${$('#app')}.dataset.projectColor || null`);
  const background = sel => js(`getComputedStyle(${$(sel)}).backgroundColor`);
  const page = async () => { await click('.project-block [data-action=menu]'); await pick('Project page'); await waitFor(`document.querySelector('.project-page')`); };
  const ok = async () => { await js(`document.querySelector('.modal [data-ok]').click()`); await waitFor(`!document.querySelector('.modal')`); };

  // The heading opens the overview. Its grid takes no space from New project.
  const heading = $('#session-list .all-projects');
  await waitFor(heading);
  assert.equal(await js(`${heading}.closest('.library-section').textContent.trim()`), 'Projects');
  assert.equal(await js(`getComputedStyle(${heading}.querySelector('svg')).opacity`), '0');
  const addLeft = await js(`${$('#new-project')}.getBoundingClientRect().left`);
  // Background windows don't match :focus-visible. Emulate focus in this
  // renderer only, keeping the foreground application and pointer untouched.
  wc.debugger.attach('1.3');
  try {
    await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await js(`${heading}.focus({focusVisible: true})`);
    assert.equal(await js(`getComputedStyle(${heading}.querySelector('svg')).opacity`), '1');
    assert.equal(await js(`${heading}.getBoundingClientRect().right`), addLeft);
    assert.equal(await js(`${$('#new-project')}.getBoundingClientRect().left`), addLeft);
    await js(`${heading}.querySelector('svg').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
    await waitFor(`document.querySelector('#view-projects.active .projects-all')`);
    assert.ok(await js(`document.activeElement === ${heading} && ${heading}.getAttribute('aria-current') === 'true'`));
  } finally {
    wc.debugger.detach();
  }

  const type = (value) => js(`(() => { const i = ${$('#session-search')}; i.focus(); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const key = (k) => js(`${$('#session-search')}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))`);
  const found = () => js(`[...document.querySelectorAll('.found-row')].map((r) => [r.querySelector('.found-title').textContent, r.querySelector('.found-about')?.textContent || '', [...r.querySelectorAll('mark')].map((m) => m.textContent).join('|')])`);
  const button = () => js(`getComputedStyle(${$('.search-outside')}).visibility`);
  const count = (n) => waitFor(`document.querySelectorAll('.found-row').length === ${n}`);
  const inView = (sel, text) => js(`(() => { const list = ${$(sel)}.getBoundingClientRect(); const n = [...document.querySelectorAll(${JSON.stringify(sel)} + ' .md, ' + ${JSON.stringify(sel)} + ' .bubble')].find((x) => x.textContent.includes(${JSON.stringify(text)})).getBoundingClientRect(); return n.top >= list.top && n.bottom <= list.bottom; })()`);

  await js(`window.olympus.projects.save({ name: 'On-die CPU', cwd: ${JSON.stringify(cwd)}, pinned: true })`);
  wc.reload(); await sleep(1500);
  await click('.project-toggle');
  await say('Explain decode latency');
  await idle(1);
  for (let i = 2; i < 9; i++) { await say(`and number ${i}`); await waitFor(`document.querySelectorAll('#chat-timeline .ev.text').length === ${i} && !document.querySelector('#chat-timeline .working')`); }
  await click('#new-session');
  await say('Plan the week');
  await idle(2);

  // Not in use it is the plain box over the usual list.
  await js(`document.activeElement.blur()`);
  assert.equal(await button(), 'hidden');
  assert.ok(await js(`!document.querySelector('.found-row') && !!document.querySelector('.project-name')`));
  await shot('1-idle');

  // What was said, with the words marked; the other session says nothing of the kind.
  await type('decode  LATENCY');
  await count(1);
  assert.deepEqual(await found(), [['Explain decode latency', 'On-die CPU · 2 messages', 'decode latency|decode latency']]);
  assert.equal(await button(), 'visible');
  assert.equal(await js(`${$('.found-said')}.textContent`), 'Explain decode latency');
  // A click opens it at the message, with the others one step away. The results stay.
  await click('.found-row');
  await waitFor(`document.querySelector('#chat-main h1')?.textContent === 'Explain decode latency' && document.querySelector('.find-count')?.textContent === '1 / 2'`);
  await sleep(200);
  assert.ok(await inView('#chat-timeline', 'Explain decode latency'));
  assert.ok(await js(`${$('#chat-timeline .bubble')}.getBoundingClientRect().top >= document.querySelector('.find-bar:not([hidden])').getBoundingClientRect().bottom`));
  assert.ok(await js(`!document.querySelector('#chat-timeline [data-input]') && document.querySelectorAll('.found-row.selected').length === 1`));
  await shot('2-found');

  // With sessions outside Olympus.
  await click('.search-outside');
  await count(2);
  assert.deepEqual((await found())[1], ['Profile the ring', 'On-die CPU', 'decode latency']);
  await js(`document.querySelector('[data-action=outside]').click()`);
  await waitFor(`document.querySelector('#view-outside.active h1')?.textContent === 'Profile the ring'`);
  await sleep(200);
  assert.ok(await inView('.outside-talk', 'decode latency'));
  assert.ok(await js(`!document.querySelector('#view-outside textarea') && document.querySelector('.outside-about').textContent === 'Outside Olympus · read only'`));
  await shot('3-outside');
  await js(`document.querySelector('#view-outside [data-go]').click()`);
  await waitFor(`document.querySelector('#view-chat.active')`);
  // Going there ends the search.
  assert.deepEqual([(await found()).length, await js(`${$('#session-search')}.value`)], [0, '']);

  // Without words the switch lists the latest of them. Escape ends all of it.
  await type(''); await click('.search-outside');
  await count(2);
  assert.deepEqual((await found()).map((r) => r.slice(0, 2)).sort(), [['Profile the ring', 'On-die CPU'], ['Tune the server', 'serving']]);
  await key('Escape');
  await waitFor(`!document.querySelector('.found-row') && document.querySelector('.project-name')`);
  assert.deepEqual([await button(), await js(`${$('.search-outside')}.getAttribute('aria-pressed')`), await js(`document.activeElement === ${$('#session-search')}`)], ['hidden', 'false', false]);
  await type('zzz'); await waitFor(`document.querySelector('#session-list .empty-note')?.textContent.startsWith('No matches.')`);
  await key('Escape');

  nativeTheme.themeSource = 'dark';
  await type('latency'); await click('.search-outside'); await count(2);
  await shot('4-dark');
  assert.ok(await js(`!document.querySelector('[data-view=history]')`));
  assert.deepEqual(errors, []);
  console.log('search: passed');
  app.exit(0);
}

require('../../src/main/main.js');
