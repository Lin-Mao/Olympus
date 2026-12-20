// The models each provider offers, with the reasoning efforts and speed options each one supports,
// read from the CLIs themselves:
//   Claude: Agent SDK `supportedModels()` (Claude Code's own model list; no model call)
//   Codex:  `codex app-server` `model/list` (Codex's model catalog; no model call)
// Kept in memory and on disk for a day, so the picker opens instantly and the CLIs are rarely asked.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CodexRpc } = require('./sessions/codex-rpc');

const TTL_MS = 24 * 60 * 60 * 1000;
const EFFORT_LABELS = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
const effortLabel = (e) => EFFORT_LABELS[e] || (e ? e[0].toUpperCase() + e.slice(1) : 'Default');

// Used until the CLI answers (or when it cannot be reached).
const FALLBACK = {
  claude: [
    { id: '', name: 'Default', description: 'Claude Code’s default model', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], speeds: [], isDefault: true },
  ],
  codex: [
    { id: '', name: 'Default', description: 'Codex’s default model', efforts: ['low', 'medium', 'high', 'xhigh'], speeds: [], isDefault: true },
  ],
};

// Claude Code sometimes puts the version in the description ("Opus 5.5 · For complex work…")
// and leaves the display name bare ("Opus"). Prefer the versioned name.
function claudeNames(m) {
  const parts = String(m.description || '').split(' · ');
  const head = parts[0] || '';
  const versioned = /\d/.test(head) && head.length <= 40 ? head : '';
  const name = m.displayName || m.value;
  if (m.value === 'default') return { name: 'Default', short: versioned || 'Default', description: versioned ? parts.slice(1).join(' · ') : m.description || '' };
  if (versioned && !/\d/.test(name) && head.toLowerCase().startsWith(name.toLowerCase())) return { name: head, short: head, description: parts.slice(1).join(' · ') };
  return { name, short: name, description: m.description || '' };
}

// Claude Code still lists Fast for Opus 4.8, but Anthropic removed it on 2026-11-30 and rejects
// those requests. The model itself still runs at standard speed.
const fastRemoved = (id) => /^claude-opus-4-8\b/.test(id || '');

function mapClaude(list) {
  const out = [];
  for (const m of list || []) {
    const isDefault = m.value === 'default';
    const names = claudeNames(m);
    out.push({
      // "default" means Claude Code's own choice; Olympus stores that as no model at all.
      id: isDefault ? '' : m.value,
      name: names.name,
      short: names.short,
      description: names.description,
      resolved: m.resolvedModel || '',
      efforts: m.supportsEffort ? (m.supportedEffortLevels || []) : [],
      defaultEffort: null,
      speeds: m.supportsFastMode && !fastRemoved(m.resolvedModel || m.value) ? [{ tier: 'fast', label: 'Fast', note: 'Uses extra usage credits even when your plan has usage left.' }] : [],
      ultracode: !!m.supportsEffort,
      more: !!m.overflow,
      isDefault,
    });
  }
  return out;
}

function mapCodex(list) {
  return (list || []).filter((m) => !m.hidden).map((m) => {
    const speeds = (m.serviceTiers || [])
      .filter((t) => t.id && t.id !== 'default' && t.id !== 'standard')
      .map((t) => ({
        tier: t.id,
        label: t.name || (t.id === 'priority' ? 'Fast' : t.id),
        note: t.description || '',
      }));
    return {
      id: m.model || m.id,
      name: m.displayName || m.model,
      short: m.displayName || m.model,
      description: m.description || '',
      efforts: (m.supportedReasoningEfforts || []).map((e) => e.reasoningEffort),
      effortNotes: Object.fromEntries((m.supportedReasoningEfforts || []).map((e) => [e.reasoningEffort, e.description || ''])),
      defaultEffort: m.defaultReasoningEffort || null,
      speeds,
      ultracode: false,
      more: false,
      isDefault: !!m.isDefault,
    };
  });
}

// The file is only a copy of what the programs said, kept for a quick start. Whatever in it is of
// another shape (cut short, edited, from another version) is left out and asked for again: a copy must
// never keep Olympus from starting.
function soundCatalog(saved) {
  const cache = {};
  for (const agent of ['claude', 'codex']) {
    const c = saved && typeof saved === 'object' ? saved[agent] : null;
    if (!c || typeof c !== 'object' || !Array.isArray(c.models)) continue;
    const models = c.models.filter((m) => m && typeof m === 'object' && typeof m.id === 'string').map((m) => ({
      ...m,
      name: typeof m.name === 'string' && m.name ? m.name : m.id || 'Default',
      efforts: Array.isArray(m.efforts) ? m.efforts.filter((e) => typeof e === 'string') : [],
      ...(m.speeds === undefined || Array.isArray(m.speeds) ? {} : { speeds: undefined }),
    }));
    if (models.length) cache[agent] = { ...c, agent, models, at: Number(c.at) || 0 };
  }
  return cache;
}

