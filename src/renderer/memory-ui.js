import { esc } from './md.js';

const paths = {
  person: 'M4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  back: 'M20 12H4m6-6-6 6 6 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  add: 'M12 5v14M5 12h14',
  check: 'm5 12 4 4L19 6',
  close: 'm6 6 12 12M18 6 6 18',
  find: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  inbox: 'M2 13 5 4h14l3 9v7H2ZM2 13h6l2 3h4l2-3h6',
  proposal: 'M5 3h9l5 5v13H5ZM14 3v6h5M9 14h6m-3-3v6',
  edit: 'm14.5 5.5 4 4M4 20l4.5-1L21 6.5l-4-4L4.5 15Z',
  organize: 'm11 2 2.1 7.1L20 11l-6.9 2L11 20l-2.1-7L2 11l6.9-1.9ZM19 2v5m-2.5-2.5h5M19 16v5m-2.5-2.5h5',
  design: 'M12 3a9 9 0 0 0 0 18h1a2 2 0 0 0 1.5-3.5A2.6 2.6 0 0 1 16.6 13H18a3 3 0 0 0 3-3c0-3-4-7-9-7ZM7 12h.5M10 8h.5M15 8h.5',
  tabs: 'M3 5h18v14H3ZM3 10h18M12 10v9M7 7.5h1',
  branch: 'M6 3v12m12-6a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM9 18a3 3 0 1 0-6 0 3 3 0 0 0 6 0Zm9-9c0 7-9 3-9 9',
  layers: 'm12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5',
  pin: 'm14 3 7 7-4 1-4 4-1 5-8-8 5-1 4-4Zm-6 13-5 5',
  test: 'M2 4h20v13H2ZM7 21h10m-5-4v4m-4-11 3 3 5-5',
  file: 'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6m-6 4h4',
  chat: 'M4 4h16v13H9l-5 4ZM8 9h8m-8 4h5',
  book: 'M4 5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2zm0 14a2 2 0 0 1 2-2h13M8 3v14m4-10h4m-4 4h3',
  tune: 'M4 7h4m5 0h7M4 17h8m5 0h3M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm4 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  time: 'M3 4v6h6M3.4 9A9 9 0 1 1 4 16m8-9v5l3 2',
  more: 'M5.9 12a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0Zm7 0a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0Zm7 0a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0Z',
  archive: 'M3 4h18v5H3Zm2 5v11h14V9m-9 4h4',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-5v5l3 2',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon: 'M20.8 14A9 9 0 0 1 10 3.1 9 9 0 1 0 20.8 14Z',
  lock: 'M5 10h14v11H5Zm3 0V7a4 4 0 0 1 8 0v3m-4 4v3',
};
const icon = n => '<svg class="mi" viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[n] + '"/></svg>';
const art =
  '<svg class="graphic" viewBox="0 0 60 50" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="m4 29 22 10 23-10v6L26 46 4 35Z" fill="var(--edge)"/><path d="m4 29 22-10 23 10-23 11Z" fill="var(--paper)"/><path d="m4 21 22 10 23-10v5L26 37 4 26Z" fill="var(--edge)"/><path d="m4 21 22-10 23 10-23 11Z" fill="var(--paper)"/><path d="m4 13 22 10 23-10v5L26 29 4 18Z" fill="var(--edge)"/><path d="M4 13 26 3l23 10-23 11Z" fill="var(--paper)"/><path d="m17 12 9-4m-4 7 12-5m-7 7 7-3" opacity=".65"/><path d="m46 2 2.1 7 7 2.1-7 2.1-2.1 7-2.2-7-7-2.1 7-2.1Z" fill="var(--purple)" stroke="var(--paper)"/><path d="M54 22v6m-3-3h6"/></svg>';
const btn = (a, txt, cl = '', attrs = '') =>
  '<button type="button" data-do="' + a + '" class="' + cl + '" ' + attrs + '>' + txt + '</button>';
const square = (a, n, label) => btn(a, icon(n), 'square', 'aria-label="' + label + '" title="' + label + '"');
const pressed = x => 'aria-pressed="' + !!x + '"';
const opt = (a, b) => '<option ' + (a === b ? 'selected' : '') + '>' + esc(a) + '</option>';
const types = {
  design: 'Design',
  tabs: 'Workspace',
  test: 'Development',
  branch: 'Workflow',
  layers: 'Usage',
  chat: 'Sessions',
  file: 'Reference',
  person: 'Preference',
  book: 'Writing',
};
function annotate(t) {
  return esc(t).replace(/#[a-f0-9]{6}\b/gi, color => '<span class="swatch"><i style="background:' + color + '"></i>' + color + '</span>');
}

const api = window.olympus;
const nameFor = agent => (agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : 'You');

// Store a preferred split, not a pixel width forced by a small window.
const widthKey = 'olympus.memory.listPercent';
function resizeList(split) {
  const grip = split.querySelector('.mm-divider');
  const measure = () => {
    if (!grip.offsetWidth) return;
    const width = split.querySelector('.list').offsetWidth;
    const percent = Math.round(100 * width / split.clientWidth);
    grip.setAttribute('aria-valuemin', Math.max(24, Math.round(22800 / split.clientWidth)));
    grip.setAttribute('aria-valuenow', percent);
    grip.setAttribute('aria-valuetext', width + ' px · ' + percent + '%');
  };
  const set = (value, persist = true) => {
    const share = Math.min(42, Math.max(24, Math.round(value)));
    split.style.setProperty('--mm-share', share + '%');
    measure();
    if (persist) localStorage.setItem(widthKey, share);
  };
  set(Number(localStorage.getItem(widthKey)) || 30, false);
  grip.onfocus = grip.onpointerenter = measure;
  grip.onpointerdown = e => {
    if (e.button !== 0) return;
    const start = split.getBoundingClientRect().left + split.clientLeft;
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove = move => set(100 * Math.max(228, move.clientX - start) / split.clientWidth, false);
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      const share = parseFloat(split.style.getPropertyValue('--mm-share'));
      set(share);
    };
  };
  grip.ondblclick = () => set(30);
  grip.onkeydown = e => {
    const now = Number(grip.getAttribute('aria-valuenow'));
    const next = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 24, End: 42, Enter: 30 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    set(next);
  };
}

