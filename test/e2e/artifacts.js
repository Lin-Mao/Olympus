// Artifacts, the documents a user asks to keep: the real app with scripted sessions
// (test/fixtures/fake-session.js). Run with:
//   npx electron test/e2e/artifacts.js --out=/tmp/olympus-artifacts
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-artifacts'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-af-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false }));
process.env.OLYMPUS_SESSION_FACTORY = path.join(__dirname, '..', 'fixtures', 'fake-session.js');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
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
  const kept = () => js(`[...document.querySelectorAll('.kept-row')].map((r) => [r.querySelector('.name').textContent, r.querySelector('.kept-about span').textContent])`);
  const shown = () => js(`[...document.querySelectorAll('.ws-group')].filter((g) => !g.hidden && g.offsetWidth).map((g) => g.querySelector('.ws-tab.active .ws-pick span')?.textContent)`);

  // Two sessions in one project folder.
  const cwd = path.join(tmp, 'Study');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'review.md'), '# Review\n\nA longer read about on-die CPUs.');
  const p = await js(`window.olympus.projects.save({ name: 'Study', pinned: true, cwd: ${JSON.stringify(cwd)} })`);
  await sleep(500);
  wc.reload(); await sleep(1500);
  await click('.project-name'); await sleep(300);
  await click('[data-ws=new]'); await click('.add-menu [data-add=session]'); await say('make a report');
  const [first] = await idle(1);
  await waitFor(`document.querySelector('#chat-timeline .artifact-card[data-rel="report.html"]')`);

  // Nothing is added by itself.
  if (!await js(`!${$('#explorer')}.hidden`)) await click('[data-ws=files]');
  await click('#explorer [data-tab=artifacts]');
  await waitFor(`${$('#side-files .pv-none')}?.textContent.startsWith('Keep documents')`);
  await shot('1-empty');
  // From the card's menu, and from the preview.
  await rightClick('#chat-timeline .artifact-card'); await shot('2-card-menu'); await choose('Add to Artifacts');
  await waitFor(`${$('.kept-row')}`);
  assert.deepEqual(await kept(), [['report.html', 'This session']]);
  await waitFor(`document.querySelector('.ws-group .pv-keep[aria-pressed=true]')`);

  // Asked for in a chat.
  await click('[data-ws=new]'); await click('.add-menu [data-add=session]'); await sleep(200);
  await say('mark review.md and put it in Artifacts');
  await idle(2);
  await waitFor(`document.querySelectorAll('.kept-row').length === 2`);
  assert.deepEqual((await kept())[0], ['review.md', 'This session']);
  assert.equal(await js(`[...document.querySelectorAll('.ev.note')].find((n) => n.getBoundingClientRect().height).textContent`), 'Added to Artifacts: review.md');
  assert.ok(!await js(`document.body.textContent.includes('olympus-artifact')`));
  await shot('3-asked');

  // A click opens the session it belongs to on the left and the document on the right.
  await click('.kept-row[data-rel="report.html"]');
  await waitFor(`document.querySelector('#side iframe')`); await sleep(500);
  assert.deepEqual(await shown(), [first.title, 'report.html']);
  const kind = () => js(`${$('#side .pv-tab.active')}.classList.contains('temporary')`);
  assert.equal(await kind(), true, 'the next one takes its place');
  await js(`${$('.kept-row[data-rel="report.html"]')}.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))`);
  assert.equal(await kind(), false, 'a double click keeps it');
  await shot('4-with-session');
  await js(`document.querySelector('#explorer').style.width = '232px'`); await sleep(150);
  const fits = await js(`(() => { const h = document.querySelector('.tree-head'); const b = [...h.children].filter((x) => x.offsetWidth); return h.scrollWidth <= h.clientWidth && b.every((x, i) => !i || x.getBoundingClientRect().left >= b[i - 1].getBoundingClientRect().right - 1) && document.querySelector('#explorer').offsetWidth; })()`);
  assert.equal(fits, 232);
  await js(`document.querySelector('#explorer').style.width = ''`);

  // On its own: no session beside it. Another session's change is pointed out.
  fs.writeFileSync(path.join(cwd, 'review.md'), '# Review, edited in Word');
  await waitFor(`[...document.querySelectorAll('.kept-about .warn')].some((n) => n.textContent === 'Changed outside its session')`);
  await shot('5-changed');
  await rightClick('.kept-row[data-rel="review.md"]'); await shot('6-menu'); await choose('Open in its own tab');
  await waitFor(`!document.querySelector('.kept-about .warn')`); await sleep(500);
  assert.deepEqual(await shown(), ['review.md']);
  await waitFor(`[...document.querySelectorAll('.pv-pill span')].some((n) => n.textContent === 'Version 2' && n.offsetWidth)`);
  await shot('7-alone');

  // Moving it, then deleting the session: the document and its versions stay.
  await rightClick('.kept-row[data-rel="review.md"]'); await choose('Move to another session…');
  await shot('8-move');
  await js(`document.querySelector('.modal [data-ok]').click()`);
  await waitFor(`window.olympus && !document.querySelector('.modal')`);
  for (let i = 0; i < 40 && (await js('window.olympus.artifacts.list()')).some((a) => a.sessionId !== first.id); i++) await sleep(50);
  await js(`window.olympus.tasks.remove(${JSON.stringify(first.id)})`);
  await waitFor(`[...document.querySelectorAll('.kept-about span:first-child')].every((n) => n.textContent === 'No session')`);
  assert.deepEqual((await js('window.olympus.artifacts.list()')).map((a) => [a.rel, a.sessionId, a.versions.length]).sort(), [['report.html', null, 1], ['review.md', null, 2]]);
  await click('.kept-row[data-rel="report.html"]'); await sleep(400);
  assert.ok((await shown()).includes('report.html'), JSON.stringify(await shown()));
  // Removing it leaves the file.
  await js(`[...document.querySelectorAll('.pv-keep')].find((b) => b.offsetWidth).click()`);
  await waitFor(`document.querySelectorAll('.kept-row').length === 1`);
  assert.ok(fs.existsSync(path.join(cwd, 'report.html')));
  nativeTheme.themeSource = 'dark';
  await shot('9-dark');

  // An earlier tool write and eight script outputs must not win the preview over the kept file.
  await click('#new-session');
  await waitFor(`${$('#composer [data-input]')} && !${$('#chat-timeline')}`);
  await say('bundle for Artifacts');
  await waitFor(`${$('#chat-timeline .art-keep[aria-pressed=true]')} && ${$('#side .pv-tab.active[data-rel="summary.html"]')}`);
  const visible = () => js(`[...document.querySelectorAll('#chat-timeline .artifact-card[data-rel]')].filter(c => c.offsetHeight).map(c => c.dataset.rel)`);
  assert.deepEqual(await visible(), ['summary.html']);
  assert.ok(!await js(`${$('.other-files')} || ${$('#chat-timeline')}.innerText.includes('other files')`));
  const id = await js(`${$('.session-row.selected')}.dataset.session`);
  assert.equal(await js(`window.olympus.workspace.changes('${id}').then(files => files.length)`), 9);
  assert.deepEqual(await js(`window.olympus.artifacts.list().then(rows => rows.filter(a => a.sessionId === '${id}').map(a => a.rel))`), ['summary.html']);
  await shot('10-output');
  if (await js(`${$('#explorer')}.hidden`)) await click('[data-ws=files]');
  await click('#explorer [data-tab=changes]');
  const chart = '#side-files [data-rel="figures/chart-0.svg"]';
  await waitFor($(chart));
  await rightClick(chart); await choose('Show in chat');
  const card = '#chat-timeline .artifact-card[data-rel="figures/chart-0.svg"]';
  await waitFor($(card));
  assert.match(await js(`${$(card + ' .art-meta')}.textContent`), /version 2/);
  await click(card + ' + .art-keep');
  await waitFor(`${$(card + ' + .art-keep')}.ariaPressed === 'true'`);
  await rightClick(card); await choose('Hide from chat');
  await waitFor(`!${$(card)}`);
  assert.equal(await js(`window.olympus.artifacts.list().then(rows => rows.filter(a => a.sessionId === '${id}').length)`), 2);
  assert.equal(await js(`window.olympus.workspace.changes('${id}').then(files => files.length)`), 9);
  await click('#new-session');
  await click(`[data-session="${id}"] .session-open`);
  await waitFor(`${$('#chat-timeline .artifact-card')}`);
  assert.deepEqual(await visible(), ['summary.html']);
  await click('#new-session');
  await waitFor(`${$('#composer [data-input]')} && !${$('#chat-timeline')}`);
  await say('office bundle');
  await waitFor(`document.querySelectorAll('#chat-timeline .artifact-card').length === 3`);
  assert.deepEqual(await visible(), ['final report.docx', 'table.xlsx', 'talk.pptx']);
  assert.ok(!await js("document.querySelector('#chat-timeline').textContent.includes('olympus-deliver')"));
  await shot('11-office');
  assert.deepEqual(errors, []);
  console.log('artifacts: passed');
  app.exit(0);
}

require('../../src/main/main.js');
