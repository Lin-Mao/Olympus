// Run with node test/e2e/drafts.js. Two independent app launches with the same temporary profile.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

if (!process.versions.electron) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-draft-restart-'));
  fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
    taskRoot: path.join(tmp, 'sessions'), notifications: false, sessionCards: false,
    defaultAutonomy: 'edits', usageCheckMinutes: 0, claudeUsagePolling: false,
    claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
  }));
  for (const phase of ['write', 'restore']) {
    const result = spawnSync(require('electron'), [__filename, tmp, phase], { stdio: 'inherit', timeout: 35000 });
    assert.equal(result.status, 0, result.error?.message || phase);
  }
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'drafts')), []);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('Draft restart, attachment recovery, clear and send passed.');
  return;
}

const { app } = require('electron');
const [tmp, phase] = process.argv.slice(-2);
app.setPath('userData', tmp);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
});
const root = path.join(tmp, 'drafts');
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = code => wc.executeJavaScript(`(async () => {
    const $ = s => document.querySelector(s), input = $('#composer [data-input]');
    ${code}
  })()`);
  const wait = async expr => {
    for (let i = 0; i < 120; i++) {
      if (await js('return !!(' + expr + ')')) return;
      await sleep(60);
    }
    throw Error('Timeout ' + expr);
  };
  const type = text => js(`input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'))`);
  const click = selector => js(`$(${JSON.stringify(selector)}).click()`);
  const send = async text => {
    await type(text);
    await click('#composer [data-send]');
    await wait("$('.session-row.selected:not(:has(.session-dot))') && input && !input.value && $('#chat-timeline .ev.text')");
  };
  const ids = () => js('return window.olympus.drafts.list()');
  async function run() {
    await wait('input');
    if (phase === 'write') {
      await type('unsent new conversation');
      await sleep(1100);
      assert.deepEqual(await ids(), []);
      await send('first session');
      await type('draft one');
      await js(`const clip = new DataTransfer();
        clip.setData('text/plain', 'test'.repeat(600));
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData:clip, cancelable:true }));
        const image = new DataTransfer();
        const png = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
        image.items.add(new File([png], 'paste.png', { type: 'image/png' }));
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData:image, cancelable:true }));`);
      await wait("$('.att-chip.pasted') && $('.att-preview')");
      await click('#new-session');
      await wait('input && !input.value');
      await send('second session');
      await type('last words before quit');
      // Quit before the idle save timer fires.
    } else {
      assert.equal(await js('return input.value'), 'last words before quit');
      assert.equal((await ids()).length, 2);
      assert.ok(await js("return !!$('.session-row:not(.selected) .session-draft')"));
      assert.equal(await js("return (await window.olympus.tasks.list()).reduce((n,t) => n+t.turns, 0)"), 2);
      await type('delayed write that must never reappear');
      await type('   ');
      assert.equal((await ids()).length, 1);
      await click('.session-row:has(.session-draft) .session-open');
      await wait("input?.value === 'draft one' && $('.att-preview img')?.naturalWidth");
      await click('.att-chip.pasted [data-text]');
      assert.equal(await js("return input.value.length"), 'draft one'.length + 2400);
      await click('.image-chip .x');
      await sleep(1150);
      assert.equal(fs.readdirSync(root).length, 1);
      const [id] = await ids();
      const disk = JSON.parse(fs.readFileSync(path.join(root, id + '.json')));
      assert.equal(disk.tail, await js('return input.value'));
      assert.ok(!fs.readFileSync(path.join(tmp, 'tasks', id, 'events.jsonl'), 'utf8').includes('draft one'));
      await send('sent now');
      assert.deepEqual(await ids(), []);
    }
    app.quit();
  }
  wc.once('did-finish-load', () => run().catch(err => { console.error(err); app.exit(1); }));
});
require('../../src/main/main');
