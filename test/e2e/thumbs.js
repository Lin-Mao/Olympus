// Small previews of files where a reply mentions them (src/renderer/thumbs.js, src/main/thumbs.js), with
// the real app and a scripted session. Run with: npx electron test/e2e/thumbs.js --out=/tmp/olympus-thumbs
require('../fixtures/temp-cleanup');
const { app, BrowserWindow, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// No automatic preview: the dialog one of the pages opens is real there.
// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-thumbs'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-th-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false, documentPreview: 'off' }));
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
    for (const end = Date.now() + 25000; Date.now() < end; await sleep(60)) if (await js(`!!(${expr})`)) return;
    throw new Error(`timed out: ${expr}`);
  };
  const box = '#composer [data-input]';
  const say = (text) => js(`(() => { const t = document.querySelector('${box}'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const idle = async () => { await waitFor(`document.querySelector('#chat-timeline .ev') && !document.querySelector('#chat-timeline .working')`); await sleep(200); };
  const cards = () => js(`[...document.querySelectorAll('#chat-timeline .file-thumb')].map((c) => ({ name: c.querySelector('.art-name').textContent, after: (c.closest('.file-thumbs, .file-slot, .page-block').previousElementSibling || {}).textContent, h: c.offsetHeight, pic: !!c.querySelector('img') }))`);
  // The colour in the middle of a card's picture.
  const colour = (name) => js(`(async () => { const c = [...document.querySelectorAll('.file-thumb')].find((x) => x.querySelector('.art-name').textContent === '${name}'); const i = c.querySelector('img'); await i.decode(); const k = document.createElement('canvas'); k.width = i.naturalWidth; k.height = i.naturalHeight; const g = k.getContext('2d'); g.drawImage(i, 0, 0); return [k.width, ...g.getImageData(k.width / 2, k.height / 2, 1, 1).data.slice(0, 3)]; })()`);
  // A screen with more colours changes the exact values, so a channel only has to be on or off.
  const near = (got, want, what) => assert.ok(got.slice(1).every((v, i) => (v > 130) === (want[i] > 130)), `${what}: ${got}`);
  await sleep(600);

  await say('files please'); await idle();
  await waitFor(`document.querySelectorAll('#chat-timeline .file-thumb').length === 5`);
  const heights = (await cards()).map((c) => c.h);
  await js(`document.querySelector('#chat-timeline').scrollTop = 0`);
  await waitFor(`document.querySelector('.file-thumb img')`);
  for (const n of [0, 1, 2, 3, 4]) { await js(`document.querySelectorAll('.file-thumb')[${n}].scrollIntoView({ block: 'center' })`); await waitFor(`document.querySelectorAll('.file-thumb')[${n}].querySelector('img')`); }
  let all = await cards();
  assert.equal(await js(`document.querySelector('.ev.text .doc-link[data-local-path="./notes.md"]').textContent`), 'notes');
  // The diagram inserted inline has no duplicate card. The extra CSV stays in Changes.
  assert.deepEqual(all.map((c) => c.name), ['usage.html', 'notes.md', 'plot.png', 'shown.html', 'Page']);
  assert.equal(all[0].after, 'Compare projects in usage.html, which is new.');
  assert.ok(all[1].after.startsWith('The details are in') && all[2].after === all[1].after);
  assert.equal(all[3].after, 'Here it is:');
  assert.deepEqual(all.map((c) => c.h), heights, 'a picture does not change the height of its card');
  assert.deepEqual((await js(`[...document.querySelectorAll('#chat-timeline .artifact-card .art-name')].map((n) => n.textContent)`)).sort(), ['Web page', 'notes.md', 'plot.png', 'usage.html']);
  assert.ok(!await js(`/visualize|[\\ue000-\\uf8ff]/.test(document.querySelector('#chat-timeline').innerText)`));

  // Pages are drawn with their scripts, and could not leave, open windows or stop on a dialog.
  near(await colour('usage.html'), [0, 192, 0], 'usage.html');
  near(await colour('shown.html'), [0, 0, 192], 'shown.html');
  near(await colour('Page'), [192, 0, 0], 'the page in the reply');
  assert.equal((await colour('usage.html'))[0], 320);
  assert.deepEqual(BrowserWindow.getAllWindows().length, 1, 'the hidden window is gone');
  await js(`document.querySelector('#chat-timeline').scrollTop = 0`);
  await shot('1-light');
  await js(`document.querySelector('.page-block').scrollIntoView({ block: 'center' })`);
  await shot('2-page');

  // Code of the page in the reply, and back.
  await js(`document.querySelector('.page-code').click()`);
  assert.ok(await js(`document.querySelector('.page-block pre').offsetHeight > 20`));
  await js(`document.querySelector('.page-code').click()`);
  assert.equal(await js(`document.querySelector('.page-block pre').offsetHeight`), 0);

  // Kept on disk with the session, and there at once when you come back.
  const kept = () => fs.readdirSync(path.join(userData, 'tasks')).flatMap((id) => { try { return fs.readdirSync(path.join(userData, 'tasks', id, 'thumbs')); } catch { return []; } });
  assert.equal(kept().length, 5);
  await js(`document.querySelector('#new-session').click()`); await sleep(300);
  await say('hello'); await idle();
  await js(`[...document.querySelectorAll('.session-row')].find((r) => r.textContent.includes('files please')).querySelector('[data-action=open]').click()`);
  await waitFor(`document.querySelector('#chat-timeline .file-thumb')`);
  assert.equal((await cards()).filter((c) => c.pic).length, 5);

  // Drawn again for the dark theme.
  const before = await js(`document.querySelector('.file-thumb img').src`);
  nativeTheme.themeSource = 'dark';
  await waitFor(`[...document.querySelectorAll('.file-thumb')].length === 5`);
  for (const end = Date.now() + 40000; kept().length < 10 && Date.now() < end;) await sleep(100);
  assert.equal(kept().length, 10);
  await js(`document.querySelector('#chat-timeline').scrollTop = 0`); await sleep(300);
  await shot('3-dark');

  // A click opens that file.
  await js(`document.querySelectorAll('.file-thumb')[1].click()`);
  await waitFor(`[...document.querySelectorAll('.ws-tab')].some((t) => t.textContent.includes('notes.md'))`);

  // The fake agent echoes this prompt. Only its answer should produce cards, even
  // for hidden directories and more than six explicitly requested positions.
  const cwd = created[0].task.cwd;
  const paths = Array.from({ length: 11 }, (_, i) => '.local/shots/' + (i + 1) + '.png');
  fs.mkdirSync(path.join(cwd, '.local/shots'), { recursive: true });
  for (const file of paths) fs.copyFileSync(path.join(cwd, 'plot.png'), path.join(cwd, file));
  await say('Screenshots\n' + paths.map(path => 'visualize' + JSON.stringify({ path })).join('\n'));
  const selector = '#chat-timeline .file-slot .file-thumb[data-rel^=".local/shots/"]';
  const checkShots = async () => {
    await waitFor(`document.querySelectorAll('${selector}').length === 11`);
    assert.deepEqual(await js(`[...document.querySelectorAll('${selector}')].map(c => c.dataset.rel)`), paths);
    assert.equal(await js(`document.querySelectorAll('.ev.user .file-slot').length`), 0);
    assert.ok(!await js(`[...document.querySelectorAll('#chat-timeline .ev.text')].some(n => n.textContent.includes('visualize{'))`));
  };
  await checkShots();
  const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
  wc.reload();
  await loaded;
  await checkShots();
  for (const file of paths) {
    const button = `document.querySelector('${selector}[data-rel="${file}"]')`;
    await js(`${button}.scrollIntoView({block:'center'})`);
    await waitFor(`${button}.querySelector('img')?.naturalWidth > 0`);
  }
  await js(`document.querySelectorAll('${selector}')[10].click()`);
  await waitFor(`document.querySelector('.pv-tab.active[data-rel=".local/shots/11.png"]')`);

  // Everything the pages tried was refused.
  assert.deepEqual(errors.filter((e) => !/Unsafe attempt to initiate navigation|Framing 'https|Ignored call to 'alert|Blocked opening/.test(e)), []);
  assert.equal(win.isFocused(), false);
  console.log('PASS: small previews of files');
  app.exit(0);
}

require('../../src/main/main.js');
