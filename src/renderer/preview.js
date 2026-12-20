import { esc, fileName } from './md.js';
import { kindOf } from '../document-kind.mjs';
export { kindOf };

const SCHEME = 'olympus-preview';
// Where a previewed file is on disk: an upload (kept with the session) or a file in the work folder.
export function fileOnDisk(t, rel) {
  return rel.startsWith('__uploads/') ? `${t.uploadsDir}/${rel.slice(10)}` : `${t.cwd}/${rel}`;
}
const isUpload = (rel) => rel.startsWith('__uploads/');

// Line icons, drawn like the ones in the sidebar.
const LINES = {
  memory: '<path d="M4 5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2zm0 14a2 2 0 0 1 2-2h13M8 3v14m4-10h4m-4 4h3"/>',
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
  pin: '<path d="m15 3 6 6-3 1-5 5-1 5-8-8 5-1 5-5Zm-7 13-5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  reply: '<path d="M10 5 4 11l6 6M4 11h9a7 7 0 0 1 7 7v1"/>',
  panes: '<rect x="1" y="4" width="9" height="16" rx="1.8"/><rect x="14" y="4" width="9" height="16" rx="1.8"/>',
  rail: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M10 4v16"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M14.5 4v16h3.5a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  folderOpen: '<path d="M2.2 18.7V5.5A1.5 1.5 0 0 1 3.7 4H9l2.8 3H18a1.5 1.5 0 0 1 1.5 1.5v2"/><path d="M2.3 18.4 5.4 11.6a1.9 1.9 0 0 1 1.8-1.1h14.2a1 1 0 0 1 .9 1.4L19.4 19a1.8 1.8 0 0 1-1.7 1H3.5a1.2 1.2 0 0 1-1.2-1.6Z"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 10.5v6m-3-3h6"/>',
  inbox: '<path d="M2 13 6 5h12l4 8v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 13h6l2 3h4l2-3h6"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  reload: '<path d="M20 11a8 8 0 1 0-2.3 6M20 5v6h-6"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6M8 13h8M8 17h5"/>',
  chat: '<path d="M4 4h16v13H9l-5 4Z"/>',
  tune: '<path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.6"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8M4 4.5V9h4.5M12 8v4.5l3 1.7"/>',
  external: '<path d="M14 4h6v6m0-6-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  branch: '<circle cx="6" cy="5" r="2.3"/><circle cx="18" cy="8" r="2.3"/><circle cx="6" cy="19" r="2.3"/><path d="M6 7.3v9.4M18 10.3c0 4.2-6.5 3.7-10.3 7"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  queue: '<path d="M4 7h16M4 12h9M4 17h9M18 12v7m-3.5-3.5h7"/>',
  down: '<path d="M12 5v14m-6-6 6 6 6-6"/>',
  download: '<path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 20h14"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6A2.5 2.5 0 0 0 13 3.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m5.5 0H17"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  restore: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M12 17v-5m-2.5 2.5L12 12l2.5 2.5"/>',
  trash: '<path d="M4 7h16M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2M6 7l.8 11.2A2 2 0 0 0 8.8 20h6.4a2 2 0 0 0 2-1.8L18 7M10 11v5M14 11v5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  keep: '<path d="M7.5 4h9A1.5 1.5 0 0 1 18 5.5V20l-6-4-6 4V5.5A1.5 1.5 0 0 1 7.5 4Z"/>',
  quote: '<path stroke="none" fill="currentColor" d="M4 19c2-1.5 3.1-3.4 3-5.5A4 4 0 1 1 11 9c0 5-2.3 8.9-6.1 11.3Zm10 0c2-1.5 3.1-3.4 3-5.5A4 4 0 1 1 21 9c0 5-2.3 8.9-6.1 11.3Z"/>',
};
export const uiIcon = (name, cls = '') => `<svg class="ui-ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${LINES[name]}</svg>`;
// The most of a selection in a document that is quoted. More than that is a matter for the file itself.
const QUOTE_MOST = 50000;
// Never half of a character: one of a pair alone is not text, and a message that holds it can be refused.
export const quoteMost = (text) => String(text).slice(0, QUOTE_MOST).replace(/[\uD800-\uDBFF]$/, '');

