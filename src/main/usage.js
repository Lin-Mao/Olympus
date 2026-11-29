// Plan usage and remaining limits for Claude and Codex, shown in the status bar.
//
// Claude: 1) rate_limit_event messages from live chats (no extra request)
//         2) GET https://api.anthropic.com/api/oauth/usage with Claude Code's own sign-in
//            (macOS Keychain item "Claude Code-credentials", else ~/.claude/.credentials.json).
//            Same internal endpoint Orca uses; it is undocumented and may change.
// Codex:  `account/rateLimits/read` and `account/rateLimits/updated` from `codex app-server`
//         (a live chat's server, or a short-lived one), using Codex's own sign-in.
//
// Readings from live conversations cost nothing and are always used. They can leave windows out, so
// Olympus also asks the accounts, but only while someone is using them: at most once per
// `usageCheckMinutes` (default 10) while a session of that provider is working, every 5 minutes when
// a limit is nearly used up, and when the usage panel opens on a reading older than 5 minutes.
// Nothing is asked while every session is idle. Refresh is allowed once a minute. After "too many
// requests" Olympus waits as told, and checks at most once an hour for the next day.
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { claudeHome } = require('./env');
const { CodexRpc } = require('./sessions/codex-rpc');

const OAUTH_USAGE_URL = process.env.OLYMPUS_CLAUDE_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage'; // override for tests
const MIN = 60 * 1000;
const MANUAL_GAP_MS = MIN;              // Refresh button: at most once a minute per provider
const PANEL_GAP_MS = 5 * MIN;           // opening the usage panel
const NEAR_LIMIT = 80;                  // percent used from which checks come closer together
const NEAR_GAP_MS = 5 * MIN;
const FAILED = { first: 5 * MIN, max: 60 * MIN };          // offline, timeouts, server errors
const LIMITED = { first: 15 * MIN, max: 120 * MIN };       // "too many requests" without a Retry-After
const MIN_RETRY_AFTER_MS = 5 * MIN;
const SLOW_FOR_MS = 24 * 60 * MIN;      // after "too many requests", automatic checks slow down
const SLOW_GAP_MS = 60 * MIN;

function toMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
}
const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null);

const CLAUDE_LABELS = { five_hour: '5h', seven_day: 'Week', seven_day_opus: 'Week · Opus', seven_day_sonnet: 'Week · Sonnet' };

// OAuth usage response -> windows. Utilization here is 0-100.
function mapClaudeOAuth(data) {
  const windows = [];
  for (const key of ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet']) {
    const w = data && data[key];
    const whole = pct(w && (typeof w.utilization === 'number' ? w.utilization : w.used_percentage));
    if (whole == null) continue;
    // The precise figure has one decimal, but can read just under 100 when the limit is reached.
    const used = whole >= 100 ? whole : pct(w.utilization_precise) ?? whole;
    windows.push({ id: key, label: CLAUDE_LABELS[key], usedPercent: used, resetsAt: toMs(w.resets_at) });
  }
  for (const l of (data && Array.isArray(data.limits) ? data.limits : [])) {
    const name = l?.scope?.model?.display_name;
    if (l?.kind === 'weekly_scoped' && name && pct(l.percent) != null && !windows.some((w) => w.label === `Week · ${name}`)) {
      windows.push({ id: `weekly_${name.toLowerCase()}`, label: `Week · ${name}`, usedPercent: pct(l.percent), resetsAt: toMs(l.resets_at) });
    }
  }
  const extra = data?.extra_usage;
  const credits = extra && extra.is_enabled ? { used: extra.used_credits ?? null, limit: extra.monthly_limit ?? null } : null;
  return { windows, credits };
}

// SDK rate_limit_event info -> windows. Utilization here is a 0-1 fraction.
function mapClaudeEvent(info) {
  const out = [];
  const add = (id, raw) => {
    if (!raw || typeof raw.utilization !== 'number') return;
    const u = raw.utilization <= 1 ? raw.utilization * 100 : raw.utilization;
    out.push({ id, label: CLAUDE_LABELS[id] || id, usedPercent: pct(u), resetsAt: toMs(raw.resetsAt) });
  };
  const unified = info?.unifiedWindows;
  if (unified && typeof unified === 'object') for (const [k, v] of Object.entries(unified)) add(k, v);
  else if (info?.rateLimitType) add(info.rateLimitType, info);
  return { windows: out, blocked: info?.status === 'rejected', warning: info?.status === 'allowed_warning' };
}

