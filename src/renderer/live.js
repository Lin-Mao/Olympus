// Live view: what every session is doing now, with the last 10 minutes as colored blocks.
import { esc } from './md.js';
import { agentIcon } from './icons.js';

const STATES = {
  needs: { name: 'Needs you', group: 'Needs you' },
  tool: { name: 'Running a tool', group: 'Working' },
  model: { name: 'Model working', group: 'Working' },
  idle: { name: 'Idle', group: 'Idle' },
};
const GROUPS = ['Needs you', 'Working', 'Idle'];
const CELL_MS = 10000;

function lasted(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function createLive({ el, badgeButton, tilde, agentLabel, isOpen, open }) {
  let rows = null;
  let at = 0;
  const nodes = new Map();     // key -> row element
  const before = new Map();    // key -> last state, to notice sessions that just finished
  const unseen = new Set();

  el.innerHTML = `
    <header class="live-head">
      <div class="live-title"><h1>Live</h1><span class="live-sum" role="status"></span></div>
      <div class="live-legend">${['needs', 'tool', 'model', 'idle'].map((s) => `<span><i class="live-cell ${s}"></i>${STATES[s].name}</span>`).join('')}</div>
    </header>
    <div class="live-body">
      <div class="live-axis"><span class="live-scale"><span>10 min ago</span><span>now</span></span></div>
      ${GROUPS.map((g) => `<section data-group="${g}" hidden><h2></h2><div class="live-rows"></div></section>`).join('')}
      <div class="live-empty muted">Looking for sessions…</div>
    </div>
    <div class="live-tip" hidden></div>`;
  const tip = el.querySelector('.live-tip');
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

  function makeRow(key) {
    const b = document.createElement('button');
    b.className = 'live-row';
    b.innerHTML = `
      <span class="live-state"><i></i><span class="n"></span><span class="t"></span></span>
      <span class="live-what"><span class="name"><span class="badge"></span><span class="title"></span><span class="new" hidden>Finished</span></span><span class="doing"></span><span class="where"></span></span>
      <span class="live-strip" role="img">${'<i class="live-cell"></i>'.repeat(60)}</span>`;
    b.onclick = () => {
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
    const doing = b.querySelector('.doing');
    text(doing, r.label || (r.state === 'idle' ? 'Waiting for your next message' : 'Thinking or writing'));
    doing.title = r.label || '';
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

    for (const [key, node] of nodes) if (!rows.some((r) => r.key === key)) { node.remove(); nodes.delete(key); }
    for (const g of GROUPS) {
      const mine = rows.filter((r) => STATES[r.state].group === g);
      const sec = el.querySelector(`[data-group="${g}"]`);
      sec.hidden = !mine.length;
      text(sec.querySelector('h2'), `${g} ${mine.length}`);
      const box = sec.querySelector('.live-rows');
      mine.forEach((r, i) => {
        if (!nodes.has(r.key)) nodes.set(r.key, makeRow(r.key));
        const node = nodes.get(r.key);
        fillRow(node, r);
        if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null);
      });
    }
    const working = rows.filter((r) => r.state === 'tool' || r.state === 'model').length;
    text(el.querySelector('.live-sum'), rows.length ? `${needs ? `${needs} need${needs === 1 ? 's' : ''} you · ` : ''}${working} working · ${rows.length} open` : '');
    const empty = el.querySelector('.live-empty');
    empty.hidden = !!rows.length;
    el.querySelector('.live-axis').hidden = !rows.length;
    text(empty, 'No sessions are open. Claude Code and Codex sessions show up here wherever you start them.');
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
