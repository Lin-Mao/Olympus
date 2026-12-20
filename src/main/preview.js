// The olympus-preview:// protocol: renders what a conversation produces inside an isolated frame.
//
//   olympus-preview://<conversation id>/<path>?v=<n>    a file in the conversation's folder (or version n of it)
//   olympus-preview://<conversation id>/__view/<path>    a viewer page for Markdown, code, CSV, images, Mermaid
//   olympus-preview://<conversation id>/__inline/<name>  a preview made from a code block in a reply
//   olympus-preview://lib/<file>                         offline renderers (marked, KaTeX, highlight.js, Mermaid)
//
// Each conversation is its own origin, so a page one conversation made cannot read another's files.
// Pages may load scripts and styles from a few public CDNs (as Claude artifacts can) but cannot send
// data anywhere: fetch/XHR only reach their own folder, and images, frames and forms stay local.
const { protocol, BrowserWindow, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { Readable } = require('node:stream');
const { kindOf, resolveInside } = require('./artifacts');

const { previewRoot } = require('./workspace-files');
const SCHEME = 'olympus-preview';
const ROOT = path.join(__dirname, '..', '..');
const NM = path.join(ROOT, 'node_modules');
const MAX_TEXT = 5 * 1024 * 1024;

const LIBS = {
  'marked.js': path.join(NM, 'marked/lib/marked.umd.js'),
  'mermaid.js': path.join(NM, 'mermaid/dist/mermaid.min.js'),
  'hljs.js': path.join(NM, '@highlightjs/cdn-assets/highlight.min.js'),
  'hljs.css': path.join(NM, '@highlightjs/cdn-assets/styles/github.min.css'),
  'hljs-dark.css': path.join(NM, '@highlightjs/cdn-assets/styles/github-dark.min.css'),
  'viewer.js': path.join(ROOT, 'src/preview/viewer.js'),
  'viewer.css': path.join(ROOT, 'src/preview/viewer.css'),
  'diagram-theme.js': path.join(ROOT, 'src/preview/diagram-theme.js'),
  'diagram.html': path.join(ROOT, 'src/preview/diagram.html'),
  'diagram.js': path.join(ROOT, 'src/preview/diagram.js'),
  'bridge.js': path.join(ROOT, 'src/preview/bridge.js'),
};
const KATEX_DIR = path.join(NM, 'katex/dist');

const CDNS = 'https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://esm.sh https://cdn.tailwindcss.com https://cdn.plot.ly https://d3js.org';
const LIB = `${SCHEME}://lib`;
const CSP = [
  "default-src 'self'",
  `script-src 'self' ${LIB} 'unsafe-inline' 'unsafe-eval' blob: ${CDNS}`,
  `style-src 'self' ${LIB} 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
  `font-src 'self' ${LIB} data: ${CDNS} https://fonts.gstatic.com`,
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};
const typeOf = (p) => TYPES[path.extname(p).toLowerCase()] || 'text/plain; charset=utf-8';

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function registerScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);
}