// What you were writing when you went to another page: { scope, editing }.
let unfinished = null;
export const unfinishedMemory = () => unfinished?.scope;

export function mountMemory(area, { state, toast, ago, editProject, openSession, initial, }) {
  const main = area.querySelector('#mm-main');
  const q = s => area.querySelector(s);
  const reviewIds = new Set();
  let scope = initial || unfinished?.scope || state.projectId || 'user';
  let doc,
    selected,
    editing,
    confirming,
    dirty,
    busy = false,
    serial = 0;
  let panel = 'library',
    tab = 'Source',
    filter = 'All',
    term = '',
    reading = false;
  const project = () => state.projects.find(p => p.id === scope);
  const name = () => (scope === 'user' ? 'Personal' : project()?.name || 'Project');
  const sourceName = s => (s.deleted ? 'Deleted session' : state.tasks.get(s.task)?.title || 'Source unavailable');
  const prefs = () => doc.prefs;
  const data = () => doc.items;
  const active = () => doc.items.find(m => m.id === selected);
  const pending = () => doc.pending;
  const suggestion = () => pending().find(c => c.id === selected);
  const targets = c => c.ids.map(id => data().find(m => m.id === id)).filter(Boolean);
  const native = () => state.settings.memoryMode === 'native';
  const checked = on => (on ? 'checked' : '');

  function adopt(snapshot) {
    doc = snapshot;
    for (const item of [...doc.items, ...doc.pending]) {
      item.provider = nameFor(item.sources[0]?.agent);
      item.source = item.sources.map(sourceName).join(', ');
      item.when = ago(item.when);
      if (item.ids) {
        item.kind =
          item.action === 'promote'
            ? 'Make core'
            : item.action === 'archive'
              ? 'Archive'
              : item.ids.length > 1
                ? 'Merge'
                : item.ids.length
                  ? 'Update'
                  : 'New memory';
        if (!item.source) item.source = item.ids.length ? 'Organizer' : 'Imported';
      } else for (const h of item.history) h.when = ago(h.when);
    }
  }

  const badge = n => n ? `<span class="mm-count">${n}</span>` : '';
  function scopes() {
    const counts = state.memoryCounts || {};
    const count = id => id === scope ? pending().length : counts[id] || 0;
    const projectCount = scope === 'user' ? state.projects.reduce((n, p) => n + count(p.id), 0) : count(scope);
    const select = !state.projects.length
      ? ''
      : `<label class="scopepick ${scope !== 'user' ? 'on' : ''}">
      ${icon('folder')}<span class="scope-name">${scope === 'user' ? 'Projects' : esc(name())}</span>${badge(projectCount)}${icon('down')}
      <select aria-label="Project memory" id="mm-project">${scope === 'user' ? '<option disabled selected>Projects</option>' : ''}
      ${state.projects.map(p => `<option value="${esc(p.id)}" ${p.id === scope ? 'selected' : ''}>${esc(p.name)}${count(p.id) ? ' · ' + count(p.id) + ' to review' : ''}</option>`).join('')}</select></label>`;
    return btn('personal', icon('person') + 'Personal' + badge(count('user')), '', pressed(scope === 'user')) + select;
  }
  function bar() {
    return `<div class="mm-line"><div class="seg" id="mm-scopes" aria-label="Memory scope">${scopes()}</div>
      <div class="f tools">${btn('organize', icon('organize') + 'Organize', 'box', native() || !doc.prefs.enabled ? 'disabled' : '')}
      ${btn('add', icon('add') + 'Add memory', 'action')}${square('settings', 'tune', 'Memory settings')}</div></div>`;
  }
  function empty() {
    return `<div class="empty">${art}<h2>${scope === 'user' ? 'Remember your preferences' : 'Keep project decisions here'}</h2>
      <p>${scope === 'user' ? 'Add a preference for the projects and agents you choose.' : 'Save decisions for other sessions in this project.'}</p>
      ${btn('add', icon('add') + 'Add memory', 'action')}${btn('import', 'Import Markdown', 'link')}</div>`;
  }
  function sourceBlocks(m) {
    if (!m.sources.length) return '<div class="block">' + (m.ids ? esc(m.source) : 'Saved locally · ' + ago(m.created)) + '</div>';
    return m.sources.map((s, i) => `<div class="block">
      ${s.task && state.tasks.has(s.task) ? btn('source', icon('chat') + esc(sourceName(s)) + icon('right'), 'source', 'data-id="' + i + '"') : esc(sourceName(s))}
      <small>${nameFor(s.agent)} · ${ago(s.at)}${s.seq ? ' · Message ' + Number(s.seq) : ''}</small></div>`).join('');
  }
  function sources(m) {
    return (
      sourceBlocks(m) +
      '<div class="stamp">' +
      icon('clock') +
      'Updated ' +
      m.when +
      ' · Version ' +
      m.rev +
      '</div>'
    );
  }
  function foot() {
    return `<div class="mm-line bottom"><span class="f">${icon('lock')}${scope === 'user' ? 'Personal · Across allowed projects' : 'Project only'}</span>
      <div class="f actions">${scope === 'user' ? '' : btn('knowledge', icon('book') + 'Project knowledge')}
      ${btn('log', icon('time') + 'Review log')}${doc.undoable ? btn('undo', 'Undo last change', 'link') : ''}</div></div>`;
  }
  function settingPanel() {
    const p = prefs();
    const toggle = (field, title, hint) => `<label class="pref"><span>${title}<small>${hint}</small></span>
      <input type="checkbox" data-pref="${field}" ${checked(p[field])}></label>`;
    return openPanel(
      'Memory settings',
      `
      <label class="pref"><span>Managed chats · All projects<small>Olympus turns off native auto memory for managed chats. External terminals are unchanged. Previous messages may already contain memories.</small></span>
      <select id="mm-mode-select"><option value="olympus">Olympus</option><option value="native" ${native() ? 'selected' : ''}>CLI defaults</option></select></label>
      <h3>${esc(name())}</h3>
      ${toggle('enabled', 'Use memory', 'Turning this off keeps your saved entries.')}
      ${scope === 'user' ? '' : toggle('personal', 'Use personal preferences here', 'Allow your personal memories in this project.')}
      ${toggle('suggest', 'Allow suggestions', 'Review suggestions before they take effect. Read-only chats never write automatically.')}
      <label class="pref"><span>Organizer<small>Local only checks for duplicates. A model review sends authorized content to the chosen provider and uses plan allowance. Follow source uses each entry’s original agent.</small></span>
      <select id="mm-model">${['Local only', 'Follow source', 'Claude', 'Codex'].map(v => opt(v, p.model)).join('')}</select></label>
      ${toggle('auto', 'Organize when idle', 'Batch new changes after 3 idle minutes. Suggestions require approval.')}
      <div class="block">Use “Remember: …” in a project or “/remember personal …” for a preference across projects. Only the current provider gets access by default.</div>
      <div class="panel-footer">${btn('import', 'Import Markdown', 'box')}${btn('export', 'Export active', 'box')}${btn('back', 'Done', 'action')}</div>`
    );
  }
  function logPanel() {
    return openPanel(
      'Review log',
      '<small>' +
        esc(name()) +
        '</small>' +
        (doc.log.map(l => '<div class="block">' + esc(l.message) + '<small>' + ago(l.at) + '</small></div>').join('') ||
          '<div class="block">No reviews yet.</div>') +
        '<div class="panel-footer">' +
        btn('back', 'Done', 'action') +
        '</div>'
    );
  }
  function intro() {
    if (!prefs().enabled)
      return (
        '<div class="recover mm-line"><span>Memory is off for ' + esc(name()) + '.</span>' + btn('enable', 'Enable', 'link') + '</div>'
      );
    return '';
  }
  function matches(m, f) {
    if (f === 'Archived') return m.arch;
    return !m.arch && (f === 'All' || (f === 'Core') === m.core);
  }
  function toolbar() {
    return (
      '<div class="mm-line filters"><div class="views">' +
      ['All', 'Core', 'On demand', 'Archived']
        .map(f =>
          btn(
            'filter',
            f + ' <i>' + data().filter(m => matches(m, f)).length + '</i>',
            '',
            'data-value="' + f + '" ' + pressed(f === filter)
          )
        )
        .join('') +
      '</div>' +
      '<label class="find">' +
      icon('find') +
      '<input type="search" id="mm-search" value="' +
      esc(term) +
      '" placeholder="Search memories" aria-label="Search memories"></label></div>'
    );
  }
  function row(m) {
    const grade = m.ids ? (m.stale ? 'Outdated' : m.ids.length ? m.kind : 'New')
      : m.arch ? 'Archived' : m.core ? '<span class="pin">' + icon('pin') + 'Core</span>' : 'On demand';
    const when = m.when.replace('just now', 'now').replace(' ago', '');
    return btn(
      'pick',
      '<span class="mark">' +
        icon(m.ids ? (m.ids.length ? 'edit' : 'proposal') : m.type) +
        '</span><span class="txt"><b>' +
        esc(m.heading) +
        '</b><small>' +
        grade +
        '<i></i>' +
        (m.ids && !m.sources.length ? esc(m.source) : m.provider) +
        ('<i></i>' + esc(when)) +
        '</small></span>' +
        (selected === m.id ? icon('right') : ''),
      m.ids ? 'row suggestion' : 'row',
      'data-id="' + m.id + '" aria-current="' + (selected === m.id) + '"'
    );
  }
  function segmented(m, disabled = false) {
    const off = disabled ? 'disabled' : '';
    return (
      '<div class="prefs"><div class="mm-line"><span>When to load</span><div class="seg">' +
      btn('core', icon('pin') + 'Core', '', pressed(m.core) + ' ' + off) +
      btn('demand', 'On demand', '', pressed(!m.core) + ' ' + off) +
      '</div></div>' +
      '<div class="mm-line"><span>Available to</span><div class="f agents">' +
      ['Claude', 'Codex']
        .map(p => {
          const yes = m.allowed === 'Both' || m.allowed === p;
          return btn('agent', (yes ? icon('check') : icon('add')) + p, '', 'data-value="' + p + '" ' + pressed(yes) + ' ' + off);
        })
        .join('') +
      '</div></div></div>'
    );
  }
  function subcontent(m) {
    if (tab === 'History')
      return (
        '<div class="stamp">' +
        icon('time') +
        'Version ' +
        m.rev +
        ' · Current · ' +
        m.when +
        '</div>' +
        (m.history
          .map(
            (past, i) =>
              '<div class="block"><div class="mm-line"><b>v' +
              past.rev +
              ' · ' +
              past.when +
              '</b>' +
              btn('revert', 'Restore', 'link', 'data-id="' + i + '"') +
              '</div><p>' +
              esc(past.content) +
              '</p><small>' +
              esc(past.heading) +
              ' · ' +
              (past.core ? 'Core' : 'On demand') +
              ' · ' +
              (past.allowed === 'Both' ? 'Claude and Codex' : past.allowed) +
              '</small></div>'
          )
          .join('') || '<div class="block">No earlier versions.</div>')
      );
    if (tab === 'Context') {
      if (m.arch || !prefs().enabled || native()) return '<div class="block">Excluded from new sessions.</div>';
      return (
        '<div class="block"><b>' +
        (m.core ? 'Core · Prioritized at session start' : 'Index · Title available at session start') +
        '</b><p>' +
        esc(m.core ? m.content : m.heading) +
        '</p></div>' +
        (m.core ? '' : '<div class="block"><b>Detail · Only when relevant or selected</b><p>' + annotate(m.content) + '</p></div>') +
        '<div class="stamp">' +
        icon('lock') +
        (m.allowed === 'Both' ? 'Claude and Codex' : esc(m.allowed) + ' only') +
        ' · ' +
        (scope === 'user' ? 'Allowed across projects' : esc(name()) + ' only') +
        '</div>'
      );
    }
    return sources(m);
  }
  function detail(m) {
    const menu =
      btn('archive', icon('archive') + (m.arch ? 'Restore memory' : 'Archive memory')) +
      btn('delete', icon('trash') + 'Delete permanently', 'red');
    return (
      '<div class="detail">' +
      btn('backList', icon('back') + 'All memories', 'only-narrow close-row') +
      '<div class="mm-line"><span class="f meta">' +
      icon(m.type) +
      types[m.type] +
      '</span><div class="f">' +
      (m.arch ? btn('archive', 'Restore', 'box') : btn('edit', icon('edit') + 'Edit', 'ghost')) +
      '<div class="pop-host">' +
      square('more', 'more', 'More actions') +
      '<div class="pop" hidden>' +
      menu +
      '</div></div></div></div>' +
      '<h2>' +
      esc(m.heading) +
      '</h2><p class="bodycopy">' +
      annotate(m.content) +
      '</p>' +
      (m.arch ? '<div class="recover">Archived · Excluded from new chats.</div>' : segmented(m)) +
      '<div class="subnav">' +
      ['Source', 'Context', 'History']
        .map(t =>
          btn('tab', t + (t === 'History' && m.history.length ? ' · ' + m.rev : ''), '', pressed(t === tab) + ' data-value="' + t + '"')
        )
        .join('') +
      '</div>' +
      subcontent(m) +
      '</div>'
    );
  }
  function changes(c) {
    const before = targets(c).map(m => `<div class="diff old"><strong>−</strong><span>${esc(m.content)}</span></div>`).join('');
    const after = c.action === 'promote' ? 'Include at session start as a Core memory.'
      : c.action === 'archive' ? 'Move to Archived and stop including in future chats.' : esc(c.content);
    return `<div>${before}<div class="diff new"><strong>+</strong><span>${after}</span></div></div>` +
      (c.stale ? '<div class="recover">The source changed. This suggestion cannot replace the new version.</div>' : '');
  }
  function suggestionDetail(c) {
    const attrs = 'data-key="' + c.id + '"';
    const accept = scope === 'user' ? 'Save to Personal' : c.ids.length ? 'Accept change' : 'Accept';
    return `<div class="detail review-item inline-review">
      ${btn('backList', icon('back') + 'All memories', 'only-narrow close-row')}
      <div class="mm-line"><div class="f meta"><span class="flag">${c.ids.length ? c.kind : 'New'}</span>
        ${icon(scope === 'user' ? 'person' : 'folder')}<span>${esc(name())}</span></div>
        <small>${c.sources.length ? c.provider + ' · ' : ''}${esc(c.when)}</small></div>
      <h2>${esc(c.heading)}</h2>
      ${c.ids.length ? changes(c) : '<div class="bodycopy new"><span>' + annotate(c.content) + '</span></div>'}
      ${!c.ids.length && c.stale ? '<div class="recover">A memory with this title already exists. Review it first.</div>' : ''}
      <p class="minor">${esc(c.why)}</p>
      ${c.ids.length ? '<div class="stamp">' + icon('lock') + 'Current access · ' +
        esc(c.allowed === 'Both' ? 'Claude & Codex' : c.allowed) + (c.core ? ' · Core' : ' · On demand') + '</div>' : segmented(c, c.stale)}
      ${sourceBlocks(c)}
      <div class="f review-actions">
        ${!c.stale && c.action === 'edit' ? btn('revise', icon('edit') + 'Edit', 'ghost', attrs) : ''}
        ${btn('dismiss', 'Dismiss', 'box', attrs)}
        ${c.stale ? '' : btn('accept', icon('check') + accept, 'action', attrs)}
      </div></div>`;
  }
  function draw(previous = 0) {
    const results = q('#mm-results');
    const query = term.trim().toLowerCase();
    const found = m => [m.heading, m.content, m.source, m.provider, types[m.type]].join(' ').toLowerCase().includes(query);
    const rows = data().filter(m => matches(m, filter) && found(m));
    const proposals = filter === 'All' ? pending().filter(found) : [];
    if (!data().length && !pending().length) {
      results.innerHTML = empty();
      return;
    }
    const entries = [...proposals, ...rows];
    if (!entries.some(m => m.id === selected)) selected = entries[0]?.id;
    if (!entries.length) {
      results.innerHTML = '<div class="empty">' + (term ? 'No matching memories.' : 'No memories in this view.') +
        btn('all', 'View all', 'link') + '</div>';
      return;
    }
    const group = proposals.length ? btn('review', icon('inbox') + 'Needs review' + badge(proposals.length) + icon('right'),
      'group-label', 'title="Review all suggestions in this scope"') + proposals.map(row).join('') : '';
    const c = suggestion();
    results.innerHTML = `<div class="split ${reading ? 'reading' : ''}">
      <div class="list">${group}${group && rows.length ? '<div class="group-label saved">Saved memories</div>' : ''}${rows.map(row).join('')}</div>
      <button type="button" class="mm-divider" role="separator" aria-label="Memory list width" aria-orientation="vertical"
        aria-valuemin="24" aria-valuemax="42" title="Drag to resize · Double-click to reset"></button>
      ${c ? suggestionDetail(c) : detail(active())}</div>`;
    resizeList(results.firstElementChild);
    keepSelectionVisible(previous);
  }
  function keepSelectionVisible(previous) {
    const list = q('#mm-results .list');
    const current = list.querySelector('[aria-current=true]');
    if (!current || !list.clientHeight) return;
    list.scrollTop = previous;
    const box = list.getBoundingClientRect(), item = current.getBoundingClientRect();
    if (item.top < box.top) list.scrollTop += item.top - box.top - 6;
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom + 6;
  }
  function openPanel(title, inside) {
    return (
      btn('back', icon('back') + 'Memory · ' + esc(name()), 'close-row') +
      '<div class="panel"><div class="mm-line"><h2>' +
      title +
      '</h2>' +
      square('back', 'close', 'Close') +
      '</div>' +
      inside +
      '</div>'
    );
  }
  function editor() {
    const x = editing;
    return openPanel(
      x.id ? 'Edit memory' : 'Add memory',
      '<small>' +
        (scope === 'user' ? 'Available across projects you allow.' : 'Only for ' + esc(name()) + '.') +
        '</small><form id="mm-form">' +
        '<label class="field">Title<input name="heading" type="text" required maxlength="90" placeholder="A short, searchable title" value="' +
        esc(x.heading) +
        '"></label>' +
        '<label class="field">Memory<textarea name="content" required maxlength="2400" rows="4" placeholder="What should Olympus remember?">' +
        esc(x.content) +
        '</textarea></label>' +
        '<label class="field">Category<select name="type">' +
        Object.entries(types)
          .map(([id, t]) => '<option value="' + id + '" ' + (x.type === id ? 'selected' : '') + '>' + t + '</option>')
          .join('') +
        '</select></label>' +
        '<div id="mm-choices">' +
        segmented(x) +
        '</div><small id="mm-mode">' +
        modeNote(x) +
        '</small>' +
        (scope === 'user'
          ? '<label class="pref"><span>Allow this preference across projects</span><input type="checkbox" required></label>'
          : '') +
        '<div class="panel-footer">' +
        btn('back', 'Cancel', 'box') +
        '<button class="action" type="submit">' +
        (x.id ? 'Save changes' : 'Save memory') +
        '</button></div></form>'
    );
  }
  function modeNote(x) {
    return x.core ? 'Core memories are included when a session starts.' : 'The index includes the title. Details load when relevant.';
  }
  function reviewPanel() {
    const a = pending();
    const lines = a
      .map(c => {
        const stale = c.stale;
        const acts = 'data-key="' + c.id + '"';
        return (
          '<article class="review-item"><div class="mm-line"><div class="f"><label><input type="checkbox" data-review="' +
          c.id +
          '" ' +
          (reviewIds.has(c.id) ? 'checked' : '') +
          (stale ? ' disabled' : '') +
          '><h3>' +
          esc(c.heading) +
          '</h3></label><span class="flag">' +
          c.kind +
          '</span></div><small>' +
          esc(c.source) +
          '</small></div>' +
          '<p class="minor">' +
          esc(c.why) +
          '</p>' +
          changes(c) +
          '<div class="mm-line" style="margin-top:5px"><small>' +
          esc((c.allowed === 'Both' ? 'Claude & Codex' : c.allowed + ' only') + (c.core ? ' · Core' : ' · On demand')) +
          '</small>' +
          '<div class="f review-actions">' +
          btn('dismiss', 'Dismiss', 'ghost', acts) +
          (stale
            ? ''
            : (c.action === 'edit' ? btn('revise', icon('edit') + 'Edit', 'box', acts) : '') +
              btn('accept', icon('check') + 'Accept', 'action', acts)) +
          '</div></div></article>'
        );
      })
      .join('');
    return openPanel(
      panel === 'organize' ? 'Organize & review' : 'Review suggestions',
      '<small>' +
        esc(name()) +
        ' · ' +
        (panel === 'organize' ? esc(doc.log[0]?.message) : 'Only accepted changes become active.') +
        '</small>' +
        (lines || '<div class="block">You’re all caught up. No suggestions are waiting for review.</div>') +
        '<div class="panel-footer">' +
        btn('back', a.length ? 'Review later' : 'Done', 'box') +
        (a.length ? btn('batch', 'Accept selected (' + reviewIds.size + ')', 'action', reviewIds.size ? '' : 'disabled') : '') +
        '</div>'
    );
  }

  function render() {
    const el = area.closest('#settings-main');
    if (el && panel !== 'library') el.scrollTop = 0;
    if (panel === 'library') {
      const previous = q('#mm-results .list')?.scrollTop || 0;
      main.innerHTML =
        bar() +
        (native() ? '<div class="recover">CLI defaults are active. Olympus memories are not attached.</div>' : '') +
        intro() +
        toolbar() +
        '<div id="mm-results"></div>' +
        foot();
      draw(previous);
    } else if (panel === 'editor') main.innerHTML = editor();
    else if (panel === 'settings') main.innerHTML = settingPanel();
    else if (panel === 'log') main.innerHTML = logPanel();
    else if (panel === 'delete')
      main.innerHTML = openPanel(
        'Delete this memory?',
        '<div class="block"><b>' +
          esc(active().heading) +
          '</b><p>All versions will be removed permanently. Existing conversations and exports are unchanged.</p></div><div class="panel-footer">' +
          btn('back', 'Cancel', 'box') +
          btn('delete-now', 'Delete permanently', 'warn') +
          '</div>'
      );
    else if (panel === 'revert') {
      const past = active().history[confirming];
      main.innerHTML = openPanel(
        'Restore an earlier version?',
        '<div class="block"><b>' +
          esc(past.heading) +
          '</b><p>' +
          esc(past.content) +
          '</p><small>' +
          (past.core ? 'Core' : 'On demand') +
          ' · ' +
          esc(past.allowed === 'Both' ? 'Claude and Codex' : past.allowed) +
          '</small></div><div class="panel-footer">' +
          btn('back', 'Cancel', 'box') +
          btn('restore-now', 'Restore version', 'action') +
          '</div>'
      );
    } else main.innerHTML = reviewPanel();
  }

  async function load(target = scope) {
    scope = target === 'user' || state.projects.some(p => p.id === target) ? target : 'user';
    const run = ++serial;
    term = '';
    filter = 'All';
    selected = null;
    tab = 'Source';
    reading = false;
    panel = 'library';
    reviewIds.clear();
    main.innerHTML = '<p class="hint">Loading memories…</p>';
    try {
      const latest = await api.memory.list(scope);
      if (run !== serial || !area.isConnected) return;
      adopt(latest);
      reading = false;
      dirty = false;
      // Still the version you were changing: go on where you left it.
      const kept = unfinished?.scope === scope && unfinished.editing;
      if (kept && (!kept.id || doc.items.find(m => m.id === kept.id)?.rev === kept.rev)) {
        editing = kept;
        panel = 'editor';
      }
      unfinished = null;
      render();
    } catch (e) {
      if (run === serial) {
        doc = { prefs: { enabled: false }, items: [], pending: [] };
        main.innerHTML = bar() + '<p class="hint">' + esc(e.message) + '</p>' + btn('reload', 'Retry', 'box');
      }
    }
  }

  async function perform(operation, done) {
    if (busy) return;
    const run = serial;
    busy = true;
    main.inert = true;
    try {
      const latest = await operation();
      if (run !== serial || !area.isConnected || !latest) return;
      adopt(latest);
      dirty = false;
      done?.();
      render();
    } catch (err) {
      if (run !== serial) return;
      toast(err.message, true);
      if (panel !== 'editor' && !q('[data-do=save-revision]')) await load();
      else if (!q('[data-do=reload]')) main.insertAdjacentHTML('beforeend', btn('reload', 'Discard draft and reload', 'ghost'));
    } finally {
      main.inert = false;
      busy = false;
    }
  }
  // Another session may have saved something while you were writing. Unless it changed this very entry,
  // that is no reason to refuse yours.
  async function stampFor({ op, id }) {
    if (!dirty || !['add', 'update', 'rewrite'].includes(op)) return doc.stamp;
    const latest = await api.memory.list(scope);
    const entry = from => JSON.stringify([...from.items, ...from.pending].filter(m => m.id === id).map(m => [m.rev, m.heading, m.content, m.stale]));
    return op === 'add' || entry(latest) === entry(doc) ? latest.stamp : doc.stamp;
  }
  const save = (cmd, done) => perform(async () => api.memory.change(scope, await stampFor(cmd), cmd), done);
  function goBack() {
    unfinished = null;
    if (panel === 'organize' || panel === 'review') {
      filter = 'All';
      selected = null;
      term = '';
      reading = false;
    }
    panel = 'library';
    reviewIds.clear();
    if (dirty) return load();
    render();
  }
  function review(ids, accept) {
    if (scope === 'user' && accept && !confirm('Allow the selected preferences across projects for their listed providers?')) return;
    save({ op: 'review', ids, accept }, () => {
      reviewIds.clear();
      if (panel === 'library' || !pending().length) {
        panel = 'library';
        selected = pending()[0]?.id;
        reading = reading && !!selected;
        tab = 'Source';
      }
      toast(accept ? 'Memory updated' : 'Suggestion dismissed');
    });
  }
  function setEntry(m, patch) {
    if (panel === 'editor') {
      Object.assign(editing, patch);
      q('#mm-choices').innerHTML = segmented(editing);
      q('#mm-mode').textContent = modeNote(editing);
    } else if (m.ids) {
      return save({ op: 'rewrite', id: m.id, ...patch });
    } else {
      save({ op: 'update', id: m.id, ...copy(m), ...patch }, () => {
        if (!matches(active(), filter)) filter = 'All';
      });
    }
  }
  function copy(m) {
    return { heading: m.heading, content: m.content, type: m.type, core: m.core, allowed: m.allowed };
  }
  area.onsubmit = e => {
    e.preventDefault();
    const form = e.target.elements;
    const patch = { ...copy(editing), heading: form.heading.value, content: form.content.value, type: form.type.value };
    save({ op: editing.id ? 'update' : 'add', id: editing.id, ...patch }, () => {
      unfinished = null;
      selected = editing.id || doc.items[0].id;
      panel = 'library';
      reading = true;
      term = '';
      tab = 'Source';
      filter = 'All';
      toast('Memory saved');
    });
  };
  area.oninput = e => {
    const form = e.target.closest('#mm-form');
    if (form) {
      for (const field of ['heading', 'content', 'type']) editing[field] = form.elements[field].value;
      unfinished = { scope, editing };
    }
    if (e.target.id === 'mm-search') {
      term = e.target.value;
      reading = false;
      draw();
    }
  };
  area.onchange = async e => {
    const el = e.target;
    if (el.id === 'mm-project') return load(el.value);
    if (el.id === 'mm-mode-select') {
      try {
        state.settings = await api.settings.set({ memoryMode: el.value });
        toast('Applies to the next turn. Prior context is unchanged.');
      } catch (err) {
        toast(err.message, true);
      }
      render();
      return;
    }
    if (el.dataset.pref) return save({ op: 'prefs', [el.dataset.pref]: el.checked });
    if (el.id === 'mm-model') return save({ op: 'prefs', model: el.value });
    if (el.dataset.review) {
      if (el.checked) reviewIds.add(el.dataset.review);
      else reviewIds.delete(el.dataset.review);
      const b = q('[data-do=batch]');
      b.disabled = !reviewIds.size;
      b.textContent = 'Accept selected (' + reviewIds.size + ')';
    }
  };
  area.onclick = async e => {
    const b = e.target.closest('[data-do]');
    if (!b || b.disabled || busy) return;
    const { do: action, id, value, key } = b.dataset;
    const m = doc && active();
    const menu = q('.pop');
    if (menu && !e.target.closest('.pop-host')) menu.hidden = true;
    switch (action) {
      case 'reload':
        unfinished = null;
        return load();
      case 'undo':
        return save({ op: 'undo' }, () => {
          reading = false;
          filter = 'All';
          selected = null;
          term = '';
          toast('Change undone');
        });
      case 'personal':
        return load('user');
      case 'knowledge':
        return editProject(project());
      case 'source': {
        const source = (m || suggestion()).sources[Number(id)];
        return openSession(source.task, source.seq);
      }
      case 'settings':
        panel = 'settings';
        break;
      case 'log':
        panel = 'log';
        break;
      case 'back':
        return goBack();
      case 'enable':
        return save({ op: 'prefs', enabled: true });
      case 'import':
        return perform(
          () => api.memory.import(scope, doc.stamp),
          () => {
            panel = 'review';
            reviewIds.clear();
          }
        );
      case 'export':
        try {
          if (await api.memory.export(scope)) toast('Active memories exported');
        } catch (err) {
          toast(err.message, true);
        }
        return;
      case 'add':
      case 'edit':
        editing =
          action === 'edit'
            ? { ...m }
            : {
                heading: '',
                content: '',
                type: scope === 'user' ? 'person' : 'file',
                core: false,
                allowed: nameFor(state.settings.defaultAgent),
              };
        panel = 'editor';
        break;
      case 'more':
        menu.hidden = !menu.hidden;
        return;
      case 'pick':
        selected = id;
        reading = true;
        tab = 'Source';
        break;
      case 'backList':
        reading = false;
        break;
      case 'filter':
        filter = value;
        reading = false;
        break;
      case 'all':
        filter = 'All';
        term = '';
        reading = false;
        break;
      case 'tab':
        tab = value;
        break;
      case 'archive':
        return save({ op: 'archive', id: m.id }, () => {
          reading = false;
          toast(m.arch ? 'Memory restored' : 'Moved to archive');
        });
      case 'revert':
        confirming = Number(id);
        panel = 'revert';
        break;
      case 'restore-now':
        return save({ op: 'restore', id: m.id, rev: m.history[confirming].rev }, () => {
          panel = 'library';
          reading = true;
          filter = active().arch ? 'Archived' : 'All';
          term = '';
          toast('Version restored');
        });
      case 'delete':
        panel = 'delete';
        break;
      case 'delete-now':
        return save({ op: 'delete', id: m.id }, () => {
          panel = 'library';
          reading = false;
          toast('Memory deleted');
        });
      case 'core':
      case 'demand':
      case 'agent': {
        const item = panel === 'editor' ? editing : m || suggestion();
        if (action === 'agent') {
          if (item.allowed === value) {
            toast('Keep one provider or archive the memory.');
            return;
          }
          return setEntry(item, { allowed: item.allowed === 'Both' ? (value === 'Codex' ? 'Claude' : 'Codex') : 'Both' });
        }
        const core = action === 'core';
        if (item.core === core) return;
        return setEntry(item, { core });
      }
      case 'organize':
        if (
          prefs().model !== 'Local only' &&
          !confirm('Review with ' + prefs().model + '? Only permitted entries are sent. This uses model allowance.')
        )
          return;
        b.textContent = 'Organizing…';
        return perform(
          () => api.memory.review(scope, doc.stamp),
          () => {
            reviewIds.clear();
            panel = 'organize';
          }
        );
      case 'review':
        reviewIds.clear();
        panel = 'review';
        break;
      case 'dismiss':
      case 'accept':
        return review([key], action === 'accept');
      case 'batch':
        return review([...reviewIds], true);
      case 'revise': {
        const item = b.closest('.review-item'),
          candidate = pending().find(c => c.id === key);
        const el = document.createElement('textarea');
        el.setAttribute('aria-label', 'Edit suggestion');
        el.rows = 4;
        el.value = candidate.content;
        el.maxLength = 2400;
        item.querySelector('.new > span').replaceWith(el);
        el.focus();
        b.dataset.do = 'save-revision';
        b.textContent = 'Save edit';
        for (const other of area.querySelectorAll('.review-item button,.review-item input,[data-do=batch],.split .list button'))
          if (other !== b) other.disabled = true;
        b.insertAdjacentHTML('beforebegin', btn('cancel-revision', 'Cancel', 'ghost'));
        return;
      }
      case 'cancel-revision':
        if (dirty) return load();
        break;
      case 'save-revision':
        return save({ op: 'rewrite', id: key, content: b.closest('.review-item').querySelector('textarea').value });
    }
    render();
  };
  area.onkeydown = e => {
    if (e.key !== 'Escape' || e.isComposing) return;
    if (q('[data-do=cancel-revision]')) q('[data-do=cancel-revision]').click();
    else if (q('.pop:not([hidden])')) q('.pop').hidden = true;
    else if (panel !== 'library') goBack();
    else if (reading) {
      reading = false;
      render();
    }
  };
  load(scope);
  return {
    get scope() {
      return scope;
    },
    refreshCounts() {
      const picker = q('#mm-scopes');
      if (picker && area.isConnected) picker.innerHTML = scopes();
    },
    changed(id) {
      if (scope !== id || busy) return;
      if (panel === 'library' && !term && !q('[data-do=save-revision]')) load();
      else dirty = true;
    },
  };
}

