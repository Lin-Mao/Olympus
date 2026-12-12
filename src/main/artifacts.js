// Files a conversation produces, and every version of them, so the preview pane can show the
// latest one and step back through earlier ones.
//
// Versions live next to the conversation record:
//   tasks/<id>/versions/index.json        { files: { "<rel path>": [{ n, t, size, hash, blob }] } }
//   tasks/<id>/versions/<hash><ext>        file contents (identical versions share a blob)
//   tasks/<id>/inline/<hash>.<ext>         previews made from code blocks in a reply
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('./files');

const KINDS = {
  '.html': 'html', '.htm': 'html',
  '.md': 'markdown', '.markdown': 'markdown',
  '.svg': 'svg',
  '.mmd': 'mermaid', '.mermaid': 'mermaid',
  '.pdf': 'pdf',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.bmp': 'image', '.ico': 'image',
  '.csv': 'csv', '.tsv': 'csv',
  '.json': 'code', '.jsonl': 'code', '.yaml': 'code', '.yml': 'code', '.toml': 'code', '.xml': 'code',
  '.py': 'code', '.js': 'code', '.mjs': 'code', '.cjs': 'code', '.ts': 'code', '.tsx': 'code', '.jsx': 'code',
  '.css': 'code', '.scss': 'code', '.sh': 'code', '.bash': 'code', '.zsh': 'code', '.sql': 'code',
  '.c': 'code', '.h': 'code', '.cc': 'code', '.cpp': 'code', '.hpp': 'code', '.cu': 'code', '.cuh': 'code',
  '.java': 'code', '.kt': 'code', '.go': 'code', '.rs': 'code', '.rb': 'code', '.php': 'code', '.swift': 'code',
  '.r': 'code', '.jl': 'code', '.lua': 'code', '.pl': 'code', '.scala': 'code', '.m': 'code',
  '.tex': 'code', '.bib': 'code', '.sty': 'code', '.cls': 'code', '.ipynb': 'code', '.ini': 'code', '.cfg': 'code',
  '.txt': 'text', '.log': 'text', '.rst': 'text',
};
const MAX_SNAPSHOT = 25 * 1024 * 1024;
const MAX_VERSIONS = 50;
const MAX_DATA = 1024 * 1024;          // logs, tables and code that a script wrote, rather than the agent
const MAX_TOTAL = 500 * 1024 * 1024;   // all versions of one session; the latest of each file always stays
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'attachments', 'venv', '.venv', 'dist', 'build', 'out', 'target']);

function kindOf(p) {
  return KINDS[path.extname(p || '').toLowerCase()] || null;
}
// These can be delivered and versioned, but only opened in the system app.
const isOffice = file => /\.(?:docx?|xlsx?|pptx?)$/i.test(file);

