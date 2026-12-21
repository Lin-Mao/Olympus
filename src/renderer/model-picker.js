// Model picker: provider column, searchable model list, and a footer with the reasoning-effort
// and speed sliders and Claude workflows. The catalogs come from the CLIs (main/models.js).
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

// Every speed the model can run at, slowest first.
function speedChoices(model, plan) {
  // Included Pro allowance, not token throughput or purchased credits.
  const proRates = plan === 'pro' && /^gpt-6\.2-(sol|astra)$/.test(model?.id)
    ? { '': 1, priority: 2, ultrafast: 6 } : {};
  return [{ tier: '', label: 'Standard', note: '' }, ...(model?.speeds || [])]
    .map((s) => ({ ...s, rate: proRates[s.tier] ? `${proRates[s.tier]}× plan usage` : '' }));
}

// A row of stops filled up to the selected one. Each stop: { id, label, title }.
function sliderHtml(name, attr, stops, idx, muted) {
  const at = (i) => (i / Math.max(1, stops.length - 1)) * 100;
  return `<div class="mp-slider ${muted ? 'default' : ''}" role="group" aria-label="${name}">
    ${idx > 0 ? `<i class="mp-fill" style="width:${at(idx)}%"></i>` : ''}
    ${stops.map((s, i) => `<button ${attr}="${esc(s.id)}" style="left:${at(i)}%" class="${i <= idx ? 'on' : ''} ${i === idx ? 'knob' : ''}" title="${esc(s.title)}" aria-label="${esc(s.label)}" aria-pressed="${i === idx}"></button>`).join('')}
  </div>`;
}

