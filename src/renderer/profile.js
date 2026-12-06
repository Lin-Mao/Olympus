import { agentIcon } from './icons.js';
import { esc } from './md.js';
import { effortLabel } from './model-picker.js';
import { tokensText } from './session-tokens.js';
import { calendar, label, overview, summarize, tokens } from './profile-data.mjs';

const number = n => n.toLocaleString('en-US');
const percent = n => Math.round(n * 100) + '%';
const compact = n => tokensText(n).replace(/\.0([kMB])$/, '$1');
const streak = n => n + (n === 1 ? ' day' : ' days');
const localDate = () => new Date().toLocaleDateString('sv-SE');
const dateLabel = d => label(d) + ', ' + d.slice(0, 4);

function duration(ms, missing = 0) {
  if (!ms) return missing ? '—' : '0s';
  const m = Math.floor(ms / 60000);
  const value = m >= 60 ? number(Math.floor(m / 60)) + 'h ' + m % 60 + 'm'
    : m ? m + 'm ' + Math.floor(ms / 1000) % 60 + 's' : Math.max(1, Math.round(ms / 1000)) + 's';
  return (missing ? '≥ ' : '') + value;
}

const avatar = `<svg class="profile-avatar" viewBox="0 0 56 56" aria-hidden="true">
  <rect width="56" height="56" fill="#e2dcfb"/>
  <circle cx="38" cy="17" r="6.3" fill="#fff"/>
  <path d="M0 38 13 20l6 8L27 16l8 12 5-4 16 13v20H0Z" fill="#c7b6f8"/>
  <path d="M-2 42 14 27l6 5 8-12 10 14 7-5 14 14v15H0Z" fill="#a386ea"/>
  <path d="m18 35 10-15 7 10-7-5-2 4-2-1z" fill="#fff"/>
  <path d="M-3 34q16-2 31 8 19-12 34-10v28H-3Z" fill="#7952c7"/>
  <path d="M-4 57Q15 34 59 39v20Z" fill="#523194"/>
</svg>`;

function summary(data) {
  const items = [
    ['Lifetime tokens', compact(data.sum), number(data.sum)],
    ['Peak day', compact(data.peak), number(data.peak) + ' tokens'],
    ['Longest run', data.maxRun ? duration(data.maxRun) : '—', 'Longest reported run'],
    ['Longest streak', streak(data.longest)], ['Current streak', streak(data.current)],
  ];
  return items.map(([name, value, hint]) => `<div title="${hint || name}"><b>${value}</b>${name}</div>`).join('');
}

function switcher(key, values) {
  return `<div class="profile-switch" role="group" aria-label="${key === 'view-mode' ? 'Time scale' : 'Number format'}">
    ${values.map(v => `<button data-${key}="${v}">${v}</button>`).join('')}</div>`;
}