function reply(body, type, extra = {}) {
  return new Response(body, { headers: { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': CSP, ...extra } });
}
const notFound = (msg = 'Not found') => new Response(msg, { status: 404, headers: { 'content-type': 'text/plain' } });

// Let pages report text selections to Olympus for Quote. First thing in the page, after its doctype,
// so that the page cannot leave the preview before the bridge is there (see bridge.js).
// What may stand before the doctype is skipped in one pass: a pattern for it took exponential time on a
// page that starts with many comments, and the preview is served in the main process.
function withBridge(html) {
  const tag = `<script src="${LIB}/bridge.js"></script>`;
  let i = 0;
  for (;;) {
    while (i < html.length && /[\s\uFEFF]/.test(html[i])) i++;
    const close = html.startsWith('<!--', i) ? '-->' : html.startsWith('<?', i) ? '>' : null;   // a comment, an XML declaration
    const end = close ? html.indexOf(close, i + 2) : -1;
    if (end < 0) break;
    i = end + close.length;
  }
  const doctype = /^<!doctype[^>]*>/i.exec(html.slice(i, i + 1024));
  // No doctype: the page is in quirks mode anyway. A byte order mark stays first: after the script it
  // would be text of the page, an empty line at its top with the rest of the head below it.
  const at = doctype ? i + doctype[0].length : html.charCodeAt(0) === 0xFEFF ? 1 : 0;
  return html.slice(0, at) + tag + html.slice(at);
}

// Viewer pages follow the app's theme inside the pane. On their own (PDF export) they stay light.
const THEME = `(() => {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let on = null;
  const apply = () => {
    const now = window.parent !== window && dark.matches;
    if (now === on) return;
    if (on !== null && document.querySelector('.mermaid')) { on = now; location.reload(); return; }   // diagrams are drawn in their colors
    on = now;
    document.documentElement.classList.toggle('dark', on);
    const hl = document.getElementById('hl-dark');
    if (hl) hl.media = on ? 'all' : 'not all';
  };
  apply();
  dark.addEventListener('change', apply);
  // Chromium can hold that event back in a frame that is not drawing, so the pane says it too.
  window.addEventListener('message', (e) => { if (e.source === window.parent && e.data && e.data.olympus === 'theme') apply(); });
})();`;

function viewerPage(id, rel, kind, file, v) {
  const name = rel.split('/').pop();
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '';
  // Relative links in Markdown (images, other files) resolve against the file's folder.
  const base = rel.startsWith('__inline/') ? `${SCHEME}://${id}/` : rel.startsWith('__uploads/') ? `${SCHEME}://${id}/__uploads/` : `${SCHEME}://${id}/${dir.split('/').map(encodeURIComponent).join('/')}`;
  const src = { kind, name, url: `${SCHEME}://${id}/${rel.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${v}` : ''}` };
  if (!['image', 'pdf'].includes(kind)) {
    const st = fs.statSync(file);
    src.truncated = st.size > MAX_TEXT;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(st.size, MAX_TEXT));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    // Without the byte order mark some editors and Excel put first: it is not text. With it a first
    // heading was no heading, and the first name of a table kept its quotes.
    src.text = buf.toString('utf8').replace(/^\uFEFF/, '');
  }
  const json = JSON.stringify(src).replace(/</g, '\\u003c');
  const libs = {
    markdown: ['marked.js', 'hljs.js', 'diagram-theme.js'],
    mermaid: ['diagram-theme.js'],
    code: ['hljs.js'],
    text: [],
  }[kind] || [];
  const css = (kind === 'markdown' ? `<link rel="stylesheet" href="${LIB}/katex/katex.min.css">` : '')
    + (['markdown', 'code'].includes(kind) ? `<link rel="stylesheet" href="${LIB}/hljs.css"><link rel="stylesheet" href="${LIB}/hljs-dark.css" id="hl-dark" media="not all">` : '');
  const katex = kind === 'markdown' ? `<script src="${LIB}/katex/katex.min.js"></script>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)}</title><base href="${esc(base)}">
${css}<link rel="stylesheet" href="${LIB}/viewer.css">
<script>${THEME}</script></head>
<body class="kind-${kind}"><main id="root"></main>
<script type="application/json" id="olympus-src">${json}</script>
${libs.map((l) => `<script src="${LIB}/${l}"></script>`).join('')}${katex}
<script src="${LIB}/viewer.js"></script><script src="${LIB}/bridge.js"></script></body></html>`;
}

// The file a preview shows, or null when it is not one this conversation may show.
function fileOf({ tasks, artifacts }, id, rel, v) {
  const task = previewRoot(tasks, id, rel);
  if (!task) return null;
  if (task.project) return v ? null : resolveInside(task.cwd, rel);
  if (rel.startsWith('__inline/')) return artifacts.inlinePath(id, rel.slice(9));
  if (rel.startsWith('__uploads/')) return task.uploadsDir ? resolveInside(task.uploadsDir, rel.slice(10)) : null;
  if (v) return artifacts.versionPath(id, rel, v);
  return task.gone ? null : resolveInside(task.cwd, rel);
}

// What is in a picture, for copying it.
async function imageBytes(stores, id, rel, v) {
  const file = kindOf(rel) === 'image' && fileOf(stores, id, rel, v);
  if (!file) throw new Error('This image is no longer available.');
  return fs.promises.readFile(file);
}

function register({ tasks, artifacts }) {
  protocol.handle(SCHEME, async (req) => {
    let u;
    try { u = new URL(req.url); } catch { return notFound(); }
    let pathname;
    try { pathname = decodeURIComponent(u.pathname).replace(/^\/+/, ''); } catch { return notFound(); }

    if (u.hostname === 'lib') {
      let file = LIBS[pathname];
      if (!file && pathname.startsWith('katex/')) {
        file = path.join(KATEX_DIR, pathname.slice(6));
        if (!file.startsWith(KATEX_DIR + path.sep)) file = null;
      }
      if (!file || !fs.existsSync(file)) return notFound();
      // Shared, read-only renderer files: any preview may load them (fonts need CORS).
      return reply(fs.readFileSync(file), typeOf(file), { 'cache-control': 'max-age=3600', 'access-control-allow-origin': '*' });
    }

    const id = u.hostname;
    const view = pathname.startsWith('__view/');
    const rel = view ? pathname.slice(7) : pathname;
    if (!previewRoot(tasks, id, rel)) return notFound('This folder is no longer available.');
    const v = u.searchParams.get('v');
    const file = fileOf({ tasks, artifacts }, id, rel, v);
    if (!file) return notFound(`${rel} is not in this conversation's folder.`);
    let st;
    try { st = fs.statSync(file); } catch { return notFound(); }
    if (st.isDirectory()) return notFound(`${rel} is a folder.`);

    const kind = view && u.searchParams.get('as') === 'code' ? 'code' : (kindOf(rel) || 'text');
    if (view) return reply(viewerPage(id, rel, kind, file, v), 'text/html; charset=utf-8');
    if (kind === 'html') return reply(withBridge(fs.readFileSync(file, 'utf8')), 'text/html; charset=utf-8');
    // Switching sessions can cancel a PDF or image mid-read. Pass Response a
    // cancellable Web stream directly so its async-iterator adapter cannot
    // close the response a second time after the frame has been discarded.
    const body = Readable.toWeb(fs.createReadStream(file), { strategy: { highWaterMark: 1 } });
    // The type of the name that was asked for, as the kind is, not of the file a link leads to: a page
    // under the name of a PDF would be drawn as a page, in the frame of a PDF, which has none of the limits.
    return reply(body, typeOf(rel), { 'content-length': String(st.size) });
  });
}

