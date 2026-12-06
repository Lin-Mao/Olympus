// Closing, crashing and reopening the window while sessions and terminals go on in the main process.
// Fake agents, a plain shell and temporary data; nothing takes the keyboard.
process.env.OLYMPUS_BACKGROUND = '1';
process.env.SHELL = '/bin/sh';
const { app } = require('electron');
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
const screen = "all('.term-pane.active .xterm-rows > div').map(r => r.textContent).join('\\n')";

async function run() {
  await wait("$('#composer textarea')");
  const task = await js("return api.tasks.create({ title: 'Long job', prompt: 'approve this', agent: 'claude', autonomy: 'ask' })");
  await wait("$('#sb-waiting').textContent");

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
  await wait(`$('[data-session="${task.id}"] .state-waiting')`);
  await js("$('.rail-btn[data-view=terminals]').click()");
  await wait(screen + ".includes('marker-42')");
  assert.equal(await js("return all('#term-tabs .tab').length"), 1);
  // It is still the same shell, and typing reaches it.
  await js(`api.terms.write('${term.id}', 'echo again-$((1 + 1))\\n')`);
  await wait(screen + ".includes('again-2')");
  assert.equal((await js('return ' + screen)).split('marker-42').length, 2, 'old output is shown once');

  win.webContents.forcefullyCrashRenderer();
  await sleep(500);
  await wait(`$('[data-session="${term.id}"]') && $('[data-session="${task.id}"] .state-waiting')`);
  await js("$('.rail-btn[data-view=terminals]').click()");
  await wait(screen + ".includes('again-2')");
  assert.equal(opened, 2, 'the same window came back');
  await js(`await api.terms.close('${term.id}')`);
  console.log('Window reopened and recovered with its sessions and terminals.');
}
app.whenReady().then(async () => {
  while (!win) await sleep(50);
  await run();
}).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
require('../../src/main/main');
