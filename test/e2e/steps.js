// How an agent's work folds in a conversation: the real app with a scripted session that moves on one
// stage at a time (test/fixtures/fake-session.js). Run with:
//   npx electron test/e2e/steps.js --out=/tmp/olympus-steps
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-steps'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-st-'));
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
    for (const end = Date.now() + 10000; Date.now() < end; await sleep(60)) if (await js(`(async () => !!(await (${expr})))()`)) return;
    throw new Error(`timed out: ${expr}\n${JSON.stringify(await lines())}`);
  };
  // What can be read in the conversation, line by line.
  const lines = () => js(`(() => {
    const out = [];
    for (const n of document.querySelectorAll('#chat-timeline .bubble, #chat-timeline .md, #chat-timeline .fold-line, #chat-timeline .step pre, #chat-timeline .ev.error, #chat-timeline .working .doing')) {
      if (n.getBoundingClientRect().height) out.push(n.innerText.replace('›', '').replace(/\\s+/g, ' ').trim());
    }
    return out;
  })()`);
  const say = (text) => js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const open = (text) => js(`[...document.querySelectorAll('#chat-timeline .fold-line')].find((b) => b.getBoundingClientRect().height && b.innerText.includes(${JSON.stringify(text)})).click()`);
  const doing = (text) => waitFor(`document.querySelector('#chat-timeline .working .doing')?.textContent === ${JSON.stringify(text)}`);
  const idle = () => waitFor(`document.querySelector('#chat-timeline .ev') && !document.querySelector('#chat-timeline .working')`);
  await sleep(600);

  // While it works: notes stay, finished steps share a line, the current one is at the end.
  await say('work on split view');
  await doing('Read app.js');
  const s = created.at(-1);
  assert.deepEqual(await lines(), ['work on split view', 'I will look at the layout first.', 'Read app.js']);
  s.next(); await doing('Run the unit tests');
  assert.deepEqual((await lines()).slice(2), ['Read app.js', 'Run the unit tests']);
  s.next(); await doing('npm test');
  s.next(); await doing('Check tabs after a restart');
  const working = ['work on split view', 'I will look at the layout first.', 'Edited 1 file, ran 2 commands, read 1 file 1 failed',
    'The tests pass. Next I will check that tabs come back after a restart.', 'Check tabs after a restart'];
  assert.deepEqual(await lines(), working);
  await sleep(1100);
  assert.match(await js(`document.querySelector('#chat-timeline .so-far').textContent`), /^ · 5 steps · \d+s$/);
  await shot('1-working');

  // When it is done, one line stands for all of it, and opens down to each command's output.
  s.next(); await idle();
  const [, work, ...rest] = await lines();
  assert.match(work, /^Worked for \d+s · 5 steps$/);
  assert.deepEqual(rest, ['Split view works, and each side keeps its own tabs.']);
  await shot('2-done');
  await open('Worked for');
  assert.deepEqual((await lines()).slice(2, 5), [...working.slice(1, 4)]);
  await open('Edited 1 file');
  await open('Run the unit tests');
  assert.ok((await lines()).join('\n').includes('Run the unit tests failed\ncd /w && npm test\nexit 1\nEdited app.js'));
  await shot('3-opened');
  // Drawing the conversation again keeps what you opened.
  const before = await lines();
  await js(`(() => { const p = document.querySelector('#composer [data-level]'); p.value = 'edits'; p.dispatchEvent(new Event('change')); })()`);
  await sleep(400);
  assert.deepEqual(await lines(), before);

  // Reading further up while it finishes: the line you are on stays where it is.
  await say('work again');
  await doing('Read app.js');
  for (const now of ['Run the unit tests', 'npm test', 'Check tabs after a restart']) { s.next(); await doing(now); }
  const small = await wc.insertCSS('#chat-timeline { flex: none; height: 120px; } #chat-timeline::after { content: ""; display: block; height: 400px; }');
  const at = (text) => js(`(() => { const list = document.querySelector('#chat-timeline'); const n = [...list.querySelectorAll('.md')].filter((m) => m.textContent.includes(${JSON.stringify(text)})).at(-1); const r = n.getBoundingClientRect(); return r.height ? Math.round(r.top - list.getBoundingClientRect().top) : null; })()`);
  await js(`(() => { const list = document.querySelector('#chat-timeline'); list.scrollTop = 0; const n = [...list.querySelectorAll('.md')].filter((m) => m.textContent.includes('look at the layout')).at(-1); list.scrollTop = n.getBoundingClientRect().top - list.getBoundingClientRect().top - 5; })()`);
  await sleep(100);
  const was = await at('look at the layout');
  s.next(); await idle(); await sleep(200);
  assert.ok(Math.abs(await at('look at the layout') - was) <= 1, `moved from ${was} to ${await at('look at the layout')}`);

  await wc.removeInsertedCSS(small);

  // A turn you stop keeps its steps in view.
  await say('work and fail');
  await doing('Read app.js');
  s.next(); await doing('Run the unit tests');
  await js(`document.querySelector('#composer [data-send][data-icon=stop]').click()`);
  await idle();
  const stopped = await lines();
  assert.ok(stopped.includes('I will look at the layout first.'), JSON.stringify(stopped));
  assert.match(stopped.join('\n'), /Ran 1 command, read 1 file stopped/);
  await js(`document.querySelector('#chat-timeline').scrollTop = 1e6`);
  await shot('4-stopped');
  nativeTheme.themeSource = 'dark';
  await shot('5-dark');

  // An unopened chat keeps its place through tool and progress events.
  const background = await js("window.olympus.tasks.create({ prompt: 'work in background', autonomy: 'read' })");
  const first = "document.querySelector('#session-list .session-row')";
  const backgroundFirst = `${first}?.dataset.session === '${background.id}' && ${first}.querySelector('.state-running')`;
  await waitFor(backgroundFirst);
  await waitFor(`window.olympus.tasks.events('${background.id}').then(events => events.some(e => e.kind === 'tool'))`);
  await say('work on a follow-up');
  await doing('Read app.js');
  await waitFor(`${first}.classList.contains('selected') && ${first}.querySelector('.state-running')`);
  const other = created.find(session => session.task.id === background.id);
  const selected = await js(`${first}.dataset.session`);
  const backgroundTask = `window.olympus.tasks.list().then(tasks => tasks.find(t => t.id === '${background.id}'))`;
  const previous = await js(backgroundTask);
  other.next(); other.next(); other.next();
  await waitFor(`${backgroundTask}.then(t => t.updatedAt > ${previous.updatedAt})`);
  assert.equal((await js(backgroundTask)).lastMessageAt, previous.lastMessageAt);
  assert.equal(await js(`${first}.dataset.session`), selected);
  // The final answer can move above a still-working session without changing selection.
  other.next();
  await waitFor(`${backgroundTask}.then(t => t.status === 'done')`);
  await waitFor(`${first}.dataset.session === '${background.id}' && !${first}.querySelector('.state-running')`);
  assert.equal(await js("document.querySelector('.session-row.selected').dataset.session"), selected);
  assert.ok(await js(`!!${first}.nextElementSibling.querySelector('.state-running')`));
  assert.deepEqual(errors, []);
  console.log('steps: passed');
  app.exit(0);
}

require('../../src/main/main.js');
