// Model picker: provider column, searchable model list, and a footer with the reasoning-effort
// slider, Claude workflows and generation speed. The catalogs come from the CLIs (main/models.js).
import { esc } from './md.js';
import { agentIcon } from './icons.js';

const EFFORT_LABELS = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
export const effortLabel = (e) => (e ? EFFORT_LABELS[e] || e[0].toUpperCase() + e.slice(1) : 'Default');
const PROVIDERS = [['claude', 'Claude'], ['codex', 'OpenAI']];

const FAST_REASONS = {
  free: 'Fast needs a paid plan.',
  preference: 'Fast is turned off in your Claude Code settings.',
  extra_usage_disabled: 'Fast draws from extra usage credits, which are off for this account.',
  network_error: 'Could not check whether Fast is available.',
  not_first_party: 'Fast only works with Anthropic’s own API.',
  disabled_by_env: 'Fast is turned off by an environment variable.',
  model_not_allowed: 'This model cannot use Fast.',
  sdk_opt_in_required: 'Fast is not enabled for apps built on the Agent SDK.',
  pending: 'Checking whether Fast is available…',
  unknown: 'Fast is not available right now.',
};
// Why Fast is not running, from what Claude reported (null when it is, or nothing is known yet).
export function fastProblem(t) {
  const s = t?.fastState;
  if (!t?.fast || !s) return null;
  if (s.state === 'cooldown') return 'Fast hit its limit and is paused; standard speed for now.';
  if (s.state === 'off') return FAST_REASONS[s.reason] || 'Fast is not on.';
  return null;
}

// Previously a saved Fast toggle could have no tier ID.
function speedId(v) {
  if (!v.fast) return '';
  return v.fastTier || (v.agent === 'codex' ? 'priority' : 'fast');
}

function speedOptions(model, v, plan) {
  const choices = [{ tier: '', label: 'Standard', note: '' }, ...(model?.speeds || [])];
  // Included Pro allowance, not token throughput or purchased credits.
  const proRates = plan === 'pro' && /^gpt-6\.2-(sol|astra)$/.test(model?.id)
    ? { '': 1, priority: 2, ultrafast: 6 } : {};
  return choices.map(({ tier, label }) => {
    const rate = proRates[tier];
    const suffix = rate ? ` · ${rate}× plan usage` : '';
    return `<option value="${esc(tier)}" ${tier === speedId(v) ? 'selected' : ''}>${esc(label + suffix)}</option>`;
  }).join('');
}

