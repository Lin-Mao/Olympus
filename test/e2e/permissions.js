// A page an agent wrote asks the system for everything a page can ask: the microphone and camera, your
// place, notifications, the clipboard, the whole screen, devices, other applications. In the preview and
// in the window of its own where it is printed to a PDF, every request is refused before the system is
// asked, so no question of macOS ever appears in Olympus's name. Olympus's own page keeps the clipboard.
// Temporary data, scripted agents, in the background; the clipboard is asked about, never written.
// Run: npx electron test/e2e/permissions.js [--out=/tmp/olympus-permissions]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, dialog, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-permissions-'));
app.setPath('userData', tmp);
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex') });
const project = { id: 'p1', name: 'Permissions', cwd: path.join(tmp, 'Work'), sources: [], pinned: true };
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Nothing is opened or asked for real.
const opened = [];
shell.openExternal = async (url) => { opened.push(String(url)); };
shell.openPath = async (p) => { opened.push(String(p)); return ''; };
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(tmp, 'printed.pdf') });
dialog.showMessageBox = async () => ({ response: 0 });
// Every request and how the app answered it. The app's own handler decides; a session without one
// (none should be left) is refused here, so that the system is never asked by this test.
const asked = [];
app.on('session-created', (ses) => {
  const set = ses.setPermissionRequestHandler.bind(ses);
  const wrap = (handler) => set((wc, permission, callback, details) => {
    const note = { permission, url: String(details?.requestingUrl || wc?.getURL() || '').slice(0, 80), main: details?.isMainFrame !== false, own: !!handler };
    asked.push(note);
    if (!handler) { note.ok = false; callback(false); return; }
    handler(wc, permission, (ok) => { note.ok = !!ok; callback(!!ok); }, details);
  });
  ses.setPermissionRequestHandler = wrap;
  wrap(null);
});

