const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ActivityStore, localDay } = require('../src/main/activity');
const { TaskManager } = require('../src/main/tasks');
const { Settings } = require('../src/main/settings');
const { calendar, overview, summarize, tokens } = require('../src/renderer/profile-data.mjs');

const date = new Date(2026, 11, 31, 23, 59).getTime();
const tomorrow = date + 120000;
const day = localDay(date);
const task = { id: 'task-a', agent: 'claude' };
const turn = (seq, patch = {}) => ({ kind: 'user', t: date, seq, ...patch });
const usage = (seq, patch = {}) => ({
  kind: 'usage', t: date, seq, inputTokens: 100, cachedInputTokens: 75,
  outputTokens: 20, durationMs: 1200, activity: { models: 'model-a', effort: 'high', speed: 'fast' }, ...patch,
});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('concurrent completions have one writer, and a stale snapshot cannot mark later events saved', async t => {
  const root = fixture(t);
  let release, entered;
  const started = new Promise(r => { entered = r; });
  const wait = new Promise(r => { release = r; });
  let active = 0;
  const snapshots = [];
  const store = new ActivityStore(root, { now: () => date, write: async (file, text) => {
    assert.equal(++active, 1);
    const { data, progress } = JSON.parse(text);
    snapshots.push([data.claude.runs, Object.keys(progress).length]);
    entered();
    await wait;
    active--;
  } });
  function batch(start) {
    for (let i = start; i < start + 100; i++) {
      const item = { ...task, id: 'task-' + i };
      store.record(item, turn(1));
      store.record(item, usage(2));
    }
  }
  batch(0);
  const first = store.flush();
  await started;
  batch(100);
  const second = store.flush();
  release();
  await Promise.all([first, second]);
  assert.deepEqual(snapshots, [[100, 100], [200, 200]]);
  assert.equal(store.saved, store.version);
  assert.equal(tokens(store.days[day].claude), 24000);
});

test('steering, duplicate result IDs and event replay count one run while summing separate results', async t => {
  const root = fixture(t);
  const events = [turn(1), usage(2, { usageId: 'a' }), turn(3, { steered: true }),
    usage(4, { usageId: 'a' }), usage(5, { usageId: 'b', cachedInputTokens: undefined })];
  const store = new ActivityStore(root, { now: () => date });
  events.forEach(e => store.record(task, e));
  await store.flush();
  const resumed = new ActivityStore(root, { now: () => date });
  events.forEach(e => resumed.record(task, e));
  assert.deepEqual(resumed.days, store.days);
  const a = resumed.days[day].claude;
  assert.equal(a.newSessions, 1);
  assert.equal(a.runs, 1);
  assert.equal(a.longestRunMs, 2400);
  assert.deepEqual(a.effort.high, { runs: 1, durationMs: 2400, missingDuration: 0 });
  assert.deepEqual([a.uncachedInputTokens, a.cachedInputTokens, a.unclassifiedInputTokens, a.outputTokens], [25,75,100,40]);
  resumed.record(task, turn(6));
  resumed.record(task, usage(7));
  resumed.record(task, usage(7));
  assert.equal(a.runs, 2);
  assert.equal(a.newSessions, 1);
  assert.equal(a.models['model-a'].durationMs, 3600);
  assert.equal(summarize(resumed.days, day, day).hitRate, null);
  await resumed.flush();
});

