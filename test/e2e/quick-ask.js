// Run with electron test/e2e/quick-ask.js. The real UI, a scripted CLI and temporary data.
require('../fixtures/temp-cleanup');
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
  const status = value => wait(`$('#quick-open').dataset.status === '${value}' && $('#quick-resume').dataset.status === '${value}'`);
  const badge = () => js(`const b=$('#quick-open'), dot=getComputedStyle(b,'::after');
    return [b.getBoundingClientRect().left, dot.content, dot.backgroundColor, getComputedStyle(b).backgroundColor]`);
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
  async function checkWidths() {
    // Reflow the same draft without typing again or resizing the actual window.
    wc.debugger.attach('1.3');
    try {
      const heights = {};
      await js("type('#quick-ask textarea', '问'.repeat(70))");
      for (const [width, expected] of [[900, 560], [1200, 620], [1400, 680], [1512, 714], [1600, 720], [1920, 720], [500, 460]]) {
        await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 0, mobile: false });
        await wait(`innerWidth === ${width}`);
        const layout = await js(`const rect = ask.getBoundingClientRect(), field = ask.querySelector('textarea');
          return { width: rect.width, center: rect.left + rect.width / 2, height: field.clientHeight,
            fits: ask.scrollWidth <= ask.clientWidth && field.scrollHeight <= field.clientHeight + 1 };`);
        assert.equal(Math.round(layout.width), expected);
        assert.ok(Math.abs(layout.center - width / 2) < 1);
        assert.ok(layout.fits);
        heights[width] = layout.height;
      }
      assert.ok(heights[900] > heights[1400], 'widening the panel removes the extra line');
      await js("type('#quick-ask textarea', '问'.repeat(500))");
      assert.equal(await js("return ask.querySelector('textarea').clientHeight"), 120);
    } finally {
      await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
      wc.debugger.detach();
      await js("type('#quick-ask textarea', '')");
    }
  }
  async function run() {
    await wait("$('#composer textarea')");
    nativeTheme.themeSource = 'light';
    await status('empty');
    const [left] = await badge();
    await js("const d=$('#composer [data-input]'); d.focus(); type('#composer [data-input]','original draft'); d.setSelectionRange(4,4)");
    shortcut('N', true);
    await wait('ask?.open');
    await ask('hold for steer');
    await wait("ask.querySelector('[data-icon=stop]')");
    await js("ask.querySelector('.send-btn').click()");
    await wait("ask.querySelector('textarea').value==='hold for steer' && !ask.querySelector('.quick-thinking')");
    await status('read'); // stopped by the user, with a draft to retry
    shortcut('w');
    await wait('!ask');
    await status('empty');
    await js("$('#quick-open').click()");
    assert.equal(await js("return document.activeElement===ask.querySelector('textarea')"), true);
    assert.equal(await js("return ask.querySelector('select').value"), 'codex');
    await ask('slow discarded example');
    await js("$('#quick-ask [data-close]').click(); $('#quick-open').click()");
    await ask('quick web lookup');
    await js("$('#quick-ask [data-minimize]').click()");
    await status('busy');
    await wait("$('.quick-thinking')?.textContent==='Searching the web…'");
    assert.equal((await badge())[2], 'rgb(31, 143, 85)');
    assert.equal(await js("return $('#quick-resume').offsetWidth"), 0);
    await status('unread');
    const [x, , blue, tint] = await badge();
    assert.equal(x, left);
    assert.equal(blue, 'rgb(36, 123, 234)');
    assert.equal(await js("return $('.quick-thread a').href"), 'https://example.org/guide');
    assert.doesNotMatch(await js("return $('#quick-open').title"), /quick web lookup/);
    await shot('unread');
    await js("$('#rail [data-ws=rail]').click()");
    await wait("$('#quick-resume').offsetWidth>0 && $('#quick-open').offsetWidth===0");
    await js("$('.ws-head [data-ws=rail]').click()");
    await wait("$('#quick-resume').offsetWidth===0 && $('#quick-open').offsetWidth>0");
    await status('unread');
    assert.equal(await js("return $('.session-row')"), null);
    assert.deepEqual(await js("const d=$('#composer [data-input]');return [d.value,d.selectionStart,document.activeElement===d]"), ['original draft',4,true]);
    assert.equal(await js("return (await api.tasks.list()).length"), 0);
    assert.equal(await js("return (await api.search.outside('')).length"), 0);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'tasks')), []);
    assert.deepEqual(await js('return api.drafts.list()'), []);
    await js("$('#quick-open').click()");
    await status('read');
    await js("$('#quick-ask [data-minimize]').click()");
    assert.deepEqual((await badge()).slice(0,2), [left, 'none']);
    assert.equal((await badge())[3], tint);
    await js("$('#quick-open').click()");
    assert.doesNotMatch(await js("return ask.innerText"), /discarded example|Temporary · No project/);
    nativeTheme.themeSource = 'light';
    await checkWidths();
    await shot('answer');
    await ask('what about lift?');
    await wait("ask.querySelectorAll('.md').length===2");
    assert.match(await js("return ask.querySelector('.md:last-child').innerText"), /quick web lookup/);
    // A code block in an answer has its copy button here too, in front of the dialog and not behind it.
    await js(`const md = ask.querySelector('.md:last-child'); md.insertAdjacentHTML('beforeend', '<pre class="code" data-lang="sh"><code>brew install lift</code></pre>');
      window.quickCopied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.quickCopied.push(t); } } });
      const pre = md.querySelector('pre.code'); pre.scrollIntoView({ block: 'center' }); pre.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));`);
    await wait("$('.code-copy:not([hidden])')");
    assert.deepEqual(await js(`const b = $('.code-copy'), r = b.getBoundingClientRect(), p = ask.querySelector('pre.code').getBoundingClientRect();
      return [ask.contains(b), document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.code-copy') === b, r.top >= p.top && r.right <= p.right];`), [true, true, true]);
    await js("$('.code-copy').click()");
    await wait("window.quickCopied.length === 1 && $('.code-copy.done')");
    assert.deepEqual(await js('return window.quickCopied'), ['brew install lift']);
    await js("ask.querySelector('pre.code').remove(); ask.querySelector('textarea').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))");
    assert.equal(await js("return $('.code-copy:not([hidden])')"), null);
    nativeTheme.themeSource = 'dark';
    await shot('follow-up');
    await js("type('#quick-ask textarea','next draft'); $('#quick-ask [data-save]').click()");
    await wait("!ask && $('.session-row')");
    await wait("$('.session-row .session-draft')");
    assert.ok(await js("return !$('.session-row').outerHTML.includes('next draft')"));
    await status('empty');
    assert.equal(await js("return $('#composer [data-input]').value"), 'original draft');
    const [task] = await js('return api.tasks.list()');
    assert.equal((await js(`return api.drafts.read('${task.id}')`)).tail, 'next draft');
    assert.equal(task.projectId, null);
    assert.equal(task.turns, 2);
    await js("$('.session-row .session-open').click()");
    await wait("$('#composer [data-input]').value==='next draft' && $('#chat-timeline').innerText.includes('what about lift?')");
    assert.ok(await js("return !$('.session-row .session-draft')"));
    await js("type('#composer [data-input]','work on a task'); $('#composer [data-send]').click()");
    await wait("$('.session-row.selected .state-running')");
    await js("$('#quick-open').click()");
    await ask('hold for steer');
    await js("ask.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
    await wait("!ask");
    assert.equal(await js("const tasks=await api.tasks.list();return tasks.length===1 && tasks[0].status==='running'"), true);
    await js("$('#quick-open').click()");
    await ask('quick web failure');
    await js("$('#quick-ask [data-minimize]').click()");
    await status('error');
    assert.equal((await badge())[2], 'rgb(239, 107, 107)');
    await js("$('#quick-open').click()");
    await ask('a new temporary question');
    await js("$('#quick-ask [data-minimize]').click()");
    await status('unread');
    assert.equal((await badge())[2], 'rgb(88, 166, 255)');
    await js("$('#quick-open').click()");
    assert.doesNotMatch(await js("return ask.innerText"), /hold for steer|what about lift/);
    await js("$('#quick-ask [data-close]').click()");
    await assert.rejects(js('return api.quickAsk.save()'), /answer/);
    console.log('Quick Ask passed', dir);
    app.exit(0);
  }
  wc.once('did-finish-load', () => run().catch(err => { console.error(err); app.exit(1); }));
});
require('../../src/main/main.js');