class ModelCatalog {
  constructor({ dataDir, getEnv, resolveAgents, settings, claudeQuery, codexRpcFactory } = {}) {
    this.file = dataDir ? path.join(dataDir, 'model-catalog.json') : null;
    this.getEnv = getEnv;
    this.resolveAgents = resolveAgents;
    this.settings = settings;
    this.claudeQuery = claudeQuery || null;
    this.codexRpcFactory = codexRpcFactory || ((bin, o) => new CodexRpc(bin, o));
    this.cache = {};
    this.inflight = {};
    try { if (this.file) this.cache = soundCatalog(JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { /* first run */ }
    // Older catalogs retained only the first speed. Refresh on first use, keeping an offline fallback.
    for (const catalog of Object.values(this.cache)) {
      for (const model of catalog.models || []) {
        if (fastRemoved(model.resolved || model.id)) model.speeds = [];
        if (model.speeds) continue;
        model.speeds = model.fast ? [model.fast] : [];
        catalog.at = 0;
      }
    }
  }

  save() {
    if (!this.file) return;
    try { fs.writeFileSync(this.file, JSON.stringify(this.cache)); } catch { /* not fatal */ }
  }

  // { agent, models, at, error? } — cached unless older than a day (or `refresh` is set).
  async list(agent, { refresh = false } = {}) {
    agent = agent === 'codex' ? 'codex' : 'claude';
    const c = this.cache[agent];
    if (c && !refresh && Date.now() - c.at < TTL_MS && c.models.length) return c;
    if (!this.inflight[agent]) {
      this.inflight[agent] = (agent === 'claude' ? this.fetchClaude() : this.fetchCodex())
        .then((models) => {
          if (!models.length) throw new Error('The CLI returned no models.');
          this.cache[agent] = { agent, models, at: Date.now() };
          this.save();
          return this.cache[agent];
        })
        .catch((err) => (c && c.models.length ? { ...c, error: err.message } : { agent, models: FALLBACK[agent], at: 0, error: err.message }))
        .finally(() => { this.inflight[agent] = null; });
    }
    return this.inflight[agent];
  }

  async fetchClaude() {
    const env = this.getEnv ? await this.getEnv() : process.env;
    const s = this.settings ? this.settings.get() : {};
    const { InputQueue } = require('./sessions/claude-session');
    const query = this.claudeQuery || (await import('@anthropic-ai/claude-agent-sdk')).query;
    const options = { cwd: os.homedir(), env: { ...env, CLAUDE_AGENT_SDK_CLIENT_APP: 'olympus' } };
    if (s.claudeUseInstalled && this.resolveAgents) {
      const bins = await this.resolveAgents(s);
      if (bins.claude) options.pathToClaudeCodeExecutable = bins.claude;
    }
    // A session that never receives a message: it only answers the model list.
    const input = new InputQueue();
    const q = query({ prompt: input, options });
    try {
      const models = await Promise.race([
        q.supportedModels(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Claude Code did not list its models in time.')), 30000)),
      ]);
      return mapClaude(models);
    } finally {
      input.end();
      try { q.close(); } catch { /* gone */ }
    }
  }

  async fetchCodex() {
    const env = this.getEnv ? await this.getEnv() : process.env;
    const bins = this.resolveAgents ? await this.resolveAgents(this.settings ? this.settings.get() : {}) : {};
    if (!bins.codex) throw new Error('Codex CLI not found.');
    const rpc = this.codexRpcFactory(bins.codex, { cwd: os.homedir(), env });
    try {
      await rpc.initialize();
      const all = [];
      let cursor = null;
      for (let page = 0; page < 10; page++) {
        const r = await rpc.call('model/list', cursor ? { cursor } : {}, 15000);
        all.push(...(r?.data || []));
        cursor = r?.nextCursor;
        if (!cursor) break;
      }
      return mapCodex(all);
    } finally {
      rpc.close();
    }
  }
}

module.exports = { ModelCatalog, mapClaude, mapCodex, effortLabel, FALLBACK };