test('Codex uses thread deltas across days and restarts, excludes prior history and tolerates a reset', async t => {
  const root = fixture(t);
  const codex = { ...task, agent: 'codex' };
  let time = date;
  const now = () => time;
  const store = new ActivityStore(root, { now });
  const reported = (seq, n, patch) => usage(seq, { totalInputTokens: 1000 * n, totalOutputTokens: 100 * n,
    totalCachedInputTokens: 800 * n, ...patch });
  const events = [turn(1, { imported: true }), reported(2, 8, { imported: true }), turn(3),
    reported(4, 9, { resumeBase: { inputTokens: 8000, cachedInputTokens: 6400, outputTokens: 800 } }),
    turn(5), reported(6, 11)];
  events.forEach(e => store.record(codex, e));
  assert.equal(tokens(store.days[day].codex), 3300);
  assert.equal(store.days[day].codex.cachedInputTokens, 2400);
  await store.flush();
  // Restart after midnight, then append before the archive timer fires.
  time = tomorrow;
  const resumed = new ActivityStore(root, { now });
  const next = [turn(7), reported(8, 12, { t: time }), turn(9), reported(10, 1, { t: time })];
  for (const e of [...events, ...next]) resumed.record(codex, e);
  await resumed.flush();
  const today = localDay(time);
  assert.equal(tokens(resumed.days[today].codex), 1220);
  assert.equal(resumed.days[today].codex.partial, true);
  assert.equal(resumed.days[today].codex.newSessions, 0);
  const archive = fs.readFileSync(path.join(root, 'activity/2026.json'), 'utf8');
  assert.ok(!archive.includes(task.id));
  const replay = new ActivityStore(root, { now });
  for (const e of [...events, ...next]) replay.record(codex, e);
  assert.deepEqual(replay.days, resumed.days);
  assert.equal(replay.version, 0);
});

test('a failed write is retried and losing the latest batch can be recovered from the task log', async t => {
  const root = fixture(t);
  const store = new ActivityStore(root, { now: () => date });
  store.record(task, usage(1));
  const write = store.write;
  store.write = async () => { throw Error('full'); };
  await assert.rejects(store.flush(), /full/);
  assert.equal(store.saved, 0);
  store.write = write;
  await store.flush();
  const folder = path.join(root, 'tasks', task.id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'task.json'), JSON.stringify(task));
  fs.writeFileSync(path.join(folder, 'events.jsonl'), [usage(1), turn(2), usage(3)].map(e => JSON.stringify(e)).join('\n'));
  const activity = new ActivityStore(root, { now: () => date });
  new TaskManager(root, new Settings(root), { activity });
  assert.equal(activity.days[day].claude.runs, 2);
  await activity.flush();
});

test('day and week bins, leap years, streaks, unknown cache and individual agent totals', async t => {
  const store = new ActivityStore(fixture(t), { now: () => tomorrow });
  store.record(task, turn(1));
  store.record(task, usage(2));
  store.record({ id: 'b', agent: 'codex' }, usage(1, { t: tomorrow, totalInputTokens: 300, totalCachedInputTokens: 225, totalOutputTokens: 40 }));
  const cal = calendar(store.days, 2026, '2027-01-01', day);
  assert.equal(cal.active, 1);
  assert.equal(cal.weeks.at(-1).cumulative, 120);
  assert.equal(calendar({}, 2024, day, day).dates.length, 366);
  // Without a year: 52 whole weeks and the current one, with today as the last day.
  for (const today of ['2027-01-01', '2026-12-15', '2026-12-14', '2026-12-13', '2024-02-29']) {
    const past = calendar(store.days, null, today, day);
    assert.deepEqual([past.end, past.dates.at(-1).end, past.weeks.length, past.padding], [today, today, 53, 0], today);
    assert.equal(new Date(past.start).getUTCDay(), 1);
    assert.ok(past.dates.length > 364 && past.dates.length <= 371);
    assert.ok(past.dates.every(d => !d.ahead));
  }
  assert.equal(calendar(store.days, null, '2027-01-01', day).weeks.at(-1).cumulative, 460);
  const stats = summarize(store.days, day, '2027-01-01');
  assert.equal(tokens(stats.total), 460);
  assert.equal(stats.hitRate, 0.75);
  assert.equal(stats.groups.models.get('model-a').runs, 2);
  assert.equal(overview(store.days, '2027-01-02').current, 2);
  assert.equal(overview(store.days, '2027-01-03').current, 0);
  assert.equal(overview(store.days, '2027-01-03').longest, 2);
  await store.flush();
});

