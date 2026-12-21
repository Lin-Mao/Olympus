// Closing, crashing and reopening the window while sessions and terminals go on in the main process, and quitting.
// Fake agents, a plain shell and temporary data; nothing takes the keyboard.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
process.env.SHELL = '/bin/sh';
const { app, dialog, powerMonitor } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LiveMonitor, Traffic } = require('../../src/main/live');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-window-'));
app.setPath('userData', dir);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'),
});
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
app.on('window-all-closed', () => {});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let win, opened = 0;
app.on('browser-window-created', (_e, w) => { win = w; opened++; w.webContents.setBackgroundThrottling(false); });
const js = code => win.webContents.executeJavaScript(`(async () => {
  const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus;
  ${code}
})()`);
async function wait(condition) {
  for (let i = 0; i < 100; i++) {
    if (await js('return !!(' + condition + ')').catch(() => false)) return;
    await sleep(100);
  }
  throw Error('Timeout: ' + condition);
}
const screen = "all('.term-holder:not([hidden]) .xterm-rows > div').map(r => r.textContent).join('\\n')";

const mac = process.platform === 'darwin';
const cup = mode => wait(`$('#keep-awake:not([hidden])')?.dataset.mode === '${mode}' && $('#keep-awake').ariaPressed === '${mode !== 'off'}'`);
async function checkKeepAwake() {
  if (!mac) return assert.equal(await js("return $('#keep-awake').hidden"), true);
  await cup('off');
  const click = () => js("$('#keep-awake').click()");
  await click();
  await cup(powerMonitor.isOnBatteryPower() ? 'paused' : 'active');
  powerMonitor.emit('on-battery');
  await cup('paused');
  assert.match(await js("return $('#keep-awake').title"), /battery/);
  powerMonitor.emit('on-ac');
  await cup('active');
  await click();
  await cup('off');
  await click();
  powerMonitor.emit('on-battery');
  await cup('paused');
}

async function run() {
  await wait("$('#composer textarea')");
  const task = await js("return api.tasks.create({ title: 'Long job', prompt: 'approve this', agent: 'claude', autonomy: 'ask' })");
  await wait("$('#sb-waiting').textContent");
  await checkKeepAwake();

  // A row you are pressing stays there while sessions report.
  assert.ok(await js(`const row = $('[data-session="${task.id}"]');
    for (const effort of ['low', 'high']) await api.tasks.configure('${task.id}', { effort });
    await new Promise(r => setTimeout(r, 100));
    return row.isConnected;`));

  const term = await js(`return api.terms.create({ kind: 'shell', cwd: ${JSON.stringify(dir)} })`);
  await js(`api.terms.write('${term.id}', 'echo marker-$((40 + 2))\\n')`);
  await sleep(500);

  win.destroy();
  app.emit('activate');
  assert.equal(opened, 2);
  await wait(`$('[data-session="${term.id}"]')`);
  if (mac) {
    await cup('paused');
    powerMonitor.emit('on-ac');
    await cup('active');
  }
  await wait(`$('[data-session="${task.id}"] .state-waiting')`);
  await js(`$('[data-session="${term.id}"] .session-open').click()`);
  await wait(screen + ".includes('marker-42')");
  assert.equal(await js("return all('.ws-tab svg').length && all('.ws-tab .ws-pick').filter(b => b.textContent.includes('olympus-window')).length"), 1);
  // It is still the same shell, and typing reaches it.
  await js(`api.terms.write('${term.id}', 'echo again-$((1 + 1))\\n')`);
  await wait(screen + ".includes('again-2')");
  assert.equal((await js('return ' + screen)).split('marker-42').length, 2, 'old output is shown once');

  win.webContents.forcefullyCrashRenderer();
  await sleep(500);
  await wait(`$('[data-session="${term.id}"]') && $('[data-session="${task.id}"] .state-waiting')`);
  // The new page process starts with throttling again, and a terminal is only drawn frame by frame.
  win.webContents.setBackgroundThrottling(true);
  win.webContents.setBackgroundThrottling(false);
  await js(`$('[data-session="${term.id}"] .session-open').click()`);
  await wait(screen + ".includes('again-2')");
  assert.equal(opened, 2, 'the same window came back');
  if (mac) await cup('active');

  // Quitting asks first, once, and says what it would stop. A shell at its prompt does not count.
  const asked = [];
  let answer;
  dialog.showMessageBox = (options) => { asked.push(options.detail); return new Promise((resolve) => { answer = (response) => resolve({ response }); }); };
  app.quit();
  app.quit();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /stops 1 session:\n\n• Long job\n/);
  answer(0);
  await sleep(200);
  if (mac) await cup('active');
  await js(`api.terms.write('${term.id}', "/bin/sh -c 'sleep 30; true'\\n")`);
  await sleep(500);
  app.quit();
  assert.match(asked[1], /stops 1 session and 1 terminal:/);
  const quit = new Promise((resolve) => app.once('will-quit', (e) => { e.preventDefault(); resolve(); }));
  answer(1);
  await quit;
  assert.equal(asked.length, 2);
  console.log('Window reopened and recovered with its sessions and terminals. Quitting asked first.');
}
app.whenReady().then(async () => {
  while (!win) await sleep(50);
  await run();
}).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
require('../../src/main/main');
