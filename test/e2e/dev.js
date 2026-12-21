// Run with: npx electron test/e2e/dev.js
// Exercise the real window and filesystem watchers without editing the checkout.
require('../fixtures/temp-cleanup');
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-dev-test-'));
const support = path.join(tmp, 'Application Support');
for (const dir of ['src/main/sessions', 'src/renderer', 'assets', 'Application Support/Olympus']) {
  fs.mkdirSync(path.join(tmp, dir), { recursive: true });
}
const regular = path.join(support, 'Olympus', 'settings.json');
fs.writeFileSync(regular, '{"maxParallel":14}');
const data = path.join(support, 'Olympus Dev');
fs.mkdirSync(data);
fs.writeFileSync(path.join(data, 'settings.json'), '{"notifications":false}');
process.env.HOME = tmp;
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.CODEX_HOME = path.join(tmp, 'codex');
process.env.OLYMPUS_BACKGROUND = '1';
app.setPath('appData', support);
process.argv.push('--olympus-dev');

const dev = require('../../scripts/dev.cjs');
const { watch } = dev;
let restart;
dev.watch = (_, getWindow) => watch({
  once: app.once.bind(app),
  relaunch: (options) => { restart = options; },
  quit: () => { app.emit('test-quit'); },
}, getWindow, tmp);

async function drive(win) {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = (code) => wc.executeJavaScript(code);
  const waitFor = async (code) => {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return;
      await sleep(50);
    }
    throw new Error('Timed out waiting for ' + code);
  };
  await once(wc, 'did-finish-load');
  assert.equal(app.getName(), 'Olympus Dev');
  assert.equal(app.getPath('userData'), data);
  assert.equal(app.getPath('sessionData'), data);
  assert.ok(app.hasSingleInstanceLock());
  assert.equal(await js('document.title'), 'Olympus Dev');
  assert.equal(await js("document.querySelector('.library-head > .badge')?.textContent"), 'DEV');
  assert.ok(await js(`(() => {
    const badge = document.querySelector('.library-head > .badge').getBoundingClientRect();
    const button = document.querySelector('#new-session').getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(document.querySelector('.library-head')).paddingLeft);
    return badge.left >= inset && badge.right < button.left
      && Math.abs(badge.top + badge.height / 2 - button.top - button.height / 2) < 1;
  })()`));
  const settings = await js('window.olympus.settings.get()');
  assert.equal(settings.notifications, false);
  assert.equal(settings.taskRoot, path.join(tmp, 'Olympus Dev'));
  assert.notEqual(settings.maxParallel, 14);
  assert.equal(settings.usageCheckMinutes, 0);
  assert.equal(settings.sessionCards, false);
  await js('window.olympus.settings.set({maxParallel: 2})');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'))).maxParallel, 2);
  assert.equal(fs.readFileSync(regular, 'utf8'), '{"maxParallel":14}');

  await waitFor("!!document.querySelector('#composer textarea')");
  await js("document.querySelector('#composer textarea').value = 'draft'");
  fs.writeFileSync(path.join(tmp, 'src/renderer/test.css'), '');
  await waitFor("!!document.querySelector('link[href*=\"?dev=\"]')?.sheet");
  assert.equal(await js("document.querySelector('#composer textarea').value"), 'draft');
  const loaded = once(wc, 'did-finish-load');
  fs.writeFileSync(path.join(tmp, 'src/renderer/test.js'), '');
  await loaded;
  assert.equal(await js('document.title'), 'Olympus Dev');
  assert.equal((await js('window.olympus.settings.get()')).maxParallel, 2);

  const quit = once(app, 'test-quit');
  fs.writeFileSync(path.join(tmp, 'src/main/sessions/test.js'), '');
  fs.writeFileSync(path.join(tmp, 'src/renderer/test.css'), 'body{}');
  await quit;
  assert.deepEqual(restart.args, [tmp, '--olympus-dev']);
  console.log('PASS: Dev profile, window, live CSS, page reload and restart arguments');
  app.quit();
}

setTimeout(() => { console.error('Dev test timed out'); app.exit(1); }, 20000);
app.once('browser-window-created', (_event, win) => {
  drive(win).catch((err) => { console.error(err); app.exit(1); });
});
require('../../src/main/main');
