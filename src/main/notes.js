// Notes the user writes for themselves: one Markdown file each, all in one folder. The files are the
// notes. They can be edited, added or deleted with any other program. Agents never change a note and
// read only those linked to the project they work in, see forProject(). Project, pin and optional group IDs stay in notes.json. The ordered group list is
// separate so empty groups survive and the existing array of notes stays backward compatible.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { leaves } = require('./folders');
const { isUtf8 } = require('buffer');
const { writeFileAtomic, readJson, problems, keepAsItWas } = require('./files');
const { INVISIBLE } = require('./titles');

const MAX_BYTES = 4 * 1024 * 1024;
const IMAGES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const PAGE = 24000;   // characters of a note an agent gets at a time
const MAX_IMAGE = 25 * 1024 * 1024;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
const same = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

// A title is also a file name, so it cannot hold every character or be of any length.
function cleanTitle(value) {
  // Invisible marks would name a note that looks empty, or show its letters out of order (titles.js).
  let s = String(value || '').replace(INVISIBLE, '').replace(/[\x00-\x1f]+/g, ' ').replace(/[/\\:]/g, '-').replace(/\s+/g, ' ').replace(/^[.\s]+/, '').trim();
  while (Buffer.byteLength(s) > 200) s = [...s].slice(0, -1).join('');
  return s.trim() || 'Untitled';
}