function breakdown({ agents, total }, format) {
  const columns = [['Uncached input', 'uncachedInputTokens'], ['Cached input', 'cachedInputTokens']];
  if (total.unclassifiedInputTokens) columns.push(['Unclassified', 'unclassifiedInputTokens']);
  columns.push(['Output', 'outputTokens'], ['Total', null]);
  const rows = [[agentIcon('codex') + 'Codex', agents.codex], [agentIcon('claude') + 'Claude', agents.claude], ['Total', total]];
  const table = (narrow, headings, body) => `<table class="${narrow ? 'vertical' : 'horizontal'}" aria-label="Tokens by provider">
    <thead><tr>${headings.map(s => `<th scope="col">${s}</th>`).join('')}</tr></thead>
    <tbody>${body.map(([name, ...values]) => `<tr><th scope="row">${name}</th>${values.map(n =>
      `<td title="${number(n)}">${format === 'Exact' ? number(n) : compact(n)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const read = (record, key) => key ? record[key] : tokens(record);
  return table(false, ['Provider', ...columns.map(c => c[0])], rows.map(([name, r]) => [name, ...columns.map(c => read(r, c[1]))])) +
    table(true, ['Tokens', ...rows.map(r => r[0])], columns.map(([name, key]) => [name, ...rows.map(r => read(r[1], key))]));
}

function insights({ groups, total, hitRate }) {
  const line = (key, value) => `<div class="insight-line"><span>${key}</span><span>${value}</span></div>`;
  function group(title, key) {
    const entries = [...groups[key]].sort((a, b) => b[1].runs - a[1].runs || a[0].localeCompare(b[0]));
    const known = total.runs - (groups[key].get('Unknown')?.runs || 0);
    const display = name => esc(key === 'effort' || key === 'speed' ? effortLabel(name) : name);
    const first = entries.find(([k]) => k !== 'Unknown');
    const top = !first ? 'Unavailable' : key === 'speed'
      ? percent(((groups.speed.get('fast')?.runs || 0) + (groups.speed.get('ultrafast')?.runs || 0)) / known) + ' of ' + (known < total.runs ? 'known runs' : 'runs')
      : display(first[0]) + ' <small>· ' + percent(first[1].runs / known) + (known < total.runs ? ' of known runs' : '') + '</small>';
    const detail = entries.map(([name, data]) => `<div class="insight-grid"><span>${display(name)}</span>
      <i><b style="width:${100 * data.runs / total.runs}%"></b></i>
      <span>${number(data.runs)} · ${percent(data.runs / total.runs)}</span><span>${duration(data.durationMs, data.missingDuration)}</span></div>`).join('');
    return `<details data-group="${key}"><summary>${line(title, top)}</summary>
      <div class="insight-grid labels"><span>${key === 'models' ? 'Model' : effortLabel(key)}</span><i></i><span>Runs · share</span><span>Runtime</span></div>
      ${detail}</details>`;
  }
  if (!total.runs && !tokens(total)) return '<p class="hint">No recorded runs in this period.</p>';
  return line('New sessions', number(total.newSessions)) + line('Total runs', number(total.runs)) +
    line('Total runtime', duration(total.durationMs, total.missingDuration)) +
    group('Most used provider', 'provider') + group('Most used model', 'models') +
    group('Most used effort', 'effort') + group('Fast mode', 'speed') +
    line('Cache hit rate', hitRate == null ? '—' : (100 * hitRate).toFixed(1) + '%');
}

// The past year has some dates twice, so name the year unless it is this one.
const dayLabel = d => d.slice(0, 4) === localDate().slice(0, 4) ? label(d) : dateLabel(d);
function rangeLabel(mark, view) {
  if (view === 'Cumulative') return 'Through ' + dayLabel(mark.end);
  if (mark.start === mark.end) return dayLabel(mark.start);
  return dayLabel(mark.start) + ' – ' + dayLabel(mark.end);
}

function chart(cal, view, peak) {
  const daily = view === 'Daily', cumulative = view === 'Cumulative';
  const values = daily ? cal.dates : cal.weeks;
  const columns = cal.weeks.length;
  // A name is about four columns wide. One that starts too late for that ends at the last column.
  const months = cal.months.map(({ name, column }) => column + 4 > columns
    ? `<span class="last" style="grid-column:${columns - 3} / span 4">${name}</span>`
    : `<span style="grid-column:${column + 1} / span 4">${name}</span>`).join('');
  const maximum = daily ? peak : Math.max(1, ...values.map(v => (cumulative ? v.cumulative : v.n) || 0));
  let path = '';
  const marks = values.map((m, i) => {
    if (!m.live) return `<i class="outside${m.ahead ? ' ahead' : ''}"></i>`;
    const n = cumulative ? m.cumulative : m.n;
    const height = 100 * n / maximum;
    const level = n ? Math.min(5, Math.ceil(Math.sqrt(height) / 2)) : 0;
    const text = rangeLabel(m, view) + ' · ' + number(n) + ' tokens';
    if (cumulative) path += (path ? ' L' : 'M') + (i + .5) + ' ' + (100 - height);
    return `<button data-period="${i}" aria-label="${text}" tabindex="-1" class="intensity-${level}">${daily || cumulative ? '' : `<b style="height:${height}%"></b>`}</button>`;
  }).join('');
  const curve = path ? `<svg viewBox="0 0 ${columns} 100" preserveAspectRatio="none" aria-hidden="true"><path d="${path}" fill="none" stroke="var(--accent-2)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>` : '';
  return `<div class="profile-plot ${view.toLowerCase()}" style="--weeks:${columns}">
    ${daily ? '' : `<div class="plot-y"><span>${compact(maximum)}</span><span>${compact(Math.round(maximum / 2))}</span><span>0</span></div>`}
    <div class="profile-marks">${daily ? '<i></i>'.repeat(cal.padding) : curve}${marks}</div>
    <div class="plot-months">${months}</div><div class="profile-tooltip" hidden></div></div>`;
}

export function mountProfile(root) {
  let year = null;   // null: the past year, up to today
  let data, cal, view = 'Daily', format = 'Compact', selection = -1;
  let timer, loading = false, again = false;
  const $ = q => root.querySelector(q);
  const $$ = q => [...root.querySelectorAll(q)];
  root.innerHTML = `
    <div class="profile-person">${avatar}<button class="profile-name" title="Edit display name"></button>
      <input class="input" aria-label="Display name" maxlength="60" hidden><small></small></div>
    <div class="profile-stats"></div>
    <div class="profile-heading"><h3>Token activity <select aria-label="Activity period"></select></h3>${switcher('view-mode', ['Daily', 'Weekly', 'Cumulative'])}</div>
    <div class="profile-graph"></div>
    <div class="profile-scale"><span aria-live="polite"></span><button hidden>Clear selection ×</button>
      <div>Less ${[0,1,2,3,4,5].map(i => `<i class="intensity-${i}"></i>`).join('')} More</div></div>
    <div class="profile-heading"><h3>Token breakdown <small class="breakdown-range"></small></h3>${switcher('format', ['Compact', 'Exact'])}</div>
    <div class="profile-tokens"></div>
    <p class="hint profile-warning" hidden></p>
    <div class="profile-heading"><h3>Insights</h3><small class="profile-range"></small></div>
    <div class="profile-insights"></div>
    <p class="hint">Only Olympus conversations on this Mac. Runtime adds up parallel runs. Daily totals stay here when a conversation is deleted.</p>`;

  const name = $('.profile-name'), input = $('.profile-person input');
  name.onclick = () => {
    name.hidden = true;
    input.hidden = false;
    input.value = name.textContent;
    input.select();
  };
  input.onblur = () => {
    localStorage.setItem('olympus.profileName', input.value.trim());
    name.textContent = input.value.trim() || data.name;
    input.hidden = true;
    name.hidden = false;
  };
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') input.value = name.textContent;
    if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); input.blur(); name.focus(); }
  };

  function details() {
    const mark = (view === 'Daily' ? cal.dates : cal.weeks)[selection];
    const start = mark && view !== 'Cumulative' ? mark.start : cal.start;
    const end = mark?.end || cal.end;
    const stats = summarize(data.days, start, end);
    const when = mark ? rangeLabel(mark, view) : year ? String(year) : 'Past year';
    const scope = $('.profile-scale');
    scope.querySelector('span').textContent = mark ? when + ' · ' + number(tokens(stats.total)) + ' tokens' : cal.active + (cal.active === 1 ? ' active day' : ' active days');
    scope.querySelector('button').hidden = !mark;
    scope.querySelector('div').hidden = !!mark || view !== 'Daily';
    $('.profile-range').textContent = when;
    $('.breakdown-range').textContent = when;
    $('.profile-tokens').innerHTML = breakdown(stats, format);
    const notes = [];
    if (data.error) notes.push('Some activity could not be read or saved.');
    if (stats.partial) notes.push('Some runs only reported partial token counts.');
    if (stats.total.unclassifiedInputTokens) notes.push('Unclassified input includes tokens without a cache breakdown.');
    if (stats.total.missingDuration) notes.push('Some runtimes are unavailable.');
    $('.profile-warning').hidden = !notes.length;
    $('.profile-warning').textContent = notes.join(' ');
    const open = $$('.profile-insights details[open]').map(el => el.dataset.group);
    $('.profile-insights').innerHTML = insights(stats);
    for (const d of $$('details')) d.open = open.includes(d.dataset.group);
    for (const b of $$('[data-period]')) b.setAttribute('aria-pressed', +b.dataset.period === selection);
    for (const b of $$('[data-format]')) b.setAttribute('aria-pressed', b.dataset.format === format);
  }

  function draw() {
    const today = localDate(), info = overview(data.days, today);
    const current = Number(today.slice(0, 4));
    const years = new Set([current, ...Object.keys(data.days).map(d => Number(d.slice(0, 4)))]);
    const select = $('select');
    select.innerHTML = '<option value="">Past year</option>' + [...years].sort((a, b) => b - a).map(y => `<option>${y}</option>`).join('');
    select.value = year || '';
    name.textContent = localStorage.getItem('olympus.profileName') || data.name;
    $('.profile-person small').textContent = info.first ? 'Olympus activity since ' + dateLabel(info.first) : 'No recorded activity yet';
    $('.profile-stats').innerHTML = summary(info);
    const next = calendar(data.days, year, today, info.first);
    if (next.start !== cal?.start) selection = -1;   // a new week moved every square
    cal = next;
    const focus = document.activeElement?.dataset?.period;
    $('.profile-graph').innerHTML = chart(cal, view, info.peak);
    const target = $('[data-period="' + (focus ?? selection) + '"]') || $$('[data-period]').at(-1);
    if (target) {
      target.tabIndex = 0;
      if (focus != null) target.focus({ preventScroll: true });
    }
    for (const b of $$('[data-view-mode]')) b.setAttribute('aria-pressed', b.dataset.viewMode === view);
    details();
  }

  function inspect(e) {
    const b = e.target.closest('[data-period]');
    if (!b) return;
    const tip = $('.profile-tooltip'), box = b.getBoundingClientRect(), plot = $('.profile-plot').getBoundingClientRect();
    tip.textContent = b.getAttribute('aria-label');
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half, Math.min(plot.width - half, box.left - plot.left + box.width / 2)) + 'px';
    tip.style.top = box.top - plot.top - 6 + 'px';
  }
  const graph = $('.profile-graph');
  graph.onpointerover = graph.onfocusin = inspect;
  graph.onpointerleave = graph.onfocusout = () => { if ($('.profile-tooltip')) $('.profile-tooltip').hidden = true; };
  graph.onkeydown = e => {
    const b = e.target.closest('[data-period]');
    if (!b) return;
    if (e.key === 'Escape') { selection = -1; details(); return; }
    const step = view === 'Daily' ? 7 : 1;
    const delta = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: -step, ArrowRight: step }[e.key];
    if (!delta) return;
    e.preventDefault();
    const next = $('[data-period="' + (+b.dataset.period + delta) + '"]');
    if (next) { b.tabIndex = -1; next.tabIndex = 0; next.focus(); }
  };
  root.onclick = e => {
    const b = e.target.closest('button');
    if (!b || !data) return;
    if (b.dataset.period != null || b.closest('.profile-scale')) {
      selection = selection === +b.dataset.period || !b.dataset.period ? -1 : +b.dataset.period;
      $('.profile-tooltip').hidden = true;
      details();
    } else if (b.dataset.viewMode) { view = b.dataset.viewMode; selection = -1; draw(); }
    else if (b.dataset.format) { format = b.dataset.format; details(); }
  };
  $('select').onchange = e => { year = +e.target.value || null; selection = -1; draw(); };

  async function refresh() {
    if (!root.isConnected || root.hidden) return;
    if (loading) { again = true; return; }
    loading = true;
    try {
      const update = await window.olympus.profile(data?.version);
      data = { ...update, days: Object.assign(data?.days || {}, update.days) };
      if (root.isConnected && !root.hidden) draw();
    } catch {
      $('.profile-warning').hidden = false;
      $('.profile-warning').textContent = 'Could not load local activity.';
    } finally {
      loading = false;
      if (again) { again = false; refresh(); }
    }
  }
  return { refresh, changed() {
    if (!timer && !root.hidden && root.closest('.view.active')) {
      timer = setTimeout(() => { timer = null; refresh(); }, 300);
    }
  } };
}