function windowLabel(mins, fallback) {
  if (!mins) return fallback;
  if (mins <= 360) return `${Math.round(mins / 60)}h`;
  if (mins >= 10000 && mins <= 10200) return 'Week';
  if (mins >= 1400 && mins <= 1500) return 'Day';
  return `${Math.round(mins / 1440)}d`;
}

// Codex account/rateLimits/read result (or updated notification payload) -> windows.
function mapCodex(res) {
  const snap = res?.rateLimits || res || {};
  const windows = [];
  for (const [key, fallback] of [['primary', '5h'], ['secondary', 'Week']]) {
    const w = snap[key];
    if (w && pct(w.usedPercent) != null) windows.push({ id: key, label: windowLabel(w.windowDurationMins, fallback), usedPercent: pct(w.usedPercent), resetsAt: toMs(w.resetsAt) });
  }
  const c = snap.credits;
  const credits = c && (c.hasCredits || c.unlimited) ? { balance: c.unlimited ? 'unlimited' : c.balance } : null;
  return { windows, credits, plan: snap.planType || null, blocked: !!snap.rateLimitReachedType };
}

function readClaudeToken(env) {
  return new Promise((resolve) => {
    if (process.env.OLYMPUS_CLAUDE_USAGE_TOKEN) return resolve({ accessToken: process.env.OLYMPUS_CLAUDE_USAGE_TOKEN }); // tests
    const fromFile = () => {
      try {
        const raw = fs.readFileSync(path.join(claudeHome(env), '.credentials.json'), 'utf8');
        resolve(JSON.parse(raw).claudeAiOauth || null);
      } catch { resolve(null); }
    };
    if (process.platform !== 'darwin') return fromFile();
    execFile('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 15000 }, (err, stdout) => {
      if (err || !stdout.trim()) return fromFile();
      try { resolve(JSON.parse(stdout.trim()).claudeAiOauth || null); } catch { fromFile(); }
    });
  });
}

class UsageService extends EventEmitter {
  constructor({ settings, tasks, getEnv, resolveAgents, fetchImpl, readToken, codexRpcFactory, stateFile } = {}) {
    super();
    this.settings = settings;
    this.tasks = tasks;
    this.getEnv = getEnv;
    this.resolveAgents = resolveAgents;
    this.fetch = fetchImpl || globalThis.fetch;
    this.readToken = readToken || readClaudeToken;
    this.codexRpcFactory = codexRpcFactory || ((bin, o) => new CodexRpc(bin, o));
    this.state = {
      claude: { windows: [], updatedAt: null, source: null, error: null, blocked: false, credits: null, plan: null },
      codex: { windows: [], updatedAt: null, source: null, error: null, blocked: false, credits: null, plan: null },
    };
    this.inflight = {};
    this.working = new Set();   // providers with a session at work
    // When each account was last asked, when it may be asked again after a failure, and when it
    // last answered "too many requests". Kept on disk with the latest readings.
    this.stateFile = stateFile || null;
    this.checks = { claude: { lastAt: 0, retryAt: 0, backoff: 0 }, codex: { lastAt: 0, retryAt: 0, backoff: 0 } };
    try {
      const saved = stateFile ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
      for (const p of Object.keys(this.checks)) {
        Object.assign(this.checks[p], saved[p]);
        Object.assign(this.state[p], saved.readings?.[p]);
      }
    } catch { /* first run */ }
    if (tasks) tasks.on('rateLimit', (provider, data) => this.fromSession(provider, data));
  }

  nextRefreshAt(provider) {
    const c = this.checks[provider];
    // After an ordinary failure you can try again; "too many requests" has to be waited out.
    return Math.max(c.lastAt ? c.lastAt + MANUAL_GAP_MS : 0, c.limited ? c.retryAt : 0);
  }