function real(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

// Resolve a path the agent reported (absolute or relative to cwd) to a path relative to cwd.
// Returns null for anything outside the folder.
function relInside(cwd, p) {
  if (!p) return null;
  const root = real(cwd);
  const abs = real(path.isAbsolute(p) ? p : path.join(cwd, p));
  if (!root || !abs) return null;
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

// Absolute path for a relative path, refusing anything that escapes the folder (.., symlinks).
function resolveInside(cwd, rel) {
  const root = real(cwd);
  if (!root || typeof rel !== 'string') return null;
  const abs = path.resolve(root, rel);
  const r = real(abs);
  if (!r) return null;
  const back = path.relative(root, r);
  if (back.startsWith('..') || path.isAbsolute(back)) return null;
  return r;
}

class ArtifactStore {
  constructor(tasksDir) { this.tasksDir = tasksDir; }

  // Documents in Artifacts keep their versions apart from any conversation (shelf.js).
  dir(id) {
    return id.startsWith('artifact-') ? path.join(path.dirname(this.tasksDir), 'artifacts', id, 'versions') : path.join(this.tasksDir, id, 'versions');
  }

  index(id) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir(id), 'index.json'), 'utf8')); } catch { return { files: {} }; }
  }

  writeIndex(id, idx) {
    fs.mkdirSync(this.dir(id), { recursive: true });
    writeFileAtomic(path.join(this.dir(id), 'index.json'), JSON.stringify(idx));
  }

  // Record the current contents of a file as a new version if it changed.
  // Returns { rel, kind, version, versions, size } for a new version, or null.
  // any: also files Olympus cannot preview, such as Word documents.
  snapshot(id, cwd, p, { any = false, byScript = false } = {}) {
    const rel = relInside(cwd, p);
    if (!rel) return null;
    const kind = kindOf(rel);
    if (!kind && !any && !isOffice(rel)) return null;
    const abs = resolveInside(cwd, rel);
    let st;
    try { st = fs.statSync(abs); } catch { return null; }
    if (!st.isFile() || st.size > MAX_SNAPSHOT) return null;
    if (byScript && st.size > MAX_DATA && ['code', 'text', 'csv'].includes(kind)) return null;
    const buf = fs.readFileSync(abs);
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
    const idx = this.index(id);
    const list = idx.files[rel] || (idx.files[rel] = []);
    if (list.length && list[list.length - 1].hash === hash) return null;
    const blob = hash + path.extname(rel).toLowerCase();
    fs.mkdirSync(this.dir(id), { recursive: true });
    const blobPath = path.join(this.dir(id), blob);
    if (!fs.existsSync(blobPath)) fs.writeFileSync(blobPath, buf);
    const n = (list.length ? list[list.length - 1].n : 0) + 1;
    list.push({ n, t: Date.now(), size: st.size, hash, blob });
    const dropped = list.length > MAX_VERSIONS ? list.splice(0, list.length - MAX_VERSIONS) : [];
    dropped.push(...this.overBudget(idx));
    this.writeIndex(id, idx);
    // The same contents can be another version, or another file's.
    const used = dropped.length && new Set(Object.values(idx.files).flat().map((v) => v.blob));
    for (const v of dropped) if (!used.has(v.blob)) fs.rmSync(path.join(this.dir(id), v.blob), { force: true });
    return { rel, kind, version: n, versions: list.length, size: st.size };
  }

  // Takes the oldest versions out of an index that holds too much.
  overBudget(idx) {
    const sizes = new Map(Object.values(idx.files).flat().map((v) => [v.blob, v.size || 0]));
    let total = [...sizes.values()].reduce((n, size) => n + size, 0);
    if (total <= MAX_TOTAL) return [];
    const old = Object.values(idx.files).flatMap((list) => list.slice(0, -1).map((v) => ({ list, v }))).sort((a, b) => a.v.t - b.v.t);
    const dropped = [];
    for (const { list, v } of old) {
      if (total <= MAX_TOTAL) break;
      list.splice(list.indexOf(v), 1);
      dropped.push(v);
      if (!Object.values(idx.files).some((l) => l.some((x) => x.blob === v.blob))) total -= v.size || 0;
    }
    return dropped;
  }

  // Copy the versions of one file to another owner.
  adopt(from, rel, to, toRel) {
    const list = rel && this.index(from).files[rel];
    if (!list?.length) return;
    fs.mkdirSync(this.dir(to), { recursive: true });
    const kept = list.filter((v) => { try { fs.copyFileSync(path.join(this.dir(from), v.blob), path.join(this.dir(to), v.blob)); return true; } catch { return false; } });
    const idx = this.index(to);
    idx.files[toRel] = kept;
    this.writeIndex(to, idx);
  }

  versions(id, rel) {
    return (this.index(id).files[rel] || []).map(({ n, t, size }) => ({ n, t, size }));
  }

  versionPath(id, rel, n) {
    const v = (this.index(id).files[rel] || []).find((x) => x.n === Number(n));
    return v ? path.join(this.dir(id), v.blob) : null;
  }

  // A preview made from a code block in a reply (HTML, SVG or Mermaid).
  inline(id, kind, content) {
    const ext = { html: '.html', svg: '.svg', mermaid: '.mmd' }[kind];
    if (!ext) throw new Error('Only HTML, SVG and Mermaid blocks can be previewed.');
    const dir = path.join(this.tasksDir, id, 'inline');
    fs.mkdirSync(dir, { recursive: true });
    const name = crypto.createHash('sha256').update(String(content)).digest('hex').slice(0, 16) + ext;
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, String(content));
    return { rel: `__inline/${name}`, kind };
  }

  inlinePath(id, name) {
    if (!/^[0-9a-f]{16}\.(html|svg|mmd)$/.test(name)) return null;
    const file = path.join(this.tasksDir, id, 'inline', name);
    return fs.existsSync(file) ? file : null;
  }
}

// Compare the same paths before and after a turn. A checkout or a copy can
// preserve an arbitrary mtime, including one hours ahead of the local clock.
function documentStamp(file) {
  const st = fs.statSync(file, { bigint: true });
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
}

function* documents(dir, depth = 0) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < 3) yield* documents(full, depth + 1);
    if (!e.isFile() || (!kindOf(e.name) && !isOffice(e.name))) continue;
    try { yield [full, documentStamp(full)]; } catch { /* vanished */ }
  }
}

// Only keep metadata in memory. The limit applies to changes, never to the baseline.
function documentState(cwd) { return new Map(documents(cwd)); }

function changedSince(cwd, before, priority = new Set(), limit = 50) {
  const out = [];
  const first = [];
  for (const [file, stamp] of documents(cwd)) {
    if (before.get(file) === stamp) continue;
    if (priority.has(file)) first.push(file);
    else if (out.length < limit) out.push(file);
    if (out.length >= limit && !priority.size) break;
  }
  return first.concat(out).slice(0, limit);
}

module.exports = { ArtifactStore, kindOf, relInside, resolveInside, documentStamp, documentState, changedSince };
