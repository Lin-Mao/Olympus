// The search box above the sessions: titles and projects, and what was said in each conversation
// (src/main/search.js). One switch adds the sessions run outside Olympus, which can only be read.
import { esc } from './md.js';
import { agentMark } from './icons.js';
import { uiIcon } from './preview.js';
import { matches } from '../text-match.mjs';

const STATUS = { waiting: 'Needs you', running: 'Working', queued: 'Queued', failed: 'Error', stopping: 'Stopping' };
const short = (s) => s.replace('just now', 'now').replace(' ago', '');

function marked(text, query) {
  let out = '', from = 0;
  for (const [start, end] of matches(text, query)) {
    out += `${esc(text.slice(from, start))}<mark>${esc(text.slice(start, end))}</mark>`;
    from = end;
  }
  return out + esc(text.slice(from));
}

// box: the label around the input. changed(): draw the list again. projectOf: of a session's folder.
export function createSessionSearch({ api, state, box, input, ago, attempt, projects, projectOf, changed }) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'search-outside';
  toggle.title = toggle.ariaLabel = 'Include sessions outside Olympus';
  toggle.innerHTML = uiIcon('external');
  box.append(toggle);
  let outside = false;
  let said = new Map();       // own conversation -> where the words are in it
  let others = [];            // sessions outside Olympus
  let reading = false;        // those are still being read
  let turn = 0;
  let composing = false;

  const query = () => input.value.trim();
  const active = () => !!query() || outside;

  async function run() {
    const now = ++turn;
    const q = query();
    toggle.setAttribute('aria-pressed', String(outside));
    box.classList.toggle('active', active());
    reading = outside;
    if (!q) said = new Map();
    if (!outside) others = [];
    const jobs = [];
    if (q) jobs.push(attempt(() => api.search.own(q)).then((hits) => { if (now === turn) said = new Map((hits || []).map((h) => [h.id, h])); }));
    if (outside) {
      jobs.push(attempt(() => api.search.outside(q)).then((rows) => {
        if (now !== turn) return;
        others = rows || [];
        reading = false;
        changed();
      }));
    }
    await jobs[0];
    if (now === turn) changed();
  }

  function clear() {
    if (!active()) return;
    input.value = '';
    outside = false;
    run();
  }

  function row({ attr, agent, title, end, about, hit, selected, icon }, q) {
    return `<button class="found-row ${selected ? 'selected' : ''}" ${attr}>${icon || agentMark(agent)}<span class="found-text">
      <span class="found-top"><span class="found-title">${marked(title, q)}</span>${end}</span>
      ${about ? `<span class="found-about">${esc(about)}${hit?.count > 1 ? ` · ${hit.count} messages` : ''}</span>` : ''}
      ${hit ? `<span class="found-said">${esc(hit.snippet[0])}<mark>${esc(hit.snippet[1])}</mark>${esc(hit.snippet[2])}</span>` : ''}</span></button>`;
  }
  const when = (at) => `<span class="found-when">${esc(short(ago(at)))}</span>`;

  // Sessions whose name has the words come first, then the latest.
  function html(selected) {
    const q = query();
    let out = '';
    if (q) {
      out += projects().filter((p) => matches(p.name, q).length)
        .map((p) => row({ attr: `data-action="workspace" data-project="${p.id}"`, icon: uiIcon('folder'), title: p.name, end: '' }, q)).join('');
      const terminals = Array.from(state.terms.values(), ({ info }) => ({ ...info, agent: info.kind, status: info.exited ? 'exited' : 'live' }));
      const found = [];
      for (const t of [...state.tasks.values(), ...terminals]) {
        const p = state.projects.find((x) => x.id === t.projectId);
        const inTitle = [t.title, ...(t.titleAliases || [])].some((s) => matches(s, q).length);
        const hit = said.get(t.id);
        if (!inTitle && !hit && !(p && matches(p.name, q).length) && !matches((t.cwd || '').split('/').pop(), q).length) continue;
        found.push({ t, p, inTitle, hit, at: t.updatedAt || t.createdAt });
      }
      found.sort((a, b) => b.inTitle - a.inTitle || b.at - a.at);
      out += found.map(({ t, p, hit, at }) => row({
        attr: `data-action="open" data-session="${t.id}"`, agent: t.agent, icon: t.agent === 'shell' ? uiIcon('terminal') : '', title: t.title, hit, selected: t.id === selected,
        about: [p?.name || 'No project', t.archived && 'Archived', (t.status === 'live' || t.status === 'exited') && 'Terminal'].filter(Boolean).join(' · '),
        end: STATUS[t.status] ? `<span class="session-dot state-${t.status}" role="img" title="${STATUS[t.status]}" aria-label="${STATUS[t.status]}"></span>` : when(at),
      }, q)).join('');
      if (!out) out = `<div class="empty-note">No matches.${outside ? '' : ' The button in the search box includes sessions outside Olympus.'}</div>`;
    }
    if (!outside) return out;
    return `${out}<div class="library-section">Outside Olympus</div>${others.map((s) => row({
      attr: `data-action="outside" data-file="${esc(s.file)}"`, agent: s.agent, title: s.title, hit: s.snippet ? s : null, selected: s.file === selected,
      about: projectOf(s)?.name || (s.cwd || '').split('/').filter(Boolean).pop() || 'Unknown folder', end: when(s.updatedAt),
    }, q)).join('') || `<div class="empty-note">${reading ? 'Reading sessions…' : q ? 'No matches.' : 'No sessions were run outside Olympus on this computer.'}</div>`}`;
  }

  // What to show in a session opened from the list: the words, and the message they are in.
  const target = (id) => { const hit = said.get(id); return hit && { query: query(), at: hit.at }; };
  const other = (file) => { const s = others.find((x) => x.file === file); return s && { ...s, query: s.snippet ? query() : '' }; };

  // Half-typed Chinese or Japanese is not what you are looking for yet.
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; run(); });
  input.addEventListener('input', () => { if (!composing) run(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || e.key !== 'Escape') return;
    e.preventDefault();
    clear();
    input.blur();
  });
  toggle.onmousedown = (e) => e.preventDefault();   // the keyboard stays in the box
  toggle.onclick = () => { outside = !outside; run(); input.focus(); };

  return { active, html, clear, target, other };
}
