// Writing near the top of a long note after reading its end: the window's memory must stay where it was,
// not grow with every key (CodeMirror kept each partial parse; see finishParse in note-editor.js).
// Temporary data, in the background. About half a minute.
// Run: npx electron test/e2e/note-memory.js [--out=/tmp/olympus-note-memory]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-note-memory-'));
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'note-memory');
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
  async function run() {
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Performance.enable');
    const heap = async () => { for (let i = 0; i < 3; i++) { await wc.debugger.sendCommand('HeapProfiler.collectGarbage'); await sleep(100); } const { metrics } = await wc.debugger.sendCommand('Performance.getMetrics'); return metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576; };
    const key = async (k, code, vk) => { for (const type of ['keyDown', 'keyUp']) await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: k, code, modifiers: 4, windowsVirtualKeyCode: vk }); };
    await wait(`$('[data-project="p1"] [data-action=workspace]')`);
    // 3.5 MB of headings, to-dos, links and tables.
    let body = '# Long note\n\n';
    for (let i = 0; body.length < 3.5 * 1048576; i++) body += `## Section ${i}\n\n- [ ] task ${i} with a [link](https://example.com/${i}) and **bold** text\n- [x] done ${i}\n\n| a | b | c |\n|---|---|---|\n| ${i} | ${i * 2} | ${i * 3} |\n\nSome prose about item ${i}, ${'words '.repeat(12)}\n\n`;
    const id = await js(`return await api.notes.create(null, 'Long note')`);
    await js(`await api.notes.write(${JSON.stringify(id)}, ${JSON.stringify(body)}, null)`);
    await js(`$('.rail-btn[data-view="notes"]').click()`);
    await sleep(800);
    await js(`[...document.querySelectorAll('#view-notes button, #view-notes [data-id]')].find(e => e.textContent.trim().startsWith('Long note'))?.click()`);
    await wait(`$('#view-notes .cm-content') && $('#view-notes .cm-content').textContent.includes('Long note')`, 30000);
    await js(`$('#view-notes .cm-content').focus()`);
    await key('End', 'End', 35);   // read to its end: the whole note is parsed
    await sleep(2000);
    const before = await heap();
    await key('Home', 'Home', 36);
    await sleep(800);
    for (let i = 0; i < 30; i++) { await wc.insertText('y'); await js('return 1'); }
    await sleep(1500);
    const after = await heap();
    assert.ok(after - before < 40, `30 keys took the heap from ${before.toFixed(0)} MB to ${after.toFixed(0)} MB`);
    await sleep(2500);
    assert.equal((await js(`return (await api.notes.read(${JSON.stringify(id)})).text`)).slice(0, 32), 'y'.repeat(30) + '# ');
    assert.deepEqual([...new Set(errors)], []);
    console.log(`Note memory: 30 keys in a 3.5 MB note kept the window's heap at ${after.toFixed(0)} MB (${before.toFixed(0)} MB before).`);
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); shot('failed').finally(() => app.exit(1)); }));
});
require('../../src/main/main');
