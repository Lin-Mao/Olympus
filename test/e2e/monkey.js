// Random sequences of what a person does in the window, with rules that must hold after every step.
// Seeded, so a failure can be replayed: the seed, the step and the last actions are printed.
// Temporary data and scripted agents, in the background; nothing takes the keyboard.
// Run: npx electron test/e2e/monkey.js [--seed=1] [--steps=400] [--out=/tmp/olympus-monkey] [--keep-going]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
process.env.SHELL = '/bin/sh';
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const SEED = Number(arg('seed', Date.now() % 100000));
const STEPS = Number(arg('steps', 400));
const keepGoing = process.argv.includes('--keep-going');
// --focus=memory|notes|projects|artifacts|live|settings: stay mostly on that page and try everything there.
const FOCUS = arg('focus', '');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-monkey-'));
// What is in the folder it was started from: nothing typed into a field may make files there.
const startedIn = new Set(fs.readdirSync(process.cwd()));
const out = path.resolve(arg('out', path.join(os.tmpdir(), 'olympus-out', 'monkey')));
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(tmp, 'data'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
});
const projects = ['Alpha', 'Beta'].map((name, i) => {
  const cwd = path.join(tmp, name);
  fs.mkdirSync(path.join(cwd, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'docs', 'paper.md'), `# ${name}\n\nSome text.`);
  return { id: `p${i}`, name, cwd, sources: [], pinned: true, ...(i ? { color: 'sage' } : {}) };
});
fs.writeFileSync(path.join(tmp, 'data', 'projects.json'), JSON.stringify(projects));
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({
  taskRoot: path.join(tmp, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Whatever runs the real Claude Code here (Quick Ask) talks to the local stand-in for the API, never to
// the real one: it answers, so asking, stopping and saving can be tried.
{
  const port = 41000 + (process.pid % 2000);
  Object.assign(process.env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1', HTTPS_PROXY: '', HTTP_PROXY: '', NO_PROXY: '127.0.0.1,localhost' });
  require('./fake-anthropic').start(port).catch((err) => console.error('stand-in API:', err.message));
}
// Nothing here may open a window in front of you: native dialogs, Finder, the browser and the Trash
// answer at once in this process.
{
  const { dialog, shell } = require('electron');
  const asked = (what) => { process.stdout.write(`(answered ${what} here)\n`); };
  dialog.showOpenDialog = async () => { asked('open dialog'); return { canceled: true, filePaths: [] }; };
  dialog.showSaveDialog = async () => { asked('save dialog'); return { canceled: true }; };
  dialog.showMessageBox = async (...a) => { asked('message box'); const o = a.find((x) => x && x.buttons) || {}; return { response: o.cancelId ?? 0, checkboxChecked: false }; };
  dialog.showMessageBoxSync = () => 0;
  dialog.showErrorBox = () => asked('error box');
  shell.openPath = async () => { asked('open path'); return ''; };
  shell.showItemInFolder = () => asked('Finder');
  shell.openExternal = async () => asked('browser');
  shell.trashItem = async (p) => { fs.rmSync(p, { recursive: true, force: true }); };
}
const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
const BUSY = ['queued', 'running', 'waiting', 'stopping'];

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', (e) => {
    const level = e.level ?? e.params?.level;
    if (level === 'error' || level === 3) errors.push(`${String(e.message || e.params?.message).slice(0, 300)} @ ${String(e.sourceId || '').split('/').pop()}:${e.lineNumber}`);
  });
  wc.on('render-process-gone', (_e, d) => errors.push('renderer gone: ' + d.reason));
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  const key = async (k, code, modifiers = 0) => {
    const vk = k.length === 1 ? k.toUpperCase().charCodeAt(0) : { Escape: 27, Enter: 13 }[k];
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r' } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: vk });
  };
  const { created } = require('../fixtures/fake-session');
  const r = rng(SEED);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const log = [];
  const drafts = new Map();   // session id -> what was typed and not sent, as far as we know (null: unknown)
  let failures = 0;

  // ---- what a person does
  const actions = {
    async openRow() {
      const ids = await js(`return all('#session-list [data-session] .session-open').map(b => b.closest('[data-session]').dataset.session)`);
      if (!ids.length) return 'no rows';
      const id = pick(ids);
      await js(`$('[data-session="${id}"] .session-open')?.click()`);
      return id.slice(0, 8);
    },
    async newSession() {
      if (r() < 0.5) await js(`$('#new-session').click()`);
      else {
        const p = pick(projects).id;
        await js(`$('[data-project="${p}"] [data-action=workspace]')?.click()`);
        await sleep(100);
        await js(`$('#primary-group [data-ws=new]')?.click()`);
        await sleep(80);
        await js(`$('.add-menu [data-add=session]')?.click()`);
      }
      return '';
    },
    async type() {
      const box = await js(`const f = $('#right-composer [data-input]') && Math.random() < 0.3 ? '#right-composer [data-input]' : '#composer [data-input]'; return $(f) ? f : null`);
      if (!box) return 'no composer';
      const text = pick(['a thought', '中文的句子', 'two\nlines', 'x'.repeat(300), '   ', 'emoji 🙂👩‍💻', '<b>not bold</b>', '$x^2$']);
      const id = await shownIn(box);
      await js(`const t = $(${JSON.stringify(box)}); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }))`);
      if (id) drafts.set(id, text.trim() ? text : '');
      return `${box.startsWith('#right') ? 'right' : 'left'} ${JSON.stringify(text.slice(0, 12))}`;
    },
    async send() {
      const box = await js(`return $('#right-composer [data-input]') && Math.random() < 0.3 ? '#right-composer [data-input]' : $('#composer [data-input]') ? '#composer [data-input]' : null`);
      if (!box) return 'no composer';
      const text = pick(['plain words', 'slow answer', 'approve this', 'ask me', 'work on it', 'long text', 'files please', 'chart now', 'docs too', 'draw it', 'tall flow']) + ' ' + Math.floor(r() * 1000);
      const id = await shownIn(box);
      await js(`const t = $(${JSON.stringify(box)}); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true }));
        t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
      if (id) drafts.set(id, ''); else drafts.clear();   // a new conversation gets its id now
      return JSON.stringify(text);
    },
    async steer() {
      const box = '#composer [data-input]';
      if (!await js(`return !!$('${box}') && !!$('#composer [data-steer]:not([hidden])')`)) return 'no steer';
      await js(`const t = $('${box}'); t.focus(); t.value = 'by the way'; t.dispatchEvent(new Event('input', { bubbles: true }));
        t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))`);
      const id = await shownIn(box);
      if (id) drafts.set(id, null);   // the steer may be refused (a request is open): then it stays
      return '';
    },
    async escape() { await js(`document.activeElement?.blur?.()`); await key('Escape', 'Escape'); return ''; },
    async stopButton() { await js(`const b = $('#composer [data-send][data-icon=stop]'); if (b && !b.disabled) b.click()`); return ''; },
    async approve() {
      const d = pick(['allow', 'deny', 'always']);
      await js(`$('.ev.req.open [data-d=${d}]')?.click()`);
      return d;
    },
    async answer() {
      await js(`const q = $('.ev.req.question.open'); if (q) { q.querySelector('input[type=radio]')?.click(); q.querySelector('[data-submit]')?.click(); }`);
      return '';
    },
    async next() { const s = created.filter((x) => x.next).at(-1); if (s) s.next(); return s ? '' : 'none'; },
    async view() {
      const v = pick(['notes', 'artifacts', 'live', 'settings']);
      await js(`$('[data-view=${v}]').click()`);
      return v;
    },
    async layout() { const m = pick(['split', 'left', 'right']); await js(`$('[data-ws=${m}]:not(:disabled)')?.click()`); return m; },
    async closeTab() {
      const n = await js(`return all('.ws-group.open .ws-tab .ws-x').length`);
      if (!n) return 'none';
      const i = Math.floor(r() * n);
      await js(`all('.ws-group.open .ws-tab .ws-x')[${i}]?.click()`);
      await sleep(60);
      await js(`$('.modal-back [data-cancel], .modal-back .btn:not(.danger)')?.click()`);   // "Close terminal?" and the like: keep it
      return String(i);
    },
    async preview() {
      const n = await js(`return all('#chat-timeline [data-rel], #right-chat-timeline [data-rel]').length`);
      if (!n) return 'none';
      const i = Math.floor(r() * n);
      await js(`all('#chat-timeline [data-rel], #right-chat-timeline [data-rel]')[${i}]?.click()`);
      return String(i);
    },
    async reply() {
      const ok = await js(`const m = all('#chat-timeline .ev.text .md').filter(e => e.getClientRects().length).at(-1); if (!m) return false;
        m.scrollIntoView({ block: 'center' }); const rg = document.createRange(); rg.selectNodeContents(m.querySelector('p') || m); const s = getSelection(); s.removeAllRanges(); s.addRange(rg); return true`);
      if (!ok) return 'nothing to quote';
      await sleep(120);
      if (!await js(`return !!$('.ask-btn:not([hidden])')`)) return 'no button';
      await js(`$('.ask-btn').click()`);
      await sleep(80);
      const how = pick(['escape', 'enter', 'clickQuote', 'outside']);
      const id = await shownIn('#composer [data-input]');
      if (id) drafts.set(id, null);   // the reply goes into the message box
      if (how === 'enter') await js(`const t = $('.reply-box textarea'); if (t) { t.value = 'about this'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }`);
      else if (how === 'escape') await js(`$('.reply-box textarea')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      else if (how === 'clickQuote') { await js(`$('.reply-box .rb-quote')?.click(); document.activeElement?.blur?.()`); await key('Escape', 'Escape'); }
      else await js(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
      return how;
    },
    async picker() {
      await js(`$('#composer [data-model]')?.click()`);
      await sleep(100);
      if (r() < 0.5) await key('Escape', 'Escape'); else await js(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
      return '';
    },
    async context() { await js(`$('#composer [data-context]:not([hidden])')?.click()`); await sleep(80); await js(`document.body.click()`); return ''; },
    async resize() {
      const [w, h] = pick([[900, 560], [1100, 700], [1400, 900], [1800, 1100], [960, 900]]);
      win.setSize(w, h);
      return `${w}x${h}`;
    },
    async rail() { await js(`$('[data-ws=rail]')?.click()`); return ''; },
    async quickAsk() {
      await js(`$('#quick-open')?.click()`);
      await sleep(120);
      await js(`const t = $('#quick-ask textarea'); if (t) { t.value = 'quick question'; t.dispatchEvent(new Event('input', { bubbles: true })); if (Math.random() < 0.5) $('#quick-ask .send-btn')?.click(); }`);
      await sleep(200);
      await js(`$('#quick-ask [data-close]')?.click()`);
      return '';
    },
    async remove() {
      const list = await js(`return (await api.tasks.list()).filter(t => !['queued','running','waiting','stopping'].includes(t.status)).map(t => t.id)`);
      if (list.length < 3) return 'few';
      const id = pick(list);
      await js(`await api.tasks.remove(${JSON.stringify(id)}, [], true)`);
      drafts.delete(id);
      return id.slice(0, 8);
    },
    async archive() {
      const list = await js(`return (await api.tasks.list()).filter(t => !['queued','running','waiting','stopping'].includes(t.status) && !t.background).map(t => [t.id, !!t.archived])`);
      if (!list.length) return 'none';
      const [id, was] = pick(list);
      await js(`await api.tasks.update(${JSON.stringify(id)}, { archived: ${!was} })`);
      return `${id.slice(0, 8)} ${!was}`;
    },
    async find() {
      await js(`$('#composer [data-input]')?.focus()`);
      await key('f', 'KeyF', 4);
      await sleep(80);
      await js(`const i = $('.find input'); if (i) { i.value = 'Reply'; i.dispatchEvent(new Event('input', { bubbles: true })); }`);
      await sleep(80);
      await key('Escape', 'Escape');
      return '';
    },
    async terminal() {
      const info = await js(`return api.terms.create({ kind: 'shell' })`);
      await sleep(150);
      await js(`return api.terms.close(${JSON.stringify(info.id)})`);
      return '';
    },
    async permission() {
      const v = pick(['read', 'ask', 'edits', 'auto']);
      await js(`const s = $('#composer [data-level]'); if (s && !s.disabled) { s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); }`);
      return v;
    },
    async model() {
      await js(`$('#composer [data-model]')?.click()`);
      await sleep(150);
      const n = await js(`return all('#model-pop .mp-row').length`);
      if (!n) { await key('Escape', 'Escape'); return 'no list'; }
      await js(`all('#model-pop .mp-row')[${Math.floor(r() * 3)}]?.click()`);
      await sleep(80);
      if (await js(`return !!$('#model-pop')`)) await key('Escape', 'Escape');
      return '';
    },
    async note() {
      await js(`$('[data-view=notes]').click()`);
      await sleep(120);
      if (r() < 0.4) await js(`await api.notes.create(null, 'Monkey ' + Math.random().toString(36).slice(2, 6), null)`);
      await sleep(150);
      const n = await js(`return all('.note-row').length`);
      if (!n) return 'no notes';
      await js(`all('.note-row')[${Math.floor(r() * 4)}]?.click()`);
      await sleep(200);
      if (await js(`return !!$('.notes-main .cm-content')`)) {
        await js(`$('.notes-main .cm-content').focus()`);
        await cdp('Input.insertText', { text: pick(['words ', '\n## Heading\n', '| a | b |\n|---|---|\n', '```\ncode', '- [ ] task\n', '中文 ']) });
      }
      return '';
    },
    async live() {
      await js(`$('[data-view=live]').click()`);
      await sleep(150);
      await js(`const rows = all('#view-live .live-row'); rows[Math.floor(Math.random() * rows.length)]?.click()`);
      return '';
    },
    async shortcut() {
      // In whatever has the focus now: the message box, a note, the page, a menu.
      const [k, shift] = pick([['w'], ['n'], ['t'], ['p'], ['b'], ['1'], ['2'], ['3'], ['5'], [','], ['f'], ['k'], ['n', true], ['Enter']]);
      // ⌘W on a page without tabs closes the window, as on any Mac: not here.
      if (k === 'w' && !await js(`return !!$('#view-chat.active, #view-notes.active')`)) return 'skip ⌘w';
      const code = k === 'Enter' ? 'Enter' : k === ',' ? 'Comma' : /\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase();
      // ⌘Enter in a message box sends it (or steers the turn), as Send now does.
      if (k === 'Enter' && await js(`return !!document.activeElement?.closest?.('.composer2, .draft-editor')`)) drafts.forEach((v, id) => drafts.set(id, null));
      await key(k, code, 4 | (shift ? 8 : 0));
      await sleep(120);
      if (await js(`return !!$('#quick-ask[open]')`)) await js(`$('#quick-ask [data-close]')?.click()`);
      return `⌘${shift ? '⇧' : ''}${k}`;
    },
    async dragTab() {
      // A tab dragged onto another tab, the other group's bar, or into a pane, the way the window gets it.
      const n = await js(`return all('.ws-group.open .ws-tab').length`);
      if (!n) return 'no tabs';
      const from = Math.floor(r() * n);
      const where = pick(['tab', 'bar', 'pane']);
      const to = Math.floor(r() * n);
      await js(`const tabs = all('.ws-group.open .ws-tab'); const src = tabs[${from}]; if (!src) return;
        const groups = all('.ws-group.open');
        const target = ${JSON.stringify(where)} === 'tab' ? tabs[${to}] : ${JSON.stringify(where)} === 'bar' ? (groups.at(-1).querySelector('.ws-tabs') || groups.at(-1)) : groups.at(-1).querySelector('.ws-body, .chat-pane, .doc-pane') || groups.at(-1);
        const dt = new DataTransfer(); const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
        fire(src, 'dragstart'); fire(target, 'dragenter'); fire(target, 'dragover'); fire(target, 'drop'); if (src.isConnected) fire(src, 'dragend');`);
      return `${from}→${where}${where === 'tab' ? to : ''}`;
    },
    async archiveUI() {
      if (!await js(`return !!$('#c-archive')`)) return 'no button';
      await js(`$('#c-archive').click()`);
      await sleep(150);
      await js(`$('#toast [data-undo], #toast button')?.click?.()`);   // sometimes take it back at once
      return '';
    },
    async deleteUI() {
      if (!await js(`return !!$('#c-del')`)) return 'no button';
      const id = await shownIn('#composer [data-input]');
      await js(`$('#c-del').click()`);
      await sleep(150);
      if (r() < 0.3) { await js(`$('.modal-back [data-x]')?.click()`); return 'cancelled'; }
      await js(`$('.modal-back [data-ok]')?.click()`);
      await sleep(250);
      if (id && !await js(`return (await api.tasks.list()).some(t => t.id === ${JSON.stringify(id)})`)) drafts.delete(id);
      await js(`$('.modal-back [data-x]')?.click()`);   // an error left it open
      return id ? id.slice(0, 8) : '';
    },
    async clickAny() {
      // Any control on screen: buttons, tabs, menu items, links and checkboxes, wherever we are.
      const n = await js(`window.__clickable = all('button, [role=tab], [role=menuitem], a[href], input[type=checkbox], input[type=radio], summary, select')
        .filter(e => { const r = e.getBoundingClientRect(); if (!(r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && !e.disabled && !e.closest('[hidden], [inert]'))) return false;
          // Only what a pointer can reach: not what lies under a dialog's backdrop or another layer.
          const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
          const top = document.elementFromPoint(x, y); return !!top && (top === e || e.contains(top) || top.contains(e) || top.closest('label') === e.closest('label') && !!e.closest('label')); });
        return window.__clickable.length`);
      if (!n) return 'nothing';
      const i = Math.floor(r() * n);
      const what = await js(`const e = window.__clickable[${i}]; const name = (e.getAttribute('aria-label') || e.title || e.textContent || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
        if (e.tagName === 'SELECT') { const o = e.options; if (o.length) { e.selectedIndex = Math.floor(Math.random() * o.length); e.dispatchEvent(new Event('change', { bubbles: true })); } }
        else {
          // As a pointer does: what closes on a press elsewhere (menus, the reply box) closes first.
          const r = e.getBoundingClientRect(), at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
          e.dispatchEvent(new PointerEvent('pointerdown', at)); e.dispatchEvent(new MouseEvent('mousedown', at));
          e.dispatchEvent(new PointerEvent('pointerup', at)); e.dispatchEvent(new MouseEvent('mouseup', at));
          e.click();
        } return name`);
      drafts.forEach((v, k) => drafts.set(k, null));   // a click can move what was written anywhere
      return what;
    },
    async goFocus() {
      const go = { memory: [`$('[data-view=settings]').click()`, `$('[data-tab=Memory]')?.click()`], settings: [`$('[data-view=settings]').click()`],
        notes: [`$('[data-view=notes]').click()`], artifacts: [`$('[data-view=artifacts]').click()`], live: [`$('[data-view=live]').click()`],
        projects: [`$('#session-list .all-projects')?.click()`],
        quick: [`if (!$('#quick-ask[open]')) ($('#quick-resume')?.offsetWidth ? $('#quick-resume') : $('#quick-open'))?.click()`] }[FOCUS] || [];
      for (const step of go) { await js(step); await sleep(150); }
      return FOCUS;
    },
    async typeAny() {
      const n = await js(`window.__fields = all('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=true]').filter(e => e.getClientRects().length && !e.disabled && !e.readOnly); return window.__fields.length`);
      if (!n) return 'no field';
      const i = Math.floor(r() * n);
      const text = pick(['', ' ', 'Routing rule', '路由规则：专家数不超过 64', 'x'.repeat(5000), '<img src=x onerror=alert(1)>', '-1', '1e9', '../../etc', '🙂'.repeat(50), 'line\nline']);
      const enter = r() < 0.3;
      const name = await js(`const f = window.__fields[${i}]; f.focus(); if (f.isContentEditable) document.execCommand('insertText', false, ${JSON.stringify(text)}); else { f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); }
        if (${enter}) f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return f.name || f.id || f.placeholder || f.className`);
      drafts.forEach((v, k) => drafts.set(k, null));
      return `${String(name).slice(0, 30)} ← ${JSON.stringify(text.slice(0, 16))}${enter ? ' ⏎' : ''}`;
    },
    async project() {
      // A project made or deleted while its conversations may be open in tabs.
      const list = await js(`return (await api.projects.list()).map(p => p.id)`);
      if (r() < 0.5 || list.length < 2) {
        const dir = path.join(tmp, 'made-' + Math.floor(r() * 1e6));
        fs.mkdirSync(dir, { recursive: true });
        await js(`await api.projects.save({ name: 'Made ' + ${JSON.stringify(path.basename(dir))}, cwd: ${JSON.stringify(dir)}, pinned: true })`);
        return 'made';
      }
      // As a person does: the project's menu, Delete project…, and the button in the dialog.
      const id = pick(list);
      if (!await js(`return !!$('[data-project="${id}"] [data-action=menu]')`)) return 'not in the sidebar';
      await js(`$('[data-project="${id}"] [data-action=menu]').click()`);
      await sleep(120);
      const found = await js(`const b = all('.ws-menu button, .ws-menu [role=menuitem]').find(b => /Delete project/.test(b.textContent)); b?.click(); return !!b`);
      if (!found) { await key('Escape', 'Escape'); return 'no delete item'; }
      await sleep(120);
      await js(`$('.modal-back [data-ok]')?.click()`);
      await sleep(300);
      await js(`$('.modal-back [data-x]')?.click()`);   // refused: running conversations
      return `removed ${id}`;
    },
    async reload() {
      await sleep(1500);   // drafts are saved a moment after typing
      const loaded = new Promise((res) => wc.once('did-finish-load', res));
      wc.reload();
      await loaded;
      await waitFor(`$('[data-project="p0"]')`, 15000);
      return '';
    },
  };
  const weights = { clickAny: 10, dragTab: 4, archiveUI: 2, deleteUI: 2, project: 2, shortcut: 5, permission: 2, model: 2, note: 3, live: 2, openRow: 8, newSession: 4, type: 8, send: 9, steer: 2, escape: 4, stopButton: 3, approve: 4, answer: 3, next: 5, view: 4, layout: 4, closeTab: 4,
    preview: 4, reply: 4, picker: 2, context: 2, resize: 2, rail: 2, quickAsk: 2, remove: 2, archive: 2, find: 2, terminal: 1, reload: 1 };
  const focused = { goFocus: 4, clickAny: 14, typeAny: 8, escape: 3, resize: 1, reload: 1, send: 1, openRow: 1 };
  const bag = Object.entries(FOCUS ? focused : weights).flatMap(([k, n]) => Array(n).fill(k));

  async function waitFor(cond, ms = 5000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await js(`return !!(${cond})`)) return true;
    return false;
  }
  // The conversation a message box belongs to, from the tab in front of its group.
  async function shownIn(box) {
    return js(`const g = $(${JSON.stringify(box)})?.closest('.ws-group'); const k = g?.querySelector('.ws-tab.active[data-key^="chat:"]')?.dataset.key; return k && k !== 'chat:new' ? k.slice(5) : null`);
  }

  // ---- what must hold after every step
  async function rules() {
    const s = await js(`
      const visible = (e) => !!e && e.getClientRects().length > 0;
      const count = (sel) => all(sel).filter(visible).length;
      const chatView = $('#view-chat.active');
      const panes = all('.ws-group.open .chat-pane').filter(visible);
      const tasks = await api.tasks.list();
      const status = Object.fromEntries(tasks.map(t => [t.id, t.status]));
      const dots = all('#session-list [data-session] .session-dot').map(d => [d.closest('[data-session]').dataset.session, [...d.classList].find(c => c.startsWith('state-'))?.slice(6)]);
      const panesInfo = panes.map(p => { const g = p.closest('.ws-group'); const k = g.querySelector('.ws-tab.active[data-key^="chat:"]')?.dataset.key;
        const btn = p.querySelector('[data-send]'); const input = p.querySelector('[data-input]');
        return { id: k?.slice(5), inputs: p.querySelectorAll('[data-input]').length, icon: btn?.dataset.icon, value: input?.value ?? null, chips: !!p.querySelector('.composer2 .q-chip, .composer2 .att-chip'), archivedOrGone: !!p.querySelector('.worktree-archived') }; });
      const text = document.body.innerText;
      return {
        overlays: { reply: count('.reply-box'), menu: count('.ws-menu'), model: count('#model-pop'), ctx: count('#ctx-pop'), usage: count('#usage-pop'), add: count('.add-menu'), modal: count('.modal-back') },
        selected: all('#session-list .session-row.selected').length,
        chatView: !!chatView, panesInfo, status, dots,
        bad: (text.match(/\\bundefined\\b|\\bNaN\\b|\\[object Object\\]/g) || []).slice(0, 3),
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      };`);
    const problems = [];
    for (const [k, n] of Object.entries(s.overlays)) if (n > 1) problems.push(`${n} ${k} overlays at once`);
    if (s.selected > 1) problems.push(`${s.selected} rows selected`);
    if (s.bad.length) problems.push(`page shows ${s.bad.join(', ')}`);
    if (s.overflow) problems.push('the page is wider than the window');
    for (const p of s.panesInfo) {
      if (p.inputs > 1) problems.push(`a chat pane has ${p.inputs} message boxes`);
      if (p.id && s.status[p.id] && p.icon && !p.value?.trim() && !p.chips) {
        const busy = BUSY.includes(s.status[p.id]);
        if (busy !== (p.icon === 'stop')) problems.push(`${p.id.slice(0, 8)} is ${s.status[p.id]} but its button shows ${p.icon}`);
      }
      const want = p.id && drafts.get(p.id);
      if (typeof want === 'string' && p.value !== null && p.value.trim() !== want.trim()) {
        const saved = await js(`return JSON.stringify(await api.drafts.read(${JSON.stringify(p.id)}).catch(e => 'error ' + e.message)).slice(0, 200)`);
        const where = await js(`return { focused: document.activeElement?.className, views: all('.view.active').map(v => v.id), panes: all('.ws-group.open').map(g => g.querySelector('.ws-tab.active')?.dataset.key),
          sent: (await api.tasks.events(${JSON.stringify(p.id)}).catch(() => [])).some(e => e.kind === 'user' && e.text?.trim() === ${JSON.stringify(want.trim())}) }`);
        problems.push(`${p.id.slice(0, 8)}: message box has ${JSON.stringify(p.value.slice(0, 30))}, expected ${JSON.stringify(want.slice(0, 30))}; saved draft ${saved}; ${JSON.stringify(where)}`);
      }
    }
    for (const [id, st] of s.dots) if (s.status[id] && st && st !== s.status[id] && !(st === 'done' && !BUSY.includes(s.status[id]))) problems.push(`row of ${id.slice(0, 8)} says ${st}, it is ${s.status[id]}`);
    return problems;
  }

  async function run() {
    wc.debugger.attach('1.3');
    // A native dialog from a window in the background could come to the front: answer them here.
    const quiet = () => js(`window.confirm = () => Math.random() < 0.5; window.alert = () => {}; window.prompt = () => null;`);
    wc.on('did-finish-load', () => { quiet().catch(() => {}); });
    if (!await waitFor(`$('[data-project="p0"]')`, 20000)) throw Error('did not start');
    await quiet();
    if (FOCUS === 'memory') {
      // Something to look at and change: entries in your own memory and a project's.
      await js(`const m = window.olympus.memory;
        for (const scope of ['user', 'p0']) { for (const [heading, content, type, core, allowed] of [['Background tests', 'Tests run in the background.', 'test', false, 'Both'], ['会话标题', '只有主题明显偏移时才修改。', 'chat', true, 'Claude'], ['Queued color', 'Grey blue #708DA6.', 'design', false, 'Codex']]) {
          const { stamp } = await m.list(scope); await m.change(scope, stamp, { op: 'add', heading, content, type, core, allowed }).catch(() => {}); } }`);
    }
    console.log(`seed ${SEED}, ${STEPS} steps`);
    const memory = [];
    const measure = async (step) => {
      try {
        for (let i = 0; i < 2; i++) { await cdp('HeapProfiler.collectGarbage'); await sleep(100); }
        await cdp('Performance.enable');
        const { metrics } = await cdp('Performance.getMetrics');
        const m = (n) => metrics.find((x) => x.name === n)?.value;
        memory.push({ step, nodes: m('Nodes'), listeners: m('JSEventListeners'), heapMB: Math.round(m('JSHeapUsedSize') / 1048576), mainMB: Math.round(process.memoryUsage().heapUsed / 1048576) });
      } catch { /* the page was reloading */ }
    };
    for (let step = 1; step <= STEPS; step++) {
      if (step % 100 === 0) await measure(step);
      const name = pick(bag);
      let said;
      try { said = await Promise.race([actions[name](), sleep(20000).then(() => 'TIMED OUT')]); }
      catch (err) { said = 'threw ' + err.message.slice(0, 120); }
      log.push(`${step} ${name} ${said ?? ''}`);
      await sleep(120 + Math.floor(r() * 200));
      // A rule may hold again a moment later (a reply arriving, a pane drawing): only what stays counts.
      let problems = await rules();
      for (let i = 0; problems.length && i < 8; i++) { await sleep(250); problems = await rules(); }
      // The browser keeping a page of the agent's in its frame (the fixture's page tries to get out): that is
      // the protection at work, not a fault.
      const newErrors = errors.splice(0).filter((e) => !/Unsafe attempt to initiate navigation|violates the following Content Security Policy directive|Blocked opening|Blocked script execution|setPointerCapture.*No active pointer/.test(e));
      if (newErrors.length) problems.push(...newErrors.map((e) => 'page error: ' + e));
      if (problems.length) {
        failures++;
        console.log(`\nFAILED at step ${step} (seed ${SEED}):\n  ${problems.join('\n  ')}\n  last steps:\n    ${log.slice(-15).join('\n    ')}`);
        try { fs.writeFileSync(path.join(out, `monkey-${SEED}-${step}.png`), (await wc.capturePage()).toPNG()); } catch { /* busy */ }
        if (!keepGoing) break;
        for (const k of drafts.keys()) drafts.set(k, null);   // what was known is unknown now
      }
    }
    if (FOCUS === 'quick') console.log('QUICK', JSON.stringify(await js(`return { asked: all('#quick-ask .quick-question').length, answered: all('#quick-ask .md').length, saved: (await api.tasks.list()).length }`)));
    if (memory.length > 2) {
      const [first, last] = [memory[1], memory.at(-1)];   // after the first hundred steps have warmed it up
      console.log('MEMORY', JSON.stringify(memory));
      if (last.listeners > first.listeners * 1.6 + 100) { failures++; console.log(`listeners grew from ${first.listeners} to ${last.listeners}`); }
    }
    const strays = fs.readdirSync(process.cwd()).filter((n) => !startedIn.has(n));
    if (strays.length) { failures++; console.log(`new in ${process.cwd()}: ${strays.join(', ')}`); }
    console.log(failures ? `MONKEY: ${failures} failure(s), seed ${SEED}` : `MONKEY: ${STEPS} steps passed, seed ${SEED}`);
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(failures ? 1 : 0), (err) => { console.error(err); app.exit(2); }));
});
require('../../src/main/main');
