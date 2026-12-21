// Kill Olympus at random moments while conversations, notes and drafts are being written, then look at
// what it left: every file whole, and nothing busy when it starts again. Temporary data, in the background.
// Run with: node test/e2e/crash.js [rounds] [--out=…]
require('../fixtures/temp-cleanup');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.resolve(__dirname, '../..');
// The app itself, not the npm shim in front of it: killing the shim leaves the app running.
const electron = require(path.join(root, 'node_modules/electron'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-crash-'));
const data = path.join(tmp, 'data');
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false, maxParallel: 6 }));
const seen = new Set();
function check(round) {
  const problems = [];
  const json = (f) => { try { JSON.parse(fs.readFileSync(f, 'utf8')); return true; } catch { return false; } };
  for (const f of ['settings.json', 'notes.json', 'projects.json', 'artifacts.json']) if (fs.existsSync(path.join(data, f)) && !json(path.join(data, f))) problems.push(`${f} is damaged${json(path.join(data, f + '.bak')) ? ' (its .bak is fine)' : ''}`);
  const tasks = path.join(data, 'tasks');
  for (const id of fs.existsSync(tasks) ? fs.readdirSync(tasks) : []) {
    const rec = path.join(tasks, id, 'task.json');
    if (!fs.existsSync(rec)) continue;
    if (!json(rec)) problems.push(`${id.slice(0, 6)}/task.json damaged${json(rec + '.bak') ? ' (.bak fine)' : ' AND NO GOOD .bak'}`);
    const log = path.join(tasks, id, 'events.jsonl');
    if (fs.existsSync(log)) {
      const lines = fs.readFileSync(log, 'utf8').split('\n');
      const bad = lines.slice(0, -1).filter((l) => { if (!l) return false; try { JSON.parse(l); return false; } catch { return true; } });
      if (bad.length) problems.push(`${id.slice(0, 6)}/events.jsonl has ${bad.length} broken line(s) before the end`);
    }
  }
  const drafts = path.join(data, 'drafts');
  for (const f of fs.existsSync(drafts) ? fs.readdirSync(drafts).filter((n) => n.endsWith('.json')) : []) if (!json(path.join(drafts, f))) problems.push(`draft ${f} damaged`);
  const notesDir = path.join(tmp, 'work', 'Notes');
  // A note made a moment before is empty by design; one that had text must keep it.
  for (const f of fs.existsSync(notesDir) ? fs.readdirSync(notesDir) : []) if (f.endsWith('.md') && fs.statSync(path.join(notesDir, f)).size === 0 && seen.has(f)) problems.push(`note ${f} lost its text`);
  for (const f of fs.existsSync(notesDir) ? fs.readdirSync(notesDir) : []) if (f.endsWith('.md') && fs.statSync(path.join(notesDir, f)).size > 0) seen.add(f);
  return problems;
}
(async () => {
  // A number among the arguments, so that options such as --out= from a runner leave the default.
  const rounds = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 12);
  let all = [];
  for (let round = 1; round <= rounds; round++) {
    const child = spawn(electron, [path.join(__dirname, 'crash-child.js'), `--data=${data}`], { env: { ...process.env, OLYMPUS_BACKGROUND: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', exited = null;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.once('exit', (code, sig) => { exited = { code, sig }; });
    for (let i = 0; i < 200 && !out.includes('READY') && !exited; i++) await sleep(50);
    if (exited || !out.includes('READY')) { console.log(`round ${round}: did not start (${JSON.stringify(exited)}): ${out.split('\n').filter((l) => !/task_policy|^\s*$/.test(l)).slice(-6).join(' | ').slice(0, 600)}`); try { process.kill(child.pid, 'SIGKILL'); } catch {} await sleep(500); continue; }
    await sleep(1500 + Math.random() * 4000);
    try { process.kill(child.pid, 'SIGKILL'); } catch {}
    if (!exited) await new Promise((r) => child.once('exit', r));
    await sleep(300);
    const problems = check(round);
    all.push(...problems.map((p) => `round ${round}: ${p}`));
    console.log(`round ${round}: ${problems.length ? problems.join('; ') : 'all files whole'}`);
  }
  // And Olympus starts from what was left, with nothing stuck.
  const { TaskManager } = require(root + '/src/main/tasks');
  const files = require(root + '/src/main/files');
  const tm = new TaskManager(data, { get: () => ({ taskRoot: path.join(tmp, 'work'), maxParallel: 6, idleMinutes: 30 }) }, { sessionFactory: () => ({}) });
  const busy = tm.list().filter((t) => ['queued', 'running', 'waiting', 'stopping'].includes(t.status));
  console.log(`loaded ${tm.list().length} conversations; busy after loading: ${busy.length}; problems told at start: ${JSON.stringify(files.problems)}`);
  console.log(all.length ? `PROBLEMS: ${all.length}` : 'CRASHES LEFT NOTHING DAMAGED');
  // Nothing written at all would pass the checks above without testing anything.
  if (all.length || busy.length || !tm.list().length) process.exitCode = 1;
  process.exit(process.exitCode || 0);
})();
