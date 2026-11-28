// Live view: what every session is doing now, with the last 10 minutes as colored blocks.
import { esc } from './md.js';
import { agentIcon } from './icons.js';
import { cardLine } from './session-card.js';

const STATES = {
  needs: { name: 'Needs you', group: 'Needs you' },
  tool: { name: 'Running a tool', group: 'Working' },
  model: { name: 'Model working', group: 'Working' },
  idle: { name: 'Idle', group: 'Idle' },
};
const CELL_MS = 10000;
const LONG_IDLE_MS = 30 * 60 * 1000;   // idle this long: folded away
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`agora.live.${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(`agora.live.${k}`, JSON.stringify(v)),
};
const tokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n || 0));

function lasted(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function createLive({ el, badgeButton, tilde, agentLabel, isOpen, open, modelLabel, effortLabel, projectOf }) {
  let rows = null;
  let at = 0;
  const nodes = new Map();     // key -> row element
  const before = new Map();    // key -> last state, to notice sessions that just finished
  const unseen = new Set();
  // View options, remembered: provider filter, grouping, rows hidden by hand (key -> idle-since).
  const view = { agent: store.get('agent', 'all'), group: store.get('group', 'state'), hidden: store.get('hidden', {}), showLong: false };

  el.innerHTML = `
    <header class="live-head">
      <div class="live-title"><h1>Live</h1><span class="live-sum" role="status"></span></div>
      <div class="live-tools">
        <div class="seg" data-agent-filter>${[['all', 'All'], ['claude', 'Claude'], ['codex', 'Codex']].map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
        <div class="seg" data-group-by><button data-v="state">By state</button><button data-v="project">By project</button></div>
      </div>
      <div class="live-legend">${['needs', 'tool', 'model', 'idle'].map((s) => `<span><i class="live-cell ${s}"></i>${STATES[s].name}</span>`).join('')}</div>
    </header>
    <div class="live-body">
      <div class="live-axis"><span class="live-scale"><span>10 min ago</span><span>now</span></span></div>
      <div class="live-groups"></div>
      <div class="live-empty muted">Looking for sessions…</div>
      <div class="live-hidden-note muted" hidden></div>
    </div>
    <div class="live-tip" hidden></div>`;
  const tip = el.querySelector('.live-tip');
  const paintTools = () => {
    for (const b of el.querySelectorAll('[data-agent-filter] button')) b.classList.toggle('active', b.dataset.v === view.agent);
    for (const b of el.querySelectorAll('[data-group-by] button')) b.classList.toggle('active', b.dataset.v === view.group);
  };
  el.querySelector('[data-agent-filter]').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { view.agent = v; store.set('agent', v); paintTools(); render(); } };
  el.querySelector('[data-group-by]').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { view.group = v; store.set('group', v); paintTools(); render(); } };
  paintTools();
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

  function makeRow(key) {
    const b = document.createElement('button');
    b.className = 'live-row';
    b.innerHTML = `
      <span class="live-state"><i></i><span class="n"></span><span class="t"></span></span>
      <span class="live-what"><span class="name"><span class="badge"></span><span class="title"></span><span class="new" hidden>Finished</span><span class="spacer"></span><span class="model-label"></span><span class="ctx"></span><span class="hide" role="button" tabindex="-1" title="Hide until it gets busy again">×</span></span><span class="goal"></span><span class="doing"></span><span class="where"></span></span>
      <span class="live-strip" role="img">${'<i class="live-cell"></i>'.repeat(60)}</span>`;
    b.onclick = (e) => {
      if (e.target.classList.contains('hide')) {
        e.stopPropagation();
        const r = rows.find((x) => x.key === key);
        if (r) { view.hidden[key] = r.since; store.set('hidden', view.hidden); render(); }
        return;
      }
      unseen.delete(key);
      const r = rows.find((x) => x.key === key);
      if (r) open(r);
      render();
    };
    const strip = b.querySelector('.live-strip');
    strip.onmousemove = (e) => {
      const r = rows.find((x) => x.key === key);
      if (!r) return;
      const box = strip.getBoundingClientRect();
      const i = Math.min(59, Math.max(0, Math.floor((e.clientX - box.left) / box.width * 60)));
      const c = r.cells[i];
      const end = Math.floor(at / CELL_MS) * CELL_MS + CELL_MS;
      const time = new Date(end - (60 - i) * CELL_MS).toLocaleTimeString();
      tip.innerHTML = `<b>${c ? STATES[c.state].name : 'No record'}</b> <span class="muted">${time}</span>${c?.label ? `<div>${esc(c.label)}</div>` : ''}`;
      tip.hidden = false;
      const w = tip.offsetWidth;
      tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX - w / 2))}px`;
      tip.style.top = `${box.top - tip.offsetHeight - 6}px`;
    };
    strip.onmouseleave = () => { tip.hidden = true; };
    return b;
  }

  function fillRow(b, r) {
    const now = Date.now();
    b.dataset.state = r.state;
    const s = b.querySelector('.live-state');
    s.firstElementChild.className = `live-cell ${r.state}`;
    text(s.querySelector('.n'), STATES[r.state].name);
    text(s.querySelector('.t'), lasted(now - r.since));
    const badge = b.querySelector('.badge');
    if (!badge.firstChild) {
      badge.className = `badge ${r.agent}`;
      badge.innerHTML = agentIcon(r.agent) + agentLabel(r.agent);
    }
    text(b.querySelector('.title'), r.title);
    b.querySelector('.title').title = r.title;
    b.querySelector('.new').hidden = !unseen.has(r.key);
    // Model and effort ("Opus 5.5 · High ⚡"), and how full the context window is.
    const model = [modelLabel(r.agent, r.model, r.source), r.effort ? effortLabel(r.effort) : ''].filter(Boolean).join(' · ') + (r.fast ? ' ⚡' : '');
    text(b.querySelector('.model-label'), model);
    const ctx = b.querySelector('.ctx');
    const c = r.context;
    const pct = c?.max ? Math.min(100, (c.used / c.max) * 100) : null;
    const ctxKey = c ? `${c.used}/${c.max}` : '';
    if (ctx.dataset.k !== ctxKey) {
      ctx.dataset.k = ctxKey;
      if (!c) { ctx.innerHTML = ''; ctx.title = ''; ctx.className = 'ctx'; }
      else if (pct === null) { ctx.innerHTML = `<span>${tokens(c.used)}</span>`; ctx.title = `Context: ${tokens(c.used)} tokens`; ctx.className = 'ctx'; }
      else {
        const len = 2 * Math.PI * 6;
        ctx.className = `ctx ${pct >= 85 ? 'high' : pct >= 60 ? 'mid' : ''}`;
        ctx.innerHTML = `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" class="bg"/><circle cx="8" cy="8" r="6" class="fg" stroke-dasharray="${(pct / 100) * len} ${len}" transform="rotate(-90 8 8)"/></svg><span>${Math.round(pct)}%</span>`;
        ctx.title = `Context: ${tokens(c.used)} of ${tokens(c.max)} (${Math.round(pct)}%)${pct >= 85 ? ' · nearly full: start a new session soon' : ''}`;
      }
    }
    const doing = b.querySelector('.doing');
    const note = r.state === 'idle' ? cardLine(r.card) : '';
    text(doing, r.label || note || (r.state === 'idle' ? 'Waiting for your next message' : 'Thinking or writing'));
    doing.title = r.label || note;
    const goal = b.querySelector('.goal');
    text(goal, r.card?.goal || '');
    goal.title = r.card?.goal || '';
    const where = { agora: 'in Agora', terminal: 'Agora terminal', external: 'outside Agora' }[r.source];
    text(b.querySelector('.where'), [tilde(r.cwd), where].filter(Boolean).join(' · '));
    const strip = b.querySelector('.live-strip');
    r.cells.forEach((c, i) => {
      const cls = `live-cell ${c ? c.state : 'none'}`;
      if (strip.children[i].className !== cls) strip.children[i].className = cls;
    });
    const min = (st) => Math.round(r.cells.filter((c) => c?.state === st).length / 6);
    strip.setAttribute('aria-label', `Last 10 minutes: tools ${min('tool')} min, model ${min('model')} min, needed you ${min('needs')} min, idle ${min('idle')} min`);
  }

  function render() {
    if (!rows) return;
    const needs = rows.filter((r) => r.state === 'needs').length;
    let b = badgeButton.querySelector('.rail-badge');
    if (needs && !b) { b = document.createElement('span'); b.className = 'rail-badge'; badgeButton.appendChild(b); }
    if (b) { if (needs) text(b, String(needs)); else b.remove(); }
    if (!isOpen()) { tip.hidden = true; return; }

    const now = Date.now();
    // A hidden row comes back as soon as it is no longer in the idle stretch it was hidden in.
    for (const k of Object.keys(view.hidden)) {
      const r = rows.find((x) => x.key === k);
      if (!r || r.state !== 'idle' || r.since !== view.hidden[k]) delete view.hidden[k];
    }
    store.set('hidden', view.hidden);
    const shown = rows.filter((r) => (view.agent === 'all' || r.agent === view.agent) && view.hidden[r.key] === undefined);
    const hiddenCount = rows.filter((r) => view.hidden[r.key] !== undefined).length;
    const longIdle = (r) => r.state === 'idle' && now - r.since > LONG_IDLE_MS;

    // Groups: by state, or by project (folder for sessions outside a project). Long-idle rows fold away.
    const groups = [];
    const active = shown.filter((r) => !longIdle(r));
    if (view.group === 'project') {
      const byProject = new Map();
      for (const r of active) {
        const p = projectOf(r);
        // Agora's own sessions outside a project share one group; other sessions group by their folder.
        const id = p ? `p:${p.id}` : r.source === 'agora' ? 'none' : `f:${r.cwd || ''}`;
        const title = p ? p.name : id === 'none' ? 'No project' : (r.cwd ? tilde(r.cwd).split('/').pop() || tilde(r.cwd) : 'No folder');
        if (!byProject.has(id)) byProject.set(id, { id, title, rows: [], project: !!p });
        byProject.get(id).rows.push(r);
      }
      groups.push(...[...byProject.values()].sort((a, b) => b.project - a.project || (a.id === 'none') - (b.id === 'none') || a.title.localeCompare(b.title)));
    } else {
      for (const g of ['Needs you', 'Working', 'Idle']) groups.push({ id: `s:${g}`, title: g, rows: active.filter((r) => STATES[r.state].group === g) });
    }
    const long = shown.filter(longIdle);
    groups.push({ id: 'long', title: 'Idle for over 30 minutes', rows: long, fold: true });

    const box = el.querySelector('.live-groups');
    const keep = new Set();
    groups.filter((g) => g.rows.length).forEach((g, gi) => {
      keep.add(g.id);
      let sec = box.querySelector(`[data-gid="${CSS.escape(g.id)}"]`);
      if (!sec) {
        sec = document.createElement('section');
        sec.dataset.gid = g.id;
        sec.innerHTML = '<h2></h2><div class="live-rows"></div>';
        if (g.fold) sec.querySelector('h2').onclick = () => { view.showLong = !view.showLong; render(); };
      }
      if (box.children[gi] !== sec) box.insertBefore(sec, box.children[gi] || null);
      const h = sec.querySelector('h2');
      text(h, g.fold ? `${view.showLong ? '▾' : '▸'} ${g.title} ${g.rows.length}` : `${g.title} ${g.rows.length}`);
      h.classList.toggle('fold', !!g.fold);
      const list = sec.querySelector('.live-rows');
      list.hidden = !!g.fold && !view.showLong;
      g.rows.forEach((r, i) => {
        if (!nodes.has(r.key)) nodes.set(r.key, makeRow(r.key));
        const node = nodes.get(r.key);
        fillRow(node, r);
        if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
      });
      while (list.children.length > g.rows.length) list.lastChild.remove();
    });
    for (const sec of [...box.children]) if (!keep.has(sec.dataset.gid)) sec.remove();
    for (const [key, node] of nodes) if (!shown.some((r) => r.key === key)) { node.remove(); if (!rows.some((r) => r.key === key)) nodes.delete(key); }

    const working = rows.filter((r) => r.state === 'tool' || r.state === 'model').length;
    text(el.querySelector('.live-sum'), rows.length ? `${needs ? `${needs} need${needs === 1 ? 's' : ''} you · ` : ''}${working} working · ${rows.length} open` : '');
    const empty = el.querySelector('.live-empty');
    empty.hidden = !!shown.length;
    el.querySelector('.live-axis').hidden = !shown.length;
    text(empty, rows.length ? 'No sessions match this filter.' : 'No sessions are open. Claude Code and Codex sessions show up here wherever you start them.');
    const note = el.querySelector('.live-hidden-note');
    note.hidden = !hiddenCount;
    if (hiddenCount) {
      note.innerHTML = `${hiddenCount} hidden · <button class="linklike">Show them</button>`;
      note.querySelector('button').onclick = () => { view.hidden = {}; store.set('hidden', {}); render(); };
    }
  }

  function update(next) {
    for (const r of next) {
      const was = before.get(r.key);
      if (r.state !== 'idle') unseen.delete(r.key);
      else if (was && was !== 'idle') unseen.add(r.key);
      before.set(r.key, r.state);
    }
    for (const key of before.keys()) if (!next.some((r) => r.key === key)) { before.delete(key); unseen.delete(key); }
    rows = next;
    at = Date.now();
    render();
  }

  return { update, render };
}
