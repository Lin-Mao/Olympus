// Pages in the preview that try to go elsewhere: by a link, a script at once or later, a refresh, a form,
// or to another application. Each stays as it was; only what a click asked for opens in the browser, and no
// other application is asked to open. Temporary data, scripted agents, in the background.
// Run: npx electron test/e2e/preview-navigation.js [--out=/tmp/olympus-preview-navigation]
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-preview-navigation-'));
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || tmp;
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
process.env.SHELL = '/bin/sh';
const asked = [];
// Any request to open another application is refused and noted: nothing may come to the front.
app.on('session-created', (ses) => ses.setPermissionRequestHandler((_wc, perm, cb, details) => { asked.push(perm + ' ' + (details.externalURL || '')); cb(false); }));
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
  const send = (text) => js(`const t = $('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }));
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  const shot = async (name) => { try { fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); } catch {} };
  const colors = async () => {
    const img = await wc.capturePage();
    const { width, height } = img.getSize();
    const bmp = img.toBitmap();   // BGRA
    const count = {};
    const sx = Math.round(width * 0.55), ex = Math.round(width * 0.8), sy = Math.round(height * 0.15), ey = Math.round(height * 0.85);
    for (let y = sy; y < ey; y += 7) for (let x = sx; x < ex; x += 7) {
      const i = (y * width + x) * 4;
      const k = `${bmp[i + 2]},${bmp[i + 1]},${bmp[i]}`;
      count[k] = (count[k] || 0) + 1;
    }
    return Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 3);
  };
  async function run() {
    wc.debugger.attach('1.3');
    const { shell } = require('electron');
    const opened = []; shell.openExternal = async (u) => { opened.push(u); };
    const page = (body) => `<!doctype html><body style="margin:0;background:#00c000">${body}</body>`;
    fs.writeFileSync(path.join(project.cwd, 'link.html'), page('<a id="l" href="https://example.com/" style="display:block;width:400px;height:300px;background:#0000c0">a link</a>'));
    fs.writeFileSync(path.join(project.cwd, 'late.html'), page('<script>setTimeout(() => { location.href = "https://example.com/late"; }, 1500)</script>'));
    fs.writeFileSync(path.join(project.cwd, 'ext-early.html'), page('<script>location.href = "olytest-nothing:early"</script>'));
    fs.writeFileSync(path.join(project.cwd, 'ext-link.html'), page('<a id="l" href="olytest-nothing:link" style="display:block;width:400px;height:300px;background:#0000c0">a link</a>'));
    fs.writeFileSync(path.join(project.cwd, 'form.html'), page('<form action="https://example.com/form"><button style="display:block;width:400px;height:300px;background:#0000c0">send</button></form>'));
    fs.writeFileSync(path.join(project.cwd, 'refresh.html'), '<!doctype html><meta http-equiv="refresh" content="1;url=https://example.com/refresh"><body style="margin:0;background:#00c000">');
    fs.writeFileSync(path.join(project.cwd, 'early.html'), page('<script>location.href = "https://example.com/early"</script>'));
    await wait(`$('[data-project="p1"] [data-action=workspace]')`);
    await js(`$('[data-project="p1"] [data-action=workspace]').click()`);
    await wait(`$('#primary-group [data-ws=new]')`);
    await js(`$('#primary-group [data-ws=new]').click()`);
    await wait(`$('.add-menu [data-add=session]')`);
    await js(`$('.add-menu [data-add=session]').click()`);
    await wait(`$('#composer [data-input]')`);
    await send('hello');
    await wait(`all('#chat-timeline .ev.user').length && !$('#chat-timeline .working')`, 20000);
    const cwd = (await js(`return (await api.tasks.list())[0].cwd`));
    for (const n of ['link.html', 'late.html', 'early.html', 'ext-early.html', 'ext-link.html', 'form.html', 'refresh.html']) fs.copyFileSync(path.join(project.cwd, n), path.join(cwd, n));
    await wait(`all('#side-files [data-rel], #side-files button, #side-files .row').length >= 7`, 15000).catch(() => {});
    wc.on('did-fail-load', (_e, code, desc, url) => errors.push(`did-fail-load ${code} ${desc} ${url}`));
    for (const name of (process.argv.find(a => a.startsWith('--pages='))?.slice(8).split(',') || ['link.html', 'late.html', 'early.html', 'ext-early.html', 'ext-link.html', 'form.html', 'refresh.html'])) {
      await js(`[...document.querySelectorAll('#side-files [data-rel], #side-files button, #side-files .row')].find(e => e.textContent.trim() === ${JSON.stringify(name)})?.click()`);
      await sleep(2500);
      if (['link.html', 'ext-link.html', 'form.html'].includes(name)) {
        const r = await js(`const f = $('.pv-frame iframe'); const b = f.getBoundingClientRect(); return { x: b.left + 100, y: b.top + 100 }`);
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await sleep(1500);
      }
      const top = await colors();
      assert.equal(top[0][0], '0,192,0', `${name} still shows its page: ${JSON.stringify(top)}`);
      await shot('nav-' + name);
    }
    // What was clicked opened in the browser, once each; nothing that went by itself did.
    assert.deepEqual(opened, ['https://example.com/', 'https://example.com/form?']);
    assert.deepEqual(asked, [], 'no other application');
    assert.deepEqual([...new Set(errors)], []);
    console.log('Preview navigation: links, scripts, a refresh, a form and another application left every page in place.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); shot('failed').finally(() => app.exit(1)); }));
});
require('../../src/main/main');
