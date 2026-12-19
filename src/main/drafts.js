// Unsent input belongs to this device, never to task.json or a transcript.
// The single main process serializes writes and deletes (including pagehide).
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('./files');
const { attachmentStamp } = require('./attachments');

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const validBlob = key => typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key);

function validDraft(value) {
  return typeof value?.tail === 'string' && Array.isArray(value.parts) &&
    value.parts.every(p => typeof p?.text === 'string' && (p.source == null || typeof p.source === 'string') && (p.reply == null || typeof p.reply === 'string')) &&
    Array.isArray(value.attachments) && value.attachments.every(a => {
      if (typeof a?.name !== 'string' || (a.type != null && typeof a.type !== 'string')) return false;
      if (a.path != null) return typeof a.path === 'string' && path.isAbsolute(a.path);
      return a.text != null ? typeof a.text === 'string' : validBlob(a.blob);
    });
}

class DraftStore {
  constructor(dataDir, tasks) {
    this.dir = path.join(dataDir, 'drafts');
    this.tasks = tasks;
    this.pending = new Map();
  }

  list() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter(name => name.endsWith('.json'))
      .map(name => name.slice(0, -5)).filter(id => validId(id) && this.tasks.get(id));
  }

  read(id) {
    if (!validId(id) || !this.tasks.get(id)) return null;
    const file = path.join(this.dir, id + '.json');
    if (!fs.existsSync(file)) return null;
    let draft;
    try { draft = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* Don't expose draft text in parse errors. */ }
    if (!validDraft(draft)) throw Error('Unable to open this draft. The saved file has been left in place.');
    for (const a of draft.attachments) {
      if (a.path) continue;
      if (a.text != null) a.data = Buffer.from(a.text).toString('base64');
      else {
        try { a.data = fs.readFileSync(path.join(this.dir, id, a.blob), 'base64'); }
        catch { a.missing = true; }
      }
    }
    return draft;
  }

  write(id, value) {
    if (!validId(id) || !this.tasks.get(id)) return; // a late edit after task removal
    if (!value) return this.clear(id);
    if (!validDraft(value)) throw Error('Unable to save this draft.');
    if (!value.attachments.length && !value.tail.trim() && !value.parts.some(p => p.text.trim() || p.reply?.trim())) return this.clear(id);

    this.pending.delete(id);
    const file = path.join(this.dir, id + '.json');
    const folder = path.join(this.dir, id);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const keep = new Set();
    const attachments = value.attachments.map(({ name, size, type, text, path: source, stamp, blob, data, missing }) => {
      const item = { name, size, type };
      if (source) {
        if (stamp === undefined) {
          try { stamp = attachmentStamp(fs.statSync(source)); } catch { stamp = null; }
        }
        return { ...item, path: source, stamp };
      }
      if (text != null) return { ...item, text };
      const dest = path.join(folder, blob);
      keep.add(blob);
      if (!missing && !fs.existsSync(dest)) {
        if (typeof data !== 'string') throw Error('Unable to save a pasted attachment. Please attach it again.');
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileAtomic(dest, Buffer.from(data, 'base64'));
      }
      return { ...item, blob };
    });
    const { parts, tail, memory } = value;
    writeFileAtomic(file, JSON.stringify({ parts, tail, attachments, memory }));
    // Publish the new references before reclaiming old pasted files.
    if (fs.existsSync(folder)) {
      for (const key of fs.readdirSync(folder)) {
        if (validBlob(key) && !keep.has(key)) fs.unlinkSync(path.join(folder, key));
      }
      if (!keep.size) fs.rmdirSync(folder);
    }
    return attachments.map(a => a.stamp);
  }

  clear(id) {
    if (!validId(id)) return;
    this.pending.delete(id);
    fs.rmSync(path.join(this.dir, id + '.json'), { force: true });
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
  }

  // A steer can finish after a reload. Only retire the draft that was submitted.
  // A cleanup failure must not make an accepted message look like a failed send.
  async submit(id, action) {
    const token = Symbol();
    this.pending.set(id, token);
    try {
      const result = await action();
      if (this.pending.get(id) === token) this.discard(id);
      return result;
    } finally {
      if (this.pending.get(id) === token) this.pending.delete(id);
    }
  }

  discard(id) {
    try { this.clear(id); }
    catch (err) { console.error('Could not remove draft:', err.message); }
  }
}

module.exports = { DraftStore };
