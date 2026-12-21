// Weeks of use in an hour: the same rounds of work again and again, and what every process holds after each.
// A temporary profile, scripted agents and a plain shell, in the background. Nothing may keep growing:
// memory of the main process, the window and the helpers, child processes, open files, threads, and the
// collections the main process keeps. Each round ends where it started, so a round that leaves something
// behind shows as a slope over the rounds.
// Run: npx electron test/e2e/soak.js --rounds=40 [--out=/tmp/olympus-soak] [--keep=4]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
process.env.SHELL = '/bin/sh';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v8 = require('node:v8');
const { execFileSync } = require('node:child_process');
v8.setFlagsFromString('--expose_gc');
const gc = require('node:vm').runInNewContext('gc');

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const ROUNDS = Number(arg('rounds', 30));
const WARMUP = Number(arg('warmup', Math.min(6, Math.floor(ROUNDS / 4))));
const KEEP = Number(arg('keep', 4));            // conversations kept; older ones are deleted
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-soak-'));
const out = path.resolve(arg('out', path.join(os.tmpdir(), 'olympus-out', 'soak')));
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(dir, 'data'));
fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'),
});
const project = path.join(dir, 'Soak project');
fs.mkdirSync(path.join(project, 'papers'), { recursive: true });
fs.writeFileSync(path.join(project, 'papers', 'paper.md'), '# Paper\n\n' + 'A sentence about routing. '.repeat(400));
fs.writeFileSync(path.join(project, 'table.csv'), 'a,b,c\n' + Array.from({ length: 2000 }, (_, i) => `${i},${i * 2},${i * 3}`).join('\n'));
const projectId = 'soak-project';
fs.writeFileSync(path.join(dir, 'data', 'projects.json'), JSON.stringify([{ id: projectId, name: 'Soak', cwd: project, sources: [], pinned: true, color: 'sage' }]));
fs.writeFileSync(path.join(dir, 'data', 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
  idleMinutes: Number(arg('idle', 0.05)),   // agents closed for idleness within the round
}));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Keep hold of the main process's managers to count what they keep.
const kept = {};
const capture = (file, name) => {
  const mod = require(file);
  const Base = mod[name];
  mod[name] = class extends Base { constructor(...a) { super(...a); kept[name] = this; } };
};
for (const [file, name] of [['../../src/main/tasks', 'TaskManager'], ['../../src/main/terminals', 'TerminalManager'], ['../../src/main/live', 'LiveMonitor'],
  ['../../src/main/search', 'SessionSearch'], ['../../src/main/notes', 'Notes'], ['../../src/main/thumbs', 'Thumbs'], ['../../src/main/usage', 'UsageService'],
  ['../../src/main/activity', 'ActivityStore'], ['../../src/main/drafts', 'DraftStore'], ['../../src/main/quick-ask', 'QuickAsk'], ['../../src/main/models', 'ModelCatalog'],
  ['../../src/main/session-cards', 'SessionCards']]) capture(file, name);
// Calls from the window that have not been answered, by channel, with how long they have waited.
const unanswered = new Map();
if (process.argv.includes('--trace-ipc')) {
  const { ipcMain } = require('electron');
  const handle = ipcMain.handle.bind(ipcMain);
  let n = 0;
  ipcMain.handle = (channel, fn) => handle(channel, async (...args) => {
    const id = ++n;
    unanswered.set(id, { channel, at: Date.now(), args: JSON.stringify(args.slice(1)).slice(0, 160) });
    try { return await fn(...args); } finally { unanswered.delete(id); }
  });
}
const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};   // no CLI sessions of this computer
Traffic.prototype.start = () => {};
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Sizes of the collections an object keeps, one level down.
function collections(obj, prefix, rows, seen, depth = 0) {
  if (!obj || typeof obj !== 'object' || seen.has(obj) || depth > 2) return;
  seen.add(obj);
  for (const [k, v] of Object.entries(obj)) {
    if (!v || typeof v !== 'object' || k === '_events' || seen.has(v)) continue;
    const name = `${prefix}.${k}`;
    if (v instanceof Map || v instanceof Set) rows[name] = v.size;
    else if (Array.isArray(v)) rows[name] = v.length;
    else if (!(v instanceof require('node:events').EventEmitter) || depth < 1) collections(v, name, rows, seen, depth + 1);
    if (v instanceof require('node:events').EventEmitter) {
      rows[`${name}~listeners`] = v.eventNames().reduce((n, e) => n + v.listenerCount(e), 0);
    }
  }
}

