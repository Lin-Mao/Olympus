const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UsageService } = require('../src/main/usage');

const MIN = 60000;
const working = (agent = 'claude') => [{ agent, state: 'tool' }];
const idle = (agent = 'claude') => [{ agent, state: 'idle' }, { agent, state: 'needs' }];

function service({ minutes = 10, respond, stateFile } = {}) {
  const calls = [];
  const usage = new UsageService({
    settings: { get: () => ({ claudeUsagePolling: true, usageCheckMinutes: minutes }) },
    readToken: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 3600e3 }),
    fetchImpl: async () => { calls.push(Date.now()); return respond ? respond() : { ok: true, json: async () => ({ five_hour: { utilization: 20 } }) }; },
    // Codex has no CLI in tests; count it as a request that fails.
    resolveAgents: async () => ({}),
    stateFile,
  });
  return { usage, calls };
}

test('accounts are checked while their sessions work, at most once per interval, also across restarts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-usage-')), 'checks.json');
  const { usage, calls } = service({ stateFile });
  usage.follow([]);
  usage.follow(idle());
  assert.strictEqual(calls.length, 0);
  usage.follow(working());
  await usage.inflight.claude;
  assert.strictEqual(usage.checks.codex.lastAt, 0, 'only the provider in use');
  // Readings from the conversation neither count as a check nor put one off.
  t.mock.timers.tick(9 * MIN);
  usage.fromSession('claude', { rateLimitType: 'seven_day', utilization: 0.12 });
  usage.follow(working());
  assert.strictEqual(calls.length, 1);
  t.mock.timers.tick(MIN);
  usage.follow(working());
  await usage.inflight.claude;
  assert.strictEqual(calls.length, 2);
  // One last check when the session stops, if it is due. Then nothing.
  t.mock.timers.tick(10 * MIN);
  usage.follow(idle());
  await usage.inflight.claude;
  assert.strictEqual(calls.length, 3);
  t.mock.timers.tick(600 * MIN);
  usage.follow(idle());
  assert.strictEqual(calls.length, 3);
  // A restart remembers the last check and the readings.
  usage.checks.claude.lastAt = Date.now();
  usage.stop();
  const again = service({ stateFile });
  again.usage.follow(working());
  assert.strictEqual(again.calls.length, 0);
  assert.deepEqual(again.usage.get().claude.windows, usage.get().claude.windows);
});

test('checks come closer together when a limit is nearly used up', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const { usage } = service();
  assert.strictEqual(usage.gap('claude'), 10 * MIN);
  usage.fromSession('claude', { rateLimitType: 'five_hour', utilization: 0.8, resetsAt: (Date.now() + 60 * MIN) / 1000 });
  assert.strictEqual(usage.gap('claude'), 5 * MIN);
  assert.strictEqual(usage.gap('codex'), 10 * MIN);
  t.mock.timers.tick(61 * MIN);   // that limit has started over
  assert.strictEqual(usage.gap('claude'), 10 * MIN);
});

test('opening the panel checks accounts last asked over 5 minutes ago', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const { usage, calls } = service();
  usage.opened();
  await usage.inflight.claude;
  t.mock.timers.tick(4 * MIN);
  usage.opened();
  assert.strictEqual(calls.length, 1);
  t.mock.timers.tick(MIN);
  usage.opened();
  await usage.inflight.claude;
  assert.strictEqual(calls.length, 2);
});

test('each limit keeps the time it was read, with one decimal when the account gives it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const limits = [{ kind: 'weekly_scoped', percent: 7, scope: { model: { display_name: 'Fable' } } }];
  const { usage } = service({ respond: () => ({ ok: true, json: async () => ({ five_hour: { utilization: 100, utilization_precise: 99.9 }, seven_day: { utilization: 13, utilization_precise: 13.4 }, limits }) }) });
  const first = Date.now();
  await usage.refresh(['claude']);
  t.mock.timers.tick(42 * MIN);
  usage.fromSession('claude', { rateLimitType: 'seven_day', utilization: 0.14 });
  const { claude } = usage.get();
  assert.deepEqual(claude.windows.map((w) => [w.label, Math.round(w.usedPercent * 10) / 10, w.at]), [['5h', 100, first], ['Week', 14, Date.now()], ['Week · Fable', 7, first]]);
});

test('Refresh is limited to once a minute, and 0 minutes turns automatic checks off', async () => {
  const { usage, calls } = service({ minutes: 0 });
  usage.follow(working());
  usage.opened();
  assert.strictEqual(calls.length, 0);
  await usage.refresh(['claude']);
  await usage.refresh(['claude']);
  assert.strictEqual(calls.length, 1);
});

test('Refresh joins an automatic check and publishes its cooldown independently of chat', async () => {
  let finish;
  const { usage, calls } = service({ respond: () => new Promise(resolve => { finish = resolve; }) });
  usage.follow(working());
  const manual = usage.refresh(['claude']);
  assert.strictEqual(usage.get().claude.refreshing, true);
  await new Promise(resolve => setImmediate(resolve));
  finish({ ok: true, json: async () => ({ seven_day: { utilization: 12 } }) });
  const { claude } = await manual;
  assert.strictEqual(claude.refreshing, false);
  assert.strictEqual(claude.nextRefreshAt, usage.checks.claude.lastAt + 60000);
  assert.strictEqual(claude.source, 'account');
  assert.strictEqual(claude.windows[0].usedPercent, 12);
  assert.strictEqual(calls.length, 1);
});

