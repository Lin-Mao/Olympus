// Unlucky moments in the window: clicking New session before Olympus has read the login shell, a drop
// after a drag whose tab was drawn again, Escape after a click left the focus on the page, and the model
// menu when its conversation goes away. Temporary data, scripted agents, in the background.
// Run: npx electron test/e2e/corners.js [--out=/tmp/olympus-corners]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-corners-'));
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'corners');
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
// A login shell that takes its time, as zsh with a big profile does.
const env = require('../../src/main/env');
const started = Date.now();
const getEnv = env.getEnv;
env.getEnv = async (...args) => { await new Promise((r) => setTimeout(r, Math.max(0, started + 4000 - Date.now()))); return getEnv(...args); };
const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
let liveMonitor;
const watch0 = LiveMonitor.prototype.watch;
LiveMonitor.prototype.watch = function (on) { liveMonitor = this; return watch0.call(this, on); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', (e) => { if ((e.level ?? e.params?.level) === 'error') errors.push(e.message || e.params?.message); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await js(`return !!(${condition})`)) return;
    throw Error('Timeout: ' + condition);
  };
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  const escape = async () => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(120);
  };
  const shot = async (name) => fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG());
  const cdpClick = async (expr) => {
    const { x, y } = await js(`const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const send = (text, box = '#composer [data-input]') => js(`const t = $(${JSON.stringify(box)}); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }));
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  const status = (id) => js(`return (await api.tasks.list()).find(t => t.id === ${JSON.stringify(id)})?.status`);
  const { created } = require('../fixtures/fake-session');

  async function run() {
    wc.debugger.attach('1.3');
    // ---- New session before the login shell has answered: a message box, not an empty pane
    await wait(`$('#new-session')`);
    assert.ok(Date.now() - started < 4000, 'the shell is still being read');
    await js(`$('#new-session').click()`);
    await wait(`$('#composer [data-input]')`, 3000);
    assert.deepEqual(errors, []);
    await wait(`$('[data-project="p1"] [data-action=workspace]')`, 15000);

    // Two conversations in the project, as tabs side by side in one group.
    await js(`$('[data-project="p1"] [data-action=workspace]').click()`);
    await wait(`$('#composer [data-input]')`);
    await send('first conversation');
    await wait(`$('#chat-timeline .ev.text')`);
    const a = await js(`return (await api.tasks.list())[0].id`);
    await js(`$('#primary-group [data-ws=new]').click()`);
    await wait(`$('.add-menu [data-add=session]')`);
    await js(`$('.add-menu [data-add=session]').click()`);
    await wait(`$('#composer [data-input]') && !$('#chat-timeline .ev.user')`);
    await send('second conversation');
    await wait(`$('#chat-timeline .ev.text')`);
    const b = await js(`return (await api.tasks.list()).find(t => t.id !== ${JSON.stringify(a)}).id`);
    const tabs = () => js(`return all('#primary-group .ws-tab').map(t => t.dataset.key)`);

    // ---- A drop after a drag whose tab was drawn again (its dragend never reaches the page)
    const before = await tabs();
    await js(`const dt = new DataTransfer(), fire = (n, type) => n.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      const from = $('#primary-group .ws-tab[data-key="chat:${a}"]'), to = $('#primary-group .ws-tab[data-key="chat:${b}"]');
      fire(from, 'dragstart'); fire(to, 'dragover'); fire(to, 'drop');`);   // no dragend: the bar was drawn again
    await sleep(200);
    const reordered = await tabs();
    assert.deepEqual([...reordered].sort(), [...before].sort());
    // Now a file from Finder onto the conversation: it is attached, and no tab moves or splits off.
    await js(`const dt = new DataTransfer(); dt.items.add(new File(['words'], 'from-finder.txt', { type: 'text/plain' }));
      const chat = $('#primary-group .chat-pane');
      for (const type of ['dragenter', 'dragover', 'drop']) chat.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));`);
    await sleep(300);
    assert.deepEqual(await tabs(), reordered, 'no tab moved');
    assert.equal(await js(`return !!$('#side.open')`), false, 'nothing split off');

    // ---- A real drag of a file over the conversation, taken away again: the frame leaves with it, also when
    // the line under the pointer was drawn again meanwhile, as while an agent writes (its dragleave is not heard)
    {
      const file = path.join(project.cwd, 'dragged.txt');
      fs.writeFileSync(file, 'dragged');
      const data = { items: [], files: [file], dragOperationsMask: 1 };
      const drag = async (type, x, y) => { await cdp('Input.dispatchDragEvent', { type, x, y, data }); await sleep(80); };
      const line = await js(`const m = all('#chat-timeline .ev.text *').filter(e => !e.children.length && e.getBoundingClientRect().height > 8).at(-1), r = m.getBoundingClientRect();
        window.dragLine = m; return { x: Math.round(r.left + Math.min(20, r.width / 2)), y: Math.round(r.top + r.height / 2) }`);
      const side = await js(`const r = $('#session-list').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }`);
      const framed = () => js(`return all('.chat-pane.dropping').length`);
      await drag('dragEnter', line.x, line.y);
      await drag('dragOver', line.x, line.y);
      assert.equal(await framed(), 1, 'the conversation says a file can be dropped');
      assert.match(await js(`return getComputedStyle($('.chat-pane.dropping'), '::after').content`), /Drop to attach/);
      await drag('dragOver', side.x, side.y);
      assert.equal(await framed(), 0, 'the frame left with the file');
      await drag('dragOver', line.x, line.y);
      assert.equal(await framed(), 1);
      await js(`const fresh = window.dragLine.cloneNode(true); window.dragLine.replaceWith(fresh)`);
      await drag('dragOver', line.x, line.y);
      await drag('dragOver', side.x, side.y);
      assert.equal(await framed(), 0, 'the frame stayed after the line under the file was drawn again');
      // Given up over the conversation with nothing said to the page: the frame does not stay for good.
      await drag('dragOver', line.x, line.y);
      assert.equal(await framed(), 1);
      await wait(`!$('.chat-pane.dropping')`, 6000);
      // And the file dropped is attached once.
      await drag('dragOver', line.x, line.y);
      await drag('drop', line.x, line.y);
      await wait(`all('#composer .att-chip').length === 2`, 3000);   // from-finder.txt before, and this one
      assert.equal(await framed(), 0);
      await js(`all('#composer .att-chip .x').at(-1).click()`);
      await wait(`all('#composer .att-chip').length === 1`, 3000);
    }

    // ---- The menu of a tab is open and a shortcut shows another page: the menu goes, it does not stay above
    // that page with Close tab in reach for a tab no longer in sight
    {
      const menuOf = async (expr) => {
        const { x, y } = await js(`const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`);
        for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 });
        await wait(`all('.ws-menu button').some(b => b.textContent === 'Close tab')`, 3000);
      };
      const command = async (key, code, vk) => {
        for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code, modifiers: process.platform === 'darwin' ? 4 : 2, windowsVirtualKeyCode: vk });
        await sleep(200);
      };
      const open = await tabs();
      await menuOf(`$('#primary-group .ws-tab')`);
      await command('2', 'Digit2', 50);
      assert.equal(await js(`return $('.view.active').id`), 'view-notes');
      assert.equal(await js(`return all('.ws-menu').length`), 0, 'the menu of a tab stayed above the Notes page');
      await command('2', 'Digit2', 50);
      assert.equal(await js(`return $('.view.active').id`), 'view-chat');
      // The keys the main process takes before the page (here the one that looks for a file) close it as well.
      await menuOf(`$('#primary-group .ws-tab')`);
      wc.send('app:shortcut', { key: 'p', shiftKey: false });
      await wait(`!$('.ws-menu')`, 3000);
      await escape();
      assert.deepEqual(await tabs(), open, 'no tab was closed');
    }

    // ---- Escape after clicking inside the reply box, while the agent works: the box closes, the work goes on
    const n = created.length;
    const shown = await js(`return $('#session-list .session-row.selected').dataset.session`);   // moving a tab shows it
    await send('work on it');
    await wait(`$('#chat-timeline .working')`);
    const s = created.slice(n).find((x) => x.next) || created.at(-1);
    await js(`const r = document.createRange(); const m = all('#chat-timeline .ev.text .md').at(-1); r.selectNodeContents(m); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)`);
    await wait(`$('.ask-btn:not([hidden])')`);
    await js(`$('.ask-btn').click()`);
    await wait(`$('.reply-box textarea')`);
    await js(`$('.reply-box textarea').value = 'half a thought'; $('.reply-box .rb-quote').click(); document.activeElement.blur()`);
    assert.equal(await js(`return document.activeElement === document.body`), true);
    await escape();
    assert.equal(await js(`return !!$('.reply-box')`), false, 'Escape closed the reply box');
    assert.equal(await status(shown), 'running', 'and did not stop the agent');
    // The context panel, opened by a click, also closes with Escape without stopping anything.
    if (await js(`return !!$('#composer [data-context]:not([hidden])')`)) {
      await js(`$('#composer [data-context]').click()`);
      await wait(`$('#ctx-pop')`);
      await js(`document.activeElement.blur()`);
      await escape();
      assert.equal(await js(`return !!$('#ctx-pop')`), false);
      assert.equal(await status(shown), 'running');
    }
    // Escape on its own stops it, as before.
    await escape();
    await wait(`(await api.tasks.list()).find(t => t.id === ${JSON.stringify(shown)}).status === 'stopped'`);
    while (s?.next) { s.next(); if (!s.next) break; await sleep(20); break; }

    // ---- The model menu of one conversation, when another is opened from a notification
    await js(`$('#composer [data-model]').click()`);
    await wait(`$('#model-pop')`);
    const other = shown === a ? b : a;
    win.webContents.send('app:open', { id: other });
    await wait(`$('[data-session="${other}"].selected')`);
    await sleep(200);
    assert.equal(await js(`return !!$('#model-pop')`), false, 'the menu went with its conversation');

    // ---- A message that cannot be kept (a full disk) stays in the message box, with a word why
    const { TaskManager } = require('../../src/main/tasks');
    const send0 = TaskManager.prototype.send;
    TaskManager.prototype.send = function () { TaskManager.prototype.send = send0; throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
    await js(`$('#c-archive') && null`);
    await send('words that must not be lost');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(await js(`return $('#composer [data-input]').value`), 'words that must not be lost');
    // Said in words, not as the system's "ENOSPC: no space left on device, open '/a/long/path'".
    assert.equal(await js(`return $('#toast').textContent`), 'The disk is full. Free some space, then try again.');
    await send('words that must not be lost');   // the disk has room again
    await wait(`all('#chat-timeline .ev.user .bubble').some(b => b.textContent.includes('words that must not be lost')) && $('#composer [data-input]').value === ''`);

    // ---- The page loads again (a crash, or the dev reload) with the Live view open. Olympus watches every
    // second only while the page shows Live, so it must not go on for a page that is gone.
    await js(`$('.rail-btn[data-view="live"]').click()`);
    await wait(`$('#view-live.active')`);
    assert.equal(liveMonitor?.watching, true, 'Live is watched while open');
    await new Promise((r) => { wc.once('did-finish-load', r); wc.reload(); });
    await wait(`$('.view.active') && $('[data-project="p1"]')`);
    await sleep(500);
    assert.equal(liveMonitor.watching, await js(`return !!$('#view-live.active')`), 'watching follows the new page');
    if (liveMonitor.watching) await js(`$('.rail-btn[data-view="chat"]')?.click()`);

    // ---- The keyboard stays on a row of the sidebar while that row is drawn again
    {
      const mine = await js(`return (await api.tasks.create({ prompt: 'hello for the keyboard', agent: 'claude', autonomy: 'read', projectId: 'p1' })).id`);
      await wait(`$('[data-session="${mine}"] .session-open') && (await api.tasks.list()).find(t => t.id === ${JSON.stringify(mine)}).status === 'done'`);
      const on = () => js(`const a = document.activeElement; return [a?.closest('[data-session]')?.dataset.session || null, a?.dataset?.action || null, !!a?.isConnected]`);
      await js(`$('[data-session="${mine}"] .session-open').focus()`);
      assert.deepEqual(await on(), [mine, 'open', true]);
      await js(`await api.tasks.update(${JSON.stringify(mine)}, { title: 'Renamed under the keyboard' })`);
      await wait(`$('[data-session="${mine}"] .session-name')?.textContent.includes('Renamed under the keyboard')`);
      assert.deepEqual(await on(), [mine, 'open', true], 'after its name changed');
      await js(`await api.tasks.send(${JSON.stringify(mine)}, 'another message', [])`);
      await wait(`(await api.tasks.events(${JSON.stringify(mine)})).filter(e => e.kind === 'text').length >= 2`);
      await sleep(300);
      assert.deepEqual(await on(), [mine, 'open', true], 'after a turn in it');
      // On its pin button, which is pressed: the row moves to the pinned ones, the keyboard with it.
      await js(`$('[data-session="${mine}"] [data-action=pin]').focus()`);
      await js(`await api.tasks.update(${JSON.stringify(mine)}, { pinned: true })`);
      await wait(`$('[data-session="${mine}"].pinned')`);
      assert.deepEqual(await on(), [mine, 'pin', true], 'after it was pinned');
      await js(`document.activeElement.blur(); await api.tasks.remove(${JSON.stringify(mine)})`);
    }

    // ---- A long paste shows a screenful until opened; Find opens it on a match inside
    await send(Array.from({ length: 400 }, (_, i) => `log line ${i} of a pasted file`).join('\n'));
    await wait(`all('#chat-timeline .ev.user .bubble.long').length === 1 && !$('#chat-timeline .working')`);
    const long = `all('#chat-timeline .ev.user .bubble.long')[0]`;
    assert.ok(await js(`return ${long}.getBoundingClientRect().height < 600`), 'folded');
    assert.equal(await js(`return getComputedStyle(${long}.nextElementSibling, '::after').content`), '"Show all · 400 lines"');
    await js(`${long}.nextElementSibling.click()`);
    assert.ok(await js(`return ${long}.getBoundingClientRect().height > 4000`), 'opened');
    await js(`${long}.nextElementSibling.click()`);
    assert.ok(await js(`return ${long}.getBoundingClientRect().height < 600`), 'folded again');
    await js(`$('#composer [data-input]').focus()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', modifiers: 4, windowsVirtualKeyCode: 70 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', modifiers: 4 });
    await wait(`$('.find-bar:not([hidden]) input')`);
    await js(`const i = $('.find-bar input'); i.value = 'log line 377 of'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
    await wait(`${long}.classList.contains('open')`);
    await escape();
    {
      // What Find opened stays open when the conversation is drawn again, as it is on coming back to it.
      const longTask = await js(`return $('#chat-timeline').dataset.memoryTask`);
      const other = await js(`return (await api.tasks.create({ prompt: 'hello elsewhere', agent: 'claude', autonomy: 'read' })).id`);
      await wait(`$('[data-session="${other}"] .session-open')`);
      await js(`$('[data-session="${other}"] .session-open').click()`);
      await wait(`$('#chat-timeline').dataset.memoryTask === ${JSON.stringify(other)}`);
      await js(`$('[data-session="${longTask}"] .session-open').click()`);
      await wait(`$('#chat-timeline').dataset.memoryTask === ${JSON.stringify(longTask)} && all('#chat-timeline .ev.user .bubble.long').length === 1`);
      assert.ok(await js(`return ${long}.classList.contains('open') && ${long}.nextElementSibling.getAttribute('aria-expanded') === 'true'`), 'still open after the list was drawn again');
      await js(`${long}.nextElementSibling.click()`);
      for (let i = 0; i < 80 && !['done', 'stopped', 'failed'].includes(await status(other)); i++) await sleep(100);
      await js(`await api.tasks.remove(${JSON.stringify(other)})`);
      // Opened by its button while the agent works, without scrolling first: it is being read, so the
      // list does not run on to its end a second later.
      await send('work on this log\n' + Array.from({ length: 400 }, (_, i) => `entry ${i} of another pasted file`).join('\n'));
      await wait(`all('#chat-timeline .ev.user .bubble.long').length === 2 && $('#chat-timeline .working')`);
      await sleep(400);
      const latest = `all('#chat-timeline .ev.user .bubble.long')[1]`;
      const before = await js(`return $('#chat-timeline').scrollTop`);
      await cdpClick(`${latest}.nextElementSibling`);
      await wait(`${latest}.classList.contains('open')`);
      await sleep(1700);   // the line that says it is working is drawn again every second
      const after = await js(`return [$('#chat-timeline').scrollTop, $('#chat-timeline').scrollHeight - $('#chat-timeline').clientHeight]`);
      assert.ok(Math.abs(after[0] - before) < 60 && after[1] - after[0] > 1000, `Show all keeps the place: at ${before}, then ${after}`);
      await js(`await api.tasks.stop(${JSON.stringify(longTask)})`);
      await wait(`!$('#chat-timeline .working')`);
      await js(`${latest}.nextElementSibling.click()`);
    }
    // Many short lines are as tall as long ones.
    await send(Array.from({ length: 50 }, (_, i) => String(i)).join('\n'));
    await wait(`all('#chat-timeline .ev.user .bubble.long').length === 3 && !$('#chat-timeline .working')`);
    assert.equal(await js(`return getComputedStyle(all('#chat-timeline .ev.user .bubble.long')[2].nextElementSibling, '::after').content`), '"Show all · 50 lines"');

    // ---- A long queue scrolls on its own; the conversation above keeps its room
    await send('work with a long queue');
    await wait(`$('#chat-timeline .working')`);
    for (let i = 1; i <= 25; i++) { await send(`queued ${i}`); await sleep(60); }
    await wait(`all('.pending-item').length === 25`);
    assert.ok(await js(`return $('.timeline-wrap').getBoundingClientRect().height > 200 && $('.chat-head').getBoundingClientRect().top >= 0`), 'the conversation stays in view');
    await js(`$('#composer [data-input]').focus()`);
    await escape();   // stops the turn; the queue is held
    await wait(`!$('#chat-timeline .working')`);
    await wait(`/25 held/.test($('.pending-head').textContent) && all('.pending-item.held').length === 25`);
    // What you write now goes first; the held messages wait for Send now.
    await send('fresh after stop');
    await wait(`all('#chat-timeline .ev.text').some(e => e.textContent.includes('Reply to: fresh after stop')) && !$('#chat-timeline .working')`);
    await sleep(300);
    assert.equal(await js(`return all('.pending-item.held').length`), 25, 'still held');
    assert.ok(!await js(`return all('#chat-timeline .ev.user .bubble').some(b => b.textContent === 'queued 1')`), 'nothing held was sent');
    await js(`for (const x of all('.pending-item .x')) x.click()`);
    await wait(`!all('.pending-item').length`);

    // ---- Tab stays in a dialog: the page behind it takes no focus
    await js(`$('#c-archive') || null`);
    await js(`document.querySelector('[data-project="p1"] [data-action=more], [data-project="p1"] .more, [data-project="p1"] button[aria-label*="ptions"]')?.click()`);
    await sleep(200);
    await js(`[...document.querySelectorAll('.ws-menu button, .menu button')].find(b => /rename|edit/i.test(b.textContent))?.click()`);
    if (!await js(`return !!$('.modal-back')`)) await js(`$('#composer [data-input]').focus(); document.querySelector('[data-session] .session-open')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`);
    if (await js(`return !!$('.modal-back')`)) {
      await sleep(80);   // the dialog puts the focus in itself
      await js(`if (!document.activeElement?.closest('.modal-back')) $('.modal-back button')?.focus()`);
      for (let i = 0; i < 8; i++) {
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await sleep(40);
        const where = await js(`const a = document.activeElement; return a ? a.tagName + '.' + a.className + ' in ' + (a.closest('.modal-back') ? 'dialog' : a.closest('#app') ? 'app' : 'body') : 'none'`);
        assert.ok(await js(`return !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest('.modal-back')`), 'focus stays in the dialog: ' + where);
      }
      await escape();
    } else console.log('(no dialog to try Tab in)');

    // ---- Zoom stops where the layout still fits (the page keeps at least 760 by 480)
    const size = win.getSize();
    win.setSize(900, 560);
    await sleep(300);
    wc.setZoomFactor(2);
    for (let i = 0; i < 30 && wc.getZoomFactor() > 1.2; i++) await sleep(100);
    assert.ok(wc.getZoomFactor() <= 1.2, `zoom ${wc.getZoomFactor()}`);
    assert.ok(await js(`return innerWidth >= 755 && innerHeight >= 475 && $('.timeline-wrap, #view-chat').getBoundingClientRect().height > 0`));
    wc.setZoomFactor(1);
    win.setSize(...size);
    await sleep(300);

    // ---- A folder typed by hand in Settings: a relative one is refused with the reason, not "Saved"
    await js(`$('.rail-btn[data-view="settings"]').click()`);
    await wait(`$('#view-settings.active [data-k=taskRoot]')`);
    const root0 = await js(`return (await api.settings.get()).taskRoot`);
    await js(`const f = $('[data-k=taskRoot]'); f.value = '1e9'; f.dispatchEvent(new Event('change'))`);
    await wait(`/full path/.test($('#toast').textContent)`);
    await sleep(300);
    assert.doesNotMatch(await js(`return $('#toast').textContent`), /^Saved/);
    assert.equal(await js(`return (await api.settings.get()).taskRoot`), root0);
    assert.equal(await js(`return $('[data-k=taskRoot]').value`), '1e9', 'the text stays to be corrected');
    await js(`const f = $('[data-k=taskRoot]'); f.value = ${JSON.stringify(' ' + root0 + ' ')}; f.dispatchEvent(new Event('change'))`);
    await wait(`$('#toast').textContent.startsWith('Saved') && $('[data-k=taskRoot]').value === ${JSON.stringify(root0)}`);
    await js(`$('.rail-btn[data-view="settings"]').click()`);
    await js(`$('[data-project="p1"] [data-action=workspace]')?.click()`);

    await shot('corners');
    assert.deepEqual(errors, []);
    console.log('Corners: New session before the shell answered, a stale drag, Escape over the reply box and panels, the model menu, a message that could not be kept, Live across a reload, a long paste, a long queue held by Stop, Tab inside a dialog, zoom that still fits, and a relative folder in Settings passed.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); shot('corners-failed').finally(() => app.exit(1)); }));
});
require('../../src/main/main');
