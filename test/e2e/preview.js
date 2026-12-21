// End-to-end test of conversations and the preview pane: launches the real app with scripted agent
// sessions (test/fixtures/fake-session.js), drives the UI, checks what the preview frames render,
// and saves screenshots. Run with:  npx electron test/e2e/preview.js --out=/tmp/olympus-preview
require('../fixtures/temp-cleanup');
const { app, BrowserWindow, clipboard, dialog, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-preview'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-pv-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), defaultAutonomy: 'edits', usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false }));
process.env.OLYMPUS_SESSION_FACTORY = path.join(__dirname, '..', 'fixtures', 'fake-session.js');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
app.setPath('userData', userData);
nativeTheme.themeSource = 'light';   // the same on every machine; dark is checked on its own below

// "Export as PDF" saves here instead of asking.
const exported = path.join(tmp, 'exported.pdf');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: exported });

// Keep drawing when other windows cover this one; otherwise preview frames come out empty in screenshots.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let started = false;

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => {
    const level = e.level ?? e.params?.level;
    if (level === 'error' || level === 3) errors.push(e.message || e.params?.message);
  });
  win.webContents.once('did-finish-load', () => {
    if (started) return;
    started = true;
    drive(win).catch((err) => { console.error(err,errors); fs.writeFileSync(path.join(outDir, 'error.txt'), String(err.stack || err)); app.exit(1); });
  });
});

