// Pages in the preview that try to go elsewhere: by a link, a script at once or later, a refresh, a form,
// or to another application. Each stays as it was; only what a click asked for opens in the browser, and no
// other application is asked to open. A file a page offers is saved; a page that is not a PDF is not shown
// as one. Temporary data, scripted agents, in the background.
// Run: npx electron test/e2e/preview-navigation.js [--out=/tmp/olympus-preview-navigation]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, net } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-preview-navigation-'));
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'preview-navigation');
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
// What a page saves goes to the test's own folder, with no question asked: never to your Downloads.
const saved = [];
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads, { recursive: true });
const watched = new WeakSet();
const watch = (ses) => {
  if (watched.has(ses)) return;
  watched.add(ses);
  ses.on('will-download', (_e, item) => {
    const name = path.basename(item.getFilename()) || 'unnamed';
    item.setSavePath(path.join(downloads, name));
    item.once('done', (_done, state) => saved.push(`${name} ${state}`));
  });
};
// Any request to open another application is refused and noted: nothing may come to the front.
// Olympus has a rule of its own for what pages may ask (main.js); it is set after this, so it is wrapped:
// what is asked is noted here, and its answer goes on. Without a rule, everything is refused.
app.on('session-created', (ses) => {
  watch(ses);
  const set = ses.setPermissionRequestHandler.bind(ses);
  const noting = (rule) => set((wc, perm, cb, details) => {
    if (perm === 'openExternal' || details.externalURL) asked.push(perm + ' ' + (details.externalURL || ''));
    if (rule) rule(wc, perm, (ok) => { if (ok && !String(details.requestingUrl || '').startsWith('file://')) asked.push('GIVEN ' + perm); cb(ok); }, details);
    else cb(false);
  });
  ses.setPermissionRequestHandler = noting;
  noting(null);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  watch(wc.session);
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
    const blue = 'display:block;width:400px;height:300px;border:0;background:#0000c0';
    // Each page: whether it is clicked, what it may then open in the browser, and what it saves.
    const pages = [
      { name: 'link.html', click: true, opens: ['https://example.com/'], html: page(`<a id="l" href="https://example.com/" style="${blue}">a link</a>`) },
      { name: 'late.html', html: page('<script>setTimeout(() => { location.href = "https://example.com/late"; }, 1500)</script>') },
      { name: 'early.html', html: page('<script>location.href = "https://example.com/early"</script>') },
      { name: 'ext-early.html', html: page('<script>location.href = "olytest-nothing:early"</script>') },
      { name: 'ext-link.html', click: true, html: page(`<a id="l" href="olytest-nothing:link" style="${blue}">a link</a>`) },
      { name: 'form.html', click: true, opens: ['https://example.com/form?'], html: page(`<form action="https://example.com/form"><button style="${blue}">send</button></form>`) },
      { name: 'refresh.html', html: '<!doctype html><meta http-equiv="refresh" content="1;url=https://example.com/refresh"><body style="margin:0;background:#00c000">' },
      // A link in a frame of the page (another file of the folder, shown inside it): its parent is the page,
      // not Olympus, so what it asks for has to be passed on.
      { name: 'nested.html', click: true, opens: ['https://example.com/nested'], html: page(`<iframe src="nested-child.html" style="${blue}"></iframe>`) },
      // A button that goes to a site by script is a click as much as a link is.
      { name: 'script-link.html', click: true, opens: ['https://example.com/script'], html: page(`<button onclick="location.href = 'https://example.com/script'" style="${blue}">go</button>`) },
      { name: 'blank-link.html', click: true, opens: ['https://example.com/blank'], html: page(`<a href="https://example.com/blank" target="_blank" style="${blue}">a link</a>`) },
      { name: 'script-open.html', click: true, opens: ['https://example.com/opened'], html: page(`<button onclick="window.open('https://example.com/opened')" style="${blue}">go</button>`) },
      // Not clicked, and it asks Olympus as a clicked link would, right after a page that was clicked: nothing.
      { name: 'forged.html', html: page(`<script>setInterval(() => parent.postMessage({ olympus: 'external', url: 'https://example.com/forged' + Date.now() }, '*'), 200)</script>`) },
      // To another page of the folder, in the frame itself: that is no window, and goes on as before.
      { name: 'self-open.html', click: true, arrives: 'arrived.html', html: page(`<button onclick="window.open('arrived.html', '_self')" style="${blue}">go</button>`) },
      { name: 'arrived.html', html: page('<p>here</p>') },
      // What a page offers to save is saved: a link with its contents in it, and the same made by a script.
      { name: 'download.html', click: true, saves: ['t.csv completed'], html: page(`<a download="t.csv" href="data:text/csv,a%2Cb" style="${blue}">save</a>`) },
      { name: 'export.html', click: true, saves: ['export.csv completed'], html: page(`<button onclick="const a = document.createElement('a'); a.href = 'data:text/csv,x%2Cy'; a.download = 'export.csv'; a.click()" style="${blue}">export</button>`) },
      { name: 'export-blob.html', click: true, saves: ['blob.csv completed'], html: page(`<button onclick="const a = document.createElement('a'); a.href = window.URL.createObjectURL(new Blob(['p,q'], { type: 'text/csv' })); a.download = 'blob.csv'; a.click()" style="${blue}">export</button>`) },
      // Nothing was clicked: a page that opens windows by itself, in ways that go around window.open, opens
      // none (Chromium refuses each, and says so).
      { name: 'popups.html', refused: 6, html: page(`<script>let n = 0; const t = setInterval(() => { const a = document.createElement('a'); a.href = 'https://example.com/pop' + n; a.target = '_blank'; a.click(); if (++n > 5) clearInterval(t); }, 200)</script>`) },
      { name: 'frame-open.html', refused: 6, html: page(`<script>setTimeout(() => { const f = document.body.appendChild(document.createElement('iframe')); f.style.display = 'none'; for (let i = 0; i < 6; i++) f.contentWindow.open('https://example.com/frame' + i); }, 300)</script>`) },
    ];
    pages.push({ name: 'nested-child.html', part: true, html: page(`<a href="https://example.com/nested" style="${blue}">a link in a frame</a>`) });
    for (const p of pages) fs.writeFileSync(path.join(project.cwd, p.name), p.html);
    await wait(`$('[data-project="p1"] [data-action=workspace]')`);
    await js(`$('[data-project="p1"] [data-action=workspace]').click()`);
    await wait(`$('#primary-group [data-ws=new]')`);
    await js(`$('#primary-group [data-ws=new]').click()`);
    await wait(`$('.add-menu [data-add=session]')`);
    await js(`$('.add-menu [data-add=session]').click()`);
    await wait(`$('#composer [data-input]')`);
    await send('hello');
    await wait(`all('#chat-timeline .ev.user').length && !$('#chat-timeline .working')`, 20000);
    const { cwd, id } = (await js(`return (await api.tasks.list())[0]`));
    for (const p of pages) fs.copyFileSync(path.join(project.cwd, p.name), path.join(cwd, p.name));
    await wait(`all('#side-files [data-rel], #side-files button, #side-files .row').length >= ${pages.length}`, 15000).catch(() => {});
    wc.on('did-fail-load', (_e, code, desc, url) => errors.push(`did-fail-load ${code} ${desc} ${url}`));
    const only = process.argv.find(a => a.startsWith('--pages='))?.slice(8).split(',');
    const seen = {};
    for (const p of pages.filter((x) => !x.part && (!only || only.includes(x.name)))) {
      const { name } = p;
      const before = [opened.length, saved.length];
      await js(`[...document.querySelectorAll('#side-files [data-rel], #side-files button, #side-files .row')].find(e => e.textContent.trim() === ${JSON.stringify(name)})?.click()`);
      await sleep(2500);
      if (p.click) {
        const r = await js(`const f = $('.pv-frame iframe'); const b = f.getBoundingClientRect(); return { x: b.left + 100, y: b.top + 100 }`);
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await sleep(1500);
        // A file is written a moment after the click.
        for (let i = 0; i < 20 && saved.length - before[1] < (p.saves || []).length; i++) await sleep(100);
      }
      const top = await colors();
      seen[name] = { shows: top[0][0], opened: opened.slice(before[0]), saved: saved.slice(before[1]) };
      if (p.arrives) seen[name].arrived = wc.mainFrame.framesInSubtree.some((f) => f.url.endsWith('/' + p.arrives));
      await shot('nav-' + name);
    }
    // A page under the name of a PDF. PDFs are shown without the limits other pages have (Chromium's viewer
    // needs that), so what is shown as one must be served as one, whatever the name leads to.
    fs.writeFileSync(path.join(cwd, 'inside.html'), page('<script>document.title = "ran"</script>'));
    fs.symlinkSync('inside.html', path.join(cwd, 'report.pdf'));
    const res = await net.fetch(`olympus-preview://${id}/report.pdf`);
    seen['report.pdf'] = { type: res.headers.get('content-type') };
    await res.arrayBuffer();
    console.log(JSON.stringify(seen, null, 1));
    for (const p of pages.filter((x) => seen[x.name])) {
      const got = seen[p.name];
      assert.equal(got.shows, '0,192,0', `${p.name} still shows its page: ${got.shows}`);
      // What was clicked opened in the browser, once each; nothing that went by itself did.
      assert.deepEqual(got.opened, p.opens || [], `${p.name} opened`);
      assert.deepEqual(got.saved, p.saves || [], `${p.name} saved`);
      if (p.arrives) assert.equal(got.arrived, true, `${p.name} went to ${p.arrives}`);
    }
    for (const f of fs.readdirSync(downloads)) assert.ok(saved.some((x) => x.startsWith(f + ' ')), `${f} was saved by a page of the test`);
    assert.equal(seen['report.pdf'].type, 'application/pdf', 'a page named as a PDF is not served as a page');
    assert.deepEqual(asked, [], 'no other application');
    // The only errors are Chromium's, for each window a page tried to open by itself.
    const refused = new Set(errors.filter((e) => /^Blocked opening 'https:\/\/example\.com\/(pop|frame)\d' in a new window because .* 'allow-popups' permission is not set/.test(e)));
    assert.equal(refused.size, pages.reduce((n, p) => n + (seen[p.name] && p.refused || 0), 0), 'each window a page opened by itself was refused');
    assert.deepEqual([...new Set(errors)].filter((e) => !refused.has(e)), []);
    console.log('Preview navigation: links, scripts, a refresh, a form and another application left every page in place; what a click asked for opened or was saved, and nothing else.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); shot('failed').finally(() => app.exit(1)); }));
});
require('../../src/main/main');