  get() {
    const snapshot = JSON.parse(JSON.stringify(this.state));
    for (const p of Object.keys(snapshot)) {
      snapshot[p].refreshing = !!this.inflight[p];
      snapshot[p].nextRefreshAt = this.nextRefreshAt(p);
    }
    return snapshot;
  }

  update(provider, patch) {
    // Errors are about the check, not a new reading of the retained windows.
    const updatedAt = patch.windows ? Date.now() : this.state[provider].updatedAt;
    this.state[provider] = { ...this.state[provider], ...patch, updatedAt };
    this.emit('update', this.get());
  }

  // Merge windows by id so a partial reading (one window) does not drop the others. Each window
  // keeps the time it was read (`at`).
  merge(provider, windows) {
    const at = Date.now();
    const byId = new Map(this.state[provider].windows.map((w) => [w.id, w]));
    for (const w of windows) byId.set(w.id, { ...w, at });
    const order = ['five_hour', 'primary', 'seven_day', 'secondary'];
    return [...byId.values()].sort((a, b) => {
      const ia = order.indexOf(a.id); const ib = order.indexOf(b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
  }

  fromSession(provider, data) {
    if (provider === 'claude') {
      const m = mapClaudeEvent(data);
      if (!m.windows.length) {
        if (m.blocked) this.update('claude', { blocked: true });
        return;
      }
      this.update('claude', { windows: this.merge('claude', m.windows), blocked: m.blocked, source: 'chat', error: null });
    } else {
      const m = mapCodex(data);
      if (!m.windows.length) return;
      this.update('codex', { windows: this.merge('codex', m.windows), blocked: m.blocked, credits: m.credits, plan: m.plan || this.state.codex.plan, source: 'chat', error: null });
    }
  }

  saveChecks() {
    if (!this.stateFile) return;
    const readings = {};
    for (const [p, { windows, updatedAt, source, credits, plan }] of Object.entries(this.state)) readings[p] = { windows, updatedAt, source, credits, plan };
    try { fs.writeFileSync(this.stateFile, JSON.stringify({ ...this.checks, readings })); } catch { /* not fatal */ }
  }

  autoMinutes() {
    const m = Number(this.settings?.get().usageCheckMinutes ?? 10);
    return m <= 0 ? 0 : Math.max(5, m || 10);
  }

  // Refresh button: asks the accounts, but not more than once a minute and not during a back-off.
  async refresh(which = ['claude', 'codex']) {
    const now = Date.now();
    // If an automatic check just started, await its result instead of returning stale data.
    const due = which.filter((p) => this.inflight[p] || now >= this.nextRefreshAt(p));
    await Promise.all(due.map((p) => this.refreshOne(p)));
    return this.get();
  }

  // Time between automatic checks while a session is working.
  gap(provider, now = Date.now()) {
    const gap = this.autoMinutes() * MIN;
    const c = this.checks[provider];
    if (c.limitedAt && now - c.limitedAt < SLOW_FOR_MS) return Math.max(gap, SLOW_GAP_MS);
    const near = this.state[provider].windows.some((w) => w.usedPercent >= NEAR_LIMIT && !(w.resetsAt <= now && w.resetsAt));
    return near ? Math.min(gap, NEAR_GAP_MS) : gap;
  }

  // Called with every Live update (rows of { agent, state }), so sessions in other terminals count
  // too. Checks the accounts in use, and once more as their last session stops if it is due.
  follow(rows) {
    const working = new Set(rows.filter((r) => r.state === 'tool' || r.state === 'model').map((r) => r.agent));
    for (const p of new Set([...working, ...this.working])) if (this.checks[p]) this.autoCheck(p, this.gap(p));
    this.working = working;
  }

  // The usage panel was opened.
  opened() { for (const p of Object.keys(this.checks)) this.autoCheck(p, PANEL_GAP_MS); }

  autoCheck(provider, gap) {
    const c = this.checks[provider];
    const now = Date.now();
    if (this.autoMinutes() && now - c.lastAt >= gap && now >= c.retryAt) this.refreshOne(provider);
  }

  refreshOne(provider) {
    if (provider === 'claude' && this.settings?.get().claudeUsagePolling === false) return Promise.resolve();
    if (!this.inflight[provider]) {
      const c = this.checks[provider];
      c.lastAt = Date.now();
      this.saveChecks();
      const run = provider === 'claude' ? this.refreshClaude() : this.refreshCodex();
      this.inflight[provider] = run
        .then(() => { c.backoff = 0; c.retryAt = 0; c.limited = false; })
        .catch((err) => {
          // Wait as long as the server asked; otherwise longer after each failure in a row.
          const limited = err.status === 429;
          const { first, max } = limited ? LIMITED : FAILED;
          const doubled = limited === !!c.limited ? c.backoff * 2 : 0;
          c.backoff = limited && err.retryAfter ? Math.max(MIN_RETRY_AFTER_MS, err.retryAfter) : Math.min(max, Math.max(first, doubled));
          c.limited = limited;
          if (limited) c.limitedAt = Date.now();
          c.retryAt = Date.now() + c.backoff;
          const when = new Date(c.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          this.update(provider, { error: `${err.message || String(err)} Next check after ${when}.` });
        })
        .finally(() => {
          this.inflight[provider] = null;
          this.saveChecks();
          this.emit('update', this.get());
        });
      this.emit('update', this.get());
    }
    return this.inflight[provider];
  }

  async refreshClaude() {
    const env = this.getEnv ? await this.getEnv() : process.env;
    const oauth = await this.readToken(env);
    if (!oauth || !oauth.accessToken) { this.update('claude', { error: 'Not signed in to Claude Code on this computer.' }); return; }
    if (oauth.expiresAt && oauth.expiresAt < Date.now()) { this.update('claude', { error: 'Claude Code sign-in expired. Run claude once to refresh it.' }); return; }
    const res = await this.fetch(OAUTH_USAGE_URL, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${oauth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json', 'User-Agent': 'olympus/0.2' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const err = new Error(res.status === 401 ? 'Claude Code sign-in expired. Run claude once to refresh it.'
        : res.status === 429 ? 'Anthropic asked Olympus to check less often.' : `Claude usage request failed (${res.status}).`);
      err.status = res.status;
      const after = res.headers?.get?.('retry-after');   // seconds or a date
      err.retryAfter = Math.max(0, Number(after) * 1000 || Date.parse(after) - Date.now() || 0);
      throw err;
    }
    const m = mapClaudeOAuth(await res.json());
    if (!m.windows.length) {
      this.update('claude', { error: 'Anthropic returned no plan usage readings.' });
      return;
    }
    this.update('claude', { windows: this.merge('claude', m.windows), credits: m.credits, plan: oauth.subscriptionType || this.state.claude.plan, source: 'account', error: null, blocked: m.windows.some((w) => w.usedPercent >= 100) });
  }

  async refreshCodex() {
    const live = this.tasks ? this.tasks.liveSessions('codex') : [];
    let res = null;
    for (const s of live) { try { res = await s.readRateLimits(); break; } catch { /* try another */ } }
    if (!res) {
      const env = this.getEnv ? await this.getEnv() : process.env;
      const bins = this.resolveAgents ? await this.resolveAgents(this.settings.get()) : {};
      if (!bins.codex) { this.update('codex', { error: 'Codex CLI not found.' }); return; }
      const rpc = this.codexRpcFactory(bins.codex, { cwd: require('os').homedir(), env });
      try {
        await rpc.initialize();
        res = await rpc.call('account/rateLimits/read', {}, 15000);
      } finally { rpc.close(); }
    }
    const m = mapCodex(res);
    if (!m.windows.length) {
      this.update('codex', { error: 'No usage data (signed in with an API key?).' });
      return;
    }
    this.update('codex', { windows: this.merge('codex', m.windows), credits: m.credits, plan: m.plan, blocked: m.blocked, source: 'account', error: null });
  }

  stop() { this.saveChecks(); }
}

module.exports = { UsageService, mapClaudeOAuth, mapClaudeEvent, mapCodex };
