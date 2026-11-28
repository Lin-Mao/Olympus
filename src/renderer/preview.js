// The pane to the right of a conversation: a live preview of what the agent made (with version
// history), and the conversation's files and progress. Each conversation remembers what it had open.
import { esc } from './md.js';

const SCHEME = 'agora-preview';
const KIND_BY_EXT = {
  html: 'html', htm: 'html', md: 'markdown', markdown: 'markdown', svg: 'svg', mmd: 'mermaid', mermaid: 'mermaid', pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', csv: 'csv', tsv: 'csv',
  txt: 'text', log: 'text',
};
const CODE_EXT = /\.(json|jsonl|ya?ml|toml|xml|py|m?js|cjs|tsx?|jsx|css|scss|sh|bash|zsh|sql|c|h|cc|cpp|hpp|cuh?|java|kt|go|rs|rb|php|swift|r|jl|lua|pl|scala|tex|bib|sty|cls|ipynb|ini|cfg|rst)$/i;
export function kindOf(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return KIND_BY_EXT[ext] || (CODE_EXT.test(name) ? 'code' : null);
}
const ICON = { html: '◧', markdown: '¶', svg: '◇', mermaid: '⧉', pdf: '▤', image: '▣', csv: '▦', code: '‹›', text: '≡' };
export const kindIcon = (k) => ICON[k] || '□';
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
  return `${SCHEME}://${id}/${direct ? '' : '__view/'}${p}${qs}`;
}