export function createModelPicker({ api, rememberedModel, getPlan }) {
  const catalogs = {};       // agent -> { models, at, error? }
  const loading = {};

  function load(agent, refresh = false) {
    if (!loading[agent] || refresh) {
      loading[agent] = api.models.list(agent, { refresh }).then((c) => { catalogs[agent] = c; return c; }).catch(() => null);
    }
    return loading[agent];
  }

  const models = (agent) => catalogs[agent]?.models || [];
  const find = (agent, id) => models(agent).find((m) => id ? m.id === id : m.isDefault) || null;

  // The button in the message box: "✳ Opus 5.5 · High ⚡".
  function buttonHtml(v) {
    const m = find(v.agent, v.model);
    const name = m ? m.short || m.name : v.model || 'Default';
    const effort = v.effort ? effortLabel(v.effort) : m?.defaultEffort ? effortLabel(m.defaultEffort) : '';
    const warn = fastProblem(v);
    const speed = m?.speeds.find((s) => s.tier === speedId(v))?.label || speedId(v);
    return `${agentIcon(v.agent)}<span class="mb-name">${esc(name)}</span>${effort ? `<span class="mb-effort">${esc(effort)}</span>` : ''}`
      + `${v.ultracode ? '<span class="mb-flag" title="Ultracode on">✦</span>' : ''}`
      + `${v.fast ? `<span class="mb-flag fast ${warn ? 'warn' : ''}" title="${esc(warn || speed)}">⚡ ${esc(speed)}</span>` : ''}<span class="mb-caret">⌄</span>`;
  }

  let pop = null;
  function close() { if (pop) { pop.remove(); pop = null; document.removeEventListener('mousedown', outside, true); } }
  function outside(e) { if (pop && !pop.contains(e.target) && !e.target.closest('[data-model]')) close(); }

  // value: { agent, model, effort, fast, fastTier, ultracode }. locked: provider cannot change
  // (an existing conversation). onChange(next) resolves false when the change was refused.
  async function open(anchor, { value, locked, onChange }) {
    if (pop) { close(); return; }
    let v = { ...value };
    let provider = v.agent;
    let query = '';
    const panel = pop = document.createElement('div');
    pop.id = 'model-pop';
    pop.innerHTML = `
      <div class="mp-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input placeholder="Search all models and agents…" aria-label="Search models"></div>
      <div class="mp-body"><div class="mp-providers"></div><div class="mp-list" role="listbox"></div></div>
      <div class="mp-foot"></div>`;
    document.body.appendChild(pop);
    const place = () => {
      const current = anchor.isConnected ? anchor : document.querySelector('#composer [data-model]');
      if (!current) return close();
      const r = current.getBoundingClientRect();
      pop.style.maxHeight = `${Math.max(140, r.top - 16)}px`;
      pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
      pop.style.bottom = `${window.innerHeight - r.top + 8}px`;
    };
    const input = pop.querySelector('input');
    const apply = async (patch) => {
      const prev = v;
      v = { ...v, ...patch };
      const m = find(v.agent, v.model);
      // Keep the settings valid for the chosen model.
      if (m && v.effort && m.efforts.length && !m.efforts.includes(v.effort)) v.effort = '';
      if (m && !m.efforts.length) v.effort = '';
      if (v.fast && !m?.speeds.some((s) => s.tier === speedId(v))) v.fast = false;
      v.fastTier = speedId(v);
      if (m && !m.ultracode) v.ultracode = false;
      render();
      const ok = await onChange({ ...v });
      if (ok === false) { v = prev; render(); }
    };

    function render() {
      if (pop !== panel) return;
      const q = query.trim().toLowerCase();
      pop.querySelector('.mp-providers').innerHTML = PROVIDERS.map(([a, label]) => `
        <button data-provider="${a}" class="${provider === a && !q ? 'active' : ''}" title="${locked && a !== v.agent ? `Start a new session to use ${label}` : label}" ${locked && a !== v.agent ? 'disabled' : ''}>${agentIcon(a)}</button>`).join('');
      const agents = q ? PROVIDERS.map(([a]) => a).filter((a) => !locked || a === v.agent) : [provider];
      const rows = [];
      for (const a of agents) {
        const list = models(a).filter((m) => !q || `${m.name} ${m.id} ${m.description} ${a === 'codex' ? 'openai codex gpt chatgpt' : 'claude anthropic'}`.toLowerCase().includes(q));
        if (!catalogs[a] && !q) rows.push('<div class="mp-note">Loading models…</div>');
        const main = list.filter((m) => !m.more);
        const more = list.filter((m) => m.more);
        const row = (m) => {
          const sel = a === v.agent && m === find(v.agent, v.model);
          return `<button class="mp-row ${sel ? 'sel' : ''}" data-agent="${a}" data-id="${esc(m.id)}" title="${esc(m.description || '')}" role="option" aria-selected="${sel}">
            ${q ? agentIcon(a) : ''}<span class="mp-name">${esc(m.name)}</span>${!m.id && m.short && m.short !== m.name ? `<span class="mp-tag">${esc(m.short)}</span>` : ''}${m.isDefault && m.id ? '<span class="mp-tag">default</span>' : ''}
            <span class="mp-desc">${esc(m.description || '')}</span>${sel ? '<span class="mp-check">✓</span>' : ''}</button>`;
        };
        rows.push(...main.map(row));
        if (more.length) rows.push('<div class="mp-sep">More models</div>', ...more.map(row));
        if (catalogs[a]?.error && !catalogs[a].at) rows.push(`<div class="mp-note">${esc(catalogs[a].error)}</div>`);
      }
      pop.querySelector('.mp-list').innerHTML = rows.join('') || '<div class="mp-note">No models match.</div>';

      const m = find(v.agent, v.model);
      const levels = m ? m.efforts : [];
      const shown = v.effort || m?.defaultEffort || '';
      const idx = levels.indexOf(shown);
      const foot = pop.querySelector('.mp-foot');
      const selectedSpeed = m?.speeds.find((s) => s.tier === speedId(v));
      const fastWarn = fastProblem(v) || (v.fast && m && !selectedSpeed ? 'Saved speed unavailable. Choose Standard to reset.' : '');
      foot.innerHTML = `
        <div class="mp-controls">
        <button class="mp-effort-label" data-effort-reset title="${v.effort ? 'Use the model’s default effort' : 'The model’s default effort'}">${esc(v.effort ? effortLabel(v.effort) : `Default${m?.defaultEffort ? ` (${effortLabel(m.defaultEffort)})` : ''}`)}</button>
        ${levels.length ? `<div class="mp-slider ${v.effort ? '' : 'default'}" style="--n:${levels.length}">
          <i class="mp-fill" style="width:${idx < 0 ? 0 : (idx / Math.max(1, levels.length - 1)) * 100}%"></i>
          ${levels.map((l, i) => `<button data-level="${l}" style="left:${(i / Math.max(1, levels.length - 1)) * 100}%" class="${i <= idx ? 'on' : ''} ${i === idx ? 'knob' : ''}" title="${esc(effortLabel(l))}${m.effortNotes?.[l] ? ' · ' + esc(m.effortNotes[l]) : ''}"></button>`).join('')}
        </div>` : '<span class="mp-note inline">This model has no effort setting.</span>'}
        ${v.agent === 'claude' ? `<button class="mp-toggle ${v.ultracode ? 'on' : ''}" data-ultracode ${m && !m.ultracode ? 'disabled' : ''} title="Claude plans and runs multi-step workflows on its own, with sub-agents. Can use much more of your plan.">Ultracode</button>` : ''}
        </div>
        <label class="mp-speed">Speed
          <select data-speed ${!m?.speeds.length && !v.fast ? 'disabled' : ''}>
            ${v.fast && !selectedSpeed ? '<option selected disabled>Unavailable</option>' : ''}
            ${speedOptions(m, v, getPlan(v.agent))}
          </select>
        </label>
        ${fastWarn || selectedSpeed?.note ? `<div class="mp-speed-note ${fastWarn ? 'warn' : ''}">${esc(fastWarn || selectedSpeed.note)}</div>` : ''}`;
      place();
    }

    pop.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.provider) {
        provider = b.dataset.provider;
        query = ''; input.value = '';
        render();
        if (!catalogs[provider]) { await load(provider); render(); }
      } else if (b.classList.contains('mp-row')) {
        const agent = b.dataset.agent;
        if (agent !== v.agent) {
          // New conversation switching provider: take that provider's remembered settings.
          provider = agent;
          await apply({ agent, ...rememberedModel(agent), model: b.dataset.id, fastState: null });
        } else await apply({ model: b.dataset.id });
      } else if (b.dataset.level) await apply({ effort: b.dataset.level });
      else if (b.hasAttribute('data-effort-reset')) { if (v.effort) await apply({ effort: '' }); }
      else if (b.hasAttribute('data-ultracode')) await apply({ ultracode: !v.ultracode });
    });
    pop.addEventListener('change', async (e) => {
      if (!e.target.matches('[data-speed]')) return;
      const tier = e.target.value;
      const choice = find(v.agent, v.model)?.speeds.find((s) => s.tier === tier);
      const ack = `olympus.speedAck.${v.agent}.${tier}`;
      if (choice && !localStorage.getItem(ack)) {
        const label = e.target.selectedOptions[0].textContent;
        const cost = v.agent === 'codex' ? 'Uses more of your plan or credits.' : choice.note;
        if (!confirm(`${label}\n${cost}\n\nTurn it on?`)) { render(); return; }
        localStorage.setItem(ack, '1');
      }
      await apply({ fast: !!tier, fastTier: tier, fastState: null });
    });
    input.oninput = () => { query = input.value; render(); };
    input.onkeydown = (e) => {
      if (e.key === 'Escape') { close(); anchor.focus(); }
      if (e.key === 'Enter') { e.preventDefault(); pop.querySelector('.mp-row')?.click(); }
    };
    document.addEventListener('mousedown', outside, true);
    render();
    input.focus();
    await Promise.all([load(v.agent), locked ? null : load(v.agent === 'claude' ? 'codex' : 'claude')]);
    render();
  }

  return { load, buttonHtml, open, close, find, models };
}
