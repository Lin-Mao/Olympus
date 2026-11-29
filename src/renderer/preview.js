// The pane to the right of a conversation: a live preview of what the agent made (with version
// history), and the conversation's files and progress. Each conversation remembers what it had open.
import { esc } from './md.js';

const SCHEME = 'olympus-preview';
const KIND_BY_EXT = {
  html: 'html', htm: 'html', md: 'markdown', markdown: 'markdown', svg: 'svg', mmd: 'mermaid', mermaid: 'mermaid', pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', csv: 'csv', tsv: 'csv',
  txt: 'text', log: 'text',
};
const CODE_EXT = /\.(json|jsonl|ya?ml|toml|xml|py|m?js|cjs|tsx?|jsx|css|scss|sh|bash|zsh|sql|c|h|cc|cpp|hpp|cuh?|java|kt|go|rs|rb|php|swift|r|jl|lua|pl|scala|tex|bib|sty|cls|ipynb|ini|cfg|rst)$/i;
// Where a previewed file is on disk: an upload (kept with the session) or a file in the work folder.
export function fileOnDisk(t, rel) {
  return rel.startsWith('__uploads/') ? `${t.uploadsDir}/${rel.slice(10)}` : `${t.cwd}/${rel}`;
}
const isUpload = (rel) => rel.startsWith('__uploads/');

export function kindOf(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return KIND_BY_EXT[ext] || (CODE_EXT.test(name) ? 'code' : null);
}
// Line icons, drawn like the ones in the sidebar.
const LINES = {
  html: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M6.5 6.5h.01M9.5 6.5h.01"/>',
  markdown: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5M9 13h6M9 17h4"/>',
  svg: '<circle cx="8.5" cy="8.5" r="5"/><rect x="10.5" y="10.5" width="10" height="10" rx="2"/>',
  mermaid: '<rect x="3" y="3.5" width="7" height="5.5" rx="1.5"/><rect x="14" y="15" width="7" height="5.5" rx="1.5"/><path d="M6.5 9v5a3.5 3.5 0 0 0 3.5 3.5h4"/>',
  pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5"/><path d="M9 17v-4h1.5a1.3 1.3 0 0 1 0 2.6H9"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 18 5-5 3.5 3.5L16 13l5 5"/>',
  csv: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9.5h18M3 14.7h18M9.5 9.5V20"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5M13.5 5l-3 14"/>',
  text: '<path d="M5 7h14M5 12h14M5 17h8"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M14.5 4v16"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  expand: '<path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"/>',
  shrink: '<path d="M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7"/>',
  reload: '<path d="M20 11a8 8 0 1 0-2.3 6M20 5v6h-6"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.6"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8M4 4.5V9h4.5M12 8v4.5l3 1.7"/>',
  external: '<path d="M14 4h6v6m0-6-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  download: '<path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 20h14"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  ask: '<path d="M21 11.5a9 9 0 0 1-13 8L3 21l1.5-5A9 9 0 1 1 21 11.5Z"/>',
};
export const uiIcon = (name, cls = '') => `<svg class="ui-ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${LINES[name]}</svg>`;
// The icon of a kind of file, in that kind's color.
export const kindIcon = (k) => uiIcon(LINES[k] && KIND_LABEL[k] ? k : 'file', `kind k-${KIND_LABEL[k] ? k : 'file'}`);
const KIND_LABEL = { html: 'Web page', markdown: 'Document', svg: 'Image', mermaid: 'Diagram', pdf: 'PDF', image: 'Image', csv: 'Table', code: 'Code', text: 'Text' };
export const kindLabel = (k) => KIND_LABEL[k] || 'File';

function urlFor(id, rel, kind, { v, source, bust } = {}) {
  const p = rel.split('/').map(encodeURIComponent).join('/');
  const q = new URLSearchParams();
  if (v) q.set('v', v);
  if (source) q.set('as', 'code');
  if (bust) q.set('r', bust);
  const qs = q.toString() ? `?${q}` : '';
  const direct = !source && (kind === 'html' || kind === 'pdf');
  const hash = direct && kind === 'pdf' ? '#navpanes=0&view=FitH' : '';
  return `${SCHEME}://${id}/${direct ? '' : '__view/'}${p}${qs}${hash}`;
}

