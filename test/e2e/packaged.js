// The packaged app, driven over its debugging port: what only shows once it is packed. The Claude Code
// that is bundled with it answers (against the local stand-in for the API) and runs an approved command,
// a terminal runs a shell, a note is written and read, a document gets its thumbnail, and it quits
// cleanly with nothing left running. A temporary home and data folder, in the background; the app in
// /Applications and its data are not touched.
// Run: node test/e2e/packaged.js /path/to/Olympus.app   (a copy taken out of the dmg, not the installed one)
require('../fixtures/temp-cleanup');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const appPath = process.argv.slice(2).find((a) => !a.startsWith('--'));
const W = path.resolve(__dirname, '../..');
if (!appPath || !fs.existsSync(path.join(appPath, 'Contents/MacOS/Olympus'))) { console.error('Give the path of a packaged Olympus.app.'); process.exit(2); }
if (path.resolve(appPath).startsWith('/Applications/')) { console.error('Not the installed app: take a copy out of the dmg.'); process.exit(2); }
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'olympus-pkg-'));
const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), proj = path.join(tmp, 'Project one');
for (const d of [home, data, proj]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(proj, 'readme.md'), '# Packaged\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```mermaid\ngraph TD; A-->B;\n```\n');
fs.writeFileSync(path.join(data, 'projects.json'), JSON.stringify([{ id: 'p1', name: 'Project one', cwd: proj, sources: [], pinned: true }]));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'sessions'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => res(b)); }).on('error', rej));
(async () => {
  const fake = await require(W + '/test/e2e/fake-anthropic').start();
  const port = 9300 + Math.floor(Math.random() * 500);
  const env = { ...process.env, HOME: home, OLYMPUS_BACKGROUND: '1', ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.port}`, ANTHROPIC_API_KEY: 'sk-ant-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-home'), CODEX_HOME: path.join(tmp, 'codex-home'), HTTPS_PROXY: '', HTTP_PROXY: '', NO_PROXY: '127.0.0.1,localhost', SHELL: '/bin/zsh' };
  const log = fs.openSync(path.join(tmp, 'app.log'), 'w');
  const child = spawn(path.join(appPath, 'Contents/MacOS/Olympus'), [`--remote-debugging-port=${port}`, `--user-data-dir=${data}`], { env, cwd: '/', stdio: ['ignore', log, log] });
  let exited = null; child.on('exit', (c, s) => { exited = { code: c, signal: s }; });
  const out = { steps: {} };
  const fail = (m) => { throw new Error(m); };
  try {
    let page = null;
    for (let i = 0; i < 100 && !page; i++) { await sleep(300); try { page = JSON.parse(await get(`http://127.0.0.1:${port}/json`)).find((t) => t.type === 'page' && /index\.html/.test(t.url)); } catch { /* not up yet */ } if (exited) fail('the app ended: ' + JSON.stringify(exited)); }
    if (!page) fail('no window to drive');
    out.url = page.url.replace(/^.*\/Olympus\.app/, '…/Olympus.app');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('no debugger')); });
    let n = 0; const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
    const cdp = (method, params = {}) => new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
    const js = async (code) => {
      const r = await Promise.race([cdp('Runtime.evaluate', { expression: `(async () => { const api = window.olympus, $ = s => document.querySelector(s); ${code} })()`, awaitPromise: true, returnByValue: true }), sleep(60000).then(() => fail('page: no answer in 60 s'))]);
      if (r.result?.exceptionDetails) fail('page: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 300));
      return r.result?.result?.value;
    };
    for (let i = 0; i < 100 && !(await js('return !!(window.olympus && document.querySelector("#composer [data-input]"))').catch(() => false)); i++) await sleep(200);
    const info = await js('return await api.info()');
    out.steps.info = { version: info.version, platform: info.platform, packaged: !/node_modules\/electron/.test(page.url) };
    if (!out.steps.info.packaged || !/\.app\/Contents\/Resources\/app(\.asar)?\//.test(page.url)) fail('this is not the packaged app: ' + page.url);
    // What goes wrong in the page from here on is counted.
    await js(`window.__errs = []; window.addEventListener('error', e => window.__errs.push(String(e.message))); window.addEventListener('unhandledrejection', e => window.__errs.push(String(e.reason?.message || e.reason)))`);
    // The settings it reads are the temporary ones, and nothing of the real home.
    const settings = await js('return await api.settings.get()');
    if (!settings.taskRoot.startsWith(tmp)) fail('not the temporary profile: ' + settings.taskRoot);
    // 1. The bundled Claude Code answers.
    const id = await js(`return (await api.tasks.create({ prompt: 'hello packaged', agent: 'claude', autonomy: 'read', projectId: 'p1' })).id`);
    let reply = '';
    for (let i = 0; i < 300 && !reply; i++) { await sleep(200); reply = await js(`const t = (await api.tasks.list()).find(t => t.id === ${JSON.stringify(id)}); const e = await api.tasks.events(${JSON.stringify(id)}); return e.find(x => x.kind === 'text')?.text || (t.status === 'failed' ? 'FAILED: ' + t.error : '')`); }
    out.steps.claude = reply.slice(0, 160);
    if (!reply.includes('Echo: hello packaged')) fail('the bundled Claude Code did not answer: ' + reply.slice(0, 300));
    // 2. A tool with an approval.
    await js(`await api.tasks.setAutonomy(${JSON.stringify(id)}, 'ask').catch(() => {}); await api.tasks.send(${JSON.stringify(id)}, 'please run ls now', [])`);
    let asked = null;
    for (let i = 0; i < 150 && !asked; i++) { await sleep(200); asked = await js(`const t = (await api.tasks.list()).find(t => t.id === ${JSON.stringify(id)}); return t.openRequests?.[0] || (t.status === 'failed' ? 'FAILED ' + t.error : t.status === 'done' ? 'DONE' : null)`); }
    out.steps.request = String(asked).slice(0, 60);
    if (asked && !/^(FAILED|DONE)/.test(asked)) {
      await js(`await api.tasks.respond(${JSON.stringify(id)}, ${JSON.stringify(asked)}, { decision: 'allow' })`);
      let said = '';
      for (let i = 0; i < 150 && !said; i++) { await sleep(200); said = await js(`const e = await api.tasks.events(${JSON.stringify(id)}); return e.filter(x => x.kind === 'text').map(x => x.text).find(t => t.includes('Tool said')) || ''`); }
      out.steps.tool = said.slice(0, 120);
      if (!said) fail('the approved command gave no reply');
    } else fail('no approval was asked for the command: ' + asked);
    // 3. A terminal: the pseudo-terminal helper works from inside the package.
    const term = await js(`window.pkgOut = ''; api.terms.onData((id, d) => { window.pkgOut += d; }); const t = await api.terms.create({ kind: 'shell', cwd: ${JSON.stringify(proj)} }); api.terms.write(t.id, 'echo pkg-$((40+2))\\n'); return t.id`);
    let seen = false;
    for (let i = 0; i < 60 && !seen; i++) { await sleep(200); seen = await js(`return window.pkgOut.includes('pkg-42')`); }
    out.steps.terminal = seen;
    if (!seen) fail('the terminal gave no output: ' + JSON.stringify(await js('return window.pkgOut.slice(-200)')));
    await js(`await api.terms.close(${JSON.stringify(term)})`);
    // 4. Notes.
    out.steps.note = await js(`const n = await api.notes.create('p1', 'Packaged note', null); const nid = n?.id || n; await api.notes.write(nid, '# From the package\\n', null); const r = await api.notes.read(nid); return (r?.text ?? r)`);
    if (out.steps.note !== '# From the package\n') fail('the note was not read back');
    // 5. The preview pipeline: a thumbnail of a document with a table and a diagram.
    const thumb = await js(`try { const t = await api.preview.thumb(${JSON.stringify(id)}, 'readme.md'); return typeof t === 'string' ? t.slice(0, 30) + ' (' + t.length + ')' : JSON.stringify(t).slice(0, 120); } catch (e) { return 'ERR ' + e.message }`);
    out.steps.thumb = thumb;
    if (!/^data:image|^\{/.test(thumb)) fail('no thumbnail: ' + thumb);
    // 6. The folder name helper (a Swift script kept on disk) and the model list.
    out.steps.models = await js(`try { const m = await api.models.list('claude'); return (m.models || []).length + ' models' + (m.error ? ', error: ' + m.error : '') } catch (e) { return 'ERR ' + e.message }`);
    out.steps.files = await js(`return (await api.workspace.browse(${JSON.stringify(id)}, {})).rows.map(r => r.name)`);
    if (/^ERR|error:/.test(out.steps.models) || /^0 models/.test(out.steps.models)) fail('the model list: ' + out.steps.models);
    if (!Array.isArray(out.steps.files) || !out.steps.files.includes('readme.md')) fail('the files of the conversation are not listed: ' + JSON.stringify(out.steps.files));
    out.pageErrors = await js(`return window.__errs`);
    if (!Array.isArray(out.pageErrors) || out.pageErrors.length) fail('errors in the page: ' + JSON.stringify(out.pageErrors).slice(0, 400));
    ws.close();
    // 7. Quit as the Dock's Quit does, and it is gone, with its agents.
    child.kill('SIGTERM');
    for (let i = 0; i < 100 && !exited; i++) await sleep(100);
    out.steps.quit = exited || 'STILL RUNNING after 10 s';
    await sleep(1500);
    const left = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1048576 }).split('\n').filter((l) => l.includes(tmp) || (l.includes(path.resolve(appPath)) && !l.includes('packaged.js')));
    out.steps.left = left.map((l) => l.trim().slice(0, 100));
    out.ok = !!exited && !left.length;
  } catch (e) { out.error = String(e.message || e); if (!exited) child.kill('SIGKILL'); }
  const applog = fs.readFileSync(path.join(tmp, 'app.log'), 'utf8').split('\n').filter((l) => l && !/sandbox_extension|DevTools listening|bootstrap_look_up|shared_memory_switch/.test(l));
  out.appLog = applog.slice(-8).map((l) => l.slice(0, 200));
  out.homeWritten = fs.readdirSync(home);
  console.log(JSON.stringify(out, null, 1));
  if (out.ok) console.log('Packaged app: the bundled Claude Code, an approved command, a terminal, a note, a thumbnail and a clean quit. Passed.');
  fake.server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(out.ok ? 0 : 1);
})();