async function drive(win) {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = (code) => wc.executeJavaScript(code);
  const shot = async (name) => { await sleep(400); const img = await wc.capturePage(); fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG()); };
  const waitFor = async (expr, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await sleep(120); }
    throw new Error(`timed out: ${expr}`);
  };
  // The preview frame (the newest, while one fades into the next), and code run inside it.
  const frame = () => wc.mainFrame.framesInSubtree.filter((f) => f.parent === wc.mainFrame && f.url.startsWith('olympus-preview://')).pop();
  const settled = () => waitFor(`document.querySelectorAll('.pv-frame iframe').length === 1 && !document.querySelector('.pv-frame iframe.loading')`);
  const inFrame = async (code, ms = 15000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
      const f = frame();
      if (f) { try { last = await f.executeJavaScript(code); if (last) return last; } catch (e) { last = e.message; } }
      await sleep(150);
    }
    throw new Error(`frame check failed: ${code} (last: ${last})`);
  };
  const say = (text) => js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const idle = () => waitFor(`(() => { const id = document.querySelector('#session-list .session-row.selected')?.dataset.session; return id && !document.querySelector('#chat-timeline .working'); })()`);
  const r = {};

  await sleep(800);
  await shot('1-new');

  // 1. A reply with an HTML block opens as a live preview, scripts run.
  await say('draw a chart');
  await waitFor(`document.querySelector('#side.open iframe')`);
  r.inlineUrl = (await js(`document.querySelector('#pv-iframe').src`)).replace(/[0-9a-f-]{36}/, '<id>');
  r.inlineText = await inFrame(`document.body.innerText.includes('scripts run: 2') && document.body.innerText`);
  r.blockCards = await js(`document.querySelectorAll('#chat-timeline .block-cards .artifact-card').length`);
  await shot('2-chat-inline-preview');
  const chatId = await js(`document.querySelector('#session-list .session-row.selected').dataset.session`);

  // 2. Ask for a file in the same conversation without changing any controls.
  r.levelShown = await js(`!document.querySelector('#composer [data-level]').hidden`);
  await say('make a report');
  await waitFor(`[...document.querySelectorAll('#chat-timeline .ev > .artifact-card .art-name')].some(e => e.textContent === 'report.html')`);
  await idle();
  r.report = await inFrame(`document.querySelector('h1')?.textContent`);
  await say('make it better');
  await waitFor(`document.querySelectorAll('#chat-timeline .ev > .artifact-card').length >= 2`);
  await idle();
  await waitFor(`document.querySelector('.pv-ver')`);
  r.versionLabel = await js(`document.querySelector('.pv-pill span').textContent`);
  r.reportV2 = await inFrame(`document.querySelector('h1')?.textContent.includes('better') && document.querySelector('h1').textContent`);
  await settled();
  await js(`document.querySelector('.pv-pill').click()`);
  await shot('3-version-menu');
  await js(`document.querySelector('.pv-menu [data-ver="1"]').click()`);
  // The page that was showing stays until the next one is ready.
  r.framesWhileSwitching = await js(`document.querySelectorAll('.pv-frame iframe:not(.loading)').length`);
  r.reportV1 = await inFrame(`document.querySelector('h1')?.textContent.includes('make a report') && document.querySelector('h1').textContent`);
  r.versionLabelOld = await js(`document.querySelector('.pv-pill span').textContent`);
  r.oldVersionNote = await js(`!document.querySelector('.pv-note').hidden`);
  await settled();
  await shot('3-file-versions');
  await js(`document.querySelector('.pv-note button').click()`);
  r.backToLatest = await js(`document.querySelector('.pv-pill span').textContent + (document.querySelector('.pv-note').hidden ? '' : ' note still shown')`);

  // 3. Documents: Markdown with math, Mermaid, a table and a relative image; CSV; SVG.
  await say('docs please');
  await idle();
  await waitFor(`[...document.querySelectorAll('#chat-timeline .art-name')].map(e => e.textContent).includes('notes.md')`);
  await js(`[...document.querySelectorAll('#chat-timeline .artifact-card')].find(c => c.querySelector('.art-name').textContent === 'notes.md').click()`);
  r.markdown = await inFrame(`(() => {
    const k = document.querySelectorAll('.katex').length, svg = document.querySelector('.mermaid svg'), td = document.querySelectorAll('table td').length;
    const img = document.querySelector('img'); const code = document.querySelector('pre code .hljs-keyword');
    return k >= 2 && svg && img && img.complete && img.naturalWidth > 0 && code ? { katex: k, mermaid: true, tableCells: td, image: img.naturalWidth, highlighted: true } : null;
  })()`, 20000);
  await settled();
  await shot('4-markdown');
  // Reloading keeps the reading position.
  await inFrame(`(() => { scrollTo(0, 200); return scrollY > 0; })()`);
  await sleep(400);
  const readAt = await inFrame(`scrollY`);
  await js(`document.querySelector('[data-reload]').click()`);
  await sleep(300);
  await settled();
  await sleep(800);
  r.scrollKept = { before: readAt, after: await inFrame(`scrollY`) };
  // Documents follow a dark app.
  nativeTheme.themeSource = 'dark';
  await inFrame(`document.documentElement.classList.contains('dark') && document.querySelector('.mermaid svg') && true`);
  r.darkBackground = await inFrame(`getComputedStyle(document.body).backgroundColor`);
  await inFrame(`(() => { scrollTo(0, 0); return true; })()`);
  await shot('4-markdown-dark');
  nativeTheme.themeSource = 'light';
  await inFrame(`!document.documentElement.classList.contains('dark') && document.querySelector('.mermaid svg') && true`);
  // Reply to a cell of the preview: the box beside it names the file, and its chip does too.
  await inFrame(`(() => { const p = [...document.querySelectorAll('td')].find(td => td.textContent === 'DeepSeek-V3'); const rg = document.createRange(); rg.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(rg); document.dispatchEvent(new MouseEvent('mouseup')); return true; })()`);
  await waitFor(`document.querySelector('.ask-btn')`);
  await shot('5-quote-selection');
  assert.equal(await js(`document.querySelector('.ask-btn').textContent`), 'Reply');
  await js(`document.querySelector('.ask-btn').click()`);
  await waitFor(`document.activeElement?.matches('.reply-box textarea')`);
  r.quoted = await js(`document.querySelector('.reply-box .rb-quote').textContent`);
  assert.equal(r.quoted, 'DeepSeek-V3');
  assert.equal(await js(`document.querySelector('.reply-box .rb-from').textContent`), 'notes.md');
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value = 'How does this compare with the other model?'; t.dispatchEvent(new Event('input')); })()`);
  await shot('5-quote-source');
  await js(`document.querySelector('.reply-box [data-add]').click()`);
  assert.equal(await js(`document.querySelector('.reply-box')`), null);
  assert.equal(await js(`document.querySelector('#composer .q-chip .q-src').textContent`), 'notes.md');
  assert.equal(await js(`document.querySelector('#composer .q-chip .q-label').textContent`), 'How does this compare with the other model?');
  // The file and a little of the passage: enough to tell chips apart. A long reply does not squeeze the passage out.
  assert.deepEqual(await js(`(() => { const q = document.querySelector('#composer .q-chip .q-quote'); return [q.textContent, q.scrollWidth - q.clientWidth > 12]; })()`), ['DeepSeek-V3', false]);
  await shot('5-quote-chip');
  await js(`document.querySelector('#composer .q-chip .q-x').click()`);
  assert.equal(await js(`document.querySelector('#composer .q-chip')`), null);
  // A long passage is quoted whole. Past 50,000 characters it is cut, and says so.
  const longQuote = async (length) => {
    await inFrame(`(() => { document.querySelector('#long-quote')?.remove(); const p = Object.assign(document.createElement('p'), { id: 'long-quote', textContent: 'x'.repeat(${length}) }); p.style.cssText = 'overflow-wrap:anywhere;height:40px;overflow:hidden'; document.body.prepend(p); scrollTo(0, 0);
      const rg = document.createRange(); rg.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(rg); document.dispatchEvent(new MouseEvent('mouseup')); return true; })()`);
    await waitFor(`document.querySelector('.ask-btn')`);
    await js(`document.querySelector('#toast').className = ''`);
    await js(`document.querySelector('.ask-btn').click()`);
    await waitFor(`document.activeElement?.matches('.reply-box textarea')`);
    const got = await js(`[document.querySelector('.reply-box .rb-quote').textContent.length, document.querySelector('#toast.show')?.textContent || '']`);
    await js(`document.querySelector('.reply-box textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('.reply-box')`);
    return got;
  };
  assert.deepEqual(await longQuote(12000), [12000, '']);
  assert.deepEqual(await longQuote(50010), [50000, 'Only the first 50,000 characters are quoted']);
  await inFrame(`(() => { document.querySelector('#long-quote').remove(); getSelection().removeAllRanges(); return true; })()`);
  assert.equal(await js(`document.querySelector('#composer .q-chip')`), null, 'nothing was written: nothing is kept');
  // The code block of the document has a copy button. A real click on it in the frame: the frame may
  // copy then, and what it copies is the code alone. The command is only asked whether it would run,
  // so the clipboard is left as it is: you may be using it.
  wc.debugger.attach('1.3');
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });   // as if the window were in front
  const spot = JSON.parse(await frame().executeJavaScript(`(() => {
    window.copies = [];
    window.realCopy = document.execCommand;
    document.execCommand = (name) => { const ok = document.queryCommandEnabled(name); window.copies.push([name, document.activeElement.value, ok]); return ok; };
    getSelection().selectAllChildren(document.querySelector('h1'));
    const b = document.querySelector('.code-wrap .copy-code');
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    return JSON.stringify([r.left + r.width / 2, r.top + r.height / 2, getComputedStyle(b).opacity]);
  })()`));
  assert.equal(spot[2], '0', 'not shown until the pointer is on the block');
  const origin = await js(`(() => { const r = document.querySelector('.pv-frame iframe[id]').getBoundingClientRect(); return [r.left, r.top]; })()`);
  const [x, y] = [origin[0] + spot[0], origin[1] + spot[1]];
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(150);
  assert.equal(await frame().executeJavaScript(`getComputedStyle(document.querySelector('.code-wrap .copy-code')).opacity`), '1');
  await shot('5-doc-copy');
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(200);
  r.docCopy = JSON.parse(await frame().executeJavaScript(`(() => {
    const b = document.querySelector('.code-wrap .copy-code');
    const first = [b.classList.contains('done'), b.title, getSelection().toString()];
    document.execCommand = () => false;
    b.click();
    const second = [b.classList.contains('failed'), b.classList.contains('done')];
    document.execCommand = window.realCopy;
    getSelection().removeAllRanges();
    document.dispatchEvent(new MouseEvent('mouseup'));
    return JSON.stringify({ copies: window.copies, first, second, fields: document.querySelectorAll('textarea').length });
  })()`));
  assert.deepEqual(r.docCopy, {
    copies: [['copy', 'def route(x):\n    return topk(gate(x), k=2)', true]],
    first: [true, 'Copied', 'MoE notes'], second: [true, false], fields: 0,
  });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: false });
  wc.debugger.detach();
  await waitFor(`!document.querySelector('.ask-btn')`);
  // A link inside the Markdown opens the CSV in the pane.
  await inFrame(`(() => { [...document.querySelectorAll('a')].find(a => a.textContent === 'the data').click(); return true; })()`);
  r.csv = await inFrame(`document.querySelectorAll('table.grid tbody tr').length === 2 && [...document.querySelectorAll('table.grid th')].map(t => t.textContent).join('|') + ' / ' + document.querySelector('table.grid tbody td:nth-child(2)').textContent`);
  await settled();
  await shot('6-csv');
  // Sorting: down, up, then back to the file's order.
  r.csvSorted = [];
  for (let i = 0; i < 3; i++) {
    r.csvSorted.push(await inFrame(`(() => { document.querySelector('table.grid th:nth-child(2)').click(); return [...document.querySelectorAll('table.grid tbody td:nth-child(2)')].map(t => t.textContent).join('|'); })()`));
  }
  // Source view.
  await js(`document.querySelector('[data-view=code]').click()`);
  r.source = await inFrame(`document.querySelector('.code-file') && document.body.innerText.slice(0, 30)`);
  await settled();
  await shot('6-csv-code');
  await js(`document.querySelector('[data-view=preview]').click()`);

  // 4. The workspace file browser is separate from document tabs.
  await js(`document.querySelector('#side [data-ws=files]').click()`);
  await js(`document.querySelector('[data-tab=files]').click()`);
  await waitFor(`document.querySelectorAll('#side-files .file').length >= 4`);
  r.files = await js(`[...document.querySelectorAll('#side-files .file .name')].map(e => e.textContent).sort()`);
  await shot('7-files');
  // Documents that were drawn wrong, put straight into the folder. A Markdown file that begins with a byte
  // order mark and has more table than a document may draw: two long tables, then a small one and a wide
  // one, which were left with their headings only. And a table file with a title above its names.
  const cwd = await js(`window.olympus.tasks.list().then(l => l.find(t => t.id === ${JSON.stringify(chatId)}).cwd)`);
  const table = (rows, cols) => [`|${' h |'.repeat(cols)}`, `|${'---|'.repeat(cols)}`, ...Array.from({ length: rows }, (_, i) => `|${Array.from({ length: cols }, (_, j) => ` r${i}c${j} `).join('|')}|`)].join('\n');
  fs.writeFileSync(path.join(cwd, 'tables.md'), `\uFEFF# Tables\n\n${table(4000, 10)}\n\n${table(4000, 10)}\n\n${table(3, 2)}\n\n${table(1, 150)}\n`);
  fs.writeFileSync(path.join(cwd, 'wide.csv'), '\uFEFFQuarterly report\r\n"name, full",qty,price\r\n"Mao, Lin",2,3.50\r\n"Doe, J",1,2.00\r\n');
  // And one that cannot be read as Markdown at all (quotes nested 100,000 deep): the pane was left empty.
  fs.writeFileSync(path.join(cwd, 'deep.md'), `${'> '.repeat(100000)}x\n`);
  const openFile = async (rel) => {
    await waitFor(`document.querySelector('#side-files .file[data-rel="${rel}"]')`);
    await js(`document.querySelector('#side-files .file[data-rel="${rel}"]').click()`);
  };
  await openFile('tables.md');
  r.tables = await inFrame(`location.pathname.endsWith('/tables.md') && document.querySelectorAll('table').length === 4 && (() => {
    const t = [...document.querySelectorAll('table')];
    return { title: document.querySelector('h1')?.textContent, rows: t.map(x => x.tBodies[0].rows.length), columns: t.map(x => x.rows[0].cells.length),
      widest: Math.max(...[...t[3].rows].map(x => x.cells.length)), notes: [...document.querySelectorAll('p.muted')].map(x => x.textContent) };
  })()`, 30000);
  await settled();
  await shot('7-tables');
  assert.deepEqual(r.tables, {
    title: 'Tables', rows: [2988, 2988, 3, 1], columns: [10, 10, 2, 100], widest: 100,
    notes: ['Showing the first 2,988 of 4,000 rows of this table.', 'Showing the first 2,988 of 4,000 rows of this table.', 'Showing the first 100 of 150 columns of this table.'],
  });
  await openFile('wide.csv');
  r.wideCsv = await inFrame(`location.pathname.endsWith('/wide.csv') && document.querySelector('table.grid tbody tr') && [
    [...document.querySelectorAll('table.grid th[data-j]')].map(x => x.textContent).join('|'),
    [...document.querySelector('table.grid tbody tr').querySelectorAll('td:not(.rn)')].map(x => x.textContent).join('|'),
    document.querySelector('.info')?.textContent,
  ]`);
  await settled();
  await shot('7-wide-csv');
  assert.deepEqual(r.wideCsv, ['Quarterly report||', 'name, full|qty|price', '3 rows · 3 columns']);
  await openFile('deep.md');
  r.unreadable = await inFrame(`location.pathname.endsWith('/deep.md') && document.querySelector('#root > p')?.textContent`);
  await settled();
  assert.equal(r.unreadable, 'This file could not be shown as a document. Choose Code to read its text.');
  // Dark, then a narrow pane.
  nativeTheme.themeSource = 'dark';
  await shot('7-files-dark');
  nativeTheme.themeSource = 'light';
  await js(`document.querySelector('.pv-tab').querySelector('.pv-tab-main').click()`);
  await js(`document.querySelector('#side').style.width = '320px'`);
  await shot('7-narrow');
  r.narrowOverflow = await js(`(() => { const b = document.querySelector('#pv-bar'); return b.scrollWidth - b.clientWidth; })()`);
  // Files opened from the conversation share one tab, and reopen where you were in them.
  const card = async (name) => {
    await js(`[...document.querySelectorAll('#chat-timeline .artifact-card')].find(c => c.querySelector('.art-name')?.textContent === '${name}').click()`);
    await waitFor(`document.querySelector('.pv-tab.active')?.dataset.rel === '${name}'`);
    await settled();
  };
  const previews = () => js(`[...document.querySelectorAll('.pv-tab.temporary')].map(t => t.dataset.rel)`);
  await card('notes.md');
  assert.deepEqual(await previews(), ['notes.md']);
  await sleep(800);
  await inFrame(`(() => { scrollTo(0, 240); return scrollY > 0; })()`);
  await sleep(400);
  const leftAt = await inFrame(`scrollY`);
  await card('report.html');
  assert.deepEqual(await previews(), ['report.html']);
  assert.equal(await js(`document.querySelectorAll('.pv-tab[data-rel="notes.md"]').length`), 0);
  await card('notes.md');
  await sleep(800);
  assert.ok(Math.abs(await inFrame(`scrollY`) - leftAt) < 3);
  // A double click on the tab keeps it.
  await js(`document.querySelector('.pv-tab.active').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await card('report.html');
  assert.deepEqual(await previews(), ['report.html']);
  assert.equal(await js(`document.querySelectorAll('.pv-tab[data-rel="notes.md"]').length`), 1);
  await waitFor(`document.querySelector('.pv-ver')`);
  await js(`document.querySelector('#side').style.width = '320px'`);
  await shot('7-narrow-versions');
  r.narrowOverflow += await js(`(() => { const b = document.querySelector('#pv-bar'); return b.scrollWidth - b.clientWidth; })()`);
  await js(`document.querySelector('[data-tab=files]').click()`);
  await waitFor(`document.querySelectorAll('#side-files .file').length >= 4`);
  await js(`[...document.querySelectorAll('#side-files .file')].find(f => f.dataset.rel === 'figure.svg').click()`);
  r.svg = await inFrame(`document.querySelector('img')?.naturalWidth`);
  await settled();
  await shot('7-svg');
  // Tabs: closing the one showing moves to a neighbour.
  const tabs = () => js(`[...document.querySelectorAll('.pv-tab')].map(t => (t.classList.contains('active') ? '*' : '') + t.dataset.rel.split('/').pop())`);
  r.tabs = await tabs();
  await js(`document.querySelector('.pv-tab.active .pv-tab-x').click()`);
  r.tabsAfterClose = await tabs();

  // 5. Attach a PDF (through the same IPC the composer uses) and open it from the message.
  const pdfWin = new BrowserWindow({ show: false });
  await pdfWin.loadURL('data:text/html,<h1>Attached paper</h1><p>Mixture of experts.</p>');
  const pdfPath = path.join(tmp, 'paper.pdf');
  fs.writeFileSync(pdfPath, await pdfWin.webContents.printToPDF({}));
  pdfWin.destroy();
  await js(`window.olympus.tasks.send(${JSON.stringify(chatId)}, 'summarize the paper', [{ name: 'paper.pdf', path: ${JSON.stringify(pdfPath)} }])`);
  await waitFor(`document.querySelector('#chat-timeline .file-chip')`);
  await idle();
  await js(`document.querySelector('#chat-timeline .file-chip').click()`);
  await waitFor(`document.querySelector('#pv-iframe')?.src.includes('paper.pdf')`);
  await sleep(1500);
  r.pdfFrameSandboxed = await js(`document.querySelector('#pv-iframe').hasAttribute('sandbox')`);
  await shot('8-pdf');

  // Quote from the conversation: two parts in turn, each above its own comment.
  const pick = (nth) => js(`(() => {
    const p = [...document.querySelectorAll('#chat-timeline .ev.text .md')].at(${nth});
    p.scrollIntoView({ block: 'center' });
    const range = document.createRange(); range.selectNodeContents(p);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    return sel.toString().trim();
  })()`);
  const typeMore = (text) => js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value += ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); })()`);
  const quoted = (text) => text.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
  const firstPart = await pick(-2);
  await waitFor(`document.querySelector('.ask-btn:not([hidden])')`);
  // Right above the selected words, not the middle of their paragraph.
  r.quoteOffset = await js(`(() => { const b = document.querySelector('.ask-btn').getBoundingClientRect(); const t = [...document.querySelectorAll('#chat-timeline .ev.text .md')].at(-2).querySelector('p'); const x = document.createRange(); x.selectNodeContents(t.firstChild); const w = x.getBoundingClientRect(); return [Math.round(b.left + b.width / 2 - (w.left + w.width / 2)), Math.round(w.top - b.bottom)]; })()`);
  assert.ok(Math.abs(r.quoteOffset[0]) <= 8 && r.quoteOffset[1] >= 0 && r.quoteOffset[1] <= 16, String(r.quoteOffset));
  await shot('8-quote-select');
  await js(`document.querySelector('.ask-btn').click()`);
  await waitFor(`document.activeElement?.matches('.reply-box textarea')`);
  assert.equal(await js(`CSS.highlights.get('reply-quote')?.size`), 1, 'the quoted words stay marked');
  await shot('8-reply-box');
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value = 'First comment'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
  assert.equal(await js(`document.querySelector('.reply-box') === null && !CSS.highlights.get('reply-quote')`), true);
  const secondPart = await pick(-1);
  await waitFor(`document.querySelector('.ask-btn:not([hidden])')`);
  await js(`document.querySelector('.ask-btn').click()`);
  // Written, then clicked away: kept as a chip, not lost.
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value = 'Second commen'; t.dispatchEvent(new Event('input')); })()`);
  await js(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  assert.equal(await js(`document.querySelector('.reply-box')`), null);
  assert.deepEqual(await js(`[...document.querySelectorAll('#composer .q-label')].map(l => l.textContent)`), ['First comment', 'Second commen']);
  // Each chip says what it replies to, before the reply: several replies may all be "yes".
  const oneLine = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 200);
  assert.deepEqual(await js(`[...document.querySelectorAll('#composer .q-quote')].map(l => l.textContent)`), [oneLine(firstPart), oneLine(secondPart)]);
  r.chipFits = await js(`[...document.querySelectorAll('#composer .q-chip')].every(c => c.getBoundingClientRect().width <= 400 && c.querySelector('.ui-ico').getBoundingClientRect().width === 14)`);
  assert.equal(r.chipFits, true);
  // The pointer on a chip marks the passage in the conversation, in the reply it was taken from.
  const point = (n, type) => js(`document.querySelectorAll('#composer .q-chip')[${n}].dispatchEvent(new PointerEvent('${type}'))`);
  const marked = () => js(`(() => {
    const mark = CSS.highlights.get('quote-at');
    if (!mark?.size) return null;
    const [range] = mark, replies = [...document.querySelectorAll('#chat-timeline .ev.text')];
    return { text: range.toString().replace(/\\s+/g, ''), reply: replies.indexOf(range.startContainer.parentElement.closest('.ev.text')) - replies.length };
  })()`);
  assert.equal(await marked(), null);
  await point(0, 'pointerenter');
  assert.deepEqual(await marked(), { text: firstPart.replace(/\s+/g, ''), reply: -2 });
  await point(0, 'pointerleave');
  assert.equal(await marked(), null, 'only while the pointer is there');
  await point(1, 'pointerenter');
  assert.deepEqual(await marked(), { text: secondPart.replace(/\s+/g, ''), reply: -1 });
  await shot('8-quote-marked');
  // A chip opens its box again, above it.
  await js(`document.querySelectorAll('#composer .q-open')[1].click()`);
  await waitFor(`document.querySelector('.reply-box [data-remove]') && document.querySelector('#composer .q-chip.editing')`);
  // Its box marks the passage while it is open, in place of the chip.
  assert.deepEqual(await js(`[CSS.highlights.get('reply-quote')?.size, CSS.highlights.has('quote-at')]`), [1, false]);
  r.reopened = await js(`(() => { const b = document.querySelector('.reply-box').getBoundingClientRect(), c = document.querySelector('#composer .q-chip.editing').getBoundingClientRect(); return b.bottom <= c.top; })()`);
  assert.equal(r.reopened, true);
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value += 't'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
  await typeMore('And one more thing');
  await shot('8-quote-chips');
  const draft = `${quoted(firstPart)}\n\nFirst comment\n\n${quoted(secondPart)}\n\nSecond comment\n\nAnd one more thing`;
  assert.equal(await js(`document.querySelector('.ask-btn') === null && getSelection().toString() === ''`), true);
  // Escape only drops the selection: the app's own handler, which stops the agent, must not see it.
  await pick(-1);
  await waitFor(`document.querySelector('.ask-btn')`);
  assert.equal(await js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`), false);
  assert.equal(await js(`document.querySelector('.ask-btn')`), null);
  await shot('8-quote-draft');
  await js(`document.querySelector('#composer [data-send]').click()`);
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.user blockquote').length === 2`);
  await idle();
  const sent = await js(`window.olympus.tasks.events('${chatId}').then(events => events.findLast(e => e.kind === 'user').text)`);
  assert.equal(sent, draft);
  r.quote = 'passed';
  await shot('8-quote-sent');
  // Sent from the box at once: only that reply, the message box keeps what was typed.
  const third = await pick(-1);
  await waitFor(`document.querySelector('.ask-btn:not([hidden])')`);
  await js(`document.querySelector('.ask-btn').click()`);
  await typeMore('Still here');
  // Saved on this device before the reply goes out, and still saved after: only the reply was sent.
  const savedDraft = () => js(`window.olympus.drafts.read('${chatId}')`);
  const draftIs = async (test, what) => { for (let i = 0; i < 80; i++) { if (test(await savedDraft())) return; await sleep(100); } throw new Error(`draft: ${what}`); };
  await draftIs((d) => d?.tail === 'Still here', 'saved before the reply');
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.focus(); t.value = 'Right away'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true })); })()`);
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.user blockquote').length === 3 && !document.querySelector('.reply-box')`);
  await idle();
  assert.equal(await js(`window.olympus.tasks.events('${chatId}').then(events => events.findLast(e => e.kind === 'user').text)`), `${quoted(third)}\n\nRight away`);
  assert.equal(await js(`document.querySelector('#composer [data-input]').value`), 'Still here');
  assert.equal((await savedDraft())?.tail, 'Still here', 'the draft on disk outlives a reply sent from the box');
  await js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ''; t.dispatchEvent(new Event('input')); })()`);
  // Left open while another session takes the pane: the box goes, what was written stays with its session.
  await pick(-1);
  await waitFor(`document.querySelector('.ask-btn:not([hidden])')`);
  await js(`document.querySelector('.ask-btn').click()`);
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value = 'Left open'; t.dispatchEvent(new Event('input')); })()`);
  await js(`document.querySelector('#new-session').click()`);
  await waitFor(`!document.querySelector('.reply-box')`);
  await draftIs((d) => d?.parts?.[0]?.reply === 'Left open', 'kept from the box that was left open');
  await js(`document.querySelector('[data-session="${chatId}"] .session-open').click()`);
  await waitFor(`document.querySelector('#composer .q-chip .q-label')?.textContent === 'Left open'`);
  await js(`document.querySelector('#composer .q-chip .q-x').click()`);
  // A letter that is in a reply more than once: the chip marks the one that was chosen, also after it was saved.
  const again = await js(`(() => {
    const md = [...document.querySelectorAll('#chat-timeline .ev.text .md')].at(-1);
    md.scrollIntoView({ block: 'center' });
    const walk = document.createTreeWalker(md, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) for (const c of new Set(n.data.replace(/\\s/g, ''))) {
      const second = n.data.indexOf(c, n.data.indexOf(c) + 1);
      if (second < 0) continue;
      const range = document.createRange(); range.setStart(n, second); range.setEnd(n, second + 1);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      window.chosen = { node: n, at: second };
      return c;
    }
  })()`);
  assert.ok(again, 'a letter twice in the last reply');
  await waitFor(`document.querySelector('.ask-btn:not([hidden])')`);
  await js(`document.querySelector('.ask-btn').click()`);
  await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value = 'This one'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
  await draftIs((d) => d?.parts?.[0]?.at?.n >= 1 && d.parts[0].at.seq > 0, 'where the quote is from is saved with it');
  await point(0, 'pointerenter');
  assert.deepEqual(await js(`(() => { const [range] = CSS.highlights.get('quote-at') || []; return range && [range.startContainer === chosen.node, range.startOffset === chosen.at, range.toString()]; })()`), [true, true, again]);
  // Taken away under the pointer: nothing stays marked.
  await js(`document.querySelector('#composer .q-chip .q-x').click()`);
  assert.equal(await js(`CSS.highlights.has('quote-at')`), false);
  // A word that is in one message many hundreds of times, as in a log: the place chosen near its end is
  // the one that is found again, not one of the first few hundred and not the last of the conversation.
  const far = await js(`(async () => {
    const { anchor, findQuote } = await import('./quote-mark.js');
    const host = document.querySelector('#chat-timeline [data-event-seq]');
    const p = document.createElement('p');
    p.textContent = 'the line of a log, and the next. '.repeat(900);
    host.append(p);
    const node = p.firstChild, from = node.data.lastIndexOf('the', node.data.length - 40);
    const range = document.createRange(); range.setStart(node, from); range.setEnd(node, from + 3);
    const at = anchor(range, 'the');
    const found = findQuote(document.querySelector('#chat-timeline'), 'the', at);
    const result = [at?.n > 400, found?.startContainer === node, found?.startOffset === from];
    p.remove();
    return result;
  })()`);
  assert.deepEqual(far, [true, true, true], 'the place of a word that is in a message hundreds of times');

  // A code block in a reply: the copy button comes to the block the pointer is on, and copies the code alone.
  await js(`(() => { window.copiedCode = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.copiedCode.push(t); } } }); })()`);
  await say('show code\n```js\nconst a = 1;\n  b();\n```\nand a second\n```sh\nnpm test\n```');
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.text:last-of-type pre.code, #chat-timeline .ev.text pre.code').length >= 2`);
  await idle();
  const block = (n) => `[...document.querySelectorAll('#chat-timeline pre.code')].filter(p => !p.hidden).at(${n})`;
  assert.equal(await js(`document.querySelector('.code-copy:not([hidden])')`), null, 'nothing until the pointer is on a block');
  const hover = (n) => js(`(() => { const p = ${block(n)}; p.scrollIntoView({ block: 'center' }); (p.querySelector('code') || p).dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); })()`);
  await hover(-2);
  await waitFor(`document.querySelector('.code-copy:not([hidden])')`);
  r.copyAt = await js(`(() => { const b = document.querySelector('.code-copy').getBoundingClientRect(), p = ${block(-2)}.getBoundingClientRect(); return [Math.round(p.right - b.right), Math.round(b.top - p.top), b.bottom <= p.bottom]; })()`);
  assert.ok(r.copyAt[0] >= 4 && r.copyAt[0] <= 10 && r.copyAt[1] >= 4 && r.copyAt[1] <= 10 && r.copyAt[2], String(r.copyAt));
  await shot('9-code-copy');
  await js(`document.querySelector('.code-copy').click()`);
  await waitFor(`document.querySelector('.code-copy.done')`);
  await shot('9-code-copied');
  await hover(-1);
  assert.equal(await js(`document.querySelector('.code-copy').classList.contains('done')`), false, 'another block starts afresh');
  await js(`document.querySelector('.code-copy').click()`);
  await waitFor(`window.copiedCode.length === 2`);
  assert.deepEqual(await js(`window.copiedCode`), ['const a = 1;\n  b();', 'npm test']);
  // It follows the block when the conversation scrolls, and goes when the pointer leaves.
  await js(`(() => { const l = document.querySelector('#chat-timeline'); l.scrollTop -= 30; })()`);
  await sleep(120);
  r.copyFollows = await js(`(() => { const b = document.querySelector('.code-copy').getBoundingClientRect(), p = ${block(-1)}.getBoundingClientRect(); return Math.round(b.top - p.top); })()`);
  assert.ok(r.copyFollows >= 4 && r.copyFollows <= 10, String(r.copyFollows));
  await js(`document.querySelector('.chat-head').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
  assert.equal(await js(`document.querySelector('.code-copy:not([hidden])')`), null);
  // The code of a diagram, once shown: beside the figure's own buttons, not on top of them.
  if (await js(`!!document.querySelector('#chat-timeline .figure [data-code]')`)) {
    await js(`(() => { const f = document.querySelector('#chat-timeline .figure'); f.scrollIntoView({ block: 'center' }); f.querySelector('[data-code]').click(); f.querySelector('pre.code').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); })()`);
    await waitFor(`document.querySelector('.code-copy:not([hidden])')`);
    assert.ok(await js(`(() => { const b = document.querySelector('.code-copy').getBoundingClientRect(), t = document.querySelector('#chat-timeline .figure .figure-tools').getBoundingClientRect(); return b.right <= t.left; })()`));
    await js(`document.querySelector('#chat-timeline .figure [data-code]').click()`);
  }
  await js(`document.querySelector('.chat-head').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);

  // 6. Export the Markdown document as PDF.
  await js(`[...document.querySelectorAll('#chat-timeline .artifact-card')].find(c => c.querySelector('.art-name')?.textContent === 'notes.md').click()`);
  await waitFor(`document.querySelector('#pv-iframe')?.src.includes('notes.md')`);
  await js(`document.querySelector('[data-pdf]').click()`);
  const end = Date.now() + 15000;
  while (!fs.existsSync(exported) && Date.now() < end) await sleep(200);
  r.exportedPdf = fs.existsSync(exported) ? fs.readFileSync(exported).slice(0, 5).toString() + ` ${fs.statSync(exported).size} bytes` : 'missing';

  // 7. Isolation: a page cannot read another conversation's files or reach the network.
  await js(`document.querySelector('#new-session').click()`);
  await sleep(200);
  await say('make another report');
  await waitFor(`document.querySelector('#chat-timeline .ev > .artifact-card')`);
  await idle();
  r.isolation = await inFrame(`(async () => {
    const other = await fetch('olympus-preview://${chatId}/report.html').then(r => 'read ' + r.status).catch(() => 'blocked');
    const net = await fetch('https://example.com/').then(r => 'reached ' + r.status).catch(() => 'blocked');
    const own = await fetch(location.href.split('?')[0]).then(r => 'own ' + r.status).catch(e => 'own failed ' + e.message);
    return [other, net, own].join(', ');
  })()`);

  // 8. Pasting an image into the message box attaches it.
  await js(`(async () => {
    const dt = new DataTransfer();
    const canvas = document.createElement('canvas');
    canvas.width = 760; canvas.height = 380;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 760, 380);
    ctx.fillStyle = '#25213b'; ctx.font = '600 24px sans-serif';
    ctx.fillText('Inference latency', 40, 51);
    ctx.font = '16px sans-serif'; ctx.fillStyle = '#656077';
    ctx.fillText('P95 · milliseconds', 40, 80);
    [18, 22, 30, 38, 51, 68, 90].forEach((v, i) => {
      ctx.fillStyle = i === 6 ? '#51468a' : '#b6afe1';
      ctx.fillRect(45 + 99*i, 324 - v*2.25, 62, v*2.25);
      ctx.fillStyle = '#413a66'; ctx.fillText(v, 64 + 99*i, 314 - v*2.25);
      ctx.fillText(2 ** i + '×', 64 + 99*i, 350);
    });
    const blob = await new Promise(done => canvas.toBlob(done));
    for (const name of ['clip.png','second.png']) dt.items.add(new File([blob], name, { type: 'image/png' }));
    const input = document.querySelector('#composer [data-input]');
    input.value = 'Check these numbers'; input.dispatchEvent(new Event('input'));
    input.focus(); input.setSelectionRange(6,11);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`);
  await waitFor(`document.querySelectorAll('#composer .att-preview').length === 2`);
  r.pastedChip = await js(`document.querySelector('#composer .att-chip .nm').textContent`);
  await shot('9-paste');
  await js(`document.querySelector('.att-preview').click()`);
  await waitFor(`document.querySelector('dialog[open] .image-size')?.textContent === '760 × 380'`);
  await shot('9-image-preview');
  // Copying it: the button, ⌘C and the menu. Stands in for the clipboard, so yours is left alone.
  const copied = [];
  clipboard.writeImage = (image) => copied.push(image.getSize());
  const key = JSON.stringify({ key: 'c', metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin', bubbles: true, cancelable: true });
  const pickCopy = (sel) => js(`(() => {
    document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }));
    [...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === 'Copy image').click();
  })()`);
  const copies = async (n) => { for (let i = 0; i < 100 && copied.length < n; i++) await sleep(50); assert.equal(copied.length, n); };
  await js(`document.querySelector('.image-preview [data-copy]').click()`);
  await copies(1);
  await waitFor(`document.querySelector('.image-preview [data-copy]').title === 'Copied'`);
  await js(`document.querySelector('.image-preview').dispatchEvent(new KeyboardEvent('keydown', ${key}))`);
  await copies(2);
  await pickCopy('.image-preview img');
  await copies(3);
  assert.equal(await js(`!!document.querySelector('.image-preview[open]')`), true);
  await pickCopy('#composer .att-preview');
  await copies(4);
  assert.deepEqual(copied, Array(4).fill({ width: 760, height: 380 }));
  nativeTheme.themeSource = 'dark';
  await waitFor(`matchMedia('(prefers-color-scheme: dark)').matches`);
  await shot('9-image-preview-dark');
  nativeTheme.themeSource = 'light';
  await js(`document.querySelector('.image-preview [data-plus]').click()`);
  assert.equal(await js(`document.querySelector('.image-zoom').textContent`), '140%');
  await js(`document.querySelector('.image-preview [data-fit]').click()`);
  assert.equal(await js(`document.querySelector('.image-zoom').textContent`), '100%');
  await js(`document.querySelector('.image-preview img').dispatchEvent(new MouseEvent('dblclick'))`);
  assert.equal(await js(`document.querySelector('.image-zoom').textContent`), '200%');
  await js(`document.querySelector('.image-preview').dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight', bubbles:true }))`);
  await waitFor(`document.querySelector('.image-preview strong').textContent === 'second.png' && document.querySelector('.image-zoom').textContent === '100%'`);
  await js(`document.querySelector('.image-preview').dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true }))`);
  await waitFor(`!document.querySelector('.image-preview') && document.activeElement.matches('#composer [data-input]')`);
  assert.deepEqual(await js(`[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]`), ['Check these numbers', 6, 11]);
  await js(`document.querySelectorAll('.att-preview')[1].click(); document.querySelector('.image-preview').click()`);
  await waitFor(`!document.querySelector('.image-preview')`);
  assert.equal(await js(`document.querySelectorAll('.att-preview').length`), 2);
  await js(`document.querySelector('#composer .att-chip .x').click()`);
  assert.equal(await js(`document.querySelector('.att-preview .nm').textContent`), 'second.png');
  await js(`document.querySelector('.att-preview').click()`);
  assert.equal(await js(`document.querySelector('.image-nav').hidden`), true);
  await js(`document.querySelector('.image-preview [data-done]').click()`);
  await waitFor(`!document.querySelector('.image-preview')`);
  await js(`document.querySelector('#composer .att-chip .x').click()`);
  await js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ''; t.dispatchEvent(new Event('input')); })()`);

  // A long text paste becomes an attachment too; a short one is left to the message box.
  const pasteText = (text) => js(`(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', ${JSON.stringify(text)});
    const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.querySelector('#composer [data-input]').dispatchEvent(e);
    return e.defaultPrevented;
  })()`);
  const chips = () => js(`[...document.querySelectorAll('#composer .att-chip')].map((c) => [c.querySelector('.nm').textContent, c.querySelector('.muted').textContent])`);
  const box = () => js(`document.querySelector('#composer [data-input]').value`);
  const log = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行 <b>log</b>`).join('\n') + '\n';
  r.shortPaste = await pasteText('x'.repeat(2000));
  r.fortyLines = await pasteText(Array(40).fill('a').join('\n'));
  r.noChips = await chips();
  await js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = 'Look: '; t.dispatchEvent(new Event('input')); })()`);
  r.longPaste = await pasteText(log);
  await waitFor(`document.querySelectorAll('#composer .att-chip').length === 1`);
  await pasteText('y'.repeat(2001));
  await waitFor(`document.querySelectorAll('#composer .att-chip').length === 2`);
  r.textChips = await chips();
  r.boxKept = await box();
  await shot('9b-paste-text');
  await js(`document.querySelector('#composer .as-text').click()`);
  r.textBack = (await box()) === 'Look: ' + log;
  r.chipsAfter = await chips();
  // Sent without a message, then opened from the conversation with its text intact.
  await js(`(() => { const t = document.querySelector('#composer [data-input]'); t.value = ''; t.dispatchEvent(new Event('input')); })()`);
  await pasteText(log);
  await waitFor(`document.querySelectorAll('#composer .att-chip').length === 2`);
  await js(`document.querySelector('#composer [data-send]').click()`);
  await waitFor(`[...document.querySelectorAll('#chat-timeline .ev.user')].pop().querySelectorAll('.file-chip').length === 2`);
  await idle();
  r.sentFiles = await js(`[...[...document.querySelectorAll('#chat-timeline .ev.user')].pop().querySelectorAll('.file-chip')].map((c) => c.dataset.file)`);
  const uploads = await js(`window.olympus.tasks.list().then((l) => l.find((t) => t.id === document.querySelector('.session-row.selected').dataset.session).uploadsDir)`);
  r.savedText = fs.readFileSync(path.join(uploads, 'Pasted text (2).txt'), 'utf8') === log;

  // 9. Effort and context: the ring appears after a reply, opens a breakdown, effort changes apply.
  await waitFor(`!document.querySelector('#composer [data-context]').hidden`);
  r.ringTitle = await js(`document.querySelector('#composer [data-context]').title`);
  await js(`document.querySelector('#composer [data-context]').click()`);
  await waitFor(`document.querySelector('#ctx-pop .ctx-row')`);
  r.contextPopover = await js(`document.querySelector('#ctx-pop').innerText.replace(/\\s+/g, ' ').trim()`);
  await shot('10-context');
  await js(`document.body.click()`);
  // Model picker: the session's provider is fixed; pick a level on the effort slider.
  await js(`document.querySelector('#composer [data-model]').click()`);
  await waitFor(`document.querySelector('#model-pop .mp-slider [data-level]')`);
  r.pickerCodexLocked = await js(`document.querySelector('#model-pop [data-provider=codex]').disabled`);
  r.effortOptions = await js(`[...document.querySelectorAll('#model-pop .mp-slider [data-level]')].map(b => b.dataset.level)`);
  await shot('11-model-picker');
  await js(`document.querySelector('#model-pop [data-level=high]').click()`);
  await waitFor(`document.querySelector('#composer [data-model] .mb-effort')?.textContent === 'High'`);
  const convId = await js(`document.querySelector('.session-row.selected')?.dataset.session`);
  r.effortSaved = await js(`window.olympus.tasks.list().then(l => l.find(t => t.id === ${JSON.stringify(convId)})?.effort)`);
  // A picture that was sent can be copied too, from the message and where it is open. Any format.
  copied.length = 0;
  await js(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 200;
    const g = canvas.getContext('2d');
    g.fillStyle = '#a99fe0'; g.fillRect(0, 0, 320, 200);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/webp'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'sent.webp', { type: 'image/webp' }));
    document.querySelector('#composer [data-input]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`);
  await waitFor(`document.querySelector('#composer .att-preview')`);
  await js(`document.querySelector('#composer [data-send]').click()`);
  const chip = '#chat-timeline .file-chip[data-kind=image]';
  await waitFor(`document.querySelector('${chip}')`);
  await idle();
  await js(`document.querySelector('${chip}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 }))`);
  await shot('12-copy-sent');
  await js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === 'Copy image').click()`);
  await copies(1);
  await js(`document.querySelector('${chip}').click()`);
  await waitFor(`[...document.querySelectorAll('.document-pane iframe[id]:not(.loading)')].some((f) => f.src.includes('sent.webp'))`);
  await js(`document.querySelector('.document-pane [data-copy]').click()`);
  await copies(2);
  const inSent = (code) => wc.mainFrame.frames.find((f) => f.url.includes('sent.webp')).executeJavaScript(code);
  await inSent(`document.dispatchEvent(new KeyboardEvent('keydown', ${key}))`);
  await copies(3);
  await inSent(`document.querySelector('img').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
  await waitFor(`document.querySelector('.ws-menu')`);
  await js(`document.querySelector('.ws-menu button').click()`);
  await copies(4);
  assert.deepEqual(copied, Array(4).fill({ width: 320, height: 200 }));
  await shot('12-copy-open');
  r.conversations = await js(`document.querySelectorAll('#session-list .session-row').length`);
  r.errors = errors;
  assert.deepEqual(errors.filter(e => !e.includes('Content Security Policy')), []);
  assert.deepEqual([r.shortPaste, r.fortyLines, r.noChips], [false, false, []]);
  assert.deepEqual(r.textChips, [['Pasted text', '60 lines'], ['Pasted text', '2,001 characters']]);
  assert.deepEqual([r.longPaste, r.boxKept, r.textBack], [true, 'Look: ', true]);
  assert.deepEqual(r.chipsAfter, [['Pasted text', '2,001 characters']]);
  assert.deepEqual(r.sentFiles, ['__uploads/Pasted text.txt', '__uploads/Pasted text (2).txt']);
  assert.equal(r.savedText, true);
  assert.equal(r.levelShown, true);
  assert.equal(r.conversations, 2);
  assert.equal(r.isolation, 'blocked, blocked, own 200');
  assert.equal(r.narrowOverflow, 0);
  assert.equal(r.framesWhileSwitching, 1);
  assert.equal(r.versionLabel, 'Version 2');
  assert.equal(r.versionLabelOld, 'Version 1');
  assert.equal(r.oldVersionNote, true);
  assert.equal(r.backToLatest, 'Version 2');
  assert.ok(r.scrollKept.before > 0 && Math.abs(r.scrollKept.before - r.scrollKept.after) < 3);
  assert.equal(r.darkBackground, 'rgb(21, 23, 28)');
  assert.equal(r.csvSorted[0].split('|').reverse().join('|'), r.csvSorted[1]);
  assert.deepEqual(r.tabs.filter((t) => t.startsWith('*')), ['*figure.svg']);
  assert.equal(r.tabsAfterClose.length, r.tabs.length - 1);
  assert.equal(r.tabsAfterClose.filter((t) => t.startsWith('*')).length, 1);
  assert.match(r.exportedPdf, /^%PDF-/);
  assert.equal(r.reportV2, 'make it better');
  assert.equal(r.reportV1, 'make a report');
  assert.ok(r.markdown.highlighted && r.markdown.katex && r.markdown.mermaid);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r, null, 2));
  app.exit(0);
}

require('../../src/main/main.js');