test('a day wraps in a running app and an archived day wins over a stale today file', async t => {
  const root = fixture(t);
  let time = date;
  const now = () => time;
  const store = new ActivityStore(root, { now });
  const first = usage(1);
  store.record(task, first);
  await store.flush();
  const version = store.version;
  const file = path.join(root, 'activity/today.json');
  const stale = fs.readFileSync(file);
  time = tomorrow;
  const second = usage(3, { t: time });
  store.record(task, turn(2));
  store.record(task, second);
  const change = store.snapshot(version);
  assert.deepEqual(Object.keys(change.days), [localDay(time)]);
  assert.ok(!JSON.stringify(change).includes(task.id));
  await store.flush();
  // Archive was renamed just before the process stopped.
  fs.writeFileSync(file, stale);
  const again = new ActivityStore(root, { now });
  for (const e of [first, turn(2), second]) again.record(task, e);
  assert.deepEqual(again.days, store.days);
  await again.flush();
});

test('a truncated last line cannot hide earlier usage or the next append', async t => {
  const root = fixture(t);
  const folder = path.join(root, 'tasks', task.id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'task.json'), JSON.stringify(task));
  fs.writeFileSync(path.join(folder, 'events.jsonl'), JSON.stringify(usage(1)) + '\n{"seq":');
  const activity = new ActivityStore(root, { now: () => date });
  const tasks = new TaskManager(root, new Settings(root), { activity });
  tasks.appendEvent(tasks.get(task.id), turn(2));
  tasks.appendEvent(tasks.get(task.id), usage(3));
  assert.deepEqual(tasks.events(task.id).map(e => e.seq), [1, 2, 3]);
  assert.equal(activity.days[day].claude.runs, 2);
  await activity.flush();
});

test('history-only totals, missing baselines and unavailable cache are never counted as fresh full input', async t => {
  const store = new ActivityStore(fixture(t), { now: () => date });
  const codex = { ...task, agent: 'codex' };
  store.record(codex, turn(1, { imported: true }));
  store.record(codex, turn(2));
  store.record(codex, usage(3, { activity: undefined, totalInputTokens: 500000, totalOutputTokens: 5000, cachedInputTokens: undefined }));
  store.record(codex, turn(4));
  store.record(codex, usage(5, { totalInputTokens: 500500, totalOutputTokens: 5050 }));
  const data = store.days[day].codex;
  assert.equal(tokens(data), 670);
  assert.equal(data.unclassifiedInputTokens, 600);
  assert.equal(data.effort.Unknown.runs, 1);
  assert.ok(data.partial);
  await store.flush();
});

test('a damaged snapshot is not overwritten and activity errors do not stop log ingestion', async t => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'activity'));
  const file = path.join(root, 'activity/today.json');
  fs.writeFileSync(file, '{"day":');
  const store = new ActivityStore(root, { now: () => date });
  store.observe(task, usage(1));
  assert.equal(store.error, true);
  assert.equal(tokens(store.days[day].claude), 120);
  await assert.rejects(store.flush(), /could not be read/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"day":');
});

test('empty Profiles and missing effort never invent model choices, runs or cache hits', async t => {
  const store = new ActivityStore(fixture(t), { now: () => date });
  assert.equal(overview(store.days, day).first, undefined);
  assert.equal(calendar(store.days, 2026, day).active, 0);
  assert.equal(summarize(store.days, day, day).hitRate, null);
  store.record(task, usage(1, { activity: undefined, cachedInputTokens: 0 }));
  store.record(task, turn(2));
  store.record(task, usage(3, { cachedInputTokens: 0, activity: { models: 'model-b', effort: 'medium', speed: 'standard' } }));
  const data = summarize(store.days, day, day);
  assert.equal(data.groups.effort.get('Unknown').runs, 1);
  assert.equal(data.groups.effort.get('medium').runs, 1);
  assert.equal(data.hitRate, 0);
  await store.flush();
});
