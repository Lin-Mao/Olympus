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

test('"too many requests" backs off and doubles', async () => {
  const { usage, calls } = service({ respond: () => ({ ok: false, status: 429, headers: { get: () => null } }) });
  await usage.refreshOne('claude');
  const c = usage.checks.claude;
  assert.strictEqual(c.backoff, 30 * 60 * 1000);
  assert.match(usage.get().claude.error, /less often.*Next check after/);
  // Neither the button nor the timer asks again while backing off.
  c.lastAt = 0;
  await usage.refresh(['claude']);
  usage.autoRefresh();
  assert.strictEqual(calls.length, 1);
  c.retryAt = 0;
  await usage.refreshOne('claude');
  assert.strictEqual(c.backoff, 60 * 60 * 1000);
});
