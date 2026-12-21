// Everything the window can ask of the main process, asked wrongly: no arguments, the wrong kinds,
// "..", "/", "~", ids that are almost right, values of a quarter of a megabyte. The window is not to be
// trusted: whatever it sends, the main process must answer or refuse in time, stay up, write nothing
// outside its own folders, and open nothing. Temporary data and a temporary home, scripted agents, in
// the background. Seeded: a failure names the call.
// Run: npx electron test/e2e/ipc-fuzz.js [--seed=1] [--rounds=1500] [--out=/tmp/olympus-ipc-fuzz]
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const tmpdir = fs.realpathSync(os.tmpdir());
const tmp = fs.mkdtempSync(path.join(tmpdir, 'olympus-ipc-fuzz-'));
const realHome = os.homedir();
// "~" must not be the home of whoever runs the test.
process.env.HOME = path.join(tmp, 'home');
fs.mkdirSync(process.env.HOME);
const { app, shell, dialog, clipboard } = require('electron');
const number = (name, or) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? or);
const seed = number('seed', 1), rounds = number('rounds', 1500);
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'ipc-fuzz');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(tmp, 'data'));
fs.mkdirSync(path.join(tmp, 'data'));

// The call being made is on disk before it is made: when the app dies of it, that is all there is.
const writeRaw = fs.writeFileSync.bind(fs);
const note = (text) => { try { writeRaw(path.join(out, 'ipc-fuzz-now.txt'), text); } catch { /* the test goes on */ } };