const DEFAULT_WIDTH = 520;
const FINDER = navigator.platform.startsWith('Mac') ? 'Show in Finder' : 'Show in folder';
// Kinds whose source is worth a separate view (code and text already are their source).
const HAS_SOURCE = new Set(['html', 'markdown', 'svg', 'mermaid', 'csv']);

export function createSide({ api, el, resizer, getTask, getTodo, onAsk, toast, attempt }) {
  // conversation id -> { visible, tab, items: [{ rel, kind, title }], cur, v, versions, source, wide, scroll }
  const convs = new Map();
  let id = null;
  let width = Number(localStorage.getItem('olympus.sideWidth')) || DEFAULT_WIDTH;
  let filesTimer = null;
  let filesShown = '';
  let askBtn = null;
  let updatedTimer = null;
  let updatedRel = null;   // the file the "Updated" note is showing for

  const st = () => {
    if (!convs.has(id)) convs.set(id, { visible: false, tab: 'preview', items: [], cur: null, v: null, versions: [], source: false, scroll: new Map(), filter: '' });
    return convs.get(id);
  };
  const current = () => { const s = st(); return s.items.find((i) => i.rel === s.cur) || null; };
  const isInline = (it) => it.rel.startsWith('__inline/');

  function applyLayout() {
    const s = id ? st() : null;
    const show = !!(s && s.visible);
    el.classList.toggle('open', show);
    resizer.classList.toggle('open', show);
    el.style.width = show ? `${s.wide ? Math.max(width, Math.round(window.innerWidth * 0.55)) : width}px` : '0px';
    document.dispatchEvent(new CustomEvent('olympus:side', { detail: { open: show } }));
  }

  function setConversation(newId) {
    // Header re-renders call this with the same id; keep the frame (and its scroll) as it is.
    if (newId === id && (el.innerHTML || !newId)) return;
    id = newId;
    el.innerHTML = '';
    hideAsk();
    if (!id) { applyLayout(); return; }
    render();
  }

  function toggle(force) {
    if (!id) return;
    const s = st();
    s.visible = force ?? !s.visible;
    if (s.visible && !s.items.length) s.tab = 'files';
    render();
  }

  // Open a file (or a code-block preview) in the pane. `auto` is set when the agent just made it.
  async function open(item, { auto = false } = {}) {
    if (!id) return;
    const s = st();
    const existing = s.items.find((i) => i.rel === item.rel);
    if (existing) Object.assign(existing, item); else s.items.push({ ...item });
    if (s.items.length > 12) s.items.splice(0, s.items.length - 12);
    // A file that is already showing keeps its view (preview or code) when the agent updates it.
    if (s.cur !== item.rel) { s.source = false; s.versions = []; }
    s.cur = item.rel;
    s.v = null;
    s.tab = 'preview';
    s.visible = true;
    s.bust = Date.now();
    render();
    if (auto && existing) showUpdated();
    await loadVersions();
  }

  async function loadVersions() {
    const it = current();
    if (!it || isInline(it) || isUpload(it.rel)) return;   // uploads never change, so they have no versions
    const forId = id;
    const versions = await api.preview.versions(forId, it.rel).catch(() => []);
    if (id === forId && st().cur === it.rel) { st().versions = versions; renderBar(); }
  }

  function closeItem(rel) {
    const s = st();
    const i = s.items.findIndex((x) => x.rel === rel);
    if (i < 0) return;
    s.items.splice(i, 1);
    s.scroll.delete(rel);
    if (s.cur === rel) {
      const next = s.items[i] || s.items[i - 1];
      if (next) { select(next.rel); return; }
      s.cur = null;
      if (s.tab === 'preview') s.tab = 'files';
    }
    render();
  }

  function select(rel) {
    const s = st();
    if (s.cur !== rel) { s.cur = rel; s.v = null; s.source = false; s.versions = []; loadVersions(); }
    s.tab = 'preview';
    render();
  }

  // The agent changed a file: reload it if it is showing at its latest version.
  function changed(rel) {
    if (!id) return;
    const s = st();
    if (s.cur === rel && s.tab === 'preview' && !s.v) {
      s.bust = Date.now();
      render();
      showUpdated();
      loadVersions();
    }
    if (s.tab === 'files') renderFiles();
  }

  function showUpdated() {
    const pill = $('.pv-updated');
    if (!pill) return;
    pill.classList.add('show');
    updatedRel = st().cur;
    clearTimeout(updatedTimer);
    updatedTimer = setTimeout(() => { updatedRel = null; $('.pv-updated')?.classList.remove('show'); }, 2400);
  }

  // ---------- layout ----------

  function build() {
    filesShown = '';
    el.innerHTML = `
      <div class="side-head">
        <button class="pv-files-btn" data-tab="files" title="Files in this conversation">${uiIcon('folder')}<span>Files</span></button>
        <div class="pv-tabs" role="tablist"></div>
        <button class="icon-btn" data-wide></button>
        <button class="icon-btn" data-close title="Close pane" aria-label="Close pane">${uiIcon('close')}</button>
      </div>
      <div class="side-body">
        <div class="pv">
          <div class="pv-bar" id="pv-bar"></div>
          <div class="pv-note" hidden></div>
          <div class="pv-frame"></div>
        </div>
        <div class="side-files" id="side-files" hidden></div>
      </div>`;
    $('[data-tab=files]').onclick = () => { st().tab = 'files'; render(); };
    $('[data-close]').onclick = () => toggle(false);
    $('[data-wide]').onclick = () => { const s = st(); s.wide = !s.wide; render(); };
  }

  function render() {
    if (!id) return;
    const s = st();
    applyLayout();
    if (!s.visible) { el.innerHTML = ''; hideAsk(); return; }
    if (!el.innerHTML) build();
    const it = current();
    if (!it) s.tab = 'files';
    const files = s.tab === 'files';
    const wide = $('[data-wide]');
    wide.innerHTML = uiIcon(s.wide ? 'shrink' : 'expand');
    wide.title = s.wide ? 'Make narrower' : 'Make wider';
    wide.setAttribute('aria-label', wide.title);
    $('[data-tab=files]').classList.toggle('active', files);
    $('[data-tab=files]').setAttribute('aria-pressed', String(files));
    renderTabs();
    $('.pv').hidden = files;
    $('#side-files').hidden = !files;
    if (files) { hideAsk(); renderFiles(); return; }
    renderBar();
    showFrame();
  }

  function renderTabs() {
    const s = st();
    const box = $('.pv-tabs');
    const at = box.scrollLeft;
    box.innerHTML = s.items.map((i) => {
      const on = s.tab === 'preview' && i.rel === s.cur;
      const name = i.title || i.rel.split('/').pop();
      return `<div class="pv-tab ${on ? 'active' : ''}" data-rel="${esc(i.rel)}" title="${esc(isInline(i) ? name : isUpload(i.rel) ? `Attached: ${i.rel.slice(10)}` : i.rel)}">
        <button class="pv-tab-main" role="tab" aria-selected="${on}">${kindIcon(i.kind)}<span>${esc(name)}</span></button>
        <button class="pv-tab-x" aria-label="Close ${esc(name)}">${uiIcon('close')}</button></div>`;
    }).join('');
    box.scrollLeft = at;
    box.onscroll = fadeTabs;
    box.onwheel = (e) => { if (!e.deltaX) box.scrollLeft += e.deltaY; };
    for (const tab of $$('.pv-tab')) {
      tab.querySelector('.pv-tab-main').onclick = () => select(tab.dataset.rel);
      tab.querySelector('.pv-tab-x').onclick = () => closeItem(tab.dataset.rel);
      tab.onauxclick = (e) => { if (e.button === 1) closeItem(tab.dataset.rel); };
    }
    showActiveTab();
  }
  function showActiveTab() {
    $('.pv-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    fadeTabs();
  }
  // Fade the edge where there are more tabs to scroll to.
  function fadeTabs() {
    const box = $('.pv-tabs');
    if (!box) return;
    box.classList.toggle('more-left', box.scrollLeft > 2);
    box.classList.toggle('more-right', box.scrollLeft + box.clientWidth < box.scrollWidth - 2);
  }
  new ResizeObserver(showActiveTab).observe(el);

  function renderBar() {
    const bar = $('#pv-bar');
    const it = current();
    if (!bar || !it) return;
    const s = st();
    const t = getTask(id);
    const vs = s.versions || [];
    const latest = vs[vs.length - 1];
    const onDisk = !isInline(it) && t;
    // The note is about the latest version of this file, so it goes away with either.
    const updated = !s.v && updatedRel === it.rel;
    bar.innerHTML = `
      ${HAS_SOURCE.has(it.kind) ? `<div class="seg pv-view"><button data-view="preview" class="${s.source ? '' : 'active'}" aria-pressed="${!s.source}">Preview</button><button data-view="code" class="${s.source ? 'active' : ''}" aria-pressed="${s.source}">Code</button></div>`
        : `<span class="pv-kind">${kindLabel(it.kind)}</span>`}
      ${vs.length > 1 ? `<span class="pv-ver">
        <button class="pv-pill" data-menu="versions" aria-haspopup="menu" aria-expanded="false">${uiIcon('history')}<span>Version ${s.v || latest.n}</span>${uiIcon('chevron')}</button>
        <div class="pv-menu" role="menu" data-for="versions">${vs.slice().reverse().map((v) => `<button role="menuitem" data-ver="${v.n}" title="${esc(new Date(v.t).toLocaleString())}">
          <span class="tick">${v.n === (s.v || latest.n) ? uiIcon('check') : ''}</span><span class="grow">Version ${v.n}${v === latest ? ' <em>Latest</em>' : ''}</span><span class="when">${agoText(v.t)}</span></button>`).join('')}</div>
      </span>` : ''}
      <span class="pv-updated ${updated ? 'show' : ''}" role="status">Updated</span>
      <span class="spacer"></span>
      <button class="icon-btn" data-reload title="Reload" aria-label="Reload">${uiIcon('reload')}</button>
      ${onDisk ? `<button class="icon-btn" data-ext title="Open in its default app" aria-label="Open in its default app">${uiIcon('external')}</button>` : ''}
      <span class="pv-more">
        <button class="icon-btn" data-menu="more" title="More" aria-label="More" aria-haspopup="menu" aria-expanded="false">${uiIcon('more')}</button>
        <div class="pv-menu right" role="menu" data-for="more">
          <button role="menuitem" data-pdf>${uiIcon('download')}<span class="grow">${it.kind === 'pdf' ? 'Save a copy…' : 'Export as PDF…'}</span></button>
          ${onDisk ? `<button role="menuitem" data-reveal>${uiIcon('folder')}<span class="grow">${FINDER}</span></button>` : ''}
        </div>
      </span>`;
    $$('[data-view]').forEach((b) => { b.onclick = () => { s.source = b.dataset.view === 'code'; render(); }; });
    $$('[data-menu]').forEach((b) => { b.onclick = () => openMenu(b); });
    $$('[data-ver]').forEach((b) => { b.onclick = () => { const n = Number(b.dataset.ver); s.v = n === latest.n ? null : n; render(); }; });
    $('[data-reload]').onclick = () => { s.bust = Date.now(); render(); };
    $('[data-pdf]').onclick = async () => {
      closeMenus();
      const p = await attempt(() => api.preview.exportPdf(id, it.rel, s.v));
      if (p) toast(`Saved ${p.split('/').pop()}`);
    };
    if (onDisk) {
      $('[data-ext]').onclick = () => api.openPath(fileOnDisk(t, it.rel));
      $('[data-reveal]').onclick = () => { closeMenus(); api.reveal(fileOnDisk(t, it.rel)); };
    }
    const note = $('.pv-note');
    note.hidden = !s.v;
    if (s.v) {
      note.innerHTML = `<span>You are looking at an earlier version.</span><button>Back to latest</button>`;
      note.querySelector('button').onclick = () => { s.v = null; render(); };
    }
  }

  // ---------- menus ----------

  function closeMenus() {
    for (const m of $$('.pv-menu.open')) m.classList.remove('open');
    for (const b of $$('[data-menu][aria-expanded=true]')) b.setAttribute('aria-expanded', 'false');
  }
  function openMenu(btn) {
    const menu = $(`.pv-menu[data-for=${btn.dataset.menu}]`);
    const was = menu.classList.contains('open');
    closeMenus();
    if (was) return;
    menu.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    menu.querySelector('button').focus({ preventScroll: true });
  }
  document.addEventListener('mousedown', (e) => { if (!e.target.closest?.('.pv-ver, .pv-more')) closeMenus(); });
  window.addEventListener('blur', closeMenus);   // a click inside the preview frame
  el.addEventListener('keydown', (e) => {
    const menu = e.target.closest('.pv-menu.open');
    if (!menu) return;
    const items = [...menu.querySelectorAll('button')];
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus(); }
    if (e.key === 'Escape') { e.stopPropagation(); const b = $(`[data-menu=${menu.dataset.for}]`); closeMenus(); b.focus(); }
  });

  // ---------- the preview frame ----------

  // Load the next page behind the current one and fade it in once it is ready, so switching files
  // and live updates never flash an empty page.
  function showFrame() {
    const s = st();
    const it = current();
    const box = $('.pv-frame');
    const url = urlFor(id, it.rel, it.kind, { v: s.v, source: s.source, bust: s.bust });
    if ($('#pv-iframe')?.dataset.url === url) return;
    hideAsk();
    for (const f of $$('.pv-frame iframe')) { f.removeAttribute('id'); if (f.classList.contains('loading')) f.remove(); }
    const frame = document.createElement('iframe');
    frame.id = 'pv-iframe';
    frame.title = it.title || it.rel;
    frame.dataset.url = url;
    frame.dataset.place = `${it.rel}|${s.source ? 'code' : 'preview'}`;
    // Pages the agent wrote expect a white canvas; Olympus's own viewer follows the theme.
    frame.className = `loading ${it.kind === 'html' && !s.source ? 'page' : ''}`;
    // PDFs need Chromium's viewer, which sandboxed frames cannot load; they run no page scripts anyway.
    if (it.kind !== 'pdf' || s.source) frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-modals allow-forms allow-downloads');
    const ready = () => {
      if (!frame.isConnected || !frame.classList.contains('loading')) return;
      const at = s.scroll.get(frame.dataset.place);
      if (at) frame.contentWindow?.postMessage({ olympus: 'restore', ...at }, '*');
      setTimeout(() => {
        frame.classList.remove('loading');
        box.classList.remove('busy');
        setTimeout(() => { for (const f of box.querySelectorAll('iframe')) if (f !== frame && !f.id) f.remove(); }, 200);
      }, at ? 60 : 0);
    };
    frame.onload = ready;
    setTimeout(ready, 5000);   // a page still waiting for something slow is shown as it is
    frame.src = url;
    box.classList.add('busy');
    box.appendChild(frame);
  }

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    for (const f of $$('.pv-frame iframe')) f.contentWindow?.postMessage({ olympus: 'theme' }, '*');
  });

  // ---------- files ----------

  async function renderFiles() {
    if (!$('#side-files')) return;
    const forId = id;
    const t = getTask(id);
    const files = await api.tasks.files(id).catch(() => []);
    const box = $('#side-files');
    const s = st();
    if (id !== forId || !box || s.tab !== 'files') return;
    const todo = getTodo(id) || [];
    clearTimeout(filesTimer);
    const busy = t && ['running', 'waiting', 'queued', 'stopping'].includes(t.status);
    if (busy) filesTimer = setTimeout(() => { if (id === forId && st().tab === 'files') renderFiles(); }, 3000);

    // Leave the list alone when nothing changed, so it keeps its scroll, focus and filter.
    const canOpen = t && !t.worktree?.removed;
    const now = JSON.stringify([id, canOpen, todo, files.map((f) => [f.rel, f.size, f.mtimeMs])]);
    if (now === filesShown && box.innerHTML) return;
    const typing = document.activeElement?.matches?.('.pv-filter input');
    const top = box.scrollTop;
    filesShown = now;
    const done = todo.filter((i) => i.done).length;
    box.innerHTML = `
      ${todo.length ? `<section class="pv-progress"><h3>Progress <span>${done} of ${todo.length}</span></h3>
        <div class="pv-meter"><i style="width:${(done / todo.length) * 100}%"></i></div>
        <ul>${todo.map((i) => `<li class="${i.done ? 'done' : i.active ? 'active' : ''}"><span class="mark">${i.done ? uiIcon('check') : ''}</span>${esc(i.text)}</li>`).join('')}</ul></section>` : ''}
      ${files.length ? `<section>
        <h3>Files <span>${files.length}</span>${canOpen ? `<button class="pv-link" data-folder>Open folder</button>` : ''}</h3>
        ${files.length > 8 ? `<label class="pv-filter">${uiIcon('search')}<input type="search" placeholder="Filter files" aria-label="Filter files" value="${esc(s.filter)}"></label>` : ''}
        <div class="pv-list"></div></section>`
        : `<div class="pv-empty"><span class="pv-empty-ico">${uiIcon('markdown')}${uiIcon('image')}${uiIcon('html')}</span>
          ${t?.worktree?.removed ? '<b>Worktree removed</b>' : '<b>Nothing here yet</b><p>Web pages, documents, diagrams and tables the agent makes will open here on their own.</p>'}
          ${canOpen ? '<button class="btn small" data-folder>Open folder</button>' : ''}</div>`}`;
    $$('[data-folder]').forEach((b) => { b.onclick = () => api.openPath(t.cwd); });
    const list = $('.pv-list');
    if (!list) return;
    const fill = () => {
      const q = s.filter.trim().toLowerCase();
      const match = files.filter((f) => f.rel.toLowerCase().includes(q));
      const inFolder = match.filter((f) => !f.upload);
      const attached = match.filter((f) => f.upload);
      const mine = inFolder.filter((f) => f.newer);
      const rest = inFolder.filter((f) => !f.newer);
      // Say which files are new only when there are others to tell them from.
      const group = (name, fs, always = false) => (fs.length ? `${always || (mine.length && rest.length) ? `<h4>${name}</h4>` : ''}${fs.slice(0, 300).map(fileRow).join('')}` : '');
      list.innerHTML = match.length
        ? group('Made or changed here', mine) + group('Already in the folder', rest) + group('Attached (read-only copies)', attached, inFolder.length > 0)
        : '<p class="pv-none">No files match.</p>';
      for (const f of list.querySelectorAll('.pv-file')) {
        f.onclick = (e) => {
          if (e.target.closest('.reveal')) { api.reveal(f.dataset.path); return; }
          if (f.dataset.kind) open({ rel: f.dataset.rel, kind: f.dataset.kind, title: f.dataset.rel.split('/').pop() });
          else api.openPath(f.dataset.path);
        };
      }
    };
    fill();
    const input = $('.pv-filter input');
    if (input) input.oninput = () => { s.filter = input.value; fill(); };
    if (typing && input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    box.scrollTop = top;
  }

  function fileRow(f) {
    // Uploads show by name only; their group heading says where they are.
    const cut = f.upload ? 0 : f.rel.lastIndexOf('/') + 1;
    const shown = f.upload ? f.rel.slice(10) : f.rel;
    return `<div class="file pv-file" data-rel="${esc(f.rel)}" data-kind="${f.kind || ''}" data-path="${esc(f.path)}">
      <button class="pv-file-main" title="${esc(f.upload ? f.path : f.rel)}${f.kind ? '' : ' (opens in its default app)'}"><span class="tile">${kindIcon(f.kind)}</span>
        <span class="two"><span class="name">${cut ? `<span class="dir">${esc(f.rel.slice(0, cut))}</span>` : ''}${esc(shown.slice(cut))}</span>
        <span class="sub">${kindLabel(f.kind)} · ${bytesText(f.size)} · ${agoText(f.mtimeMs)}</span></span></button>
      <button class="icon-btn reveal" title="${FINDER}" aria-label="${FINDER}">${uiIcon('folder')}</button></div>`;
  }

  // ---------- messages from preview frames ----------

  function hideAsk() { if (askBtn) { askBtn.remove(); askBtn = null; } }

  window.addEventListener('message', (e) => {
    const frame = $('#pv-iframe');
    if (!frame || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    if (e.data.olympus === 'scroll') {
      const { x, y } = e.data;
      if (Number.isFinite(x) && Number.isFinite(y) && !frame.classList.contains('loading')) st().scroll.set(frame.dataset.place, { x, y });
    } else if (e.data.olympus === 'selection') {
      hideAsk();
      const text = String(e.data.text || '').trim();
      if (!text || !e.data.rect) return;
      const fr = frame.getBoundingClientRect();
      const r = e.data.rect;
      askBtn = document.createElement('button');
      askBtn.className = 'ask-btn';
      askBtn.innerHTML = `${uiIcon('ask')}Ask about this`;
      askBtn.style.left = `${Math.min(fr.right - 146, Math.max(fr.left + 8, fr.left + r.x + r.w / 2 - 68))}px`;
      askBtn.style.top = `${Math.max(fr.top + 6, fr.top + r.y - 40)}px`;
      askBtn.onmousedown = (ev) => ev.preventDefault();
      askBtn.onclick = () => { const it = current(); hideAsk(); onAsk(text, it); };
      document.body.appendChild(askBtn);
    } else if (e.data.olympus === 'open' && typeof e.data.url === 'string') {
      let u;
      try { u = new URL(e.data.url); } catch { return; }
      if (u.protocol !== `${SCHEME}:` || u.hostname !== id) return;
      const rel = decodeURIComponent(u.pathname.replace(/^\/(__view\/)?/, ''));
      const kind = kindOf(rel);
      if (kind) open({ rel, kind, title: rel.split('/').pop() });
      else { const t = getTask(id); if (t) api.openPath(fileOnDisk(t, rel)); }
    }
  });
  document.addEventListener('mousedown', (e) => { if (askBtn && !askBtn.contains(e.target)) hideAsk(); });

  // ---------- resize ----------
  resizer.title = 'Drag to resize, double-click to reset';
  resizer.addEventListener('dblclick', () => {
    width = DEFAULT_WIDTH;
    localStorage.setItem('olympus.sideWidth', String(width));
    if (id) st().wide = false;
    render();
  });
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    hideAsk();
    const startX = e.clientX;
    const startW = el.getBoundingClientRect().width;
    document.body.classList.add('resizing');
    const move = (ev) => {
      width = Math.max(320, Math.min(window.innerWidth - 560, startW + (startX - ev.clientX)));
      if (id) st().wide = false;
      el.style.width = `${width}px`;
    };
    const up = () => {
      document.body.classList.remove('resizing');
      localStorage.setItem('olympus.sideWidth', String(width));
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      render();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });

  function $(sel) { return el.querySelector(sel); }
  function $$(sel) { return [...el.querySelectorAll(sel)]; }

  return {
    setConversation, open, changed, toggle, render,
    isOpen: () => !!(id && st().visible),
    refreshFiles: () => { if (id && st().visible && st().tab === 'files') renderFiles(); },
    forget: (cid) => convs.delete(cid),
  };
}

