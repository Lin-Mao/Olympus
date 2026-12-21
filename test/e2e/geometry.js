// The window at different sizes, in both themes and layouts, with awkward content: very long titles,
// right-to-left text, emoji, HTML-looking text, long paths and wide tables. Nothing may spill out of the
// window, and every visible button must be reachable where it is drawn. Screenshots for a look.
// Run: npx electron test/e2e/geometry.js [--out=/tmp/olympus-geometry]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, nativeTheme } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-geo-'));
const out = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'geometry'));
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(tmp, 'data'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex') });
const long = 'An unusually long project name that keeps going and going past any sensible width';
const projects = [
  { id: 'p0', name: long, cwd: path.join(tmp, 'p0', 'a/very/deep/folder/structure/that/goes/on/and/on'), sources: [], pinned: true, color: 'sage' },
  { id: 'p1', name: 'مشروع البحث العربي', cwd: path.join(tmp, 'p1'), sources: [], pinned: true, color: 'rose' },
  { id: 'p2', name: '研究项目 🧪 <b>bold?</b>', cwd: path.join(tmp, 'p2'), sources: [], pinned: true },
];
for (const p of projects) fs.mkdirSync(p.cwd, { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'projects.json'), JSON.stringify(projects));
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({
  taskRoot: path.join(tmp, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', (e) => { if ((e.level ?? e.params?.level) === 'error') errors.push(e.message || e.params?.message); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (cond, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await js(`return !!(${cond})`)) return true; return false; };
  const problems = [];

  // What is wrong on screen now.
  const inspect = (where) => js(`
    const found = [];
    const de = document.documentElement;
    if (de.scrollWidth > innerWidth + 1) found.push('page wider than the window by ' + (de.scrollWidth - innerWidth) + 'px');
    if (de.scrollHeight > innerHeight + 1) found.push('page taller than the window by ' + (de.scrollHeight - innerHeight) + 'px');
    const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && getComputedStyle(e).visibility !== 'hidden'; };
    const name = (e) => String(e.getAttribute("aria-label") || e.title || e.textContent || e.getAttribute("class") || e.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40);
    // Inside a scrolled list or bar a button can be partly out of view on purpose: only whole ones count.
    const whole = (e) => { const r = e.getBoundingClientRect(); for (let a = e.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a); if (!/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) continue;
      const c = a.getBoundingClientRect(); if (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1) return false; } return true; };
    for (const b of all('button, select, [role=tab], .ws-tab, .session-open')) {
      if (!visible(b) || b.disabled || b.closest('[hidden], [inert]') || !whole(b)) continue;
      const r = b.getBoundingClientRect();
      // Partly off screen: only what should be whole.
      if (r.right > innerWidth + 1 || r.left < -1) { if (!b.closest('.ws-tabs, .list, .live-strip, .mp-list, .note-tabs')) found.push('off screen: ' + name(b)); continue; }
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const top = document.elementFromPoint(x, y);
      if (top && top !== b && !b.contains(top) && !top.contains(b)) {
        const clipped = top.closest('.ws-tabs, .list, #session-list, .timeline, .notes-side, .live-rows, .note-list') && top.closest('.ws-tabs, .list, #session-list, .timeline, .notes-side, .live-rows, .note-list') === b.closest('.ws-tabs, .list, #session-list, .timeline, .notes-side, .live-rows, .note-list');
        if (!clipped) found.push('covered: ' + name(b) + ' by ' + name(top));
      }
    }
    const text = document.body.innerText;
    for (const bad of ['undefined', 'NaN', '[object Object]']) if (text.includes(bad)) found.push('page shows ' + bad);
    // A name with markup in it is shown as it was written, never as markup.
    if (document.querySelector('#session-list b, .ws-tabs b, .chat-head b')) found.push('a name was drawn as markup');
    return found;`).then((found) => { for (const f of found) problems.push(`${where}: ${f}`); });
  const shot = async (name) => fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG());
  const send = (text) => js(`const t = $('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);

  async function run() {
    await wait(`$('[data-project="p0"]')`, 20000);
    // Conversations with awkward titles and content.
    for (const [p, title, msg] of [[0, long + ' ' + long, 'docs one'], [1, 'سؤال طويل جدا عن التوجيه في نماذج الخبراء المختلطة', 'files two'], [2, '🧪🧪🧪 emoji 👩‍💻 title <script>x</script>', 'chart three'], [0, 'a/very/long/path/with/no/spaces/' + 'segment/'.repeat(20), 'tall four']]) {
      await js(`$('[data-project="p${p}"] [data-action=workspace]').click()`);
      await sleep(150);
      await js(`$('#primary-group [data-ws=new]')?.click()`); await sleep(80); await js(`$('.add-menu [data-add=session]')?.click()`);
      await wait(`$('#composer [data-input]') && !$('#chat-timeline .ev.user')`);
      await send(msg);
      await wait(`$('#chat-timeline .ev.text') && !$('#chat-timeline .working')`, 15000);
      const id = await js(`return $('#session-list .session-row.selected')?.dataset.session`);
      if (id) await js(`await api.tasks.update(${JSON.stringify(id)}, { title: ${JSON.stringify(title)} })`);
    }
    await send('wide table ' + '| ' + Array.from({ length: 30 }, (_, i) => 'column' + i).join(' | ') + ' |');
    await sleep(600);
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      for (const [w, h] of [[900, 560], [1180, 760], [1440, 900], [2200, 1300]]) {
        win.setSize(w, h);
        await sleep(400);
        for (const layout of ['left', 'split', 'right']) {
          await js(`$('[data-ws=${layout}]:not(:disabled)')?.click()`);
          await sleep(250);
          await inspect(`${theme} ${w}x${h} ${layout}`);
        }
        await js(`$('[data-ws=left]:not(:disabled)')?.click()`);
        for (const v of ['notes', 'live', 'artifacts', 'settings']) {
          await js(`$('[data-view=${v}]').click()`);
          await sleep(250);
          await inspect(`${theme} ${w}x${h} ${v}`);
          if (w === 900 || w === 2200) await shot(`${theme}-${w}-${v}`);
        }
        await js(`$('#session-list .session-open')?.click()`);
        await sleep(300);
        await shot(`${theme}-${w}-chat`);
        // Without the sidebar.
        await js(`$('[data-ws=rail]')?.click()`); await sleep(250);
        await inspect(`${theme} ${w}x${h} no sidebar`);
        await js(`$('[data-ws=rail]')?.click()`); await sleep(150);
      }
    }
    const unique = [...new Set(problems.map((p) => p.replace(/^\S+ \S+ /, '')))];
    console.log(`${problems.length} findings, ${unique.length} distinct:`);
    for (const u of unique.slice(0, 60)) console.log('  ' + u + '  [' + problems.filter((p) => p.endsWith(u)).map((p) => p.split(':')[0]).slice(0, 3).join('; ') + ']');
    console.log('page errors', errors.slice(0, 5));
    console.log('screenshots in', out);
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), (err) => { console.error(err); app.exit(1); }));
});
require('../../src/main/main');
