// The whole app with the real Claude Code, against the local stand-in for the API: rounds of new
// conversations, messages and an approval; old ones deleted. What every process holds after each round.
// Run: npx electron test/e2e/soak-real.js [--rounds=20]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '../..');
const ROUNDS = Number(process.argv.find((a) => a.startsWith('--rounds='))?.slice(9) || 20);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-realsoak-'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'proj'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'data', 'projects.json'), JSON.stringify([{ id: 'p', name: 'Real', cwd: path.join(tmp, 'proj'), sources: [], pinned: true }]));
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(root, 'test/e2e/bin/claude'), codexPath: path.join(root, 'test/e2e/bin/codex'), memoryMode: 'native', maxParallel: 6 }));
app.setPath('userData', path.join(tmp, 'data'));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require(root + '/src/main/live');
LiveMonitor.prototype.discover = async () => {}; Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const v8 = require('v8'); v8.setFlagsFromString('--expose_gc'); const gc = require('vm').runInNewContext('gc');
const children = () => {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean);
  const mine = new Set([process.pid]); let grew = true; while (grew) { grew = false; for (const r of rows) if (mine.has(+r[2]) && !mine.has(+r[1])) { mine.add(+r[1]); grew = true; } }
  const c = rows.filter((r) => mine.has(+r[1]) && /claude-agent-sdk|\/claude /.test(r[4]) && !/Helper/.test(r[4]));
  return { n: c.length, mb: Math.round(c.reduce((a, r) => a + +r[3], 0) / 1024) };
};
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents; wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', (e) => { if (e.level === 'error') errors.push(String(e.message).slice(0, 200)); });
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (cond, ms = 40000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await js(`return !!(${cond})`)) return true; throw Error('timeout ' + cond); };
  const cdp = (m, p) => wc.debugger.sendCommand(m, p);
  const idle = `!$('#chat-timeline .working') && $('#composer [data-input]')`;
  const send = async (text, until = idle) => {
    await js(`const t = $('#composer [data-input]'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await wait(`all('#chat-timeline .ev.user .bubble').some(b => b.textContent.includes(${JSON.stringify(text)}))`);
    await wait(until);
  };
  wc.once('did-finish-load', async () => {
    try {
      const fake = await require(root + '/test/e2e/fake-anthropic').start();
      Object.assign(process.env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.port}`, ANTHROPIC_API_KEY: 'sk-ant-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', HTTPS_PROXY: '', HTTP_PROXY: '', NO_PROXY: '127.0.0.1,localhost' });
      wc.debugger.attach('1.3'); await cdp('Performance.enable');
      await wait(`$('[data-project="p"] [data-action=workspace]')`);
      const ids = [];
      for (let round = 1; round <= ROUNDS; round++) {
        await js(`$('[data-project="p"] [data-action=workspace]').click()`); await sleep(150);
        await js(`$('#primary-group [data-ws=new]').click()`); await sleep(100); await js(`$('.add-menu [data-add=session]').click()`);
        await wait(`$('#composer [data-input]') && !$('#chat-timeline .ev.user')`);
        const before = await js(`return (await api.tasks.list()).map(t => t.id)`);
        await send(`hello round ${round}`, `${idle} && all('#chat-timeline .ev.text').length >= 1`);
        ids.push(...(await js(`return (await api.tasks.list()).map(t => t.id)`)).filter((id) => !before.includes(id)));
        await send(`please run ls ${round}`, `$('#chat-timeline .ev.req.open [data-d=allow]')`);
        await js(`$('#chat-timeline .ev.req.open [data-d=allow]').click()`);
        await wait(`!$('#chat-timeline .ev.req.open') && ${idle} && all('#chat-timeline .ev.text').some(e => e.textContent.includes('Tool said'))`);
        await send(`and one more ${round}`);
        while (ids.length > 6) { const id = ids.shift(); await js(`await api.tasks.remove(${JSON.stringify(id)}, [], true)`); }
        await sleep(800);
        for (let i = 0; i < 2; i++) { await cdp('HeapProfiler.collectGarbage'); gc(); await sleep(100); }
        const { metrics } = await cdp('Performance.getMetrics'); const m = (n) => metrics.find((x) => x.name === n).value;
        const procs = app.getAppMetrics(); const ws = (t) => Math.round(procs.filter((p) => p.type === t).reduce((a, p) => a + p.memory.workingSetSize, 0) / 1024);
        const c = children();
        console.log(JSON.stringify({ round, claude: c.n, claudeMB: c.mb, mainHeap: Math.round(process.memoryUsage().heapUsed / 1048576), mainMB: ws('Browser'), windowMB: ws('Tab'), nodes: m('Nodes'), listeners: m('JSEventListeners') }));
      }
      console.log('errors', errors.slice(0, 5));
      // A run that stopped half way, or left errors on the page, is no pass.
      if (errors.length) throw Error('Errors on the page: ' + errors.slice(0, 3).join(' | '));
      console.log(`Real Claude Code: ${ROUNDS} rounds done.`);
    } catch (err) { console.error(err); app.exit(1); return; }
    app.exit(0);
  });
});
require(root + '/src/main/main');
