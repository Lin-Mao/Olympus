// A real scheduler, fake agents, and temporary data; no personal sessions or notifications.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LiveMonitor, Traffic } = require('../../src/main/live');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-live-queue-'));
const out = process.argv.find(s => s.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'live-queue');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', dir);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'),
});
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false, maxParallel: 1,
  usageCheckMinutes: 0, claudeUsagePolling: false, worktreeMode: 'queue',
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
for (const name of ['Paper', 'Results']) fs.mkdirSync(path.join(dir, name));
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = code => wc.executeJavaScript(`(async () => {
    const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)];
    const api = window.olympus;
    ${code}
  })()`);
  const wait = async condition => {
    for (let i = 0; i < 100; i++) {
      if (await js('return !!(' + condition + ')')) return;
      await sleep(100);
    }
    throw Error('Timeout: ' + condition);
  };
  const shot = async file => {
    await sleep(300);
    fs.writeFileSync(path.join(out, file + '.png'), (await wc.capturePage()).toPNG());
  };
  const create = (title, folder, prompt, agent) => js('return api.tasks.create(' + JSON.stringify({
    title, prompt, cwd: path.join(dir, folder), agent, autonomy: 'ask',
  }) + ')');
  async function run() {
    await wait("$('#composer textarea')");
    // Simulate a long wait without sleeping for an hour. Only the main process
    // clock changes and the real scheduler still decides each reason.
    const now = Date.now;
    let writer, folder, slots;
    try {
      Date.now = () => now() - 65 * 60000;
      writer = await create('Edit introduction', 'Paper', 'approve changes', 'claude');
      await wait("(await api.tasks.list()).some(t => t.status === 'waiting')");
      folder = await create('Review citations', 'Paper', 'review', 'codex');
      Date.now = () => now() - 12 * 60000;
      slots = await create('Check experiment data', 'Results', 'check numbers', 'claude');
    } finally { Date.now = now; }
    assert.equal(folder.queuedFor.id, writer.id);
    assert.equal(slots.queuedFor.kind, 'slots');
    // It has not started, so every permission can still be chosen.
    await js(`$('[data-session="${folder.id}"] .session-open').click()`);
    await wait("$('#composer [data-level]') && $('#composer .pending-item')");
    assert.ok(await js("return !$('#composer [data-level]').disabled && !$('#composer [data-level] option[value=read]').disabled"));
    await js("$('[data-view=live]').click()");
    const queued = '.live-row[data-state=queued]';
    await wait(`all('${queued}').length === 2 && all('.live-strip .queued').length > 120`);
    assert.ok(await js(`return all('${queued} .t').some(t => t.textContent.startsWith('1h'))`));
    const labels = await js(`return all('${queued} .doing').map(e => e.textContent)`);
    assert.ok(labels.some(s => s.includes('Edit introduction') && s.includes('folder')));
    assert.ok(labels.some(s => s.includes('free slot (1/1)')));
    assert.equal(await js("return $('[data-view=live] .rail-badge').textContent"), '1');
    assert.equal(await js("return $('[data-gid=\"s:Queued\"] h2').textContent"), 'Queued 2');
    assert.match(await js("return $('.live-sum').textContent"), /0 working · 2 queued/);
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await shot('live-queue-' + theme);
      assert.equal(await js("return getComputedStyle($('.live-legend .queued')).backgroundColor"), 'rgb(112, 141, 166)');
      assert.deepEqual(await js(`const c = getComputedStyle($('.live-strip .queued'));
        return [c.backgroundColor, c.height, getComputedStyle($('.live-state .queued')).borderTopColor];`),
      ['rgb(112, 141, 166)', '13px', 'rgb(112, 141, 166)']);
    }
    await js("$('[data-group-by] [data-v=project]').click()");
    assert.equal(await js(`return all('${queued}').length`), 2);
    await js("$('[data-agent-filter] [data-v=codex]').click()");
    assert.equal(await js(`return all('${queued}').length`), 1);
    await js("$('[data-agent-filter] [data-v=all]').click(); $('[data-group-by] [data-v=state]').click()");
    await js('await api.settings.set({ maxParallel: 2 })');
    await wait(`(await api.tasks.list()).find(t => t.id === '${slots.id}').status === 'done'`);
    await wait(`all('${queued}').length === 1`);
    await js(`$('${queued}').click()`);
    await wait("$('#chat-timeline .working .dot.queued')");
    assert.match(await js("return $('#chat-timeline .working').textContent"), /Edit introduction/);
    assert.equal(await js("return $('#composer [data-send][data-icon=stop]').getAttribute('aria-label')"), 'Cancel queued turn · Esc');
    assert.equal(await js("return all('#composer .send-btn').length"), 1);
    await js(`await api.tasks.stop('${writer.id}'); $('[data-view=live]').click()`);
    await wait(`(await api.tasks.list()).find(t => t.id === '${folder.id}').status === 'done'`);
    await wait(`!$('[data-gid="s:Queued"]') && !$('[data-view=live] .rail-badge')`);
    console.log('Queue reasons, both themes, badge, filters, grouping, settings change, navigation and release passed.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0)).catch(async err => {
    console.error(err);
    await shot('failure');
    app.exit(1);
  }));
});
require('../../src/main/main');
