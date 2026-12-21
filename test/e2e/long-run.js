// What must not grow while Olympus stays open for weeks: conversations kept in memory, page nodes and
// listeners, terminals and their processes. A temporary profile and fake agents, in the background.
// Run: npx electron test/e2e/long-run.js
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
process.env.SHELL = '/bin/sh';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LiveMonitor, Traffic } = require('../../src/main/live');
const { TaskManager } = require('../../src/main/tasks');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-long-'));
app.setPath('userData', dir);
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex') });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
// How often each conversation is read from the disk.
const reads = new Map();
const readEvents = TaskManager.prototype.events;
TaskManager.prototype.events = function events(id) { reads.set(id, (reads.get(id) || 0) + 1); return readEvents.call(this, id); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  const errors = [];
  wc.setBackgroundThrottling(false);
  wc.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await js(`return !!(${condition})`)) return;
    throw Error('Timeout: ' + condition);
  };
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  // Nodes and listeners that are still alive after a collection.
  const counts = async () => {
    for (let i = 0; i < 3; i++) { await cdp('HeapProfiler.collectGarbage'); await sleep(120); }
    const { metrics } = await cdp('Performance.getMetrics');
    const of = (name) => metrics.find((m) => m.name === name).value;
    return { nodes: of('Nodes'), listeners: of('JSEventListeners'), heap: Math.round(of('JSHeapUsedSize') / 1048576) };
  };

  async function run() {
    wc.debugger.attach('1.3');
    await cdp('Performance.enable');
    await wait("$('#new-session')");
    const ids = [];
    for (let i = 1; i <= 11; i++) {
      const t = await js(`return api.tasks.create({ prompt: 'hello ${i}', agent: 'claude', autonomy: 'read' })`);
      ids.push(t.id);
    }
    await wait(`(await api.tasks.list()).every(t => t.status === 'done')`, 30000);
    const open = async (n) => {
      await js(`$('[data-session="${ids[n - 1]}"] .session-open').click()`);
      await wait(`$('#chat-timeline .ev.user .bubble')?.textContent === 'hello ${n}' && $('#chat-timeline .ev.text') && $('#composer [data-input]')`);
    };

    // ---- conversations in memory: the ones opened longest ago are let go, and come back whole
    await open(1);
    await js("const f = $('#composer [data-input]'); f.value = 'unsent words'; f.dispatchEvent(new Event('input'))");
    await sleep(1300);   // saved on this device
    const first = reads.get(ids[0]);
    for (let n = 2; n <= 11; n++) await open(n);
    assert.equal(reads.get(ids[0]), first, 'not read again while it is not looked at');
    const tenth = reads.get(ids[9]);
    await open(10);
    assert.equal(reads.get(ids[9]), tenth, 'a recent one is still in memory');
    await open(1);
    assert.ok(reads.get(ids[0]) > first, 'the oldest was let go and read again');
    assert.equal(await js("return $('#chat-timeline .ev.text').textContent.trim()"), 'Reply to: hello 1');
    assert.equal(await js("return $('#composer [data-input]').value"), 'unsent words', 'what was being written is still there');
    // A message that arrives for one that was let go is shown when it is opened again.
    await js(`await api.tasks.send(${JSON.stringify(ids[1])}, 'later words', [])`);
    await wait(`(await api.tasks.list()).find(t => t.id === ${JSON.stringify(ids[1])}).status === 'done'`);
    await js(`$('[data-session="${ids[1]}"] .session-open').click()`);
    await wait("all('#chat-timeline .ev.user .bubble').map(b => b.textContent).join() === 'hello 2,later words' && all('#chat-timeline .ev.text').length === 2");

    // ---- the page: going round the sessions and opening the small boxes leaves nothing behind
    const round = async () => {
      for (const n of [3, 4, 5]) {
        await open(n);
        await js(`const r = document.createRange(); r.selectNodeContents($('#chat-timeline .ev.text .md')); const s = getSelection(); s.removeAllRanges(); s.addRange(r)`);
        await wait("$('.ask-btn:not([hidden])')");
        await js("$('.ask-btn').click()");
        await wait("document.activeElement?.matches('.reply-box textarea')");
        await js("$('.reply-box textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
        await wait("!$('.reply-box')");
        // A menu, opened and closed.
        await js("$('#chat-timeline .ev.text').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 }))");
        await wait("$('.ws-menu')");
        await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
        await wait("!$('.ws-menu')");
      }
    };
    for (let i = 0; i < 3; i++) await round();   // caches fill up first
    const before = await counts();
    for (let i = 0; i < 12; i++) await round();
    const after = await counts();
    console.log('page before', before, 'after', after);
    assert.ok(after.listeners <= before.listeners + 12, `listeners grew from ${before.listeners} to ${after.listeners}`);
    assert.ok(after.nodes <= before.nodes * 1.15 + 200, `nodes grew from ${before.nodes} to ${after.nodes}`);
    assert.equal(await js("return all('.reply-box, .ws-menu, .ref-picker, .ask-btn').length"), 0);

    // ---- terminals: closed ones leave no process and no record
    const pids = [];
    for (let i = 0; i < 6; i++) {
      const info = await js("return api.terms.create({ kind: 'shell' })");
      pids.push(await js(`return (await api.terms.list()).length`));
      await js(`return api.terms.close(${JSON.stringify(info.id)})`);
    }
    await wait('(await api.terms.list()).length === 0');
    const { execFileSync } = require('node:child_process');
    const shells = () => execFileSync('ps', ['-axo', 'ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter((l) => l.trim().startsWith(`${process.pid} `) && /\/bin\/sh/.test(l));
    for (let i = 0; i < 60 && shells().length; i++) await sleep(100);
    assert.deepEqual(shells(), []);
    assert.deepEqual(errors, []);
    console.log('Long run: conversations let go and read again, a steady page, and no terminal left behind. Passed.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); app.exit(1); }));
});
require('../../src/main/main');
