// Only the main process resolves stored project / conversation ids to folders.
const fs = require('node:fs');
const path = require('node:path');
const { resolveInside, kindOf } = require('./artifacts');
const { linkedRoot } = require('./document-links');

function workspaceRoot(tasks, id) {
  if (/^project-[0-9a-f-]{36}$/.test(id)) {
    const p = tasks.projects.items.find(p => p.id === id.slice(8));
    return p?.cwd ? { cwd: p.cwd, project: true } : null;
  }
  if (id.startsWith('artifact-')) {
    const a = tasks.shelf?.get(id);
    return a && fs.existsSync(a.cwd) ? { cwd: a.cwd } : null;
  }
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const t = tasks.get(id);
  return t?.cwd && t.cwd !== tasks.chatDir && !t.worktree?.removed ? t : null;
}

const skip = new Set(['node_modules', '__pycache__', 'dist', 'build', 'target']);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// List one level on demand. Search visits a bounded number of entries and never follows links.
async function browse(tasks, id, { dir = '', query = '', hidden = false } = {}) {
  const root = workspaceRoot(tasks, id);
  if (!root) throw Error('Folder unavailable. Check the project or session folder.');
  const term = query.trim().toLowerCase();
  if (path.isAbsolute(dir) || dir.split('/').includes('..')) throw Error('Invalid folder.');
  const queue = [dir], rows = [];
  let visited = 0;
  while (queue.length) {
    const parent = queue.shift();
    const folder = resolveInside(root.cwd, parent);
    if (!folder) {
      if (parent === dir) throw Error('Folder unavailable.');
      continue;
    }
    let items;
    try { items = await fs.promises.readdir(folder, { withFileTypes: true }); }
    catch (err) { if (parent === dir) throw err; continue; }
    for (const item of items) {
      if (term && (++visited > 25000 || rows.length >= 500)) return { rows, truncated: true };
      const name = item.name;
      if (!hidden && (name.startsWith('.') || skip.has(name))) continue;
      const folder = item.isDirectory();
      if (!folder && !item.isFile()) continue;
      const rel = parent ? parent + '/' + name : name;
      if (term && folder) queue.push(rel);
      if (term && !name.toLowerCase().includes(term)) continue;
      rows.push({ name, rel, folder, kind: folder ? null : kindOf(name) });
    }
  }
  rows.sort((a, b) => b.folder - a.folder || collator.compare(a.name, b.name));
  return { rows, truncated: false };
}

// Use this session's saved artifacts, not every file recently touched in the same folder.
function changes(tasks, id) {
  const task = tasks.get(id);
  if (!task) return [];
  const files = tasks.uploads(id);
  if (task.worktree?.removed || task.cwd === tasks.chatDir) return files;
  for (const [rel, versions] of Object.entries(tasks.artifacts.index(id).files)) {
    if (!versions.length) continue;
    const file = resolveInside(task.cwd, rel);
    if (!file) continue;
    files.push({ rel, path: file, kind: kindOf(rel), mtimeMs: versions.at(-1).t });
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// A pinned disk document may outlive its originating session. Keep only that
// exact file available to its tab in this window, never the former folder.
const retained = new Map();

function retainTabs(tasks, id, paths) {
  const root = workspaceRoot(tasks, id);
  const files = new Map();
  if (root && !root.project) {
    for (const rel of paths) {
      if (typeof rel !== 'string' || /^__(uploads|inline)\//.test(rel)) continue;
      const file = resolveInside(root.cwd, rel);
      if (file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) files.set(rel, file);
    }
  }
  if (files.size) retained.set(id, { cwd: root.cwd, files });
}
function releaseTabs(id) { retained.delete(id); }

function previewRoot(tasks, id, rel) {
  if (id.startsWith('linked-')) return linkedRoot(tasks, id, rel);
  const root = workspaceRoot(tasks, id);
  if (root) return root;
  const keep = retained.get(id);
  if (keep?.files.has(rel) && keep.files.get(rel) === resolveInside(keep.cwd, rel)) {
    return { cwd: keep.cwd, project: true };
  }
  // An artifact whose folder is gone still has its saved versions.
  const a = tasks.shelf?.get(id);
  if (a) return { gone: true, cwd: a.cwd };
  // Removed worktrees may still have their own uploads and historical snapshots.
  const t = tasks.get(id);
  return t ? { uploadsDir: t.uploadsDir, gone: true, cwd: t.cwd } : null;
}

function fileStamp(tasks, id, rel) {
  const root = previewRoot(tasks, id, rel);
  if (!root || root.gone) return null;
  const file = resolveInside(root.cwd, rel);
  const st = file && fs.statSync(file, { throwIfNoEntry: false });
  return st?.isFile() ? [st.ino, st.size, st.mtimeMs].join('/') : null;
}

module.exports = { changes, workspaceRoot, previewRoot, browse, fileStamp, retainTabs, releaseTabs };