// The URL that shows `rel` best: HTML and PDF directly, everything else in a viewer page.
function previewUrl(id, rel, kind, v) {
  const p = rel.split('/').map(encodeURIComponent).join('/');
  const q = v ? `?v=${v}` : '';
  return ['html', 'pdf'].includes(kind) ? `${SCHEME}://${id}/${p}${q}` : `${SCHEME}://${id}/__view/${p}${q}`;
}

// Keep preview frames inside the preview: web links open in the browser instead.
function guardFrames(wc, openExternal) {
  const opened = [];   // when links of previews were last opened in the browser
  wc.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    const url = e.url || '';
    if (/^(olympus-preview:|about:|chrome-extension:|blob:|data:)/.test(url)) return;
    e.preventDefault();
    // Only a page you clicked in: one that goes elsewhere by itself would open your browser again and again.
    if (!/^https?:\/\//i.test(url) || !wc.focusedFrame || wc.focusedFrame === wc.mainFrame) return;
    // Still a page that, once clicked in, keeps going elsewhere on a timer could. A person does not
    // open the same link twice in a few seconds, nor more than a few in ten.
    const now = Date.now();
    while (opened.length && now - opened[0].at > 10000) opened.shift();
    if (opened.length >= 3 || opened.some((o) => o.url === url)) return;
    opened.push({ url, at: now });
    openExternal(url);
  });
}

async function exportPdf(win, { tasks, artifacts }, id, rel, v) {
  const task = previewRoot(tasks, id, rel);
  if (!task) throw new Error('This conversation no longer exists.');
  if (task.gone && !v && !rel.startsWith('__uploads/') && !rel.startsWith('__inline/')) throw Error('Folder unavailable.');
  if (v && (task.project || !artifacts.versionPath(id, rel, v))) throw Error('Version unavailable.');
  const kind = kindOf(rel) || 'text';
  const base = rel.split('/').pop().replace(/\.[^.]+$/, '') || 'preview';
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(task.cwd, `${base}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return null;
  if (kind === 'pdf') {
    const src = task.project ? resolveInside(task.cwd, rel) : rel.startsWith('__inline/') ? null : rel.startsWith('__uploads/') ? resolveInside(task.uploadsDir, rel.slice(10))
      : (v ? artifacts.versionPath(id, rel, v) : resolveInside(task.cwd, rel));
    if (!src) throw new Error('File not found.');
    fs.copyFileSync(src, r.filePath);
    return r.filePath;
  }
  // The page is the agent's, here in a window of its own: no windows of its own, no dialogs, no going
  // elsewhere, no sound, and not for ever. A page that opened a window would put it in front of you.
  const w = new BrowserWindow({
    show: false, width: 1100, height: 1400, focusable: false, skipTaskbar: true,
    webPreferences: { sandbox: true, contextIsolation: true, disableDialogs: true },
  });
  let timer;
  try {
    w.webContents.setAudioMuted(true);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const url = previewUrl(id, rel, kind, v);
    w.webContents.on('will-navigate', (e) => { if (e.url !== url) e.preventDefault(); });
    guardFrames(w.webContents, () => {});
    const work = async () => {
      await w.loadURL(url);
      await new Promise((res) => setTimeout(res, 1500)); // let scripts, math and diagrams finish
      return w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
    };
    const data = await Promise.race([work(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('The page took too long to turn into a PDF.')), 60000);
    })]);
    fs.writeFileSync(r.filePath, data);
  } finally {
    clearTimeout(timer);
    w.destroy();
  }
  return r.filePath;
}

module.exports = { withBridge, SCHEME, CSP, registerScheme, register, previewUrl, guardFrames, exportPdf, imageBytes };