// The first line worth reading, without its Markdown.
function brief(text) {
  for (const raw of text.slice(0, 4000).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').split('\n')) {
    const line = raw.replace(/^\s*(?:#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|```.*)/, '').replace(/[*`~]+/g, '').trim();
    if (line) return line.slice(0, 160);
  }
  return '';
}
const todosLeft = (text) => (text.match(/^[ \t]*(?:[-*+]|\d+[.)])\s+\[ \]\s/gm) || []).length;

const KEEP_GONE_MS = 30 * 24 * 3600 * 1000;   // how long a note whose file is gone is still known

class Notes extends EventEmitter {
  // folder(): where the notes are. trashItem(path): Electron's shell.trashItem.
  constructor({ dataDir, folder, trashItem, hasProject = () => true, watch = true }) {
    super();
    Object.assign(this, { folder, trashItem, hasProject, watching: watch });
    this.file = path.join(dataDir, 'notes.json');
    this.groupFile = path.join(dataDir, 'note-groups.json');
    // An entry without its id or name (a damaged or hand-edited index) is left out, and said; one would
    // otherwise keep the notes, and Olympus with them, from starting.
    const usable = (list, what) => {
      const ok = list.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && typeof x.name === 'string');
      if (ok.length < list.length) problems.push(`${list.length - ok.length} ${what} in ${what === 'groups' ? 'note-groups.json' : 'notes.json'} could not be read and ${list.length - ok.length === 1 ? 'was' : 'were'} left out.${keepAsItWas(what === 'groups' ? this.groupFile : this.file)}`);
      return ok;
    };
    this.groups = usable(readJson(this.groupFile, [], { optional: true }), 'groups');
    // [{ id, name, ino, projectId, groupId?, pinned, created, fresh }]; fresh: made here and still empty
    this.items = usable(readJson(this.file, [], { optional: true }), 'entries');
    const known = new Set(this.groups.map(g => g.id));
    for (const note of this.items) if (!known.has(note.groupId)) delete note.groupId;
    this.cache = new Map();   // id -> { key, text, hash } as last read
    this.open();
    for (const n of this.items.filter((x) => x.fresh)) this.leave(n.id);
  }

  // Call again when the folder changes in Settings.
  open() {
    this.watcher?.close();
    this.watcher = null;
    this.dir = this.folder();
    this.cache.clear();
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.watch();
    } catch { /* reported when the notes are read */ }
  }

  // The folder can go away and come back: a disk that was unplugged, a folder moved and put back. The
  // watcher ends with it, so scan() starts another when there is none.
  watch() {
    if (!this.watching || this.watcher) return;
    try {
      const watcher = this.watcher = fs.watch(this.dir, () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.emit('update'), 150);
        this.timer.unref?.();
      });
      watcher.on('error', () => { watcher.close(); if (this.watcher === watcher) this.watcher = null; });
    } catch { /* not there now */ }
  }

  close() { clearTimeout(this.timer); this.watcher?.close(); this.watcher = null; }

  save() { writeFileAtomic(this.file, JSON.stringify(this.items, null, 2), { backup: true }); }
  path(n) { return path.join(this.dir, `${n.name}.md`); }
  must(id) {
    const n = this.items.find((x) => x.id === id);
    if (!n || !fs.existsSync(this.path(n))) throw new Error('This note is no longer in its folder.');
    return n;
  }

  // Match the files in the folder with what is known about them. A file renamed elsewhere keeps its id.
  scan() {
    let files;
    try { files = fs.readdirSync(this.dir, { withFileTypes: true }); }
    catch (err) { throw new Error(`The notes folder could not be read. ${err.message}`); }
    this.watch();
    const found = [];
    for (const f of files) {
      if (!f.isFile() || f.name.startsWith('.') || !/\.md$/i.test(f.name)) continue;
      const st = fs.statSync(path.join(this.dir, f.name), { throwIfNoEntry: false });
      if (st && f.name.endsWith('.md')) found.push({ name: f.name.slice(0, -3), st });
    }
    const byName = new Map(this.items.map((n) => [n.name.normalize('NFC'), n]));
    const here = new Set(found.map((f) => f.name.normalize('NFC')));
    const gone = this.items.filter((n) => !here.has(n.name.normalize('NFC')));
    let changed = false;
    const rows = found.map(({ name, st }) => {
      let n = byName.get(name.normalize('NFC'));
      if (!n) {
        n = gone.find((x) => x.ino === st.ino && !x.matched);
        if (n) { n.matched = true; n.name = name; }
        else this.items.push(n = { id: crypto.randomUUID(), name, projectId: null, pinned: false, created: st.birthtimeMs || st.mtimeMs });
        changed = true;
      }
      if (n.ino !== st.ino) { n.ino = st.ino; changed = true; }
      return { n, st };
    });
    // What is known of a note whose file is gone (its project, group and pin) is kept for a month: the
    // file may have been renamed while Olympus was closed, or its disk be away, and is known again by
    // its number. Not for good: the list of them would only grow, and on disks that give a number out
    // again a new file would one day take up what an old note left.
    // The month runs only for a file that went from the folder it was last seen in: with the notes
    // pointed at another folder for a while, the notes of the first are not there to begin with, and
    // must be the same notes (their links say so) when you come back.
    const now = Date.now();
    for (const { n } of rows) {
      if (n.goneAt) { delete n.goneAt; changed = true; }
      if (n.seenIn !== this.dir) { n.seenIn = this.dir; changed = true; }
    }
    for (const n of gone) {
      if (n.matched) { delete n.matched; continue; }
      const here = n.seenIn === undefined || n.seenIn === this.dir;
      if (here && !Number.isFinite(n.goneAt)) { n.goneAt = now; changed = true; }
      if (!here && n.goneAt !== undefined) { delete n.goneAt; changed = true; }
    }
    const kept = this.items.filter((n) => !(Number.isFinite(n.goneAt) && now - n.goneAt > KEEP_GONE_MS));
    if (kept.length < this.items.length) { this.items = kept; changed = true; }
    // The text of a note that is gone is not kept.
    if (this.cache.size > rows.length) {
      const ids = new Set(rows.map(({ n }) => n.id));
      for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);
    }
    if (changed) this.save();
    return rows;
  }

  text(n, st = fs.statSync(this.path(n))) {
    const key = `${st.ino}/${st.size}/${st.mtimeMs}`;
    const hit = this.cache.get(n.id);
    if (hit?.key === key) return hit;
    if (st.size > MAX_BYTES) throw new Error('This note is too large to open here.');
    const bytes = fs.readFileSync(this.path(n));
    // Saving it as UTF-8 would turn every other character into a question mark.
    if (!isUtf8(bytes)) throw new Error('This note is not saved as UTF-8 text, so it cannot be edited here. Open it in its own app, or convert it first.');
    const text = bytes.toString('utf8').replace(/^﻿/, '');
    const entry = { key, text, hash: hash(text) };
    this.cache.set(n.id, entry);
    return entry;
  }

  row({ n, st }) {
    let entry = { text: '', hash: '' };
    try { entry = this.text(n, st); } catch { /* still listed by name */ }
    return {
      id: n.id, title: n.name, path: this.path(n), pinned: !!n.pinned, projectId: n.projectId && this.hasProject(n.projectId) ? n.projectId : null,
      groupId: n.groupId || null, updatedAt: st.mtimeMs, left: todosLeft(entry.text), brief: brief(entry.text), hash: entry.hash,
    };
  }

  list(query = '') {
    const q = query.trim().toLowerCase();
    return this.scan().map((r) => this.row(r))
      .filter((r) => !q || r.title.toLowerCase().includes(q) || (this.cache.get(r.id)?.text || '').toLowerCase().includes(q))
      .sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt);
  }

  read(id) {
    const n = this.must(id);
    const { text, hash: h } = this.text(n);
    return { id, title: n.name, text, hash: h };
  }

  // A title nobody else has: "Untitled", "Untitled 1", …
  free(title, me) {
    const names = fs.readdirSync(this.dir).filter((f) => !me || !same(f, `${me.name}.md`));
    let name = title;
    for (let i = 1; names.some((f) => same(f, `${name}.md`)); i++) name = `${title} ${i}`;
    return name;
  }

  create(projectId = null, title, groupId = null) {
    if (groupId !== null) this.mustGroup(groupId);
    fs.mkdirSync(this.dir, { recursive: true });
    const name = this.free(cleanTitle(title));
    const n = { id: crypto.randomUUID(), name, projectId: projectId || null, pinned: false, created: Date.now(), fresh: true };
    if (groupId) n.groupId = groupId;
    fs.writeFileSync(this.path(n), '', { flag: 'wx' });
    n.ino = fs.statSync(this.path(n)).ino;
    // What an earlier file of this name had does not belong to this one.
    this.items = [...this.items.filter((x) => !same(x.name, name)), n];
    this.save();
    this.emit('update');
    return n.id;
  }

  // base: hash of the text the edit started from. When another program changed the file since, its
  // version is kept beside this one.
  write(id, text, base) {
    const known = this.items.find((x) => x.id === id);
    if (known && !fs.existsSync(this.path(known))) {
      // Renamed in another program: the folder is looked at again, and the file found by what it is.
      try { this.scan(); } catch { /* the folder itself is gone: below */ }
      if (!fs.existsSync(this.path(known)) && typeof text === 'string' && text.trim()) return this.restore(known, text);
    }
    const n = this.must(id);
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw new Error('This note is too large to save.');
    const now = this.text(n);
    let other = null;
    if (now.hash !== hash(text)) {
      if (base && now.hash !== base && now.text.trim()) {
        other = this.free(`${n.name} (other version)`);
        fs.writeFileSync(path.join(this.dir, `${other}.md`), now.text, { flag: 'wx' });
      }
      const file = this.path(n);
      const mode = fs.statSync(file).mode;
      // Same folder, so it takes the place of the old one in a single step.
      const tmp = path.join(this.dir, `.${n.id}.tmp`);
      try {
        fs.writeFileSync(tmp, text, { mode });
        fs.renameSync(tmp, file);
      } finally { fs.rmSync(tmp, { force: true }); }
      n.ino = fs.statSync(file).ino;
      if (text) delete n.fresh;
      this.save();
      this.emit('update');
    }
    return { hash: hash(text), other };
  }

  // Removed by another program while it was being written in. What was written is not lost: it is the
  // note again, under its name, or a free one like it.
  restore(n, text) {
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('This note is too large to save.');
    fs.mkdirSync(this.dir, { recursive: true });
    n.name = this.free(n.name);
    fs.writeFileSync(this.path(n), text, { flag: 'wx' });
    n.ino = fs.statSync(this.path(n)).ino;
    this.cache.delete(n.id);
    this.save();
    this.emit('update');
    return { hash: hash(text), other: null, restored: true };
  }

  rename(id, title) {
    const n = this.must(id);
    const name = this.free(cleanTitle(title), n);
    if (name !== n.name) {
      fs.renameSync(this.path(n), path.join(this.dir, `${name}.md`));
      this.items = this.items.filter((x) => x === n || !same(x.name, name));
      n.name = name;
      delete n.fresh;
      this.save();
      this.emit('update');
    }
    return n.name;
  }

  // projectId: the project whose sessions may read the note, or null for nobody.
  link(id, projectId) {
    const n = this.must(id);
    if (projectId !== null && !this.hasProject(projectId)) throw new Error('This project no longer exists.');
    const previous = n.projectId;
    n.projectId = projectId;
    try { this.save(); }
    catch (err) { n.projectId = previous; throw err; }
    this.emit('update');
  }

  // ---------- for agents ----------

  // What a session of this project may read. Asked again for every call, so a note that was unlinked,
  // moved to another project or deleted is out of reach at once.
  forProject(projectId, { id, offset = 0 } = {}) {
    if (!projectId || !this.hasProject(projectId)) return null;
    const rows = this.scan().filter(({ n }) => n.projectId === projectId && !n.fresh);
    if (id === undefined) {
      const notes = rows.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).slice(0, 200)
        .map(({ n, st }) => ({ id: n.id, title: n.name, updated: new Date(st.mtimeMs).toISOString() }));
      return { text: JSON.stringify({ notes }) };
    }
    const found = rows.find(({ n }) => n.id === id);
    if (!found) return null;
    const { text } = this.text(found.n, found.st);
    let end = offset + PAGE;
    // Not between the two halves of an emoji or a rare character.
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end -= 1;
    return { title: found.n.name, text: JSON.stringify({ id, title: found.n.name, text: text.slice(offset, end), ...(end < text.length ? { offset: end } : {}) }) };
  }

  // Closed to agents: the folder, and the list with the titles. Not when you chose the folder itself, or
  // one inside it, for a session.
  closedTo(folders) {
    const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const root = real(this.dir);
    const inside = (p) => !leaves(path.relative(root, real(p)));
    if (folders.some(inside)) return [];
    return [...new Set([this.dir, this.file, `${this.file}.bak`].flatMap((p) => [path.resolve(p), real(p)]))];
  }

  pin(id, pinned) {
    this.must(id).pinned = !!pinned;
    this.save();
    this.emit('update');
  }

  mustGroup(id) {
    const group = this.groups.find(g => g.id === id);
    if (!group) throw new Error('This note group no longer exists.');
    return group;
  }

  saveGroups(groups) {
    writeFileAtomic(this.groupFile, JSON.stringify(groups, null, 2), { flush: true, backup: true });
    this.groups = groups;
  }

  // A group is a display name, never a path or a project.
  saveGroup(id, value) {
    const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (!name) throw new Error('Enter a group name.');
    if (['All groups', 'Pinned', 'Ungrouped'].some(label => same(label, name))
        || this.groups.some(g => g.id !== id && same(g.name, name))) {
      throw new Error('That group name is already in use.');
    }
    if (id !== null) this.mustGroup(id);
    const group = { id: id ?? crypto.randomUUID(), name };
    this.saveGroups(id === null ? [...this.groups, group] : this.groups.map(g => g.id === id ? group : g));
    this.emit('update');
    return group;
  }

  reorderGroups(ids) {
    if (!Array.isArray(ids) || ids.length !== this.groups.length || new Set(ids).size !== ids.length) {
      throw new Error('The group list changed. Try again.');
    }
    this.saveGroups(ids.map(id => this.mustGroup(id)));
    this.emit('update');
  }

  removeGroup(id) {
    this.mustGroup(id);
    this.saveGroups(this.groups.filter(g => g.id !== id));
    // Unknown IDs are also cleared on load if the app exits between the two writes.
    const members = this.items.filter(note => note.groupId === id);
    for (const note of members) delete note.groupId;
    try {
      if (members.length) this.save();
    } finally {
      this.emit('update');
    }
  }

  moveToGroup(id, groupId) {
    if (groupId !== null) this.mustGroup(groupId);
    const note = this.must(id);
    const previous = note.groupId;
    if (groupId === null) delete note.groupId;
    else note.groupId = groupId;
    try { this.save(); }
    catch (err) { note.groupId = previous; throw err; }
    this.emit('update');
  }

  async remove(id) {
    const n = this.must(id);
    await this.trashItem(this.path(n));
    this.items = this.items.filter((x) => x !== n);
    this.save();
    this.emit('update');
  }

  // A new note that was closed without a word or a title is not kept.
  leave(id) {
    const n = this.items.find((x) => x.id === id);
    if (!n?.fresh) return false;
    const st = fs.statSync(this.path(n), { throwIfNoEntry: false });
    if (st?.size) { delete n.fresh; this.save(); return false; }
    if (st) fs.unlinkSync(this.path(n));
    this.items = this.items.filter((x) => x !== n);
    this.save();
    this.emit('update');
    return true;
  }

  // A pasted picture. Returns the path to write in the note.
  addImage(type, data) {
    const ext = IMAGES[type];
    const bytes = Buffer.from(String(data || ''), 'base64');
    if (!ext || !bytes.length) throw new Error('Paste a PNG, JPEG, GIF or WebP picture.');
    if (bytes.length > MAX_IMAGE) throw new Error('This picture is larger than 25 MB.');
    const dir = path.join(this.dir, 'assets');
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const two = (x) => String(x).padStart(2, '0');
    const stem = `image-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    for (let i = 1; ; i++) {
      const name = `${stem}${i > 1 ? `-${i}` : ''}${ext}`;
      try { fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx' }); return `assets/${name}`; }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
  }

  // A picture inside the notes folder as a data: URL, or null.
  image(rel) {
    const type = IMAGE_TYPES[path.extname(String(rel)).toLowerCase()];
    if (!type) return null;
    try {
      const root = fs.realpathSync(this.dir);
      const file = fs.realpathSync(path.resolve(root, String(rel)));
      const back = path.relative(root, file);
      const st = fs.statSync(file);
      if (leaves(back) || !st.isFile() || st.size > MAX_IMAGE) return null;
      return `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
    } catch { return null; }
  }
}

module.exports = { Notes, cleanTitle, brief, todosLeft };