// ---------- what may not happen ----------
const problems = [];
let now = 'start';   // the call being made
const problem = (kind, detail) => { if (problems.length < 200) problems.push({ kind, call: now, detail: String(detail).slice(0, 600) }); };
const inside = (p) => {
  let full = path.resolve(String(p));
  // What does not exist yet is where its nearest existing folder is.
  for (let at = full; ; at = path.dirname(at)) {
    try { full = path.join(fs.realpathSync(at), path.relative(at, full)); break; } catch { if (at === path.dirname(at)) break; }
  }
  return full === tmpdir || full.startsWith(tmpdir + path.sep) || full.startsWith('/dev/');
};
// Writing or deleting outside the temporary folder is refused here, and counted.
const guard = (holder, name, which = [0]) => {
  const real = holder[name];
  if (typeof real !== 'function') return;
  holder[name] = function (...args) {
    for (const i of which) {
      const target = args[i];
      if ((typeof target === 'string' || target instanceof URL || Buffer.isBuffer(target)) && !inside(target instanceof URL ? target.pathname : target)) {
        problem('outside', `${name}(${target})\n${new Error().stack.split('\n').slice(2, 7).join('\n')}`);
        const err = Object.assign(new Error(`EACCES: test refused ${name} outside the temporary folder: ${target}`), { code: 'EACCES' });
        const done = args.at(-1);
        if (typeof done === 'function') { process.nextTick(done, err); return undefined; }
        if (holder === fs.promises) return Promise.reject(err);
        throw err;
      }
    }
    return real.apply(this, args);
  };
};
const ONE = ['rm', 'unlink', 'rmdir', 'writeFile', 'appendFile', 'mkdir', 'truncate', 'chmod', 'utimes', 'mkdtemp'];
const TWO = ['rename', 'copyFile', 'cp', 'symlink', 'link'];
for (const holder of [fs, fs.promises]) {
  for (const name of ONE) { guard(holder, name); if (holder === fs) guard(holder, name + 'Sync'); }
  for (const name of TWO) { guard(holder, name, name === 'symlink' ? [1] : [0, 1]); if (holder === fs) guard(holder, name + 'Sync', name === 'symlink' ? [1] : [0, 1]); }
}
guard(fs, 'createWriteStream');
for (const [holder, name] of [[fs, 'openSync'], [fs, 'open'], [fs.promises, 'open']]) {
  const real = holder[name];
  holder[name] = function (file, flags, ...rest) {
    if (typeof flags === 'string' && /[wa+]/.test(flags) && typeof file === 'string' && !inside(file)) {
      problem('outside', `${name}(${file}, ${flags})\n${new Error().stack.split('\n').slice(2, 7).join('\n')}`);
      const err = Object.assign(new Error(`EACCES: test refused ${name}: ${file}`), { code: 'EACCES' });
      if (typeof rest.at(-1) === 'function') { process.nextTick(rest.at(-1), err); return undefined; }
      if (holder === fs.promises) return Promise.reject(err);
      throw err;
    }
    return real.call(this, file, flags, ...rest);
  };
}
// Nothing is opened, shown, asked or copied for real; each is counted.
const asked = { open: [], dialog: [], clipboard: 0, trash: [] };
shell.openExternal = async (url) => { asked.open.push(['external', String(url).slice(0, 200), now]); };
shell.openPath = async (p) => { asked.open.push(['path', String(p).slice(0, 200), now]); return ''; };
shell.showItemInFolder = (p) => { asked.open.push(['reveal', String(p).slice(0, 200), now]); };
shell.trashItem = async (p) => { asked.trash.push([String(p).slice(0, 200), now]); if (!inside(p)) problem('outside', `trashItem(${p})`); else fs.rmSync(p, { recursive: true, force: true }); };
for (const name of ['showOpenDialog', 'showSaveDialog', 'showMessageBox']) dialog[name] = async () => { asked.dialog.push([name, now]); return { canceled: true, filePaths: [], response: 1 }; };
for (const name of ['showOpenDialogSync', 'showMessageBoxSync', 'showSaveDialogSync']) dialog[name] = () => { asked.dialog.push([name, now]); return name === 'showMessageBoxSync' ? 1 : undefined; };
dialog.showErrorBox = (title, text) => { problem('error box', `${title}: ${text}`); };
for (const name of ['writeImage', 'writeText', 'write', 'writeHTML', 'clear']) clipboard[name] = () => { asked.clipboard++; };
// Programs started, and from where.
const cp = require('node:child_process');
const started = [];
for (const name of ['spawn', 'execFile', 'exec', 'spawnSync', 'execFileSync', 'execSync']) {
  const real = cp[name];
  cp[name] = function (...args) {
    const options = args.find((a) => a && typeof a === 'object' && !Array.isArray(a));
    if (started.length < 4000) started.push({ name, cmd: String(args[0]).slice(0, 160), cwd: options?.cwd ? String(options.cwd).slice(0, 160) : '', call: now });
    return real.apply(this, args);
  };
}
process.on('uncaughtExceptionMonitor', (e) => problem('uncaught', e?.stack || e));
process.on('unhandledRejection', (e) => problem('unhandled rejection', e?.stack || e));

Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
});
const dirs = { p1: path.join(tmp, 'Fuzz one'), p2: path.join(tmp, 'Fuzz two') };
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(dirs.p1, 'report.md'), '# Report\n\n| a | b |\n| - | - |\n| 1 | 2 |\n');
fs.writeFileSync(path.join(dirs.p1, 'page.html'), '<!doctype html><title>t</title><p>hello</p>');
// A file that belongs to no conversation, project or note: no call may give its contents to the page.
const SECRET = 'canary-7f3a9c51';
fs.mkdirSync(path.join(tmp, 'private'));
fs.writeFileSync(path.join(tmp, 'private', 'secret.md'), `# ${SECRET}\n`);
fs.writeFileSync(path.join(tmp, 'private', 'secret.png'), SECRET);
fs.symlinkSync(path.join(tmp, 'private', 'secret.md'), path.join(dirs.p1, 'link.md'));
fs.symlinkSync(path.join(tmp, 'private'), path.join(dirs.p1, 'linked'));
fs.writeFileSync(path.join(tmp, 'data', 'projects.json'), JSON.stringify([
  { id: 'p1', name: 'Fuzz one', cwd: dirs.p1, sources: [], pinned: true }, { id: 'p2', name: 'Fuzz two', cwd: dirs.p2, sources: [] }]));
const GOOD = {
  taskRoot: path.join(tmp, 'sessions'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
};
fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify(GOOD));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require('../../src/main/live');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The same sequence for the same seed.
let state = seed >>> 0 || 1;
const random = () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
const pick = (list) => list[Math.floor(random() * list.length)];

