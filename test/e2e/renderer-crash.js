// The window's page stops (a crash, or the system ends it for memory) while an agent works, with a draft
// and a terminal open. A fresh page takes over where things are. When it stops again soon after, a plain
// page says so and the window tries again later, or at once on Reload now. Temporary data, scripted
// agents, a plain shell, in the background. About a minute: one retry is waited for.
// Run: npx electron test/e2e/renderer-crash.js [--out=/tmp/olympus-renderer-crash]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-renderer-crash-'));
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'renderer-crash');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', tmp);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
});
const project = { id: 'p1', name: 'Corners', cwd: path.join(tmp, 'Corners'), sources: [], pinned: true };
fs.mkdirSync(project.cwd, { recursive: true });
fs.writeFileSync(path.join(tmp, 'projects.json'), JSON.stringify([project]));
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
  taskRoot: path.join(tmp, 'sessions'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');





const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
let liveMonitor;
process.env.SHELL = '/bin/sh';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', (e) => { if ((e.level ?? e.params?.level) === 'error') errors.push(e.message || e.params?.message); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await js(`return !!(${condition})`).catch(() => false)) return;
    throw Error('Timeout: ' + condition);
  };
  const shot = async (name) => { try { fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); } catch {} };
  const send = (text) => js(`const t = $('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }));
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  const { created } = require('../fixtures/fake-session');
  const gone = () => new Promise((r) => wc.once('render-process-gone', (_e, d) => r(d.reason)));
  const loaded = () => new Promise((r) => wc.once('did-finish-load', r));
  const crash = async () => { const g = gone(); wc.forcefullyCrashRenderer(); assert.equal(await g, 'killed'); };
  const page = () => js('return document.body.innerText');

  async function run() {
    await wait(`$('[data-project="p1"] [data-action=workspace]')`);
    await js(`$('[data-project="p1"] [data-action=workspace]').click()`);
    await wait(`$('#primary-group [data-ws=new]')`);
    await js(`$('#primary-group [data-ws=new]').click()`);
    await wait(`$('.add-menu [data-add=session]')`);
    await js(`$('.add-menu [data-add=session]').click()`);
    await wait(`$('#composer [data-input]')`);
    await send('work across a crash');
    await wait(`$('#chat-timeline .working')`);
    const s = created.at(-1);
    s.next(); await sleep(200);
    const id = (await js(`return (await api.tasks.list()).map(t => t.id)`))[0];
    // A draft for the next message, typed while it works.
    await js(`const t = $('#composer [data-input]'); t.focus(); t.value = 'a draft typed before the crash'; t.dispatchEvent(new Event('input', { bubbles: true }))`);
    await sleep(1500);
    // A terminal with output.
    await js(`$('#primary-group [data-ws=new]').click()`);
    await wait(`$('.add-menu [data-add=terminal]')`);
    await js(`$('.add-menu [data-add=terminal]').click()`);
    await wait(`(await api.terms.list()).length > 0`);
    const term = (await js(`return await api.terms.list()`))[0];
    await js(`api.terms.write(${JSON.stringify(term.id)}, 'echo MARK-$((6*7))\\n')`);
    await sleep(800);
    await js(`$('[data-session="${id}"] .session-open')?.click()`);
    await sleep(500);

    // ---- The page stops; the agent goes on while there is none.
    let next = loaded();
    await crash();
    s.next(); await sleep(50); s.next();
    await next;
    await wait(`$('[data-project="p1"]') && $('#composer [data-input]')`);
    await sleep(1000);
    const view = await js(`return { tabs: all('.ws-tab').map(t => t.dataset.key), selected: $('#session-list .session-row.selected')?.dataset.session, draft: $('#composer [data-input]').value, working: !!$('#chat-timeline .working') }`);
    assert.deepEqual(view, { tabs: ['chat:' + id, 'term:' + term.id], selected: id, draft: 'a draft typed before the crash', working: true });
    s.next(); s.next();
    await wait(`all('#chat-timeline .ev.text').some(e => e.textContent.includes('Split view works'))`);
    await js(`$('.ws-tab[data-key="term:${term.id}"] .ws-pick').click()`);
    await wait(`all('.xterm-rows').some(e => e.textContent.includes('MARK-42'))`);
    await js(`$('[data-session="${id}"] .session-open').click()`);

    // ---- Stopping again soon after: a plain page, and the window tries again in 30 seconds.
    await sleep(11000);   // more than ten seconds after the last fresh page: taken over at once
    next = loaded();
    await crash();
    await next;
    await wait(`$('[data-project="p1"]')`);
    next = loaded();
    await crash();
    await next;
    assert.match(await page(), /stopped twice in a row[\s\S]*tries again in 30 seconds[\s\S]*Reload now/);
    await shot('stopped');
    const t0 = Date.now();
    next = loaded();
    await next;
    // What was shown may be what stopped the window, and shown again at once it would stop it again, every
    // time: it comes back on a new session. The conversation and the terminal are still in their tabs.
    await wait(`$('[data-project="p1"]') && $('#composer [data-input]')`);
    const waited = (Date.now() - t0) / 1000;
    assert.ok(waited > 25 && waited < 40, `came back after ${waited} s`);
    await sleep(600);
    const plain = await js(`return { users: all('#chat-timeline .ev.user').length, tabs: all('.ws-tab').map(t => t.dataset.key).sort(), selected: $('#session-list .session-row.selected')?.dataset.session || null, said: $('#toast.show')?.textContent || '', address: location.search }`);
    assert.equal(plain.users, 0, 'the conversation that was shown is shown again at once');
    assert.equal(plain.selected, null);
    assert.ok(plain.tabs.includes('chat:' + id) && plain.tabs.includes('term:' + term.id), 'its tabs are kept: ' + plain.tabs);
    assert.match(plain.said, /stopped twice in a row.*did not open on what it showed before/);
    assert.equal(plain.address, '', 'a later reload is an ordinary one');
    assert.ok(wc.getURL().endsWith('index.html'));
    // One click, and it is there as it was.
    await js(`$('.ws-tab[data-key="chat:${id}"] .ws-pick').click()`);
    await wait(`$('#chat-timeline .ev.user') && $('#session-list .session-row.selected')?.dataset.session === ${JSON.stringify(id)}`);
    // At once again: a minute now. Reload now brings it back.
    next = loaded();
    await crash();
    await next;
    assert.match(await page(), /tries again in 1 minute/);
    next = loaded();
    const t1 = Date.now();
    await js(`document.querySelector('a[href="#reload"]').click()`);
    await next;
    assert.ok(Date.now() - t1 < 5000, 'Reload now');
    await wait(`$('[data-project="p1"]') && $('#composer [data-input]') && !$('#chat-timeline .ev.user')`);
    // ⌘R on that page (and the reload of a development copy) counts as Reload now.
    next = loaded();
    await crash();
    await next;
    assert.match(await page(), /stopped twice/);
    next = loaded();
    const t2 = Date.now();
    wc.reload();
    await next;   // the plain page again, which then asks for the app
    for (let i = 0; i < 50 && !wc.getURL().endsWith('index.html'); i++) await sleep(100);
    await wait(`$('[data-project="p1"]') && $('#composer [data-input]')`);
    assert.ok(Date.now() - t2 < 8000, 'a reload brings the app back');
    // An ordinary reload after that (the window has been well for a while) shows what was shown.
    await js(`$('.ws-tab[data-key="chat:${id}"] .ws-pick').click()`);
    await wait(`$('#chat-timeline .ev.user')`);
    await sleep(11000);
    next = loaded();
    wc.reload();
    await next;
    await wait(`$('[data-project="p1"]') && $('#chat-timeline .ev.user')`);
    // The window's own page still cannot be sent anywhere else.
    await js(`location.href = 'https://example.com/'`).catch(() => {});
    await sleep(500);
    assert.ok(await js(`return !!$('[data-project="p1"]')`), 'navigation stays blocked');
    assert.deepEqual([...new Set(errors)], []);
    console.log('Renderer crash: the page came back with its tabs, draft, working agent and terminal; repeated stops showed a plain page that retried later and on Reload now, and came back on a new session with the tabs kept.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); shot('failed').finally(() => app.exit(1)); }));
});
require('../../src/main/main');
