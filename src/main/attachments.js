// Files the user attaches (dropped, picked or pasted) are kept with the session in Olympus's data
// folder, tasks/<id>/uploads/, as read-only copies. Nothing is written into the work folder, which
// holds only what the agent makes; the same split as Claude's desktop app (uploads/ vs your folder).
// Messages refer to an upload as "__uploads/<name>"; the agent is told its full path.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 50;
const PREFIX = '__uploads/';

function attachmentStamp(st) {
  return [st.ino, st.size, st.mtimeMs].join('/');
}

function safeName(name) {
  const cleaned = String(name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
  return cleaned.slice(-120) || 'file';
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${stem} (${i})${ext}`);
  return p;
}

// items: [{ name, path }] for files on disk, or [{ name, data }] (base64) for pasted images.
// Returns references like "__uploads/paper.pdf".
function checkUploads(items) {
  if (!Array.isArray(items)) return;
  if (items.length > MAX_FILES) throw new Error(`Attach up to ${MAX_FILES} files to one message.`);
  for (const it of items) if (it.path) checkFile(it);
}

function checkFile(it) {
  const st = fs.statSync(it.path, { throwIfNoEntry: false });
  if (!st || (it.stamp !== undefined && it.stamp !== attachmentStamp(st))) {
    throw new Error(`${path.basename(it.path)} changed or is missing. Remove it and attach the current file.`);
  }
  if (!st.isFile()) throw new Error(`${path.basename(it.path)} is a folder. Attach files, or add the folder to the session.`);
  if (st.size > MAX_BYTES) throw new Error(`${path.basename(it.path)} is larger than 200 MB.`);
}

function saveUploads(dir, items) {
  if (!Array.isArray(items) || !items.length) return [];
  checkUploads(items);
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  for (const it of items) {
    let buf = null;
    if (it.path) {
      // Kept already: a queued message that was edited.
      if (path.dirname(path.resolve(it.path)) === path.resolve(dir)) { out.push(PREFIX + path.basename(it.path)); continue; }
    } else if (typeof it.data === 'string') {
      buf = Buffer.from(it.data, 'base64');
      if (buf.length > MAX_BYTES) throw new Error(`${it.name} is larger than 200 MB.`);
    } else continue;
    const dest = uniquePath(dir, safeName(it.name || (it.path && path.basename(it.path))));
    if (buf) fs.writeFileSync(dest, buf); else fs.copyFileSync(it.path, dest);
    fs.chmodSync(dest, 0o444);   // the agent reads uploads; it writes its own files in the work folder
    out.push(PREFIX + path.basename(dest));
  }
  return out;
}

// Full path of a file a message refers to: an upload, or (older sessions) a path in the work folder.
function uploadPath(ref, { uploadsDir, cwd }) {
  if (ref.startsWith(PREFIX)) {
    const name = ref.slice(PREFIX.length);
    return name && !name.includes('/') && name !== '..' ? path.join(uploadsDir, name) : null;
  }
  return cwd ? path.join(cwd, ref) : null;
}

// What the agent sees: the message plus where the attached files are.
function withAttachmentNote(text, files, where) {
  if (!files || !files.length) return text;
  const list = files.map((f) => `- ${uploadPath(f, where) || f}`).join('\n');
  return `${text}\n\n[Attached files (read-only copies):\n${list}\nRead them with your tools. Save anything you make in the working folder.]`;
}

module.exports = { saveUploads, checkUploads, uploadPath, withAttachmentNote, safeName, PREFIX, attachmentStamp };