function processTree() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean).map(l => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m && { pid: +m[1], ppid: +m[2], rss: +m[3], cmd: m[4] };
  }).filter(Boolean);
  const kids = new Map();
  for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) || []), r]);
  const all = [];
  const walk = (pid) => { for (const c of kids.get(pid) || []) { all.push(c); walk(c.pid); } };
  walk(process.pid);
  return all;
}
const kind = cmd => /Helper|Electron Framework|crashpad/.test(cmd) ? 'electron' : /\bclaude\b/.test(cmd) ? 'claude' : /\bcodex\b/.test(cmd) ? 'codex' : /spawn-helper/.test(cmd) ? 'pty' : /\b(sh|zsh|bash)\b/.test(cmd) ? 'shell' : 'other';
const openFiles = () => { try { return execFileSync('lsof', ['-p', String(process.pid)], { encoding: 'utf8' }).split('\n').length - 2; } catch { return -1; } };
const threads = () => { try { return execFileSync('ps', ['-M', '-p', String(process.pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).length - 1; } catch { return -1; } };

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  const errors = [];
  const failures = {};
  wc.setBackgroundThrottling(false);
  wc.on('console-message', e => {
    if ((e.level ?? e.params?.level) === 'error' || e.level === 3) errors.push(`${String(e.message || e.params?.message).slice(0, 300)} @ ${String(e.sourceId || '').split('/').slice(-2).join('/')}:${e.lineNumber} ${e.frame?.url?.slice(0, 80) || ''}`);
  });
  const js = code => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await js(`return !!(${condition})`)) return;
    throw Error('Timeout: ' + condition);
  };
  const click = s => js(`const e = $(${JSON.stringify(s)}); if (!e) throw Error('missing ' + ${JSON.stringify(s)}); e.click()`);
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  const key = async (k, code, modifiers = 0) => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: k.length === 1 ? k.toUpperCase().charCodeAt(0) : { Escape: 27, Enter: 13 }[k] });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers });
  };
  const escape = async (n = 3) => { for (let i = 0; i < n; i++) { await key('Escape', 'Escape'); await sleep(40); } };
  const shot = async name => { try { fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); } catch { /* window busy */ } };
  const { created } = require('../fixtures/fake-session');
  const idle = `!$('#chat-timeline .working') && $('#composer [data-input]')`;
  const send = async (text, until = idle) => {
    await js(`const t = $('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }));
      t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await wait(`[...document.querySelectorAll('#chat-timeline .ev.user .bubble')].some(b => b.textContent.includes(${JSON.stringify(text.slice(0, 30))}))`);
    await wait(until, 20000);
  };

  // ---- one round of ordinary work, ending where it began
  let round = 0;
  const ids = [];
  const steps = {
    async newSession() {
      // A new conversation in the project, from the plus of the tab bar, as a person would start one.
      await click('[data-project="' + projectId + '"] [data-action=workspace]');
      await wait(`$('#primary-group [data-ws=new]')`);
      await click('#primary-group [data-ws=new]');
      await wait(`$('.add-menu [data-add=session]')`);
      await click('.add-menu [data-add=session]');
      await wait(`$('#composer [data-input]') && !$('#chat-timeline .ev.user')`);
      const before = (await js('return (await api.tasks.list()).map(t => t.id)'));
      await send(`docs round ${round}`, `${idle} && $('#chat-timeline .ev.text')`);
      const now = await js('return (await api.tasks.list()).map(t => t.id)');
      ids.push(...now.filter(id => !before.includes(id)));
    },
    async replies() {
      await send(`chart ${round}`, `${idle} && $('#chat-timeline .figure.mermaid img')`);
      await send(`files ${round}`, `${idle} && $('#chat-timeline .file-thumb')`);
      await send(`long ${round}`);
      await send(`draw ${round}`);
      await send(`tall ${round}`);
    },
    async approvalAndQuestion() {
      await send(`approve ${round}`, `$('#chat-timeline .ev.req.open [data-d=allow]')`);
      await click('#chat-timeline .ev.req.open [data-d=allow]');
      await wait(`!$('#chat-timeline .ev.req.open') && ${idle}`);
      await send(`ask ${round}`, `$('#chat-timeline .ev.req.question.open')`);
      await js(`const q = $('#chat-timeline .ev.req.question.open'); q.querySelector('input[type=radio]').click(); q.querySelector('[data-submit]').click()`);
      await wait(`!$('#chat-timeline .ev.req.question.open') && ${idle}`);
    },
    async steps() {
      const n = created.length;
      await js(`const t = $('#composer [data-input]'); t.value = 'work ${round}'; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await wait(`$('#chat-timeline .working')`);
      const s = created.slice(n - 1).concat(created).reverse().find(x => x.next && x.turn?.text === `work ${round}`) || created.find(x => x.turn?.text === `work ${round}`);
      for (let i = 0; i < 6 && s?.next; i++) { s.next(); await sleep(120); }
      await wait(idle);
    },
    async previews() {
      // Each file the conversation made, in the preview beside it, then closed again.
      const chips = await js(`return all('#chat-timeline .file-thumb[data-rel], #chat-timeline .artifact-card[data-rel]').map(e => e.dataset.rel).filter((r, i, a) => a.indexOf(r) === i)`);
      for (const rel of chips.slice(0, 6)) {
        await js(`$(${JSON.stringify(`#chat-timeline [data-rel="${rel}"]`)})?.click()`);
        await sleep(250);
      }
      await wait(`!$('#pv-iframe.loading')`, 8000).catch(() => {});
      await sleep(300);
      for (let i = 0; i < 12 && await js(`return !!$('#side .pv-tab .pv-tab-x')`); i++) { await click('#side .pv-tab .pv-tab-x'); await sleep(80); }
    },
    async quoteAndMenu() {
      await js(`const r = document.createRange(); const m = all('#chat-timeline .ev.text .md').at(-1); m.scrollIntoView(); r.selectNodeContents(m.querySelector('p') || m); const s = getSelection(); s.removeAllRanges(); s.addRange(r)`);
      await wait(`$('.ask-btn:not([hidden])')`);
      await click('.ask-btn');
      await wait(`$('.reply-box textarea')`);
      await js(`$('.reply-box textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await wait(`!$('.reply-box')`);
      await js(`$('#chat-timeline .ev.text').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 }))`);
      await wait(`$('.ws-menu')`);
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await wait(`!$('.ws-menu')`);
    },
    async find() {
      await js(`$('#composer [data-input]').focus()`);
      await key('f', 'KeyF', 4);
      await wait(`$('.find-bar input, .find input, [data-find] input')`, 4000);
      await js(`const i = $('.find-bar input, .find input, [data-find] input'); i.value = 'Paragraph'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
      await sleep(200);
      await escape(1);
    },
    async views() {
      for (const v of ['notes', 'artifacts', 'live', 'settings']) {
        await click(`[data-view=${v}]`);
        await wait(`$('#view-${v}.active')`);
        await sleep(150);
      }
      for (const tab of ['Profile', 'Sessions', 'Memory']) {
        if (await js(`return !!$('[data-tab=${tab}]')`)) { await click(`[data-tab=${tab}]`); await sleep(150); }
      }
      await click(`[data-session="${ids.at(-1)}"] .session-open`);
      await wait(`$('#view-chat.active') && ${idle}`);
    },
    async note() {
      await click('[data-view=notes]');
      await wait(`$('#view-notes.active')`);
      await js(`api.notes.create(null, 'Soak note ${round}', null)`);
      await wait(`all('.note-row b').some(b => b.textContent === 'Soak note ${round}')`);
      await js(`all('.note-row').find(r => r.querySelector('b').textContent === 'Soak note ${round}').click()`);
      await wait(`$('.notes-main .cm-content')`);
      await js(`$('.notes-main .cm-content').focus()`);
      await cdp('Input.insertText', { text: `# Round ${round}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n` + 'Words in a note. '.repeat(50) });
      await sleep(900);
      const notes = await js('return (await api.notes.list()).map(n => n.id)');
      for (const id of notes.slice(0, Math.max(0, notes.length - 3))) await js(`await api.notes.remove(${JSON.stringify(id)})`);
      await click(`[data-session="${ids.at(-1)}"] .session-open`);
      await wait(`$('#view-chat.active') && ${idle}`);
    },
    async search() {
      await js(`const i = $('#session-search'); i.focus(); i.value = 'round'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
      await sleep(600);
      await js(`const i = $('#session-search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur()`);
      await sleep(150);
    },
    async quickAsk() {
      await click('#quick-open');
      await wait(`$('#quick-ask textarea')`);
      await js(`const t = $('#quick-ask textarea'); t.value = 'What is a mixture of experts?'; t.dispatchEvent(new Event('input', { bubbles: true })); $('#quick-ask .send-btn').click()`);
      await sleep(1200);
      await js(`$('#quick-ask [data-close]')?.click()`);
      await sleep(150);
    },
    async terminal() {
      // From the plus of the tab bar, as a person opens one, with a screenful of output, then closed by its tab.
      const before = await js(`return (await api.terms.list()).map(t => t.id)`);
      await click('#primary-group [data-ws=new]');
      await wait(`$('.add-menu [data-add=terminal]')`);
      await click('.add-menu [data-add=terminal]');
      await wait(`(await api.terms.list()).length > ${before.length}`);
      const info = (await js(`return await api.terms.list()`)).find((t) => !before.includes(t.id));
      await js(`api.terms.write(${JSON.stringify(info.id)}, 'i=0; while [ $i -lt 4000 ]; do echo "line $i of the soak output"; i=$((i+1)); done\\n')`);
      await sleep(900);
      await js(`api.terms.write(${JSON.stringify(info.id)}, 'exit\\n')`);
      await wait(`!(await api.terms.list()).some(t => t.id === ${JSON.stringify(info.id)} && !t.exited)`);
      await js(`$('.ws-tab[data-key="term:${info.id}"] .ws-x')?.click()`);
      await sleep(200);
      await js(`$('.modal-back .btn.danger')?.click()`);
      await wait(`!$('.ws-tab[data-key="term:${info.id}"]')`);
      await click(`[data-session="${ids.at(-1)}"] .session-open`);
      await wait(`$('#view-chat.active') && ${idle}`);
    },
    async split() {
      if (!await js(`return !!$('[data-ws=split]:not(:disabled)')`)) return;
      await click('[data-ws=split]');
      await sleep(200);
      const other = ids.at(-2);
      if (other) { await click(`[data-session="${other}"] .session-open`); await sleep(400); }
      await click('[data-ws=left]').catch(() => {});
      await sleep(150);
      await click(`[data-session="${ids.at(-1)}"] .session-open`);
      await wait(`$('#view-chat.active') && ${idle}`);
    },
    async forget() {
      // Old conversations are deleted, so the number kept stays the same.
      while (ids.length > KEEP) {
        const id = ids.shift();
        await js(`await api.tasks.remove(${JSON.stringify(id)}, [], true)`);
      }
      await sleep(200);
    },
  };

  const samples = [];
  async function measure() {
    // Pictures of pages are drawn one after another, a second or more each. Wait for the line to be done,
    // so that what is measured is what stays, not what is still on its way.
    for (const end = Date.now() + 90000; Date.now() < end && kept.Thumbs?.busy.size; ) await sleep(250);
    for (let i = 0; i < 3; i++) { await cdp('HeapProfiler.collectGarbage'); gc(); await sleep(100); }
    const { metrics } = await cdp('Performance.getMetrics');
    const m = name => metrics.find(x => x.name === name)?.value;
    const procs = app.getAppMetrics();
    const byType = {};
    for (const p of procs) byType[p.type] = (byType[p.type] || 0) + p.memory.workingSetSize;
    const tree = processTree();
    const children = {};
    for (const p of tree) { const k = kind(p.cmd); if (k !== 'electron') { children[k] = (children[k] || 0) + 1; children[k + 'Rss'] = (children[k + 'Rss'] || 0) + p.rss; } }
    const mem = process.memoryUsage();
    const rows = {};
    const seen = new Set();
    for (const [name, obj] of Object.entries(kept)) {
      if (obj instanceof require('node:events').EventEmitter) rows[`${name}~listeners`] = obj.eventNames().reduce((n, e) => n + obj.listenerCount(e), 0);
      collections(obj, name, rows, seen);
    }
    if (process.argv.includes('--trace-page')) {
      const p = await js(`return [...window.__pending.values()].map(c => ({ ...c, ms: Date.now() - c.at }))`);
      if (p.length) console.log('PAGE PENDING', JSON.stringify(p).slice(0, 1500));
    }
    if (process.argv.includes('--count')) {
      // Every node in the page, by where it is: in the document or not.
      const c = await js(`const w = document.createTreeWalker(document, NodeFilter.SHOW_ALL); let n = 0; while (w.nextNode()) n++; return { attached: n, elements: document.getElementsByTagName('*').length }`);
      console.log('COUNT', JSON.stringify(c));
    }
    if (process.argv.includes('--census')) {
      // Where the elements of the page are: the biggest branches, three levels down.
      const census = await js(`const out = {};
        const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : '');
        const walk = (e, path, depth) => { for (const c of e.children) { const p = path + ' > ' + name(c); const n = c.getElementsByTagName('*').length + 1; if (n > 40) { out[p] = n; if (depth < 9) walk(c, p, depth + 1); } } };
        walk(document.body, 'body', 0); return out;`);
      console.log('CENSUS', JSON.stringify(census));
    }
    const waiting = [...unanswered.values()].filter((c) => Date.now() - c.at > Number(arg("unanswered-ms", 5000)));
    if (waiting.length) console.log('UNANSWERED', JSON.stringify(waiting.map((c) => ({ ...c, ms: Date.now() - c.at }))));
    return {
      round, unanswered: waiting.length,
      mainHeapMB: +(mem.heapUsed / 1048576).toFixed(2), mainRssMB: +(mem.rss / 1048576).toFixed(1), mainExternalMB: +(mem.external / 1048576).toFixed(2),
      pageNodes: m('Nodes'), pageListeners: m('JSEventListeners'), pageHeapMB: +(m('JSHeapUsedSize') / 1048576).toFixed(2), pageDocuments: m('Documents'), pageFrames: m('Frames'),
      ...Object.fromEntries(Object.entries(byType).map(([k, v]) => [`ws_${k}MB`, +(v / 1024).toFixed(1)])),
      electronProcesses: procs.length, openFiles: openFiles(), threads: threads(), ...Object.fromEntries(Object.entries(children).map(([k, v]) => [`child_${k}`, v])),
      collections: rows,
    };
  }

  // Least squares slope per round of each number, over the rounds after warming up.
  function slope(values) {
    const n = values.length; if (n < 3) return 0;
    const mx = (n - 1) / 2, my = values.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    values.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) ** 2; });
    return num / den;
  }

  // The window's heap, to see what holds on to what a round left behind.
  async function snapshot(name) {
    const chunks = [];
    const take = (_e, method, params) => { if (method === 'HeapProfiler.addHeapSnapshotChunk') chunks.push(params.chunk); };
    wc.debugger.on('message', take);
    await cdp('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    wc.debugger.removeListener('message', take);
    fs.writeFileSync(path.join(out, name), chunks.join(''));
  }

  async function run() {
    wc.debugger.attach('1.3');
    await cdp('Performance.enable');
    if (process.argv.includes('--trace-page')) await js(`
      window.__pending = new Map(); let n = 0;
      const wrap = (obj, prefix) => { for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'function' && !/^on[A-Z]/.test(k)) { try { obj[k] = (...a) => { const r = v(...a); if (r && r.then) { const id = ++n; __pending.set(id, { name: prefix + k, at: Date.now(), a: JSON.stringify(a).slice(0, 120) }); r.then(() => __pending.delete(id), () => __pending.delete(id)); } return r; }; } catch {} }
        else if (v && typeof v === 'object') wrap(v, prefix + k + '.'); } };
      wrap(window.olympus, '');
      return Object.isFrozen(window.olympus.preview);`).then((frozen) => console.log('page api frozen:', frozen));
    await wait(`$('[data-project="${projectId}"] [data-action=workspace]')`);
    const names = process.argv.find(a => a.startsWith('--steps='))?.slice(8).split(',') || Object.keys(steps);
    const started = Date.now();
    for (round = 1; round <= ROUNDS; round++) {
      for (const name of names) {
        const t = Date.now();
        try { await steps[name](); }
        catch (err) {
          (failures[name] ||= []).push(`round ${round}: ${err.message.slice(0, 200)}`);
          await shot(`fail-${name}-${round}`);
          await escape(3);
          if (ids.length) await js(`$('[data-session="${ids.at(-1)}"] .session-open')?.click()`).catch(() => {});
          await sleep(300);
        }
        if (Date.now() - t > 30000) console.log(`slow step ${name} in round ${round}: ${Date.now() - t} ms`);
      }
      await sleep(Number(arg('rest', 400)));
      const s = await measure();
      if (Number(arg('snapshot-at', 0)) === round) await snapshot(`page-${round}.heapsnapshot`);
      samples.push(s);
      const { collections: _c, ...flat } = s;
      console.log(JSON.stringify(flat));
    }
    const after = samples.slice(WARMUP);
    const keys = Object.keys(after[0]).filter(k => typeof after[0][k] === 'number' && k !== 'round');
    const report = {};
    for (const k of keys) report[k] = { first: after[0][k], last: after.at(-1)[k], perRound: +slope(after.map(s => s[k] ?? 0)).toFixed(3) };
    const ckeys = [...new Set(after.flatMap(s => Object.keys(s.collections)))];
    const growing = {};
    for (const k of ckeys) {
      const vals = after.map(s => s.collections[k] ?? 0);
      const sl = slope(vals);
      if (sl > 0.05 && vals.at(-1) > vals[0]) growing[k] = { first: vals[0], last: vals.at(-1), perRound: +sl.toFixed(3) };
    }
    if (process.argv.includes('--snapshot')) await snapshot('page.heapsnapshot');
    fs.writeFileSync(path.join(out, 'samples.json'), JSON.stringify(samples, null, 1));
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ rounds: ROUNDS, warmup: WARMUP, minutes: +((Date.now() - started) / 60000).toFixed(1), report, growing, failures, errors: [...new Set(errors)].slice(0, 40) }, null, 1));
    console.log('REPORT', JSON.stringify(report, null, 1));
    console.log('GROWING COLLECTIONS', JSON.stringify(growing, null, 1));
    console.log('FAILURES', JSON.stringify(failures, null, 1));
    console.log('PAGE ERRORS', JSON.stringify([...new Set(errors)].slice(0, 40), null, 1));
    console.log('OUT', out);
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); console.error('PAGE', errors); app.exit(1); }));
});
require('../../src/main/main');
