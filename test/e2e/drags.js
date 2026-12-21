// Real drags, sent through the debugging port as the system sends them (events made in the page do not
// go the same way): a project moved in the sidebar, a tab moved in its bar, a note moved into a group,
// files from Finder over each part of the window, and drags given up after what was dragged was drawn
// again, whose end the page never hears. Temporary data, scripted agents, in the background.
// Run: npx electron test/e2e/drags.js
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'olympus-drags-'));
app.setPath('userData', tmp);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
});
const projects = ['One', 'Two'].map((name, i) => ({ id: 'p' + (i + 1), name, cwd: path.join(tmp, name), sources: [], pinned: true }));
for (const p of projects) fs.mkdirSync(p.cwd, { recursive: true });
fs.writeFileSync(path.join(tmp, 'projects.json'), JSON.stringify(projects));
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
  taskRoot: path.join(tmp, 'sessions'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
const file = path.join(projects[0].cwd, 'from finder.txt');
fs.writeFileSync(file, 'words');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const opened = [];
shell.openExternal = async (u) => { opened.push(String(u)); };
shell.openPath = async (p) => { opened.push(String(p)); return ''; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [], left = [];
  wc.on('console-message', (e) => { if ((e.level ?? e.params?.level) === 'error') errors.push(e.message || e.params?.message); });
  wc.on('will-navigate', (_e2, url) => left.push(url));
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await js(`return !!(${condition})`)) return;
    throw Error('Timeout: ' + condition);
  };
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  let carried = null, drags = 0;
  // Where on the element: the middle, or a few pixels inside one edge.
  const at = (expr, edge) => js(`const r = (${expr}).getBoundingClientRect();
    return { x: Math.round(${edge === 'left' ? 'r.left + 4' : edge === 'right' ? 'r.right - 4' : 'r.left + r.width / 2'}), y: Math.round(${edge === 'top' ? 'r.top + 3' : edge === 'bottom' ? 'r.bottom - 3' : 'r.top + r.height / 2'}) }`);
  const mouse = (type, p) => cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  // Press on it and move until the page starts a drag. Gives what is carried.
  const pick = async (expr) => {
    const from = await at(expr);
    carried = null;
    await mouse('mousePressed', from);
    for (let i = 1; i <= 8 && !carried; i++) { await mouse('mouseMoved', { x: from.x + i * 4, y: from.y + i * 2 }); await sleep(60); }
    for (let i = 0; i < 30 && !carried; i++) await sleep(50);
    assert.ok(carried, 'no drag began on ' + expr);
    drags++;
    return carried;
  };
  const over = async (p, data) => {
    for (const type of ['dragEnter', 'dragOver']) { await cdp('Input.dispatchDragEvent', { type, x: p.x, y: p.y, data }); await sleep(70); }
  };
  const drop = async (p, data) => {
    await over(p, data);
    await cdp('Input.dispatchDragEvent', { type: 'drop', x: p.x, y: p.y, data });
    await mouse('mouseReleased', p);
    await sleep(300);
  };
  // Let go where nothing takes it.
  const giveUp = async (p, data) => {
    await over(p, data);
    await cdp('Input.dispatchDragEvent', { type: 'dragCancel', x: p.x, y: p.y, data });
    await mouse('mouseReleased', p);
    await sleep(300);
  };
  const fromFinder = { items: [], files: [file], dragOperationsMask: 1 };
  // As when the list is drawn again while something from it is in the air: the same row, a new element.
  const redraw = (expr) => js(`const old = ${expr}, fresh = old.cloneNode(true); fresh.classList.remove('dragging'); old.replaceWith(fresh)`);
  const send = (text) => js(`const t = $('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }));
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);

  async function run() {
    wc.debugger.attach('1.3');
    wc.debugger.on('message', (_e2, method, params) => { if (method === 'Input.dragIntercepted') carried = params.data; });
    await cdp('Input.setInterceptDrags', { enabled: true });
    await wait(`all('#session-list .project-block').length === 2`, 20000);
    const order = () => js(`return all('#session-list .project-block').map(b => b.dataset.project)`);
    const lines = () => js(`return all('#session-list .drop-before, #session-list .drop-after').length`);
    const block = (id) => `$('#session-list [data-project="${id}"]')`;

    // ---- A project dragged below the other: it moves, and stays moved
    assert.deepEqual(await order(), ['p1', 'p2']);
    let data = await pick(`${block('p1')}.querySelector('.project-name')`);
    assert.deepEqual(data.items.map((i) => i.mimeType), ['application/x-olympus-project']);
    await over(await at(block('p2'), 'bottom'), data);
    assert.equal(await lines(), 1, 'a line shows where it would go');
    await drop(await at(block('p2'), 'bottom'), data);
    assert.deepEqual(await order(), ['p2', 'p1']);
    assert.deepEqual(await js(`return (await api.projects.list()).sort((x, y) => x.order - y.order).map(p => p.id)`), ['p2', 'p1'], 'kept');
    assert.equal(await lines(), 0);
    assert.equal(await js(`return all('.project-block.dragging').length`), 0);

    // ---- A file from Finder over the sidebar: no line, and dropped there nothing happens
    await over(await at(block('p1'), 'bottom'), fromFinder);
    assert.equal(await lines(), 0);
    await drop(await at(block('p1'), 'bottom'), fromFinder);
    assert.deepEqual(await order(), ['p2', 'p1']);
    assert.deepEqual(left, [], 'the window went to the file');

    // ---- A project picked up, its block drawn again meanwhile, and let go over the conversation.
    // Its dragend goes to the old block. A file from Finder dropped on the sidebar then must not move it.
    data = await pick(`${block('p2')}.querySelector('.project-name')`);
    await over(await at(block('p1')), data);
    await redraw(block('p2'));
    await giveUp(await at(`$('.chat-pane')`), data);
    await over(await at(block('p1'), 'bottom'), fromFinder);
    assert.equal(await lines(), 0, 'a file from Finder is taken for the project that was dragged before');
    await drop(await at(block('p1'), 'bottom'), fromFinder);
    assert.deepEqual(await order(), ['p2', 'p1'], 'a file from Finder moved a project');

    // ---- Tabs: the second conversation dragged onto the first comes before it
    await js(`${block('p1')}.querySelector('[data-action=workspace]').click()`);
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
    const tab = (id) => `$('#primary-group .ws-tab[data-key="chat:${id}"]')`;
    assert.deepEqual(await tabs(), [`chat:${a}`, `chat:${b}`]);
    data = await pick(tab(b));
    await drop(await at(tab(a)), data);
    assert.deepEqual(await tabs(), [`chat:${b}`, `chat:${a}`]);
    assert.equal(await js(`return all('.ws-over').length`), 0);
    // A tab picked up, the bar drawn again, let go outside. A file from Finder then is attached, and moves no tab.
    data = await pick(tab(a));
    await redraw(tab(a));
    await giveUp(await at(`$('#session-list')`), data);
    await drop(await at(`$('#primary-group .chat-pane')`), fromFinder);
    await wait(`all('#composer .att-chip').length === 1`, 3000);
    assert.deepEqual(await tabs(), [`chat:${b}`, `chat:${a}`], 'a file from Finder moved a tab');
    assert.equal(await js(`return !!$('#side.open')`), false, 'nothing split off');
    assert.equal(await js(`return all('.chat-pane.dropping, .ws-over').length`), 0);
    await js(`$('#composer .att-chip .x').click()`);

    // ---- Notes: a note dragged into a group goes there
    const group = (await js(`return await api.notes.saveGroup(null, 'Reading')`));
    const gid = group?.id || (await js(`return (await api.notes.catalog()).groups?.find(g => g.name === 'Reading')?.id`));
    assert.ok(gid, 'the group was made');
    const ids = [];
    // With a word in each: a new note left empty is not kept.
    for (const title of ['Alpha', 'Beta', 'Gamma']) ids.push(await js(`const id = await api.notes.create(null, ${JSON.stringify(title)}, null); await api.notes.write(id, 'words\\n', null); return id`));
    await js(`$('.rail-btn[data-view=notes]').click()`);
    const row = (id) => `$('.note-row[data-note="${id}"]')`;
    const section = `$('[data-group="${gid}"]')`;
    await wait(`${row(ids[0])} && ${row(ids[2])} && ${section}`);
    const groupOf = (id) => js(`return (await api.notes.list()).find(n => n.id === ${JSON.stringify(id)})?.groupId || null`);
    const marks = () => js(`return all('.note-drop, .note-before, .note-after').length`);
    // Only a note already in a group can be dragged: put Alpha and Beta in one first.
    const other = (await js(`return await api.notes.saveGroup(null, 'Writing')`));
    const oid = other?.id || (await js(`return (await api.notes.catalog()).groups?.find(g => g.name === 'Writing')?.id`));
    for (const id of ids.slice(0, 2)) await js(`await api.notes.moveToGroup(${JSON.stringify(id)}, ${JSON.stringify(oid)})`);
    await wait(`${row(ids[0])}?.draggable && ${row(ids[1])}?.draggable`);
    data = await pick(row(ids[0]));
    await over(await at(section), data);
    assert.equal(await marks(), 1, 'the group shows it would take the note');
    await drop(await at(section), data);
    assert.equal(await groupOf(ids[0]), gid);
    assert.equal(await marks(), 0);
    // A note picked up, the list drawn again, let go outside. A file from Finder over the group then
    // marks nothing, and dropped there moves no note.
    await wait(`${row(ids[1])}?.draggable`);
    data = await pick(row(ids[1]));
    await redraw(row(ids[1]));
    await giveUp(await at(`$('.rail-btn[data-view=settings]')`), data);
    await over(await at(section), fromFinder);
    assert.equal(await marks(), 0, 'a file from Finder is taken for the note that was dragged before');
    await drop(await at(section), fromFinder);
    assert.equal(await groupOf(ids[1]), oid, 'a file from Finder moved a note');

    // ---- Note tabs: one picked up, the bar drawn again, let go outside. A note row dragged over the bar
    // then is not taken for that tab.
    for (const id of ids) {
      await wait(row(id), 3000);
      await js(`${row(id)}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      await wait(`$('.note-tab[data-tab-note="${id}"]:not(.temporary)')`);
    }
    const noteTabs = () => js(`return all('.note-tab').map(t => t.dataset.tabNote)`);
    const noteTab = (id) => `$('.note-tab[data-tab-note="${id}"]')`;
    const opened0 = await noteTabs();
    assert.equal(opened0.length, 3);
    data = await pick(noteTab(opened0[2]));
    await drop(await at(noteTab(opened0[0]), 'left'), data);
    const moved = await noteTabs();
    assert.deepEqual(moved, [opened0[2], opened0[0], opened0[1]], 'a tab dragged to the front');
    data = await pick(noteTab(moved[2]));
    await redraw(noteTab(moved[2]));
    await giveUp(await at(`$('.rail-btn[data-view=settings]')`), data);
    data = await pick(row(ids[0]));
    await over(await at(noteTab(moved[0]), 'left'), data);
    assert.equal(await js(`return all('.note-tab.before, .note-tab.after').length`), 0, 'a note row is taken for the tab that was dragged before');
    await drop(await at(noteTab(moved[0]), 'left'), data);
    assert.deepEqual(await noteTabs(), moved, 'a note row moved a tab');

    // ---- A file from Finder on the note itself: its words go in, but not those of a file that would make
    // the note too large to save
    const words = path.join(projects[0].cwd, 'words.txt'), large = path.join(projects[0].cwd, 'large.log');
    fs.writeFileSync(words, 'WORDS OF A FILE\n');
    fs.writeFileSync(large, 'a line of a log that goes on and on\n'.repeat(140000));   // about 5 MB
    const written = () => js(`return $('.notes-main .cm-content').innerText`);
    const paper = await at(`$('.notes-main .cm-content')`);
    await drop(paper, { items: [], files: [words], dragOperationsMask: 1 });
    await wait(`$('.notes-main .cm-content').innerText.includes('WORDS OF A FILE')`, 4000);
    const before = (await written()).length;
    await drop(paper, { items: [], files: [large], dragOperationsMask: 1 });
    await wait(`/large[.]log.*too large to put in a note/.test($('#toast.show')?.textContent || '')`, 4000);
    assert.ok(Math.abs((await written()).length - before) < 50, 'the large file went into the note');
    assert.ok(await js(`return $('.notes-main .cm-scroller').scrollHeight < 20000`), 'the note grew');
    // The same for a paste of that size, while a paste of a few words goes in as ever.
    const paste = (text) => js(`const dt = new DataTransfer(); dt.setData('text/plain', ${text});
      $('.notes-main .cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))`);
    await paste(`'x'.repeat(5 * 1024 * 1024)`);
    await wait(`/too large to paste into a note/.test($('#toast.show')?.textContent || '')`, 4000);
    assert.ok(await js(`return $('.notes-main .cm-scroller').scrollHeight < 20000`), 'the large paste went into the note');
    await paste(`'PASTED WORDS'`);
    await wait(`$('.notes-main .cm-content').innerText.includes('PASTED WORDS')`, 4000);
    // The limit is in bytes as the file has them. A note in Chinese is three times its length there:
    // with 3.6 MB of it, a file of 0.7 MB does not fit, though the characters of the two add up to less.
    await paste(`(String.fromCodePoint(0x6587).repeat(99) + '\\n').repeat(12000)`);
    await wait(`$('.notes-main .cm-scroller').scrollHeight > 100000`, 8000);
    await js(`$('#toast').className = ''`);
    const medium = path.join(projects[0].cwd, 'medium.log');
    fs.writeFileSync(medium, 'a line of a log\n'.repeat(44000));   // about 0.7 MB
    const grown = await js(`return $('.notes-main .cm-scroller').scrollHeight`);
    // Where the note is in view: it is far longer than the window now.
    const inView = await js(`const r = $('.notes-main .cm-content').getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(innerHeight / 2);
      return document.elementFromPoint(x, y)?.closest('.cm-content') ? { x, y } : null`);
    assert.ok(inView, 'the note is under the middle of the window');
    await drop(inView, { items: [], files: [medium], dragOperationsMask: 1 });
    await wait(`/medium[.]log.*too large to put in a note/.test($('#toast.show')?.textContent || '')`, 4000);
    assert.ok(Math.abs(await js(`return $('.notes-main .cm-scroller').scrollHeight`) - grown) < 2000, 'the file went into a note that it made too large');
    // Pasted over a selection, what is replaced does not count: all of that long note for one megabyte.
    await js(`$('#toast').className = ''; $('.notes-main .cm-content').focus()`);
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: process.platform === 'darwin' ? 4 : 2, windowsVirtualKeyCode: 65 });
    await sleep(200);
    await paste(`'REPLACED ' + 'y'.repeat(1024 * 1024)`);
    // Only what is in view of a long note is in the page: the note is seen to have become another one by its length.
    await wait(`Math.abs($('.notes-main .cm-scroller').scrollHeight - ${grown}) > 50000`, 8000);
    assert.equal(await js(`return /too large/.test($('#toast.show')?.textContent || '')`), false, 'a paste over the whole note was refused for the size of what it replaced');

    assert.ok(drags >= 8, 'real drags began: ' + drags);
    assert.deepEqual(left, [], 'the window was sent elsewhere');
    assert.deepEqual(opened, [], 'something was opened outside');
    assert.deepEqual(errors, []);
    console.log(`Drags: ${drags} real drags of projects, tabs, notes and note tabs, files from Finder over the sidebar, the conversation and the notes, and drags given up after a redraw passed.`);
  }
  wc.once('did-finish-load', () => run().then(() => 0, (e) => { console.error(e); return 1; }).then(async (code) => {
    try { wc.debugger.detach(); } catch { /* not attached */ }
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(code);
  }));
});
setTimeout(() => { console.error('Drags: no end after four minutes'); app.exit(2); }, 240000).unref();
require('../../src/main/main.js');