function bytesText(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function agoText(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString();
}

// Fenced blocks in a reply that can be previewed: HTML, SVG, Mermaid (substantial ones only).
export function previewBlocks(text) {
  const out = [];
  const re = /```([\w-]*)[^\n]*\n([\s\S]*?)```/g;
  for (const m of String(text || '').matchAll(re)) {
    const lang = (m[1] || '').toLowerCase();
    const code = m[2] || '';
    let kind = null;
    if (lang === 'html' || lang === 'htm' || (!lang && /^\s*(<!doctype html|<html[\s>])/i.test(code))) kind = 'html';
    else if (lang === 'svg' || ((lang === 'xml' || !lang) && /^\s*<svg[\s>]/i.test(code))) kind = 'svg';
    else if (lang === 'mermaid' || lang === 'mmd') kind = 'mermaid';
    if (kind && code.trim().length > 40) out.push({ kind, code, title: blockTitle(kind, code) });
  }
  return out;
}

function blockTitle(kind, code) {
  const t = code.match(/<title>([^<]{1,80})<\/title>/i)?.[1] || code.match(/<h1[^>]*>([^<]{1,80})</i)?.[1];
  if (t) return t.trim();
  return { html: 'Web page', svg: 'Image', mermaid: 'Diagram' }[kind];
}
