// Run with electron test/e2e/quick-ask.js. The real UI, a scripted CLI and temporary data.
process.env.OLYMPUS_BACKGROUND = '1';
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-quick-ui-'));
app.setPath('userData', dir);
process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
process.env.CODEX_HOME = path.join(dir, 'codex');
process.env.OLYMPUS_SESSION_FACTORY = path.resolve(__dirname, '../fixtures/fake-session.js');
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), defaultAgent: 'codex', notifications: false, sessionCards: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
  usageCheckMinutes: 0, claudeUsagePolling: false,
}));
require('../../src/main/live').LiveMonitor.prototype.start = () => {};
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = code => wc.executeJavaScript(`(async()=>{
    const $=s=>document.querySelector(s), api=window.olympus, ask=$('#quick-ask');
    const type=(selector,text)=>{ const el=$(selector); el.value=text; el.dispatchEvent(new Event('input',{bubbles:true})); };
    ${code}
  })()`);
  const wait = async condition => {
    for (let i = 0; i < 160; i++) {
      if (await js('return !!(' + condition + ')')) return;
      await sleep(40);
    }
    throw Error('Timeout: ' + condition + ' ' + await js("return $('.quick-error')?.innerText"));
  };
  const ask = text => js('type("#quick-ask textarea",' + JSON.stringify(text) + '); $("#quick-ask .send-btn").click()');
  const shortcut = (key, shift = false) => {
    let handled = false;
    wc.emit('before-input-event', { preventDefault: () => { handled = true; } }, {
      type: 'keyDown', key, shift, meta: process.platform === 'darwin', control: process.platform !== 'darwin',
    });
    assert.ok(handled);
  };
  const shot = async name => {
    await sleep(220);
    const img = await wc.capturePage();
    fs.writeFileSync(path.join(dir, name + '.png'), img.resize({ width: 1040 }).toPNG());
  };
  async function run() {
    await wait("$('#composer textarea')");
    await js("const d=$('#composer [data-input]'); d.focus(); type('#composer [data-input]','original draft'); d.setSelectionRange(4,4)");
    shortcut('N', true);
    await wait('ask?.open');
    await ask('hold for steer');
    await wait("ask.querySelector('[data-icon=stop]')");
    await js("ask.querySelector('.send-btn').click()");
    await wait("ask.querySelector('textarea').value==='hold for steer' && !ask.querySelector('.quick-thinking')");
    shortcut('w');
    await wait('!ask');
    await js("$('#quick-open').click()");
    assert.equal(await js("return document.activeElement===ask.querySelector('textarea')"), true);
    assert.equal(await js("return ask.querySelector('select').value"), 'codex');
    await ask('slow discarded example');
    await js("$('#quick-ask [data-close]').click(); $('#quick-open').click()");
    await ask('why do planes fly high?');
    await js("$('#quick-ask [data-minimize]').click()");
    await wait("!$('#quick-resume').hidden && $('.quick-thread .md')");
    assert.equal(await js("return $('.session-row')"), null);
    assert.deepEqual(await js("const d=$('#composer [data-input]');return [d.value,d.selectionStart,document.activeElement===d]"), ['original draft',4,true]);
    assert.equal(await js("return (await api.tasks.list()).length"), 0);
    assert.equal(await js("return (await api.history.list()).sessions.length"), 0);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'tasks')), []);
    await js("$('#quick-resume').click()");
    assert.doesNotMatch(await js("return ask.innerText"), /discarded example|Temporary · No project/);
    nativeTheme.themeSource = 'light';
    await shot('answer');
    await ask('what about lift?');
    await wait("ask.querySelectorAll('.md').length===2");
    assert.match(await js("return ask.querySelector('.md:last-child').innerText"), /planes fly high/);
    nativeTheme.themeSource = 'dark';
    await shot('follow-up');
    await js("type('#quick-ask textarea','next draft'); $('#quick-ask [data-save]').click()");
    await wait("!ask && $('.session-row')");
    assert.equal(await js("return $('#composer [data-input]').value"), 'original draft');
    const [task] = await js('return api.tasks.list()');
    assert.equal(task.projectId, null);
    assert.equal(task.turns, 2);
    await js("$('.session-row .session-open').click()");
    await wait("$('#composer [data-input]').value==='next draft' && $('#chat-timeline').innerText.includes('what about lift?')");
    await js("type('#composer [data-input]','work on a task'); $('#composer [data-send]').click()");
    await wait("$('.session-row.selected .state-running')");
    await js("$('#quick-open').click()");
    await ask('hold for steer');
    await js("ask.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
    await wait("!ask");
    assert.equal(await js("const tasks=await api.tasks.list();return tasks.length===1 && tasks[0].status==='running'"), true);
    await js("$('#quick-open').click()");
    await ask('a new temporary question');
    await wait("$('.quick-thread .md')");
    assert.doesNotMatch(await js("return ask.innerText"), /hold for steer|what about lift/);
    await js("$('#quick-ask [data-close]').click()");
    await assert.rejects(js('return api.quickAsk.save()'), /answer/);
    console.log('Quick Ask passed', dir);
    app.exit(0);
  }
  wc.once('did-finish-load', () => run().catch(err => { console.error(err); app.exit(1); }));
});
require('../../src/main/main.js');
