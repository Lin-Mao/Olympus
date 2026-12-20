// Small pictures of the files a conversation makes, for the cards in its replies.
//
// PDFs and images come from macOS Quick Look. Everything else is drawn once in a hidden window that
// is never shown: the page sits in the same kind of sandboxed frame as in the preview pane, with no
// pop-ups, dialogs, downloads or way out. Kept in tasks/<id>/thumbs/, so deleting the conversation
// deletes them.
const { BrowserWindow, nativeImage, nativeTheme } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { kindOf, resolveInside } = require('./artifacts');
const { previewUrl, guardFrames } = require('./preview');
const { previewRoot } = require('./workspace-files');

const WIDTH = 320;                        // twice as wide as it shows, for Retina screens
const PAGE = { width: 1000, height: 590 };
const SHEET = { width: 680, height: 401 };  // documents: closer, they are mostly text
const SETTLE = { html: 1200 };            // charts draw themselves after the page has loaded
const TIMEOUT = 10000;

const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

class Thumbs {
  constructor({ tasks, artifacts }) {
    Object.assign(this, { tasks, artifacts });
    this.busy = new Map();          // picture file -> promise
    this.line = Promise.resolve();  // one hidden window at a time
  }

  // The file to draw: a saved version, a page from a reply, or the file as it is now.
  source(id, rel, v) {
    const root = previewRoot(this.tasks, id, rel);
    if (!root || root.project) return null;
    if (rel.startsWith('__inline/')) return this.artifacts.inlinePath(id, rel.slice(9));
    if (v) return this.artifacts.versionPath(id, rel, v);
    return root.gone ? null : resolveInside(root.cwd, rel);
  }

  // A data: URL, or null when there is nothing to show.
  async get(id, rel, v) {
    const kind = kindOf(rel);
    let file = kind && this.source(id, rel, v);
    if (!file) return null;
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    const dark = nativeTheme.shouldUseDarkColors;
    const key = crypto.createHash('sha256').update(JSON.stringify([rel, file, st.size, st.mtimeMs, dark])).digest('hex').slice(0, 24);
    const dir = path.join(this.artifacts.tasksDir, id, 'thumbs');
    const out = path.join(dir, `${key}.jpg`);
    if (!fs.existsSync(out)) {
      if (!this.busy.has(out)) {
        const job = this.draw(id, rel, kind, v, file).then((image) => {
          // The conversation can be deleted meanwhile; do not bring its folder back.
          if (!image || !fs.existsSync(path.dirname(dir))) return;
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(out, image.resize({ width: WIDTH, quality: 'best' }).toJPEG(84));
          prune(dir);
        }).finally(() => this.busy.delete(out));
        this.busy.set(out, job);
      }
      try { await this.busy.get(out); } catch (err) { console.error('thumbnail:', err.message); return null; }
    }
    try { return `data:image/jpeg;base64,${fs.readFileSync(out).toString('base64')}`; } catch { return null; }
  }

  async draw(id, rel, kind, v, file) {
    if (kind === 'pdf' || kind === 'image') {
      const image = await nativeImage.createThumbnailFromPath(file, { width: WIDTH * 2, height: WIDTH * 2 });
      return image.isEmpty() ? null : image;
    }
    // Pages are drawn one after another, a second or two each. By its turn the conversation may be gone,
    // and the window waiting for this picture holds on to that conversation until it gets an answer.
    const job = this.line.then(() => (this.source(id, rel, v) === file && fs.existsSync(file)
      ? capture(previewUrl(id, rel, kind, v), kind === 'html' ? PAGE : SHEET, SETTLE[kind] || 800) : null));
    this.line = job.catch(() => {});
    return job;
  }
}

// A file changed again and again gets a new picture each time: keep the newest ones of a conversation.
const KEEP = 200;
function prune(dir) {
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.jpg')); } catch { return; }
  if (names.length <= KEEP) return;
  const aged = names.map((n) => { try { return [n, fs.statSync(path.join(dir, n)).mtimeMs]; } catch { return [n, 0]; } }).sort((a, b) => a[1] - b[1]);
  for (const [n] of aged.slice(0, aged.length - KEEP)) fs.rmSync(path.join(dir, n), { force: true });
}

async function capture(url, size, settle) {
  const w = new BrowserWindow({
    show: false, useContentSize: true, frame: false, skipTaskbar: true, focusable: false, ...size,
    webPreferences: { sandbox: true, contextIsolation: true, disableDialogs: true, backgroundThrottling: false },
  });
  let timer;
  try {
    w.webContents.setAudioMuted(true);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    guardFrames(w.webContents, () => {});
    const page = `<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style><iframe sandbox="allow-scripts allow-same-origin" src="${escAttr(url)}"></iframe>`;
    const work = async () => {
      await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
      await new Promise((r) => setTimeout(r, settle));
      const image = await w.webContents.capturePage(undefined, { stayHidden: true });
      return image.isEmpty() ? null : image;
    };
    return await Promise.race([work(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${url} took too long.`)), TIMEOUT); })]);
  } finally {
    clearTimeout(timer);
    w.destroy();
  }
}

module.exports = { Thumbs };