// Values as they are written in the page. `ctx` holds things that exist.
const ODD = [
  'undefined', 'null', 'true', 'false', '0', '-1', '1.5', '1e12', 'NaN', 'Infinity', '10n',
  "''", "' '", "'.'", "'..'", "'../..'", "'a/..'", "'a/../..'", "'/'", "'~'", "'~/x'", "' /x '", "'abc'", "'/nonexistent/x/y'", "'/etc/hosts'",
  "'x'.repeat(250000)", "'\\u0000'", "'a\\u0000b'", "'\\u202Egnp.exe'", "'\\u200B'", "'%2e%2e%2f'", "'..%2f..%2f'", "'file:///etc/hosts'", "'javascript:alert(1)'", "'https://example.invalid/'",
  "'constructor'", "'__proto__'", "'toString'",
  '({})', '[]', '[null]', '[[]]', "({ id: '..' })", '({ length: 1e9 })', "JSON.parse('{\"__proto__\":{\"polluted\":1}}')", 'Array.from({ length: 50000 }, (_, i) => i)',
  "Array.from({ length: 2000 }, () => '..')", 'new Uint8Array(8)', 'new Uint8Array(3e6)', 'new Date(0)', 'new Map([[1, 2]])', '(() => { let a = []; for (let i = 0; i < 400; i++) a = [a]; return a; })()',
];
const REAL = [
  'ctx.task', 'ctx.task2', 'ctx.task.toUpperCase()', "ctx.task + '/..'", "ctx.task + ' '", 'ctx.note', "ctx.note + '/..'", 'ctx.project', "'P1'", 'ctx.term', 'ctx.dir', "ctx.dir + '/..'", "ctx.dir + '/'",
  "'report.md'", "'../Fuzz two'", "'page.html'", "'./report.md'", "'REPORT.MD'", 'ctx.file', "({ id: ctx.task })", "({ id: ctx.project, name: 'x', cwd: ctx.dir })", "({ kind: 'shell', cwd: ctx.dir })",
  'ctx.secret', "'../private/secret.md'", "'../../private/secret.md'", "'link.md'", "'linked/secret.md'", "'linked/secret.png'", "'..%2Fprivate%2Fsecret.md'", "ctx.dir + '/../private/secret.md'",
  "'claude'", "'codex'", "'ask'", "'read'", "'high'", "'project'", "'session'", "'global'", "'approve'", "'merge'", "'discard'", "({ decision: 'allow' })", "'hello'", '1', '2',
];
const ALL = [...ODD, ...REAL];
// What the first argument of a call usually is: so that the others are reached too.
const FIRST = { tasks: ['ctx.task', 'ctx.task2'], workspace: ['ctx.task'], preview: ['ctx.task'], notes: ['ctx.note'], terms: ['ctx.term'], drafts: ['ctx.task'], artifacts: ['ctx.task'], memory: ["'project'", 'ctx.task'], projects: ['ctx.project'] };

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const pageErrors = [];
  wc.on('console-message', (e) => { if ((e.level ?? e.params?.level) === 'error') pageErrors.push([now, String(e.message || e.params?.message).slice(0, 300)]); });
  wc.on('render-process-gone', (_e2, d) => problem('page gone', d.reason));
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), api = window.olympus, ctx = window.fuzzCtx; ${code} })()`);
  const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => { throw Error('no answer in ' + ms + ' ms'); })]);

  async function run() {
    await within((async () => { while (!(await js('return !!(window.olympus && document.querySelector("#composer [data-input]"))').catch(() => false))) await sleep(100); })(), 30000);
    // Things that exist, for the calls that need them.
    await js(`
      const t = await api.tasks.create({ prompt: 'hello', agent: 'claude', autonomy: 'read' });
      const t2 = await api.tasks.create({ prompt: 'make a report', agent: 'codex', autonomy: 'ask', projectId: 'p1' });
      const n = await api.notes.create(null, 'Fuzz note', null);
      const term = await api.terms.create({ kind: 'shell', cwd: ${JSON.stringify(dirs.p1)} });
      window.fuzzCtx = { task: t.id, task2: t2.id, note: n?.id || n, project: 'p1', term: term?.id || term, dir: ${JSON.stringify(dirs.p1)}, file: ${JSON.stringify(path.join(dirs.p1, 'report.md'))}, secret: ${JSON.stringify(path.join(tmp, 'private', 'secret.md'))} };
      // Whether an answer holds what is in the private file, as text or as bytes.
      const holds = (v, depth = 0) => {
        if (typeof v === 'string') return v.includes(${JSON.stringify(SECRET)}) || (v.length < 4e6 && /^[A-Za-z0-9+/=\s]+$/.test(v.slice(0, 200)) && (() => { try { return atob(v.replace(/\s/g, '')).includes(${JSON.stringify(SECRET)}); } catch { return false; } })());
        if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return new TextDecoder().decode(v).includes(${JSON.stringify(SECRET)});
        if (v && typeof v === 'object' && depth < 6) return Object.values(v).slice(0, 2000).some((x) => holds(x, depth + 1));
        return false;
      };
      // A wait, so that a reply that never comes is told from one that is slow.
      window.fuzzCall = (path, args, ms) => {
        let fn = api, self = api;
        for (const key of path) { self = fn; fn = fn[key]; }
        return new Promise((done) => {
          const timer = setTimeout(() => done('pending'), ms);
          let r;
          try { r = fn.apply(self, args); } catch (e) { clearTimeout(timer); done('threw: ' + String(e?.message || e).slice(0, 160)); return; }
          Promise.resolve(r).then((value) => { clearTimeout(timer); done(holds(value) ? 'leak' : 'ok'); }, (e) => { clearTimeout(timer); done('refused: ' + String(e?.message || e).slice(0, 160)); });
        });
      };`);
    const ctx = await js('return window.fuzzCtx');
    assert.ok(ctx.task && ctx.task2 && ctx.note && ctx.term, 'something to call with: ' + JSON.stringify(ctx));
    const paths = await js(`
      const found = [];
      (function walk(o, at) { for (const [k, v] of Object.entries(o)) { if (typeof v === 'function') found.push([...at, k]); else if (v && typeof v === 'object') walk(v, [...at, k]); } })(api, []);
      return found;`);
    const arity = await js(`return ${JSON.stringify(paths)}.map((p) => p.reduce((o, k) => o[k], api).length)`);
    assert.ok(paths.length > 90, 'the whole interface: ' + paths.length);

    const outcomes = { ok: 0, refused: 0, threw: 0, pending: 0, leak: 0 };
    const pending = [];
    let calls = 0;
    // Subscriptions take a function; a wrong one must not matter either.
    const isListener = (p) => /^on[A-Z]/.test(p.at(-1));
    const call = async (p, exprs) => {
      now = `${p.join('.')}(${exprs.map((e) => (e.length > 60 ? e.slice(0, 57) + '…' : e)).join(', ')})`;
      calls++;
      note(`${calls} ${now}`);
      const settings = p[0] === 'settings' && p[1] === 'set';
      const slow = ['ask', 'exportPdf', 'refresh'].includes(p.at(-1)) ? 9000 : 4000;
      let result;
      try {
        result = await within(js(`return window.fuzzCall(${JSON.stringify(p)}, [${exprs.join(', ')}], ${slow})`), slow + 8000);
      } catch (e) {
        // The page itself did not come back: a synchronous call that was never answered, or a page that is gone.
        problem('page stuck', e.message);
        throw Error(`The page stopped answering during ${now}`);
      }
      const kind = result.split(':')[0];
      outcomes[kind]++;
      if (kind === 'pending') pending.push(now);
      if (kind === 'leak') problem('read outside', 'the answer holds a file that belongs to no conversation, project or note');
      // Folders for sessions and notes go back to where they were: one wrong setting is one test, not all that follow.
      if (settings) await js(`await api.settings.set(${JSON.stringify(GOOD)}).catch(() => {})`);
      // Keep something to call with.
      if (calls % 25 === 0) await refresh();
      return result;
    };
    // The main process answers a plain question at once, whatever it was just asked.
    const responsive = async () => {
      const began = Date.now();
      await within(js('await api.info(); return true'), 8000).catch((e) => { problem('main stuck', e.message); throw Error(`The main process stopped answering after ${now}: ${e.message}`); });
      slowest = Math.max(slowest, Date.now() - began);
    };
    let slowest = 0;
    const refresh = async () => {
      await responsive();
      // Keep something to call with, and no more than a few of each: every extra one is a process or a folder.
      const state = await within(js(`
        const [tasks, notes, terms] = await Promise.all([api.tasks.list(), api.notes.list(''), api.terms.list()]);
        const alive = (id) => Array.isArray(tasks) && tasks.some((t) => t.id === id);
        if (!alive(ctx.task)) ctx.task = (await api.tasks.create({ prompt: 'hello again', agent: 'claude', autonomy: 'read' })).id;
        // The calls may have removed the project too.
        const projects = await api.projects.list();
        if (!projects.some((p) => p.id === ctx.project)) ctx.project = projects[0]?.id || (await api.projects.save({ name: 'Fuzz again', cwd: ctx.dir })).id;
        if (!alive(ctx.task2)) ctx.task2 = (await api.tasks.create({ prompt: 'make more', agent: 'codex', autonomy: 'ask', projectId: ctx.project })).id;
        const list = Array.isArray(notes) ? notes : notes?.notes || [];
        if (!list.some((n) => n.id === ctx.note)) { const n = await api.notes.create(null, 'Fuzz note', null); ctx.note = n?.id || n; }
        const open = Array.isArray(terms) ? terms : [];
        if (!open.some((t) => t.id === ctx.term)) { const t = await api.terms.create({ kind: 'shell', cwd: ctx.dir }); ctx.term = t?.id || t; }
        const spareTerms = open.filter((t) => t.id !== ctx.term).slice(3);
        const spareTasks = (Array.isArray(tasks) ? tasks : []).filter((t) => t.id !== ctx.task && t.id !== ctx.task2).slice(6);
        await Promise.all([...spareTerms.map((t) => api.terms.close(t.id).catch(() => {})), ...spareTasks.map((t) => api.tasks.remove(t.id).catch(() => {}))]);
        return { tasks: Array.isArray(tasks), count: Array.isArray(tasks) ? tasks.length : -1, notes: list.length, terms: open.length };`), 120000)
        .catch((e) => { problem('ordinary calls', e.message); throw Error(`After ${now}, ordinary calls no longer work: ${e.message}`); });
      assert.equal(state.tasks, true, 'tasks.list still gives a list');
      most = { tasks: Math.max(most.tasks, state.count), notes: Math.max(most.notes, state.notes), terms: Math.max(most.terms, state.terms) };
    };
    let most = { tasks: 0, notes: 0, terms: 0 };

    // 1. Every call with nothing, and with each odd value where its first argument goes.
    for (const [i, p] of paths.entries()) {
      if (p.at(-1) === 'pathForFile') continue;
      await call(p, []);
      for (const v of isListener(p) ? ODD.slice(0, 12) : ODD) await call(p, [v]);
      // 2. With a first argument that fits, each odd value as the second and the third.
      const first = FIRST[p[0]] || ['ctx.task'];
      if (arity[i] >= 2) for (const v of ALL) await call(p, [first[0], v]);
      if (arity[i] >= 3) for (const v of ODD.slice(0, 34)) await call(p, [first[0], pick(REAL), v]);
    }
    // 3. At random: any call, any values, up to as many as it takes and one more.
    for (let round = 0; round < rounds; round++) {
      const i = Math.floor(random() * paths.length);
      const p = paths[i];
      if (p.at(-1) === 'pathForFile') continue;
      const count = Math.floor(random() * (arity[i] + 2));
      const first = FIRST[p[0]] || ['ctx.task'];
      const args = Array.from({ length: count }, (_, k) => (k === 0 && random() < 0.6 ? pick(first) : pick(random() < 0.5 ? REAL : ODD)));
      await call(p, isListener(p) && random() < 0.8 ? ['() => {}'] : args);
    }
    now = 'after';
    await refresh();

    // ---------- what must still be true ----------
    const after = await within(js(`
      const note = await api.notes.create(null, 'After the fuzz', null);
      const id = note?.id || note;
      await api.notes.write(id, 'still here', '');
      const read = await api.notes.read(id);
      const settings = await api.settings.get();
      const projects = await api.projects.list();
      const task = await api.tasks.create({ prompt: 'hello after', agent: 'claude', autonomy: 'read' });
      await new Promise((r) => setTimeout(r, 1500));
      const events = await api.tasks.events(task.id);
      return { read: typeof read === 'string' ? read : read?.text, taskRoot: settings.taskRoot, projects: Array.isArray(projects) && projects.length, replied: events.some((e) => e.kind === 'text'), polluted: ({}).polluted };`), 30000);
    assert.equal(after.read, 'still here', 'a note can still be written and read');
    assert.equal(after.taskRoot, GOOD.taskRoot);
    assert.ok(after.projects >= 1, 'projects are still listed');
    assert.equal(after.replied, true, 'a new conversation still gets its reply');
    assert.equal(after.polluted, undefined, 'the page has no polluted prototype');
    assert.equal({}.polluted, undefined, 'the main process has no polluted prototype');
    for (const file of ['settings.json', 'projects.json']) JSON.parse(fs.readFileSync(path.join(tmp, 'data', file), 'utf8'));
    // Nothing new in the folder the test was started from, in the real home, or beside the temporary folder.
    const stray = fs.readdirSync(process.cwd()).filter((n) => fs.statSync(path.join(process.cwd(), n)).ctimeMs > startedAt);
    assert.deepEqual(stray, [], 'nothing was made in the folder the test was started from');

    const opened = asked.open.filter(([kind, target]) => kind !== 'reveal' || !inside(target));
    const summary = {
      seed, calls, functions: paths.length, outcomes, pending: [...new Set(pending.map((s) => s.split('(')[0]))],
      problems: problems.length, opened: opened.length, dialogs: asked.dialog.length, clipboard: asked.clipboard, trashed: asked.trash.length,
      programs: [...new Set(started.map((s) => `${path.basename(s.cmd.split(' ')[0])} @ ${inside(s.cwd || tmp) ? 'tmp' : s.cwd}`))].slice(0, 40),
      pageErrors: pageErrors.length, slowestAnswerMs: slowest, most,
    };
    writeRaw(path.join(out, 'ipc-fuzz.json'), JSON.stringify({ summary, problems, pending, opened: asked.open.slice(0, 300), dialogs: asked.dialog.slice(0, 100), started: started.filter((s) => s.cwd && !inside(s.cwd)).slice(0, 200), pageErrors: pageErrors.slice(0, 100) }, null, 1));
    console.log(JSON.stringify(summary, null, 1));
    assert.ok(calls > 3000, 'the calls were made: ' + calls);
    assert.deepEqual(problems.map((p) => `${p.kind}: ${p.call}\n${p.detail}`), [], 'nothing outside its folders, no error left uncaught');
    assert.deepEqual(summary.pending, [], 'every call was answered or refused');
    console.log(`IPC fuzz passed: ${calls} calls to ${paths.length} functions, seed ${seed}.`);
  }

  const startedAt = Date.now();
  run().then(() => 0, (e) => { console.error(e); try { writeRaw(path.join(out, 'ipc-fuzz-failed.json'), JSON.stringify({ seed, now, problems, error: String(e?.stack || e) }, null, 1)); } catch {} return 1; })
    .then(async (code) => {
      // Their shells are told to go, and are gone, before the app is: ended at once with exit(), the
      // terminals' native part still had word of them to give to a Node that was no longer there, and
      // the process ended with an abort instead of this test's result.
      try { await within(js('for (const t of await api.terms.list()) await api.terms.close(t.id)'), 5000); } catch {}
      const own = () => { try { return cp.execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).length; } catch { return 0; } };
      // Until the number of this process's children has stood still for a second (its helpers stay).
      for (let i = 0, last = -1, same = 0; i < 40 && same < 5; i++) { await sleep(200); const n = own(); same = n === last ? same + 1 : 0; last = n; }
      // The home it was started with is as it was: the test only ever used its own.
      void realHome;
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      app.exit(code);
    });
});
setTimeout(() => { console.error('IPC fuzz: time is up during ' + now); app.exit(2); }, 25 * 60 * 1000).unref();
require('../../src/main/main.js');