export function createSide({ api, el, resizer, getTask, getTodo, onAsk, toast, attempt }) {
  const convs = new Map();   // conversation id -> { visible, tab, items: [{ rel, kind, title }], cur, v, versions, source, wide }
  let id = null;
  let width = Number(localStorage.getItem('agora.sideWidth')) || 520;
  let filesTimer = null;
  let askBtn = null;

  const st = () => {
    if (!convs.has(id)) convs.set(id, { visible: false, tab: 'preview', items: [], cur: null, v: null, versions: [], source: false });
    return convs.get(id);
  };
  const current = () => { const s = st(); return s.items.find((i) => i.rel === s.cur) || null; };

  function applyLayout() {
    const s = id ? st() : null;
    const show = !!(s && s.visible);
    el.classList.toggle('open', show);
    resizer.classList.toggle('open', show);
    el.style.width = show ? `${s.wide ? Math.max(width, Math.round(window.innerWidth * 0.55)) : width}px` : '0px';
    document.dispatchEvent(new CustomEvent('agora:side', { detail: { open: show } }));
  }

  function setConversation(newId) {
    // Header re-renders call this with the same id; keep the frame (and its scroll) as it is.
    if (newId === id && (el.innerHTML || !newId)) return;
    id = newId;
    hideAsk();
    if (!id) { el.innerHTML = ''; applyLayout(); return; }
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
    s.cur = item.rel;
    s.v = null;
    s.source = false;
    s.tab = 'preview';
    s.visible = true;
    s.bust = Date.now();
    s.versions = [];
    render();
    if (!item.rel.startsWith('__inline/')) {
      const forId = id;
      const versions = await api.preview.versions(forId, item.rel).catch(() => []);
      if (id === forId && st().cur === item.rel) { st().versions = versions; renderBar(); }
    }
    if (auto) el.classList.add('flash'), setTimeout(() => el.classList.remove('flash'), 700);
  }

  // The agent changed a file: reload it if it is showing at its latest version.
  function changed(rel) {
    if (!id) return;
    const s = st();
    if (s.cur === rel && s.tab === 'preview' && !s.v) {
      s.bust = Date.now();
      api.preview.versions(id, rel).then((v) => { s.versions = v; render(); }).catch(() => render());
    }
    if (s.tab === 'files') renderFiles();
  }

  function render() {
    if (!id) return;
    const s = st();
    applyLayout();
    if (!s.visible) { el.innerHTML = ''; return; }
    const it = current();
    el.innerHTML = `
      <div class="side-head">
        <div class="seg side-tabs">
          <button data-tab="preview" class="${s.tab === 'preview' ? 'active' : ''}">Preview</button>
          <button data-tab="files" class="${s.tab === 'files' ? 'active' : ''}">Files</button>
        </div>
        ${s.tab === 'preview' && s.items.length > 1 ? `<select class="pv-pick" title="Open previews">${s.items.slice().reverse().map((i) => `<option value="${esc(i.rel)}" ${i.rel === s.cur ? 'selected' : ''}>${esc(i.title || i.rel)}</option>`).join('')}</select>` : '<span class="spacer"></span>'}
        <button class="icon-btn" data-wide title="${s.wide ? 'Narrower' : 'Wider'}">${s.wide ? '⇥' : '⇤'}</button>
        <button class="icon-btn" data-close title="Close pane">×</button>
      </div>
      <div class="side-body">${s.tab === 'files' ? '<div class="side-files" id="side-files"><div class="muted">…</div></div>' : it ? `
        <div class="pv-bar" id="pv-bar"></div>
        <div class="pv-frame"><iframe id="pv-iframe" title="${esc(it.title || it.rel)}"></iframe></div>`
        : '<div class="pv-empty"><p>Nothing to preview yet.</p><p class="muted">Web pages, documents, diagrams, PDFs, images and tables the agent makes open here. You can also pick a file in Files.</p></div>'}
      </div>`;
    $$('[data-tab]').forEach((b) => { b.onclick = () => { s.tab = b.dataset.tab; render(); }; });
    $('[data-close]').onclick = () => toggle(false);
    $('[data-wide]').onclick = () => { s.wide = !s.wide; applyLayout(); render(); };
    const pick = $('.pv-pick');
    if (pick) pick.onchange = () => { const i = s.items.find((x) => x.rel === pick.value); if (i) open(i); };
    if (s.tab === 'files') { renderFiles(); return; }
    if (!it) return;
    renderBar();
    const frame = $('#pv-iframe');
    // PDFs need Chromium's viewer, which sandboxed frames cannot load; they run no page scripts anyway.
    if (it.kind !== 'pdf' || s.source) frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-modals allow-forms allow-downloads');
    frame.src = urlFor(id, it.rel, it.kind, { v: s.v, source: s.source, bust: s.bust });
  }

  function renderBar() {
    const bar = $('#pv-bar');
    const it = current();
    if (!bar || !it) return;
    const s = st();
    const t = getTask(id);
    const vs = s.versions || [];
    const idx = s.v ? vs.findIndex((x) => x.n === s.v) : vs.length - 1;
    const inline = it.rel.startsWith('__inline/');
    const canSource = !['pdf', 'image'].includes(it.kind);
    bar.innerHTML = `
      <span class="pv-ico">${kindIcon(it.kind)}</span>
      <span class="pv-name" title="${esc(inline ? it.title : it.rel)}">${esc(inline ? it.title || kindLabel(it.kind) : it.rel)}</span>
      ${vs.length > 1 ? `<span class="pv-ver">
        <button class="icon-btn" data-ver="-1" ${idx <= 0 ? 'disabled' : ''} title="Earlier version">‹</button>
        <span title="${idx >= 0 ? new Date(vs[idx].t).toLocaleString() : ''}">v${idx >= 0 ? vs[idx].n : '?'}${s.v ? ` of ${vs[vs.length - 1].n}` : ' · latest'}</span>
        <button class="icon-btn" data-ver="1" ${!s.v ? 'disabled' : ''} title="Later version">›</button>
      </span>` : ''}
      <span class="spacer"></span>
      ${canSource ? `<button class="btn small ${s.source ? 'on' : ''}" data-source title="Show the source">${s.source ? 'Preview' : 'Source'}</button>` : ''}
      <button class="icon-btn" data-reload title="Reload">↻</button>
      <button class="icon-btn" data-pdf title="Export as PDF">⤓</button>
      ${!inline && t ? '<button class="icon-btn" data-ext title="Open in its default app">↗</button>' : ''}`;
    $$('[data-ver]', bar).forEach((b) => {
      b.onclick = () => {
        const ni = idx + Number(b.dataset.ver);
        if (ni < 0 || ni >= vs.length) return;
        s.v = ni === vs.length - 1 ? null : vs[ni].n;
        render();
      };
    });
    const src = $('[data-source]', bar);
    if (src) src.onclick = () => { s.source = !s.source; render(); };
    $('[data-reload]', bar).onclick = () => { s.bust = Date.now(); render(); };
    $('[data-pdf]', bar).onclick = async () => {
      const p = await attempt(() => api.preview.exportPdf(id, it.rel, s.v));
      if (p) toast(`Saved ${p.split('/').pop()}`);
    };
    const ext = $('[data-ext]', bar);
    if (ext) ext.onclick = () => api.openPath(`${t.cwd}/${it.rel}`);
  }

  async function renderFiles() {
    const box = $('#side-files');
    if (!box) return;
    const forId = id;
    const t = getTask(id);
    const files = await api.tasks.files(id).catch(() => []);
    if (id !== forId || !$('#side-files')) return;
    const todo = getTodo(id);
    const done = todo ? todo.filter((i) => i.done).length : 0;
    box.innerHTML = `
      ${todo && todo.length ? `<section><h3>Progress <span class="muted">${done}/${todo.length}</span></h3><ul class="todo">${todo.map((i) => `<li class="${i.done ? 'done' : i.active ? 'active' : ''}">${esc(i.text)}</li>`).join('')}</ul></section>` : ''}
      <section>
        <h3>Files ${t ? '<button class="btn small ghost" data-folder>Open folder</button>' : ''}</h3>
        ${files.length ? files.slice(0, 300).map((f) => `
          <div class="file" data-rel="${esc(f.rel)}" data-kind="${f.kind || ''}" data-path="${esc(f.path)}" title="${esc(f.rel)}">
            <span class="ficon">${f.kind ? kindIcon(f.kind) : '·'}</span>
            <span class="name">${esc(f.rel)}</span>${f.newer ? '<span class="new" title="Made or changed in this conversation"></span>' : ''}<span class="size">${bytesText(f.size)}</span>
            <button class="reveal" title="Show in Finder">↗</button>
          </div>`).join('') : '<div class="muted small">No files yet. Attach files, or switch to Cowork and ask for a deliverable.</div>'}
      </section>`;
    const folder = $('[data-folder]', box);
    if (folder) folder.onclick = () => api.openPath(t.cwd);
    $$('.file', box).forEach((f) => {
      f.onclick = (e) => {
        if (e.target.classList.contains('reveal')) return api.reveal(f.dataset.path);
        if (f.dataset.kind) open({ rel: f.dataset.rel, kind: f.dataset.kind, title: f.dataset.rel.split('/').pop() });
        else api.openPath(f.dataset.path);
      };
    });
    clearTimeout(filesTimer);
    const busy = t && ['running', 'waiting', 'queued', 'stopping'].includes(t.status);
    if (busy) filesTimer = setTimeout(() => { if (id === forId && st().tab === 'files') renderFiles(); }, 3000);
  }

  // ---------- messages from preview frames ----------

  function hideAsk() { if (askBtn) { askBtn.remove(); askBtn = null; } }

  window.addEventListener('message', (e) => {
    const frame = $('#pv-iframe');
    if (!frame || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    if (e.data.agora === 'selection') {
      hideAsk();
      const text = String(e.data.text || '').trim();
      if (!text || !e.data.rect) return;
      const fr = frame.getBoundingClientRect();
      const r = e.data.rect;
      askBtn = document.createElement('button');
      askBtn.className = 'ask-btn';
      askBtn.textContent = 'Ask about this';
      askBtn.style.left = `${Math.min(fr.right - 130, Math.max(fr.left + 8, fr.left + r.x + r.w / 2 - 60))}px`;
      askBtn.style.top = `${Math.max(fr.top + 4, fr.top + r.y - 36)}px`;
      askBtn.onmousedown = (ev) => ev.preventDefault();
      askBtn.onclick = () => { const it = current(); hideAsk(); onAsk(text, it); };
      document.body.appendChild(askBtn);
    } else if (e.data.agora === 'open' && typeof e.data.url === 'string') {
      let u;
      try { u = new URL(e.data.url); } catch { return; }
      if (u.protocol !== `${SCHEME}:` || u.hostname !== id) return;
      const rel = decodeURIComponent(u.pathname.replace(/^\/(__view\/)?/, ''));
      const kind = kindOf(rel);
      if (kind) open({ rel, kind, title: rel.split('/').pop() });
      else { const t = getTask(id); if (t) api.openPath(`${t.cwd}/${rel}`); }
    }
  });
  document.addEventListener('mousedown', (e) => { if (askBtn && e.target !== askBtn) hideAsk(); });

  // ---------- resize ----------
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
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
      localStorage.setItem('agora.sideWidth', String(width));
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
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
