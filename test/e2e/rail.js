// One sidebar for every page: ⌘B and its switch close and open it on the sessions page, Notes,
// Artifacts, Live and Settings alike, and it stays as it was left after a reload.
// Run: npx electron test/e2e/rail.js --out=/tmp/rail
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LiveMonitor, Traffic } = require('../../src/main/live');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-rail-'));
const out = process.argv.find(s => s.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'rail');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', dir);
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex') });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  const errors = [];
  wc.setBackgroundThrottling(false);
  wc.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  const js = code => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)]; ${code} })()`);
  const wait = async (condition, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await js(`return !!(${condition})`)) return;
    throw Error('Timeout: ' + condition);
  };
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  const shot = async name => { await sleep(300); fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); };
  const key = async (k, code, vk) => {
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: k, code, modifiers: 4, windowsVirtualKeyCode: vk });
    await sleep(80);
  };
  const toggle = () => key('b', 'KeyB', 66);
  const inset = process.platform === 'darwin' ? 84 : 12;
  // The one switch: where it is, whether the sidebar shows, and whether anything covers either.
  const look = () => js(`const b = all('[data-ws=rail]'), r = b[0].getBoundingClientRect();
    return { count: b.length, rail: !!$('#rail').offsetWidth, x: Math.round(r.left), center: r.top + r.height / 2,
      host: b[0].parentElement.id || b[0].parentElement.className, top: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-ws=rail]') === b[0],
      expanded: b[0].getAttribute('aria-expanded'), saved: localStorage.getItem('olympus.rail') }`);
  const closedOn = async (page, host) => {
    const s = await look();
    assert.deepEqual([s.count, s.rail, s.expanded, s.saved, s.top], [1, false, 'false', 'closed', true], page + ' ' + JSON.stringify(s));
    assert.ok(s.host.includes(host), page + ' ' + s.host);
    assert.equal(s.x, inset, page);
    assert.ok(Math.abs(s.center - 26) <= 1, page + ' ' + s.center);
  };
  // What is at the top left of the page starts after the switch.
  const clear = selector => js(`const b = $('[data-ws=rail]').getBoundingClientRect(), first = [...$('${selector}').children].find(c => c.offsetWidth && !c.matches('[data-ws=rail]'));
    return first.getBoundingClientRect().left >= b.right + 4`);

  async function run() {
    wc.debugger.attach('1.3');
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await wait("$('#composer textarea') || $('.draft-editor textarea')");
    let s = await look();
    assert.deepEqual([s.rail, s.host, s.expanded], [true, 'library-head', 'true']);

    // On the sessions page, as before: the switch goes to the first group's header.
    await toggle();
    await wait("!$('#rail').offsetWidth");
    await closedOn('sessions', 'ws-head');

    // Notes: closed there too, and ⌘B works in place without leaving the page.
    await key('2', 'Digit2', 50);
    await wait("$('#view-notes.active')");
    await closedOn('notes', 'rail-float');
    assert.ok(await clear('.notes-side header'), 'the notes list header makes room');
    await shot('notes-closed');
    await toggle();
    await wait("$('#rail').offsetWidth && $('#view-notes.active')");
    s = await look();
    assert.deepEqual([s.host, s.expanded, s.saved], ['library-head', 'true', 'open']);
    assert.equal(await js("return $('#rail-float').hidden"), true);
    await js("$('[data-ws=rail]').click()");
    await wait("!$('#rail').offsetWidth");
    await closedOn('notes, by its switch', 'rail-float');

    // Artifacts, Live and Settings.
    await key('3', 'Digit3', 51);
    await wait("$('#view-artifacts.active')");
    await closedOn('artifacts', 'rail-float');
    assert.ok(await clear('.art-index header'), 'the artifacts header makes room');
    await shot('artifacts-closed');
    await key('5', 'Digit5', 53);
    await wait("$('#view-live.active')");
    await closedOn('live', 'rail-float');
    await shot('live-closed');
    await key(',', 'Comma', 188);
    await wait("$('#view-settings.active')");
    await closedOn('settings', 'rail-float');
    await shot('settings-closed');

    // As it was left, after a reload; ⌘K opens it to search sessions.
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload(); await loaded;
    await wait("$('#composer textarea') || $('.draft-editor textarea')");
    await wait("!$('#rail').offsetWidth");
    await closedOn('sessions after a reload', 'ws-head');
    await key('k', 'KeyK', 75);
    await wait("$('#rail').offsetWidth && document.activeElement === $('#session-search')");
    s = await look();
    assert.deepEqual([s.host, s.saved], ['library-head', 'open']);
    assert.deepEqual(errors, []);
    console.log('The sidebar closes and opens the same way on every page, and keeps its state.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), async err => { console.error(err); console.error('PAGE', errors); await shot('failure').catch(() => {}); app.exit(1); }));
});
require('../../src/main/main');