// Per-draft choices are IDs, never a copy of a project memory or a transcript.
export function memoryDialog({ task, choices, draft, modal, apply, manage, toast }) {
  const target = { id: task.id, projectId: task.projectId, agent: task.agent };
  const picks = { ...choices };
  const back = modal('Memory for this message', '<div class="mem-plan">Checking…</div>', {
    okLabel: 'Apply',
    onOk() {
      apply(picks);
    },
  });
  back.querySelector('.modal').classList.add('mem-dialog');
  const box = back.querySelector('.mem-plan');
  let serial = 0;
  async function preview() {
    const run = ++serial;
    try {
      const plan = await api.memory.preview(target, draft, picks);
      if (run !== serial || !back.isConnected) return;
      const agent = nameFor(task.agent);
      const last = plan.last;
      const previous =
        last?.refs?.map(ref => {
          const entry = plan.eligible.find(m => m.id === ref.id && m.scope === ref.scope);
          const label = ref.mode === 'lookup' ? 'Requested by ' + agent : esc(ref.mode);
          return entry ? esc(entry.heading) + ' · v' + Number(ref.rev) + ' · ' + label : 'Removed or no longer available';
        }) || [];
      const labels = { core: 'Core', manual: 'Selected', index: 'Indexed · details on request', detail: 'Relevant', skip: 'Excluded' };
      const rows = plan.eligible
        .map(
          m => `<div class="mem-pick">
        <details><summary>${esc(m.heading)}</summary><p>${esc(m.content)}</p></details>
        <select data-pick-memory="${m.id}" aria-label="Include ${esc(m.heading)}">
          <option value="">Auto</option><option value="include" ${picks[m.id] === 'include' ? 'selected' : ''}>Include</option>
          <option value="skip" ${picks[m.id] === 'skip' ? 'selected' : ''}>Exclude</option>
        </select>
        <small>${m.scope === 'user' ? 'Personal' : 'Project'} · v${m.rev} · ${m.retained ? 'Already in context' : labels[m.mode]}</small>
      </div>`
        )
        .join('');
      box.innerHTML =
        (plan.native
          ? '<p>CLI defaults are active. Olympus memories are not attached.</p>'
          : `<div class="mem-head">${agent} · ${plan.refs.length} additions · ~${plan.tokens} tokens</div>
         <p class="hint">Indexed entries send a title first. The agent can request up to five details per turn. Exclude blocks new access for this turn. Previously sent content stays in context.</p>
         ${rows || '<p>No memories available to this provider.</p>'}
         ${last ? '<details class="mem-last"><summary>Last delivery · Turn ' + Number(last.turn) + ' · ' + previous.length + ' entries</summary>' + previous.map(p => '<p>' + p + '</p>').join('') + '</details>' : ''}`) +
        '<button type="button" class="btn small ghost" data-manage>Manage memories</button>';
      box.querySelector('[data-manage]').onclick = () => {
        back.remove();
        manage(task.projectId || 'user');
      };
    } catch (err) {
      box.textContent = err.message;
      toast(err.message, true);
    }
  }
  box.onchange = e => {
    const id = e.target.dataset.pickMemory;
    if (!id) return;
    if (e.target.value) picks[id] = e.target.value;
    else delete picks[id];
    preview();
  };
  preview();
}