// Whether a page in a preview may have this address opened in the browser now. The page says it was
// clicked, and it is not ours: the same address once in ten seconds, and three in that time, as for a
// page that goes elsewhere by itself (guardFrames in the main process).
const opened = [];
export function mayOpen(url, now = Date.now()) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
  while (opened.length && now - opened[0].at > 10000) opened.shift();
  if (opened.length >= 3 || opened.some((o) => o.url === url)) return false;
  opened.push({ url, at: now });
  return true;
}

export function quoteButton() {
  const button = document.createElement('button');
  button.className = 'ask-btn';
  button.innerHTML = `Reply${uiIcon('reply')}`;
  button.title = 'Reply to this';
  button.onmousedown = e => e.preventDefault(); // preserve the selection
  return button;
}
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


const FINDER = navigator.platform.startsWith('Mac') ? 'Show in Finder' : 'Show in folder';
// Kinds whose source is worth a separate view (code and text already are their source).
const HAS_SOURCE = new Set(['html', 'markdown', 'svg', 'mermaid', 'csv']);

// One isolated document viewer per group. Reading position belongs to its tab.
export function createViewer({ api, el, getTask, onAsk, open, toast, attempt, save, focus, primary, kept, keep, menu, copy, prefix = primary ? 'left-' : '' }) {
  let item = null;
  let id = null;
  let askBtn = null;
  let updatedTimer = null;
  let updatedRel = null;
  const current = () => item;
  const st = () => item;
  const isInline = it => it.rel.startsWith('__inline/');
  const $ = selector => el.querySelector(selector);
  const $$ = selector => [...el.querySelectorAll(selector)];
  let load = 0;
  let shown = null;   // the version

  // Chromium owns PDF scroll and zoom. Keep a small number of mounted PDF
  // viewers while switching tabs; discard them on close or workspace change.
  const pdfs = new Map();
  function show(tab, tabs) {
    for (const [t, f] of pdfs) {
      if (!tabs.includes(t)) { f.remove(); pdfs.delete(t); }
    }
    if (tab === item && tab?.scope === id && !tab?.detached && (tab?.v || null) === shown) return;
    hideAsk();
    const previous = $('.pv-frame iframe[id]');
    if (previous && item?.kind === 'pdf' && tabs.includes(item) && !previous.classList.contains('loading')) {
      previous.removeAttribute('id');
      previous.hidden = true;
      pdfs.set(item, previous);
      if (pdfs.size > 3) {
        const oldest = pdfs.keys().next().value;
        pdfs.get(oldest).remove();
        pdfs.delete(oldest);
      }
    }
    item = tab;
    id = item?.scope;
    updatedRel = null;
    if (!item) {
      for (const frame of $$('.pv-frame iframe:not([hidden])')) frame.remove();
      if (!pdfs.size) el.replaceChildren();
      else { $('.pv-bar').replaceChildren(); $('.pv-note').hidden = true; }
      return;
    }
    if (!el.childElementCount) el.innerHTML = `
      <div class="pv">
        <div class="pv-bar" id="${prefix}pv-bar"></div>
        <div class="pv-note" hidden></div>
        <div class="pv-frame"></div>
      </div>`;
    item.scroll ||= {};
    render();
    loadVersions();
  }

  function render() {
    shown = item.v || null;
    renderBar();
    showFrame();
    save();
  }

  function changed() {
    if (!item) return;
    if (!item.v) {
      item.bust = Date.now();
      showFrame();
      showUpdated();
    }
    loadVersions();
  }

  async function loadVersions() {
    const target = item;
    const seq = ++load;
    if (!target || target.detached || isInline(target) || isUpload(target.rel) || id.startsWith('project-') || id.startsWith('linked-')) return;
    const versions = await api.preview.versions(id, target.rel).catch(() => []);
    if (item === target && seq === load) { item.versions = versions; renderBar(); }
  }

  function showUpdated() {
    const pill = $('.pv-updated');
    if (!pill) return;
    pill.classList.add('show');
    updatedRel = st().cur;
    clearTimeout(updatedTimer);
    updatedTimer = setTimeout(() => { updatedRel = null; $('.pv-updated')?.classList.remove('show'); }, 2400);
  }

  function renderBar() {
    const bar = $('.pv-bar');
    const it = current();
    if (!bar || !it) return;
    const s = st();
    const t = getTask(id);
    const vs = s.versions || [];
    const latest = vs[vs.length - 1];
    const onDisk = !isInline(it) && !id.startsWith('linked-') && t && !t.missing;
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
      ${onDisk && keep && !isUpload(it.rel) ? `<button class="icon-btn pv-keep" data-keep aria-pressed="${!!kept(it)}" title="${kept(it) ? 'In Artifacts. Click to remove' : 'Add to Artifacts'}" aria-label="Keep in Artifacts">${uiIcon('keep')}</button>` : ''}
      ${it.kind === 'image' ? `<button class="icon-btn" data-copy title="Copy image" aria-label="Copy image">${uiIcon('copy')}</button>` : ''}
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
    $$('[data-ver]').forEach((b) => { b.onclick = () => { const n = Number(b.dataset.ver); s.v = n === latest.n && !t?.missing ? null : n; render(); }; });
    $('[data-reload]').onclick = () => { s.bust = Date.now(); render(); };
    $('[data-pdf]').onclick = async () => {
      closeMenus();
      const p = await attempt(() => api.preview.exportPdf(id, it.rel, s.v));
      if (p) toast(`Saved ${p.split('/').pop()}`);
    };
    if ($('[data-copy]')) $('[data-copy]').onclick = copyShown;
    if ($('[data-keep]')) $('[data-keep]').onclick = () => keep(it);
    if (onDisk) {
      $('[data-ext]').onclick = () => api.openPath(fileOnDisk(t, it.rel));
      $('[data-reveal]').onclick = () => { closeMenus(); api.reveal(fileOnDisk(t, it.rel)); };
    }
    const note = $('.pv-note');
    note.hidden = !s.v;
    if (t?.missing) {
      note.hidden = false;
      note.textContent = 'Original file missing. Showing a saved version.';
    } else if (s.v) {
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
    // Two sessions can independently read the same project URL at different positions.
    const visible = $('.pv-frame iframe[id]');
    if (visible?.dataset.url === url && visible.reader === it) return;
    hideAsk();
    for (const f of $$('.pv-frame iframe')) { f.removeAttribute('id'); if (f.classList.contains('loading')) f.remove(); }
    const cached = pdfs.get(it);
    if (cached) {
      pdfs.delete(it);
      if (cached.dataset.url === url) {
        for (const f of box.querySelectorAll('iframe:not([hidden])')) f.remove();
        cached.id = prefix + 'pv-iframe';
        cached.hidden = false;
        box.classList.remove('busy');
        return;
      }
      cached.remove();
    }
    const frame = document.createElement('iframe');
    frame.reader = it;
    frame.id = prefix + 'pv-iframe';
    frame.onfocus = focus;
    frame.title = it.title || it.rel;
    frame.dataset.url = url;
    frame.dataset.place = `${it.rel}|${s.source ? 'code' : 'preview'}`;
    // Pages the agent wrote expect a white canvas; Olympus's own viewer follows the theme.
    frame.className = `loading ${it.kind === 'html' && !s.source ? 'page' : ''}`;
    // PDFs need Chromium's viewer, which sandboxed frames cannot load; they run no page scripts anyway.
    // No windows of its own (allow-popups): Chromium here opens one for any page that asks, click or not,
    // and the main process cannot tell which frame asked. The page asks Olympus instead ('external' below).
    if (it.kind !== 'pdf' || s.source) frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-modals allow-forms allow-downloads');
    const ready = () => {
      if (!frame.id || !frame.isConnected || !frame.classList.contains('loading')) return;
      const at = s.scroll[frame.dataset.place];
      if (at) frame.contentWindow?.postMessage({ olympus: 'restore', ...at }, '*');
      setTimeout(() => {
        frame.classList.remove('loading');
        box.classList.remove('busy');
        setTimeout(() => { for (const f of box.querySelectorAll('iframe')) if (f !== frame && !f.id && !f.hidden) f.remove(); }, 200);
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

  // ---------- messages from preview frames ----------

  const copyShown = () => copy({ id, rel: item.rel, v: item.v });

  function hideAsk() { if (askBtn) { askBtn.remove(); askBtn = null; } }

  window.addEventListener('message', (e) => {
    const frame = $('.pv-frame iframe[id]');
    if (!frame || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    if (e.data.olympus === 'scroll') {
      const { x, y } = e.data;
      if (Number.isFinite(x) && Number.isFinite(y) && !frame.classList.contains('loading')) { st().scroll[frame.dataset.place] = { x, y }; save(); }
    } else if (e.data.olympus === 'selection') {
      hideAsk();
      // A page in the frame is not ours: it is held to the same length here (bridge.js).
      const all = String(e.data.text || '');
      const text = quoteMost(all).trim();
      const cut = !!e.data.cut || all.length > QUOTE_MOST;
      if (!onAsk || !text || !e.data.rect) return;
      const fr = frame.getBoundingClientRect();
      const r = e.data.rect;
      if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || !fr.width || !fr.height) return;
      askBtn = quoteButton();
      // Where it is on screen, for the reply box. The page scrolls on its own, so this is where it was.
      const at = { left: fr.left + r.x, top: fr.top + r.y, right: fr.left + r.x + r.w, bottom: fr.top + r.y + r.h };
      askBtn.onclick = () => {
        const it = current();
        hideAsk();
        onAsk(text, it, at);
        if (cut) toast(`Only the first ${QUOTE_MOST.toLocaleString('en-US')} characters are quoted`);
      };
      document.body.appendChild(askBtn);
      const { width, height } = askBtn.getBoundingClientRect();
      const left = fr.left + r.x + (r.w - width) / 2;
      const top = fr.top + r.y - height - 8;
      askBtn.style.left = `${Math.max(fr.left + 8, Math.min(fr.right - width - 8, left))}px`;
      askBtn.style.top = `${top >= fr.top ? top : Math.min(fr.bottom - height, fr.top + r.y + r.h + 8)}px`;
    } else if (e.data.olympus === 'copy-image') {
      if (item.kind === 'image') copyShown();
    } else if (e.data.olympus === 'image-menu') {
      if (item.kind !== 'image' || !Number.isFinite(e.data.x) || !Number.isFinite(e.data.y)) return;
      const at = frame.getBoundingClientRect();
      menu({ preventDefault() {}, clientX: at.left + e.data.x, clientY: at.top + e.data.y }, [['Copy image', copyShown]]);
    } else if (e.data.olympus === 'open' && typeof e.data.url === 'string') {
      let u;
      try { u = new URL(e.data.url); } catch { return; }
      if (u.protocol !== `${SCHEME}:` || u.hostname !== id) return;
      if (id.startsWith('linked-')) return toast('Only this file was approved for preview.');
      let rel;
      try { rel = decodeURIComponent(u.pathname.replace(/^\/(__view\/)?/, '')); } catch { return; }
      if (rel.split('/').some(x => !x || x === '..' || x === '.')) return;
      const kind = kindOf(rel);
      if (kind) open({ rel, kind, title: fileName(rel) });
      else toast('Open this file from Files.');
    } else if (e.data.olympus === 'external') {
      // A link, a button or a form of the page that leads to a site (bridge.js). Only for the page you
      // are in: one you never clicked in opens nothing, whatever it says.
      if (document.activeElement === frame && mayOpen(e.data.url)) window.open(e.data.url, '_blank');
    }
  });
  document.addEventListener('mousedown', (e) => { if (askBtn && !askBtn.contains(e.target)) hideAsk(); });

  // Whether the file is in Artifacts may have changed, and with it which versions there are.
  const refreshBar = () => { if (item) { renderBar(); loadVersions(); } };

  return { show, changed, refreshBar };
}

function agoText(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString();
}

// What a fenced block in a reply can be shown as: 'html', 'svg', 'mermaid' or null.
export function blockKind(lang, code) {
  if (lang === 'html' || lang === 'htm' || (!lang && /^\s*(<!doctype html|<html[\s>])/i.test(code))) return 'html';
  if (lang === 'svg' || ((lang === 'xml' || !lang) && /^\s*<svg[\s>]/i.test(code))) return 'svg';
  return lang === 'mermaid' || lang === 'mmd' ? 'mermaid' : null;
}

export function blockTitle(kind, code, fallback = { html: 'Web page', svg: 'Image', mermaid: 'Diagram' }[kind]) {
  const t = code.match(/<title>([^<]{1,80})<\/title>/i)?.[1] || code.match(/<h1[^>]*>([^<]{1,80})</i)?.[1];
  return t ? t.trim() : fallback;
}

// Web pages in a reply, substantial ones only.
export function pageBlocks(text) {
  return [...String(text || '').matchAll(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g)]
    .filter(([, lang, code]) => blockKind(lang.toLowerCase(), code) === 'html' && code.trim().length > 40)
    .map(([, , code]) => ({ kind: 'html', code, title: blockTitle('html', code) }));
}
