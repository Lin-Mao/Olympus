// Random sequences of what happens to conversations: messages, Stop, steering, answers, deleting,
// archiving, agents going to sleep, and agents that go on or ask by themselves, at any moment an agent
// can: between turns, in the middle of one, and while the conversation waits for a folder. When it is
// all over, no conversation may be stuck, every message must have reached its agent exactly once or
// still wait in the queue, nothing that was held may have gone out without being sent (Send now), and
// no agent may still wait for an answer nobody can give. A failure prints the seed and the steps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TaskManager } = require('../src/main/tasks');
const fake = require('./fixtures/fake-session');

const RUNS = Number(process.env.FUZZ_RUNS || 25);
const STEPS = Number(process.env.FUZZ_STEPS || 40);
const BUSY = ['queued', 'running', 'waiting', 'stopping'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

async function runOnce(seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-fz-')));
  const shared = path.join(dir, 'shared');
  fs.mkdirSync(shared);
  const data = { taskRoot: path.join(dir, 'Olympus'), maxParallel: 2, defaultAutonomy: 'ask', idleMinutes: 30 };
  const sessions = [];
  const tm = new TaskManager(dir, { get: () => ({ ...data }) }, { sessionFactory: (task) => { const s = fake.createSession(task); sessions.push(s); return s; } });
  const said = new Map();   // text -> task id
  const steered = new Set();
  const removed = new Set();
  // Held: written before the last Stop or error (the rule the queue is drawn by). Such a message may start a
  // turn only after Send now.
  const released = new Set();
  const wrong = [];
  const run = tm.runTurn;
  tm.runTurn = (task) => {
    const first = task.pending[0];
    if (first && task.heldAt && first.t <= task.heldAt && !released.has(first.text)) wrong.push(`"${first.text}" was held and went out on its own`);
    return run.call(tm, task);
  };
  const sendNow = (t, p) => {
    released.add(p.text);
    try { tm.sendPendingNow(t.id, p.id); } catch (err) { released.delete(p.text); throw err; }
  };
  const log = [];
  let n = 0;
  const text = (kind) => `${kind} m${++n}`;
  const alive = () => [...tm.tasks.values()];
  const live = (id) => tm.live.get(id)?.session;
  try {
    for (let step = 0; step < STEPS; step++) {
      const ts = alive();
      const t = ts.length ? pick(ts) : null;
      const op = pick(['create', 'create', 'send', 'send', 'send', 'stop', 'steer', 'respond', 'respond', 'next', 'next', 'remove', 'archive',
        'sleep', 'selfTurn', 'ask', 'ask', 'sendNow', 'takeBack', 'takeFresh', 'wait']);
      log.push(`${op} ${t?.id.slice(0, 6) || ''}`);
      try {
        switch (op) {
          case 'create': {
            const m = text(pick(['plain', 'slow', 'approve', 'ask', 'work']));
            const task = tm.create({ prompt: m, cwd: r() < 0.5 ? shared : undefined, autonomy: r() < 0.2 ? 'read' : 'ask' });
            said.set(m, task.id);
            break;
          }
          case 'send': if (t) { const m = text(pick(['plain', 'slow', 'approve', 'ask', 'work'])); tm.send(t.id, m); said.set(m, t.id); } break;
          case 'stop': if (t) { for (const p of t.pending) released.delete(p.text); await tm.stop(t.id); } break;   // Stop holds again
          case 'steer': if (t?.status === 'running') {
            const m = text('steer');
            await tm.steer(t.id, { turn: t.turns, text: m }).then(() => { said.set(m, t.id); steered.add(m); }, () => {});
          } break;
          case 'respond': {
            const s = sessions.filter((x) => x.pending.size && tm.tasks.has(x.task.id) && live(x.task.id) === x);
            const x = s.length ? pick(s) : null;
            if (x) { const id = [...x.pending.keys()][0]; try { tm.respond(x.task.id, id, { decision: pick(['allow', 'deny']), answers: { 'Which format?': 'Markdown' } }); } catch { /* gone meanwhile */ } }
            break;
          }
          case 'next': { const s = sessions.filter((x) => x.next && !x.closed); if (s.length) pick(s).next(); break; }
          case 'remove': if (t && !BUSY.includes(t.status) || t?.status === 'queued') { tm.remove(t.id); removed.add(t.id); } break;
          case 'archive': if (t && !BUSY.includes(t.status) && !live(t.id)?.background) tm.update(t.id, { archived: !t.archived }); break;
          case 'sleep': if (t && !BUSY.includes(t.status)) tm.closeSession(t.id); break;
          case 'selfTurn': {
            // Claude goes on by itself after a background command ended: whenever it has no turn going, also while
            // the conversation waits for a folder, or for your answer to what its background work asked.
            const s = live(t?.id);
            if (s && !tm.turnInfo.has(t.id) && t.status !== 'stopping') { s.emit('turnStart'); await sleep(5); s.emit('event', { kind: 'text', text: 'about the command' }); s.emit('turnEnd', { isError: false }); }
            break;
          }
          case 'ask': {
            // Work in the background asks when it comes to it: between turns, during one, or while the conversation waits.
            const s = live(t?.id);
            if (s && t.status !== 'stopping') { const id = 'bg' + (++n); s.pending.set(id, async () => {}); s.emit('request', { id, kind: 'approval', tool: 'Bash', summary: 'x', detail: { command: 'x' } }); }
            break;
          }
          case 'sendNow': if (t && !BUSY.includes(t.status) && t.pending.length) sendNow(t, pick(t.pending)); break;
          case 'takeBack': if (t?.pending.length) { const p = pick(t.pending); try { tm.removePending(t.id, p.id); said.delete(p.text); } catch { /* being sent */ } } break;
          case 'takeFresh': {
            // What was written after Stop is taken back, so that only held messages are left.
            const p = t?.heldAt && t.pending.length > 1 && t.pending.find((x) => x.t > t.heldAt);
            if (p) { try { tm.removePending(t.id, p.id); said.delete(p.text); } catch { /* being sent */ } }
            break;
          }
          case 'wait': await sleep(Math.floor(r() * 80)); break;
        }
      } catch (err) {
        if (!/no longer exists|Stop it before|No matching turn|no longer running|Still sending|cannot receive|already left|sent already|Wait until|worktree|Answer|no longer waiting/i.test(err.message)) throw err;
      }
      await sleep(Math.floor(r() * 25));
    }
    // Let it all finish: answer everything, move every step on, and send what Stop held.
    for (let round = 0; round < 200; round++) {
      for (const x of sessions) {
        if (x.next && !x.closed) x.next();
        for (const id of [...x.pending.keys()]) { if (tm.tasks.has(x.task.id) && live(x.task.id) === x) { try { tm.respond(x.task.id, id, { decision: 'allow', answers: {} }); } catch { /* not asked yet */ } } else x.pending.delete(id); }
      }
      // What Stop or an error held goes only when sent (Send now), one at a time.
      if (round >= 60 && round % 5 === 0) for (const t of alive()) if (!BUSY.includes(t.status) && t.pending.length) { try { sendNow(t, t.pending[0]); } catch { /* moving meanwhile */ } }
      if (round > 80 && !alive().some((t) => BUSY.includes(t.status) || t.pending.length)) break;
      await sleep(30);
    }
    // ---- what must hold
    for (const t of alive()) {
      assert.ok(!BUSY.includes(t.status), `${t.id.slice(0, 6)} is stuck ${t.status}${t.queuedFor ? ' for ' + JSON.stringify(t.queuedFor) : ''} ` +
        JSON.stringify({ open: t.openRequests, idle: t.idleStatus, turn: tm.turnInfo.has(t.id), live: !!live(t.id), pending: [...(live(t.id)?.pending.keys() || [])], sessions: sessions.filter((x) => x.task.id === t.id).map((x) => ({ closed: x.closed, pending: [...x.pending.keys()] })) }));
      assert.equal(t.pending.length, 0, `${t.id.slice(0, 6)} still has ${t.pending.map((p) => p.text)} waiting (${t.status}, held ${!!t.heldAt})`);
    }
    assert.deepEqual(wrong, [], 'what was held goes out only when it is sent');
    for (const x of sessions) {
      if (tm.tasks.has(x.task.id) && live(x.task.id) === x) assert.equal(x.pending.size, 0, `the agent of ${x.task.id.slice(0, 6)} still waits for an answer to ${[...x.pending.keys()]}, which nobody can give any more`);
    }
    assert.deepEqual(tm.queue, [], 'the queue is empty');
    assert.deepEqual([...tm.turnInfo.keys()], [], 'no turn is left open');
    const idle = [...tm.live.entries()].filter(([, e]) => !e.session.background);
    assert.ok(idle.length <= 4, `${idle.length} idle agents kept: ` + JSON.stringify(idle.map(([id, e]) => ({ id: id.slice(0, 6), since: e.idleSince ? Date.now() - e.idleSince : null, timer: !!e.idleTimer, status: tm.tasks.get(id)?.status, turn: tm.turnInfo.has(id), closing: e.closing, closed: e.session.closed, last: tm.events(id).slice(-3).map((v) => v.kind) }))));
    // Every message reached its agent once: the ones of conversations that still exist.
    const got = new Map();
    for (const s of sessions) for (const m of [...s.sent, ...(s.steered || [])]) got.set(m, (got.get(m) || 0) + 1);
    for (const [m, id] of said) {
      if (removed.has(id)) continue;
      // A steer the agent never read went back to the queue and was sent as a message after it.
      const times = got.get(m) || 0;
      if (steered.has(m)) assert.ok(times >= 1, `steer ${m} never arrived`);
      else assert.equal(times, 1, `${m} reached the agent ${times} times`);
    }
    for (const [m, k] of got) if (k > 1 && !steered.has(m)) assert.fail(`${m} was sent ${k} times`);
  } catch (err) {
    err.message = `seed ${seed}: ${err.message}\n  ${log.join('\n  ')}`;
    throw err;
  } finally {
    tm.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('random conversations end with nothing stuck, nothing lost and nothing sent twice', async () => {
  const failures = [];
  const first = Number(process.env.FUZZ_SEED || 1);
  for (let seed = first; seed < first + RUNS; seed++) {
    try { await runOnce(seed); } catch (err) { failures.push(err.message); if (failures.length >= 3) break; }
  }
  if (failures.length) assert.fail(failures.join('\n\n'));
});