export function createModelPicker({ api, rememberedModel, getPlan }) {
  const catalogs = {};       // agent -> { models, at, error? }
  const loading = {};

  // Olympus stays open for days: a list that could not be read, or is a day old, is asked for again. The
  // main process keeps its own copy, so this is cheap.
  function load(agent, refresh = false) {
    const c = catalogs[agent];
    if (c && (c.error || !c.at || Date.now() - c.at > 864e5)) loading[agent] = null;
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
      + `${v.fast ? `<span class="mb-flag fast ${warn ? 'warn' : ''}" title="${esc(warn || speed)}">⚡<span class="mb-speed"> ${esc(speed)}</span></span>` : ''}<span class="mb-caret">⌄</span>`;
  }

  let pop = null, cleanup;
  function close() {
    if (!pop) return;
    cleanup();
    pop.remove();
    pop = cleanup = null;
  }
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
        <input placeholder="Search models" aria-label="Search models"></div>
      <div class="mp-body"><div class="mp-providers"></div><div class="mp-list" role="listbox" aria-label="Models"></div></div>
      <div class="mp-foot"></div>`;
    document.body.appendChild(pop);
    const pane = anchor.closest('.chat-pane');
    const trigger = () => anchor.isConnected ? anchor : pane.querySelector('[data-model]');
    const title = anchor.title;
    anchor.removeAttribute('title');
    const place = () => {
      if (pop !== panel) return;
      const current = trigger();
      if (!current?.getClientRects().length) return close();
      const r = current.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      if (r.bottom <= bounds.top || r.top >= bounds.bottom) return close();
      const gap = 8, top = bounds.top + gap, bottom = bounds.bottom - gap;
      const above = r.top - gap - top, below = bottom - r.bottom - gap;
      const right = window.innerWidth - r.right - 2 * gap, left = r.left - 2 * gap;
      // If neither side vertically fits the search, sliders and four rows,
      // trade some description width for a full list next to the button.
      const beside = Math.max(above, below) < 320 && Math.max(left, right) >= 340;
      panel.style.maxWidth = beside ? `${Math.max(left, right)}px` : '';
      panel.style.maxHeight = `${beside ? bottom - top : Math.max(above, below)}px`;
      const { offsetWidth: width, offsetHeight: height } = panel;
      const x = beside ? (right >= left ? r.right + gap : r.left - gap - width) : r.left;
      const y = beside ? (r.top + r.bottom - height) / 2
        : below > above ? r.bottom + gap : r.top - gap - height;
      panel.style.left = `${Math.max(gap, Math.min(x, window.innerWidth - width - gap))}px`;
      panel.style.top = `${Math.max(top, Math.min(y, bottom - height))}px`;
    };
    const observer = new ResizeObserver(place);
    observer.observe(pane);
    observer.observe(anchor);
    pane.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('mousedown', outside, true);
    cleanup = () => {
      observer.disconnect();
      pane.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('mousedown', outside, true);
      if (title) anchor.title = title;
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
      const speeds = speedChoices(m, getPlan(v.agent));
      const speedIdx = speeds.findIndex((s) => s.tier === speedId(v));
      const fastWarn = fastProblem(v) || (v.fast && m && speedIdx < 0 ? 'Saved speed unavailable. Choose Standard to reset.' : '');
      // Standard has a line too, so the sliders stay put when the speed changes.
      const speedNote = fastWarn || (speeds.length > 1 && speedIdx >= 0
        ? (speedIdx ? [speeds[speedIdx].rate, speeds[speedIdx].note].filter(Boolean).join(' · ') : 'Normal speed and plan usage.') : '');
      foot.innerHTML = `
        <div class="mp-controls">
        <button class="mp-effort-label" data-effort-reset title="${v.effort ? 'Use the model’s default effort' : 'The model’s default effort'}">${esc(v.effort ? effortLabel(v.effort) : `Default${m?.defaultEffort ? ` (${effortLabel(m.defaultEffort)})` : ''}`)}</button>
        ${levels.length
          ? sliderHtml('Effort', 'data-level', levels.map((l) => ({ id: l, label: effortLabel(l), title: effortLabel(l) + (m.effortNotes?.[l] ? ` · ${m.effortNotes[l]}` : '') })), idx, !v.effort)
          : '<span class="mp-note inline">This model has no effort setting.</span>'}
        ${v.agent === 'claude' ? `<button class="mp-toggle ${v.ultracode ? 'on' : ''}" data-ultracode ${m && !m.ultracode ? 'disabled' : ''} title="Claude plans and runs multi-step workflows on its own, with sub-agents. Can use much more of your plan.">Ultracode</button>` : ''}
        <span class="mp-speed-label"><span>Speed</span> ${esc(speeds[speedIdx]?.label || 'Unavailable')}</span>
        ${speeds.length > 1 || v.fast
          ? sliderHtml('Speed', 'data-speed', speeds.map((s) => ({ id: s.tier, label: s.label, title: [s.label, s.rate, s.note].filter(Boolean).join(' · ') })), speedIdx)
          : '<span class="mp-note inline">No faster option for this model.</span>'}
        </div>
        ${speedNote ? `<div class="mp-speed-note ${fastWarn ? 'warn' : ''}" title="${esc(speedNote)}">${esc(speedNote)}</div>` : ''}`;
      place();
    }

    async function setSpeed(tier) {
      if (tier === speedId(v)) return;
      const choice = speedChoices(find(v.agent, v.model), getPlan(v.agent)).find((s) => s.tier === tier);
      const ack = `olympus.speedAck.${v.agent}.${tier}`;
      if (tier && !localStorage.getItem(ack)) {
        const cost = v.agent === 'codex' ? 'Uses more of your plan or credits.' : choice.note;
        if (!confirm(`${[choice.label, choice.rate].filter(Boolean).join(' · ')}\n${cost}\n\nTurn it on?`)) return;
        localStorage.setItem(ack, '1');
      }
      await apply({ fast: !!tier, fastTier: tier, fastState: null });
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
      else if (b.hasAttribute('data-speed')) await setSpeed(b.dataset.speed);
      else if (b.hasAttribute('data-effort-reset')) { if (v.effort) await apply({ effort: '' }); }
      else if (b.hasAttribute('data-ultracode')) await apply({ ultracode: !v.ultracode });
    });
    input.oninput = () => { query = input.value; render(); };
    input.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { close(); trigger()?.focus({ preventScroll: true }); }
      if (e.key === 'Enter') { e.preventDefault(); pop.querySelector('.mp-row')?.click(); }
    };
    render();
    input.focus({ preventScroll: true });
    await Promise.all([load(v.agent), locked ? null : load(v.agent === 'claude' ? 'codex' : 'claude')]);
    render();
  }

  return { load, buttonHtml, open, close, find, models };
}
