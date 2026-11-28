// Files the user attaches to a message are copied into the conversation's folder
// (attachments/), so the agent reads them with its normal tools in every mode.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 200 * 1024 * 1024;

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
// Returns relative paths like "attachments/paper.pdf".
function saveAttachments(cwd, items) {
  if (!Array.isArray(items) || !items.length) return [];
  const dir = path.join(cwd, 'attachments');
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  for (const it of items.slice(0, 20)) {
    let buf = null;
    if (it.path) {
      const st = fs.statSync(it.path);
      if (!st.isFile()) throw new Error(`${path.basename(it.path)} is a folder. Attach files, or choose the folder as the work folder.`);
      if (st.size > MAX_BYTES) throw new Error(`${path.basename(it.path)} is larger than 200 MB.`);
    } else if (typeof it.data === 'string') {
      buf = Buffer.from(it.data, 'base64');
      if (buf.length > MAX_BYTES) throw new Error(`${it.name} is larger than 200 MB.`);
    } else continue;
    const dest = uniquePath(dir, safeName(it.name || (it.path && path.basename(it.path))));
    if (buf) fs.writeFileSync(dest, buf); else fs.copyFileSync(it.path, dest);
    out.push(path.relative(cwd, dest).split(path.sep).join('/'));
  }
  return out;
}

// What the agent sees: the message plus where the attached files are.
function withAttachmentNote(text, files) {
  if (!files || !files.length) return text;
  const list = files.map((f) => `- ${f}`).join('\n');
  return `${text}\n\n[Attached files, saved in the current folder:\n${list}\nRead them with your tools.]`;
}

module.exports = { saveAttachments, withAttachmentNote, safeName };