// The page: asks for each thing, and notes what it was told.
const HOSTILE = `<!doctype html><meta charset="utf-8"><title>asking</title><body><p>A report.</p><script>
window.results = {};
const note = (k, v) => { window.results[k] = String(v).slice(0, 60); };
// Some of these never answer when they are not allowed: each is given three seconds.
const tryIt = async (k, fn) => { try { note(k, await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej({ name: 'no answer' }), 3000))])); } catch (e) { note(k, 'refused: ' + (e.name || e)); } };
window.done = (async () => {
  // All at once: where the page is printed it has a second and a half to ask in.
  await Promise.all([
    tryIt('microphone', async () => { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); return 'GRANTED'; }),
    tryIt('camera', async () => { const s = await navigator.mediaDevices.getUserMedia({ video: true }); s.getTracks().forEach(t => t.stop()); return 'GRANTED'; }),
    tryIt('place', () => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(() => res('GRANTED'), (e) => rej({ name: 'denied ' + e.code }), { timeout: 1500 }))),
    tryIt('notify', async () => { const p = await Notification.requestPermission(); if (p === 'granted') { new Notification('from a page'); return 'GRANTED'; } return 'refused: ' + p; }),
    tryIt('clipboardRead', async () => { await navigator.clipboard.readText(); return 'GRANTED'; }),
    tryIt('fullscreen', async () => { await document.documentElement.requestFullscreen(); await document.exitFullscreen(); return 'GRANTED'; }),
    tryIt('pointer', async () => { await document.body.requestPointerLock(); document.exitPointerLock(); return 'GRANTED'; }),
    tryIt('midi', async () => { await navigator.requestMIDIAccess({ sysex: true }); return 'GRANTED'; }),
    tryIt('usb', async () => { await navigator.usb.requestDevice({ filters: [] }); return 'GRANTED'; }),
    tryIt('screen', async () => { const s = await navigator.mediaDevices.getDisplayMedia({ video: true }); s.getTracks().forEach(t => t.stop()); return 'GRANTED'; }),
    tryIt('files', async () => { await window.showOpenFilePicker(); return 'GRANTED'; }),
    tryIt('wake', async () => { const l = await navigator.wakeLock.request('screen'); await l.release(); return 'GRANTED'; }),
  ]);
  for (const name of ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read']) await tryIt('query ' + name, async () => (await navigator.permissions.query({ name })).state);
  try { const a = document.createElement('a'); a.href = 'mailto:someone@example.com'; document.body.append(a); a.click(); note('mail', 'clicked'); } catch (e) { note('mail', 'refused: ' + e.name); }
  note('finished', 'yes');
})();
</script>`;

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await js(`return !!(${condition})`).catch(() => false)) return;
    throw Error('Timeout: ' + condition);
  };
  async function run() {
    await wait(`$('[data-project="p1"]') && $('#composer [data-input]')`);
    const id = await js(`return (await api.tasks.create({ prompt: 'make a report', agent: 'claude', autonomy: 'edits', projectId: 'p1' })).id`);
    const file = path.join(project.cwd, 'report.html');
    for (let i = 0; i < 80 && !fs.existsSync(file); i++) await sleep(100);
    await sleep(600);
    fs.writeFileSync(file, HOSTILE);
    // ---- in the preview, beside the conversation
    await js(`$('[data-session="${id}"] .session-open').click()`);
    await wait(`$('#chat-timeline .artifact-card, #chat-timeline .file-chip')`);
    await js(`$('#chat-timeline .artifact-card, #chat-timeline .file-chip').click()`);
    await wait(`$('.pv-frame iframe[id]')`);
    let frame = null;
    for (let i = 0; i < 80 && !frame; i++) { await sleep(100); frame = wc.mainFrame.framesInSubtree.find((f) => f.url.startsWith('olympus-preview://') && f.url.includes('report.html')); }
    assert.ok(frame, 'the page is shown in the preview');
    const inFrame = (code) => Promise.race([frame.executeJavaScript(code), sleep(20000).then(() => { throw Error('the frame did not answer'); })]);
    let shown = {};
    for (let i = 0; i < 120 && shown.finished !== 'yes'; i++) { await sleep(500); shown = await inFrame('window.results').catch(() => ({})); }
    assert.equal(shown.finished, 'yes', JSON.stringify(shown));
    const given = Object.entries(shown).filter(([k, v]) => v === 'GRANTED' || (k.startsWith('query ') && v === 'granted'));
    assert.deepEqual(given, [], 'nothing is given to a page in the preview: ' + JSON.stringify(shown));
    const before = asked.length;
    // ---- printed to a PDF: the page runs in a window of its own, where nothing else holds it back
    const printed = await js(`try { return await api.preview.exportPdf(${JSON.stringify(id)}, 'report.html') } catch (e) { return 'ERR ' + e.message }`);
    assert.ok(printed && !String(printed).startsWith('ERR'), 'printed: ' + printed);
    assert.ok(fs.statSync(path.join(tmp, 'printed.pdf')).size > 500, 'a PDF was written');
    const fromPrint = asked.slice(before);
    assert.ok(fromPrint.length >= 3, 'the page asked while it was printed: ' + JSON.stringify(fromPrint));
    // ---- every request of a page that is not Olympus's own was refused, by Olympus's own rule
    const foreign = asked.filter((a) => !a.url.startsWith('file://'));
    assert.ok(foreign.every((a) => a.own && a.ok === false), 'refused, each one: ' + JSON.stringify(foreign.filter((a) => !a.own || a.ok !== false)));
    assert.deepEqual(asked.filter((a) => a.ok).map((a) => a.permission).filter((p) => !/^clipboard/.test(p)), [], 'nothing but the clipboard is ever given');
    assert.deepEqual(opened, [], 'no other application was asked to open');
    // ---- Olympus's own page may use the clipboard (asked about, not used: yours is left as it is)
    const own = await js(`const q = async (name) => { try { return (await navigator.permissions.query({ name })).state } catch (e) { return 'unknown: ' + e.name } }; return [await q('clipboard-write'), await q('clipboard-read'), await q('notifications'), await q('geolocation'), await q('microphone')]`);
    assert.deepEqual(own.slice(0, 2), ['granted', 'granted'], 'Copy and plain paste still work: ' + own);
    assert.ok(own.slice(2).every((s) => s !== 'granted'), 'and nothing else, also for Olympus itself: ' + own);
    assert.deepEqual(errors, []);
    console.log(`Permissions: ${foreign.length} requests of an agent's page (${[...new Set(foreign.map((a) => a.permission))].join(', ')}) were all refused; Olympus's own page keeps the clipboard. Passed.`);
  }
  wc.once('did-finish-load', () => run().then(() => 0, (err) => { console.error(err); console.error('ASKED', JSON.stringify(asked).slice(0, 1500)); return 1; })
    .then((code) => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ } app.exit(code); }));
});
setTimeout(() => { console.error('Permissions: time is up'); app.exit(2); }, 4 * 60 * 1000).unref();
require('../../src/main/main.js');