// What a chat offered to remember or has just saved, looked at without leaving the chat. Settings is for
// managing memories. notice: { result, scope }. place: the scope's name. closed(): after each dialog.
export async function chatMemory({ task, notice, modal, toast, place, closed }) {
  const { scope } = notice;
  const pending = notice.result === 'pending';
  const mine = doc => (pending ? doc.pending.filter(p => p.action === 'edit') : doc.items.filter(m => !m.arch))
    .filter(m => m.sources.some(s => s.task === task.id)).slice(0, pending ? undefined : 1);
  const find = (doc, id) => {
    const m = mine(doc).find(x => x.id === id);
    if (!m) throw Error('This memory was changed or handled elsewhere.');
    return m;
  };
  const first = await api.memory.list(scope);
  const total = mine(first).length;
  if (!total) throw Error(pending ? 'This suggestion was already reviewed.' : 'This memory was removed or archived.');

  function show(doc, n) {
    const m = mine(doc)[0];
    const old = pending ? m.ids.map(id => doc.items.find(x => x.id === id)).filter(Boolean) : [];
    const access = { Both: 'Claude and Codex', Claude: 'Claude', Codex: 'Codex' };
    const back = modal(
      (pending ? 'Review memory' : 'Saved memory') + (total > 1 ? ` · ${n} of ${total}` : ''),
      `<p class="mem-where">${esc(place)}${scope === 'user' ? ' · used in all your projects' : ''}</p>
      <p class="mem-title">${esc(m.heading)}</p>
      ${old.map(x => `<label class="field"><span>Now</span><div class="mem-old">${esc(x.content)}</div></label>`).join('')}
      <label class="field"><span>${old.length ? 'New' : 'Memory'}</span><textarea data-memory-text rows="4" maxlength="2400">${esc(m.content)}</textarea></label>
      ${old.length ? '' : `<label class="field"><span>Available to</span><select data-agent>${Object.entries(access).map(([id, label]) => `<option value="${id}" ${m.allowed === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label>`}
      <p class="danger" data-memory-error role="alert">${m.stale ? 'The saved memory changed since this was suggested, so it cannot be replaced.' : ''}</p>`,
      { okLabel: pending ? 'Save' : 'Save changes', focus: '[data-ok]', onClose: closed, onOk: () => run(keep) }
    );
    back.firstElementChild.classList.add('mem-dialog');
    const $ = s => back.querySelector(s);
    const run = async work => {
      try {
        const next = await work();
        if (next && mine(next).length) setTimeout(() => show(next, n + 1));
        return true;
      } catch (err) {
        $('[data-memory-error]').textContent = err.message;
        return false;
      }
    };
    async function keep() {
      let now = await api.memory.list(scope);
      const latest = find(now, m.id);
      const content = $('[data-memory-text]').value.trim();
      const allowed = $('[data-agent]')?.value || latest.allowed;
      const changed = content !== latest.content || allowed !== latest.allowed;
      if (!pending) {
        const { heading, type, core } = latest;
        if (changed) await api.memory.change(scope, now.stamp, { op: 'update', id: m.id, heading, type, core, content, allowed });
        if (changed) toast('Memory updated');
        return null;
      }
      if (changed) now = await api.memory.change(scope, now.stamp, { op: 'rewrite', id: m.id, content, ...(allowed !== latest.allowed ? { allowed } : {}) });
      now = await api.memory.change(scope, now.stamp, { op: 'review', ids: [m.id], accept: true });
      toast('Memory saved');
      return now;
    }
    // Closing decides nothing: a suggestion stays in the line above the message box and in Settings.
    const x = $('[data-x]');
    x.className = 'icon-btn mem-x';
    x.textContent = '×';
    x.title = x.ariaLabel = pending ? 'Close and decide later' : 'Close';
    back.firstElementChild.append(x);
    $('[data-ok]').disabled = !!m.stale;
    if (!pending) return;
    const drop = document.createElement('button');
    drop.className = 'btn ghost mem-drop';
    drop.textContent = 'Don’t save';
    drop.onclick = async () => {
      drop.disabled = true;
      const done = await run(async () => {
        const now = await api.memory.list(scope);
        find(now, m.id);
        const after = await api.memory.change(scope, now.stamp, { op: 'review', ids: [m.id], accept: false });
        toast('Not saved');
        return after;
      });
      drop.disabled = false;
      if (done) $('[data-x]').click();
    };
    $('.foot').prepend(drop);
  }
  show(first, 1);
}

export function saveSelection({ task, text, seq, modal, toast, project }) {
  if (!task) return;
  const agent = nameFor(task.agent);
  const back = modal(
    'Save memory',
    `
    <label class="field"><span>Scope</span><select data-scope>
      ${project ? '<option value="' + esc(project.id) + '">' + esc(project.name) + '</option>' : ''}
      <option value="user">Personal · across projects</option>
    </select></label>
    <label class="field"><span>Title</span><input class="input" data-title maxlength="90" value="${esc(text.split('\n')[0].slice(0, 60))}"></label>
    <label class="field"><span>Memory</span><textarea data-memory-text rows="5" maxlength="2400">${esc(text)}</textarea></label>
    <label class="field"><span>Available to</span><select data-agent>${['Claude', 'Codex', 'Both'].map(p => opt(p, agent)).join('')}</select></label>
    <label class="field check"><input type="checkbox" data-core><span>Core · include at session start</span></label>
    <p class="hint">This entry may be sent to the selected provider. Review private information before saving.</p>
    <p class="danger" data-memory-error role="alert"></p>`,
    {
      okLabel: 'Save memory',
      async onOk() {
        const field = s => back.querySelector(s);
        const scope = field('[data-scope]').value;
        try {
          const { stamp } = await api.memory.list(scope);
          await api.memory.change(scope, stamp, {
            op: 'add',
            source: { task: task.id, seq },
            heading: field('[data-title]').value,
            content: field('[data-memory-text]').value,
            allowed: field('[data-agent]').value,
            type: scope === 'user' ? 'person' : 'file',
            core: field('[data-core]').checked,
          });
          toast('Memory saved');
        } catch (err) {
          field('[data-memory-error]').textContent = err.message;
          return false;
        }
      },
    }
  );
}
