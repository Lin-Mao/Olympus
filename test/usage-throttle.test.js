const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UsageService } = require('../src/main/usage');

function service({ minutes = 60, respond, stateFile } = {}) {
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

test('automatic checks ask the account at most once per interval, also across restarts', async () => {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-usage-')), 'checks.json');
  const { usage, calls } = service({ stateFile });
  usage.autoRefresh();
  await usage.inflight.claude;
  usage.autoRefresh();
  usage.autoRefresh();
  assert.strictEqual(calls.length, 1);
  // A restart remembers the last check.
  const again = service({ stateFile });
  again.usage.autoRefresh();
  assert.strictEqual(again.calls.length, 0);
});

test('readings from conversations make an automatic check unnecessary', async () => {
  const { usage, calls } = service();
  usage.fromSession('claude', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 1900000000 } } });
  usage.autoRefresh();
  assert.strictEqual(calls.length, 0);
});

test('Refresh is limited to once a minute, and 0 minutes turns automatic checks off', async () => {
  const { usage, calls } = service({ minutes: 0 });
  usage.autoRefresh();
  assert.strictEqual(calls.length, 0);
  await usage.refresh(['claude']);
  await usage.refresh(['claude']);
  assert.strictEqual(calls.length, 1);
});

test('Refresh joins an automatic check and publishes its cooldown independently of chat', async () => {
  let finish;
  const { usage, calls } = service({ respond: () => new Promise(resolve => { finish = resolve; }) });
  usage.autoRefresh();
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
  assert.deepEqual(claude.windows.map(w => [w.label, w.usedPercent, !!w.earlier]), [['5h', 20, false], ['Week', 12, true]]);
});

test('disabled Claude checks do not consume the next manual refresh', async () => {
  const { usage, calls } = service();
  let enabled = false;
  usage.settings.get = () => ({ claudeUsagePolling: enabled });
  usage.autoRefresh();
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

test('"too many requests" backs off and doubles', async () => {
  const { usage, calls } = service({ respond: () => ({ ok: false, status: 429, headers: { get: () => null } }) });
  await usage.refreshOne('claude');
  const c = usage.checks.claude;
  assert.strictEqual(c.backoff, 30 * 60 * 1000);
  assert.match(usage.get().claude.error, /less often.*Next check after/);
  assert.strictEqual(usage.get().claude.updatedAt, null);
  assert.strictEqual(usage.get().claude.nextRefreshAt, c.retryAt);
  // Neither the button nor the timer asks again while backing off.
  c.lastAt = 0;
  await usage.refresh(['claude']);
  usage.autoRefresh();
  assert.strictEqual(calls.length, 1);
  c.retryAt = 0;
  await usage.refreshOne('claude');
  assert.strictEqual(c.backoff, 60 * 60 * 1000);
});
