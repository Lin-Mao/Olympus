// Where a conversation scrolls to as you send, read back and get answers (src/renderer/follow.js).
// Run with: npx electron test/e2e/follow.js --out=/tmp/olympus-follow
require('../fixtures/temp-cleanup');
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-follow'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-fo-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false }));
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
    for (const end = Date.now() + 10000; Date.now() < end; await sleep(60)) if (await js(`!!(${expr})`)) return;
    throw new Error(`timed out: ${expr}\n${JSON.stringify(await view())}`);
  };
  // Positions relative to the top of the visible part of the conversation.
  const view = () => js(`(() => {
    const list = document.querySelector('#chat-timeline'); const top = list.getBoundingClientRect().top;
    const at = (n) => n && Math.round(n.getBoundingClientRect().top - top);
    const end = document.querySelector('#to-end');
    return { height: list.clientHeight, left: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight), message: at([...list.querySelectorAll('.ev.user:not([title])')].at(-1)),
      reply: at([...list.querySelectorAll('.ev.text')].at(-1)), working: at(list.querySelector('.working')), button: !end.hidden, news: !end.hidden && end.classList.contains('news') };
  })()`);
  const say = (text) => js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const said = (text) => waitFor(`[...document.querySelectorAll('#chat-timeline .ev.user')].at(-1)?.innerText.includes(${JSON.stringify(text)})`);
  const doing = (text) => waitFor(`document.querySelector('#chat-timeline .working .doing')?.textContent === ${JSON.stringify(text)}`);
  const idle = async () => { await waitFor(`document.querySelector('#chat-timeline .ev') && !document.querySelector('#chat-timeline .working')`); await sleep(150); };
  const scroll = async (top) => { await js(`document.querySelector('#chat-timeline').scrollTop = ${top}`); await sleep(120); };
  const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 2, `${what}: ${a}, expected ${b}`);
  await sleep(600);

  // One button switches between Send, Stop and Queue without changing position.
  const button = () => js(`(() => { const b = document.querySelector('#composer [data-send]'); return [b.disabled, b.title, b.textContent.trim(), b.offsetWidth, b.offsetHeight]; })()`);
  const action = () => js(`(() => {
    const b = document.querySelector('#composer .tools > [data-send]:last-child');
    return [b.dataset.icon, b.getAttribute('aria-label'), b.getBoundingClientRect().right, document.querySelectorAll('#composer .send-btn').length];
  })()`);
  const write = (text) => js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.deepEqual(await button(), [true, 'Send · Enter', '', 28, 28]);
  assert.equal((await action())[0], 'send');
  await shot('0-empty');
  await write('hello');
  assert.deepEqual(await button(), [false, 'Send · Enter', '', 28, 28]);
  await shot('0-send');
  await write('');
  assert.equal((await button())[0], true);

  // A long answer stops at its start, even though the turn ends right after it.
  await say('long first'); await said('long first'); await idle();
  let v = await view();
  near(v.reply, 14, 'start of a long reply');
  assert.ok(v.button && v.left > 500, JSON.stringify(v));
  await shot('1-long-reply');

  // Sending while reading further up goes to the message, with room below it, and stays through redraws.
  await scroll(40);
  assert.ok((await view()).button);
  const sendRight = await js("document.querySelector('#composer [data-send]').getBoundingClientRect().right");
  await say('work on split view'); await said('work on split view'); await doing('Read app.js');
  v = await view();
  near(v.message, 14, 'sent message');
  assert.ok(!v.button && v.working > 0 && v.working < v.height, JSON.stringify(v));
  await shot('2-sent');
  const s = created.at(-1);
  const stopAction = ['stop', 'Stop this turn · Esc', sendRight, 1];
  assert.deepEqual(await button(), [false, 'Stop this turn · Esc', '', 28, 28]);
  assert.deepEqual(await action(), stopAction);
  assert.ok(await js("!document.querySelector('.chat-head #c-stop')"));
  await js(`(() => {
    const clip = new DataTransfer();
    clip.items.add(new File(['test'], 'note.txt', { type: 'text/plain' }));
    document.querySelector('#composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: clip, cancelable: true }));
  })()`);
  await waitFor("document.querySelector('#composer .att-chip')");
  assert.deepEqual(await action(), ['queue', 'Queue · Enter', sendRight, 1]);
  await js("document.querySelector('#composer .att-chip .x').click()");
  assert.deepEqual(await action(), stopAction);
  await write('later');
  assert.deepEqual(await button(), [false, 'Queue · Enter', '', 28, 28]);
  assert.deepEqual(await action(), ['queue', 'Queue · Enter', sendRight, 1]);
  await shot('2-queue');
  // ⌘↵ shows on what it would send: the text you are writing, otherwise the first queued message.
  const keys = () => js(`['[data-steer]', '[data-promote]'].map((s) => { const b = document.querySelector('#composer ' + s); return !!b?.offsetWidth && b.innerText.trim(); })`);
  assert.deepEqual(await keys(), [process.platform === 'darwin' ? '⌘↵' : 'Ctrl ↵', false]);
  await js(`document.querySelector('#composer [data-send]').click()`);
  await waitFor(`document.querySelector('#composer .pending-item') && !document.querySelector('#composer [data-input]').value`);
  assert.deepEqual((await keys()).map(Boolean), [false, true]);
  assert.deepEqual(await action(), stopAction);
  await js("document.querySelector('#composer [data-send]').dispatchEvent(new MouseEvent('click', { detail: 2 }))");
  await shot('2-queued');
  await write('something else');
  assert.deepEqual((await keys()).map(Boolean), [true, false]);
  await write('');
  await js(`document.querySelector('#composer [data-promote]').click()`);
  await waitFor(`!document.querySelector('#composer .pending-item')`);
  assert.deepEqual(s.steered, ['later']);
  assert.deepEqual(await keys(), [false, false]);
  s.next(); await doing('Run the unit tests');
  near((await view()).message, 14, 'message while it works');

  // Once the work no longer fits, the current step is what stays in view.
  const small = await wc.insertCSS('#chat-timeline { flex: none !important; height: 150px; }');
  await sleep(200);
  s.next(); await doing('npm test');
  s.next(); await doing('Check tabs after a restart'); await sleep(100);
  v = await view();
  assert.ok(v.message < 0 && v.working > 0 && v.working < v.height && v.left < 2, JSON.stringify(v));
  await wc.removeInsertedCSS(small);
  await sleep(200);
  near((await view()).message, 14, 'message once there is room again');

  // Scrolling up stops it: new things only mark the button, and nothing moves.
  await scroll(200);
  const was = await js(`document.querySelector('#chat-timeline').scrollTop`);
  s.next(); await idle();
  v = await view();
  assert.ok(v.button && v.news, JSON.stringify(v));
  near(await js(`document.querySelector('#chat-timeline').scrollTop`), was, 'reading position');
  await shot('3-reading');
  await js(`document.querySelector('#to-end').click()`); await sleep(120);
  v = await view();
  assert.ok(!v.button && v.left < 2 && v.reply < v.height, JSON.stringify(v));
  near(v.message, 14, 'message after going to the end');
  await shot('4-done');

  // A message that waits its turn does not move you; when it starts you are taken there if you follow.
  await say('slow one'); await said('slow one');
  await say('slow two'); await sleep(100);
  near((await view()).message, 14, 'while another message waits');
  await said('slow two'); await idle();
  near((await view()).message, 14, 'the waiting message once it starts');
  await say('slow three'); await said('slow three');
  await say('slow four'); await sleep(50);
  await scroll(100);
  await said('slow four'); await idle();
  near(await js(`document.querySelector('#chat-timeline').scrollTop`), 100, 'reading while a waiting message starts');
  // Approvals are in view when you follow.
  await say('approve this'); await waitFor(`document.querySelector('.ev.req.open')`); await sleep(150);
  const card = await js(`(() => { const l = document.querySelector('#chat-timeline').getBoundingClientRect(); const r = document.querySelector('.ev.req.open').getBoundingClientRect(); return r.top >= l.top && r.bottom <= l.bottom; })()`);
  assert.ok(card);
  // Stopping an approval must not send or discard either the draft or the queue.
  await say('leave this in the queue');
  await waitFor("document.querySelector('#composer .pending-item')");
  await js("document.querySelector('[data-view=live]').click()");
  assert.ok(await js("document.querySelector('.session-row .state-waiting') && !document.querySelector('.session-draft')"), 'queued messages are not drafts');
  assert.deepEqual(await js('window.olympus.drafts.list()'), []);
  await js("document.querySelector('.session-row .session-open').click()");
  await waitFor("document.querySelector('#composer .pending-item')");
  await write('unsent draft');
  assert.ok(await js("document.querySelector('#composer [data-steer]').hidden"));
  assert.deepEqual(await action(), ['queue', 'Queue · Enter', sendRight, 1]);
  await js("document.querySelector('#composer [data-input]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor("document.querySelector('#composer [data-icon=send]') && document.querySelector('#composer [data-now]')");
  assert.deepEqual(await button(), [false, 'Send · Enter', '', 28, 28]);
  assert.equal(await js("document.querySelector('#composer [data-input]').value"), 'unsent draft');
  assert.equal(await js("document.querySelector('#composer .pending-item .ptext').textContent"), 'leave this in the queue');
  await js("document.querySelector('[data-view=live]').click()");
  assert.ok(await js("!!document.querySelector('.session-row .session-draft')"), 'stopping keeps the unsent draft');
  // A queued message goes back into the box to be edited, before what was written since.
  await js("document.querySelector('.session-row .session-open').click()");
  await waitFor("document.querySelector('#composer .pending-item .ptext')");
  await js("document.querySelector('#composer .pending-item .ptext').click()");
  await waitFor("!document.querySelector('#composer .pending-item') && document.querySelector('#composer [data-input]').value.startsWith('leave')");
  assert.equal(await js("document.querySelector('#composer [data-input]').value"), 'leave this in the queue\n\nunsent draft');
  const [id] = await js('window.olympus.drafts.list()');
  assert.equal((await js(`window.olympus.drafts.read('${id}')`)).tail, 'leave this in the queue\n\nunsent draft');
  assert.deepEqual(errors, []);
  console.log('follow: passed');
  app.exit(0);
}

require('../../src/main/main.js');