test('chat does not prevent a manual check, and an omitted window keeps its earlier reading', async () => {
  const { usage, calls } = service();
  usage.fromSession('claude', { rateLimitType: 'seven_day', utilization: 0.12 });
  const { claude } = await usage.refresh(['claude']);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(claude.source, 'account');
  assert.deepEqual(claude.windows.map(w => [w.label, w.usedPercent]), [['5h', 20], ['Week', 12]]);
});

test('disabled Claude checks do not consume the next manual refresh', async () => {
  const { usage, calls } = service();
  let enabled = false;
  usage.settings.get = () => ({ claudeUsagePolling: enabled });
  usage.follow(working());
  await usage.refresh(['claude']);
  assert.strictEqual(usage.checks.claude.lastAt, 0);
  enabled = true;
  await usage.refresh(['claude']);
  assert.strictEqual(calls.length, 1);
});

test('an empty response keeps the last successful source and time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const { usage } = service({ respond: () => ({ ok: true, json: async () => ({}) }) });
  usage.fromSession('claude', { rateLimitType: 'seven_day', utilization: 0.12 });
  usage.fromSession('codex', { secondary: { usedPercent: 8 } });
  usage.tasks = { liveSessions: () => [{ readRateLimits: async () => ({ rateLimits: {} }) }] };
  const before = usage.get();
  t.mock.timers.tick(5000);
  const result = await usage.refresh();
  for (const p of ['claude', 'codex']) {
    assert.ok(result[p].error);
    assert.strictEqual(result[p].source, 'chat');
    assert.strictEqual(result[p].updatedAt, before[p].updatedAt);
    assert.deepEqual(result[p].windows, before[p].windows);
  }
});

test('a Claude rate limit survives restart and does not block a Codex-only refresh', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'checks.json');
  const first = service({ stateFile, respond: () => ({ ok: false, status: 429 }) });
  const { claude } = await first.usage.refresh(['claude']);
  const { usage, calls } = service({ stateFile });
  usage.tasks = { liveSessions: () => [{ readRateLimits: async () => ({ secondary: { usedPercent: 8, windowDurationMins: 10080 } }) }] };
  const result = await usage.refresh();
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(result.claude.nextRefreshAt, claude.nextRefreshAt);
  assert.ok(result.claude.nextRefreshAt > result.codex.nextRefreshAt);
  assert.strictEqual(result.codex.windows[0].usedPercent, 8);
  assert.strictEqual(result.codex.source, 'account');
});

test('"too many requests" is waited out, then slows automatic checks for a day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  let retryAfter = null;
  let limited = true;
  const { usage, calls } = service({ respond: () => limited ? { ok: false, status: 429, headers: { get: () => retryAfter } } : { ok: true, json: async () => ({ five_hour: { utilization: 90 } }) } });
  const c = usage.checks.claude;
  const waits = [];
  for (let i = 0; i < 5; i++) { await usage.refreshOne('claude'); waits.push(c.backoff / MIN); }
  assert.deepEqual(waits, [15, 30, 60, 120, 120]);
  assert.match(usage.get().claude.error, /less often.*Next check after/);
  assert.strictEqual(usage.get().claude.updatedAt, null);
  assert.strictEqual(usage.get().claude.nextRefreshAt, c.retryAt);
  // Neither the button, the panel nor a working session asks again while waiting.
  t.mock.timers.tick(119 * MIN);
  await usage.refresh(['claude']);
  usage.opened();
  usage.follow(working());
  assert.strictEqual(calls.length, 5);
  // What the server asks for counts, from 5 minutes up.
  for (const [value, minutes] of [['30', 5], ['600', 10], [new Date(Date.now() + 20 * MIN).toUTCString(), 20], ['14400', 240]]) {
    retryAfter = value;
    await usage.refreshOne('claude');
    assert.strictEqual(Math.round(c.backoff / MIN), minutes);
  }
  limited = false;
  await usage.refreshOne('claude');
  assert.strictEqual(c.retryAt, 0);
  assert.strictEqual(usage.gap('claude'), 60 * MIN, 'even near the limit');
  t.mock.timers.tick(24 * 60 * MIN);
  assert.strictEqual(usage.gap('claude'), 5 * MIN);
});

test('other failures back off for automatic checks, but Refresh can try again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const { usage, calls } = service({ respond: () => { throw new Error('offline'); } });
  const c = usage.checks.claude;
  const waits = [];
  for (let i = 0; i < 6; i++) { await usage.refreshOne('claude'); waits.push(c.backoff / MIN); }
  assert.deepEqual(waits, [5, 10, 20, 40, 60, 60]);
  t.mock.timers.tick(11 * MIN);
  usage.follow(working());
  assert.strictEqual(calls.length, 6);
  await usage.refresh(['claude']);
  assert.strictEqual(calls.length, 7);
  assert.strictEqual(usage.gap('claude'), 10 * MIN);
});
