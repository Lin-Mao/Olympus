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
const FOLDER_MOST = 2000;
// The tree asks for its folders again every few seconds. A folder whose entries did not change (its
// modification time is the same) is not read and sorted again: for 100,000 names that took the main
// process a few percent of a core for as long as the tree was shown.
const listed = new Map();   // folder and options -> { mtimeMs, result }
async function browse(tasks, id, { dir = '', query = '', hidden = false } = {}) {
  const root = workspaceRoot(tasks, id);
  if (!root) throw Error('Folder unavailable. Check the project or session folder.');
  const term = query.trim().toLowerCase();
  if (path.isAbsolute(dir) || dir.split('/').includes('..')) throw Error('Invalid folder.');
  if (!term) {
    const folder = resolveInside(root.cwd, dir);
    const mtimeMs = folder && (await fs.promises.stat(folder).catch(() => null))?.mtimeMs;
    // Also by where it is under its root: a conversation in a subfolder of a project reads the same
    // folder, but its rows say where they are from its own root.
    const key = `${folder}\0${dir}\0${hidden}`;
    const known = mtimeMs && listed.get(key);
    if (known && known.mtimeMs === mtimeMs) return known.result;
    const result = await read(root, dir, term, hidden);
    // Kept only for a folder unchanged for a while: on disks that count time in whole seconds (or two,
    // as FAT does) a file added in the same second would not change the time.
    if (mtimeMs && Date.now() - mtimeMs > 2500) {
      listed.delete(key);
      listed.set(key, { mtimeMs, result });
      if (listed.size > 64) listed.delete(listed.keys().next().value);
    }
    return result;
  }
  return read(root, dir, term, hidden);
}

async function read(root, dir, term, hidden) {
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
      if (term && rows.length >= 500) return { rows, truncated: true };
      const name = item.name;
      if (!hidden && (name.startsWith('.') || skip.has(name))) continue;
      const folder = item.isDirectory();
      if (!folder && !item.isFile()) continue;
      const rel = parent ? parent + '/' + name : name;
      if (term && folder) queue.push(rel);
      if (term && !name.toLowerCase().includes(term)) continue;
      rows.push({ name, rel, folder, kind: folder ? null : kindOf(name) });
    }
    // The limit is on how many folders a search goes on to, not on the names of one folder: those are
    // in memory already, and a list cut at 2000 says the rest can be found here.
    visited += items.length;
    if (term && visited > 25000 && queue.length) return { rows, truncated: true };
  }
  rows.sort((a, b) => b.folder - a.folder || collator.compare(a.name, b.name));
  // A folder of many thousand files (frames, a dataset) was drawn whole and again every few seconds:
  // 100,000 files were a million elements in the window. The first ones show; Find files has the rest.
  if (!term && rows.length > FOLDER_MOST) return { rows: rows.slice(0, FOLDER_MOST), truncated: false, more: rows.length - FOLDER_MOST };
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
