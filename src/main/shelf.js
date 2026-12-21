// Artifacts in the sense the user means: the few documents of a project worth coming back to. (The
// `artifact` events and versions in artifacts.js are every file a session makes.)
//
// A file gets here only when the user asks for it, in the chat or from a menu. Each belongs to one
// session, where it is worked on. Records are in artifacts.json. Saved versions are in
// artifacts/<id>/versions, apart from the session's own, so that they outlive it.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { leaves } = require('./folders');
const { kindOf, relInside, resolveInside } = require('./artifacts');
const { writeFileAtomic, readJson, problems, keepAsItWas } = require('./files');

const PREFIX = 'artifact-';
const WORKING = new Set(['running', 'waiting', 'stopping']);

// How an agent passes on the user's request: lines like this at the very end of a reply.
const MARK = /(?:(?:^|\n)[ \t]*<!--[ \t]*olympus-(?:artifact|deliver):[^\n]*?-->[ \t]*)+\s*$/;
// Words the user has for it. An agent that adds something nobody asked for is not believed.
const ASKED = /artifact|成果|产物|工件/i;
const PROMPT = 'At the very end of the final answer, list only the files the user asked to receive that you created or changed this turn, in delivery order. '
  + 'For each, use a separate line exactly <!-- olympus-deliver: PATH --> with its path relative to the working folder. This shows a chat card only. '
  + 'Include every requested final format. Omit intermediate files, build outputs, test screenshots and implementation files unless requested as deliverables. '
  + 'For explanatory diagrams use fenced mermaid or svg directly where you discuss them. Do not mark an illustration as a deliverable unless the user wants the file. '
  + 'For a generated chart or image on disk, put visualize{"path":"relative/path.png"} on its own line beside its explanation, using the real path relative to the working folder. '
  + 'Olympus keeps a separate short list called Artifacts: documents the user wants to come back to. Never add to it on your own, and writing a report or document is not a request to add it. '
  + 'Only when the user explicitly asks to put a file in Artifacts, end that reply with one line per file, exactly <!-- olympus-artifact: PATH -->. Olympus removes the line and shows that the file was added.';

function takeMarks(text) {
  const found = MARK.exec(text || '');
  if (!found) return { text, files: [] };
  const files = [], deliveries = [];
  for (const [, type, raw] of found[0].matchAll(/olympus-(artifact|deliver):[ \t]*(.*?)[ \t]*-->/g)) {
    const file = raw.replace(/^[`"']|[`"']$/g, '');
    if (file) (type === 'deliver' ? deliveries : files).push(file);
  }
  return { text: text.slice(0, found.index).trimEnd(), files, ...(deliveries.length ? { deliveries } : {}) };
}

const isFile = (p) => !!p && !!fs.statSync(p, { throwIfNoEntry: false })?.isFile();
const within = (root, p) => !leaves(path.relative(root, p));
// Whether Git keeps this file in the checkout it is in: true, false, or null when Git could not say (no
// Git, not a checkout, too slow). The name is taken as it is: "report[1].html" is not a pattern that
// "report1.html" would answer to.
function tracked(repo, file) {
  try {
    require('child_process').execFileSync('git', ['--literal-pathspecs', '-C', repo, 'ls-files', '--error-unmatch', '--', path.relative(fs.realpathSync(repo), file)], { stdio: 'ignore', timeout: 4000 });
    return true;
  } catch (err) { return err?.status === 1 ? false : null; }
}

class Shelf extends EventEmitter {
  constructor(dataDir, tasks) {
    super();
    this.file = path.join(dataDir, 'artifacts.json');
    this.tasks = tasks;
    this.store = tasks.artifacts;
    const read = readJson(this.file, [], { optional: true });
    // An entry without its id, file or folder cannot be shown or opened; one would stop the whole list.
    this.items = read.filter((a) => a && typeof a === 'object' && typeof a.id === 'string' && /^artifact-[\w-]+$/.test(a.id)
      && typeof a.rel === 'string' && typeof a.cwd === 'string');
    if (this.items.length < read.length) problems.push(`${read.length - this.items.length} ${read.length - this.items.length === 1 ? 'entry' : 'entries'} in artifacts.json could not be read and ${read.length - this.items.length === 1 ? 'was' : 'were'} left out.${keepAsItWas(this.file)}`);
    this.seen = new Map();   // id -> size and time of the file when it was last compared
    this.unlike = new Map(); // id -> the file in the original folder that was found not to be its last version
    this.unsure = new Map(); // id -> { at, stamp, tries }: when Git could not say whether that file is the document
  }

  write(items = this.items) {
    writeFileAtomic(this.file, JSON.stringify(items, null, 2), { flush: true, backup: true });
    this.items = items;
    this.emit('update', this.rows());
  }

  get(id) { return this.items.find((a) => a.id === id) || null; }
  must(id) {
    const a = this.get(id);
    if (!a) throw new Error('This file is no longer in Artifacts.');
    return a;
  }

  // A conversation's project is the artifact's project; without one it stays where it was.
  project(a) {
    const t = this.tasks.get(a.sessionId);
    if (t) return t.projectId || null;
    return this.tasks.projects.items.some((p) => p.id === a.projectId) ? a.projectId : null;
  }

  rows() {
    // One document whose list of versions cannot be read is shown without them. The others are not
    // its business, and it must stay in the list to be opened or removed.
    const versions = (a) => { try { return this.store.versions(a.id, a.rel).map((v) => v.n); } catch { return []; } };
    return this.items.map((a) => ({
      ...a, projectId: this.project(a), path: path.join(a.cwd, a.rel), kind: kindOf(a.rel),
      missing: !isFile(resolveInside(a.cwd, a.rel)), versions: versions(a),
    })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  list() { this.sync(); return this.rows(); }

  // Folders a conversation works in. The first one that has the file becomes its root.
  roots(t) { return [t.cwd, ...(t.addDirs || []), this.tasks.projects.items.find((p) => p.id === t.projectId)?.cwd].filter(Boolean); }

  // sessionId: the conversation it will belong to. Returns { item, added }.
  add(sessionId, file, cwd) {
    const t = this.tasks.get(sessionId);
    const roots = cwd ? [cwd] : t ? this.roots(t) : [];
    const root = roots.find((dir) => isFile(resolveInside(dir, relInside(dir, file))));
    if (!root) throw new Error(`${path.basename(file)} was not found in this session’s folders.`);
    const rel = relInside(root, file);
    const real = resolveInside(root, rel);
    const old = this.items.find((a) => resolveInside(a.cwd, a.rel) === real);
    if (old) return { item: old, added: false };
    const item = { id: PREFIX + crypto.randomUUID(), sessionId: t?.id || null, projectId: t?.projectId || null, cwd: root, rel, addedAt: Date.now(), updatedAt: Date.now() };
    if (!t) item.projectId = this.tasks.projects.items.find((p) => p.cwd === root)?.id || null;
    if (t) this.store.adopt(t.id, relInside(t.cwd, real), item.id, rel);
    this.store.snapshot(item.id, root, rel, { any: true });
    this.write([item, ...this.items]);
    return { item, added: true };
  }

  move(id, sessionId) {
    const t = this.tasks.must(sessionId);
    if (this.project(this.must(id)) !== (t.projectId || null)) throw new Error('Choose a session in the same project.');
    Object.assign(this.must(id), { sessionId: t.id, projectId: t.projectId || null, notice: undefined });
    this.write();
  }

  // Only the entry and its saved versions. The file itself stays. The versions go to the Trash: when the
  // file is gone they are the last copy of it.
  remove(id) {
    this.must(id);
    const dir = path.dirname(this.store.dir(id));
    this.write(this.items.filter((a) => a.id !== id));
    this.seen.delete(id);
    this.unlike.delete(id);
    this.unsure.delete(id);
    if (!fs.existsSync(dir)) return;
    const trash = this.tasks.trashItem;
    // Its saved versions may be the only copies of what the document was. When the Trash refuses
    // (another disk, no permission) they stay where they are, as uploads do: never deleted for good.
    if (trash) trash(dir).catch((err) => console.error('artifact: its saved versions are kept in', dir, err.message));
    else fs.rmSync(dir, { recursive: true, force: true });
  }

  opened(id) {
    const a = this.get(id);
    if (a?.notice) { delete a.notice; this.write(); }
  }

  // The conversation is being deleted: its artifacts stay, with every version.
  release(sessionId) {
    const own = this.items.filter((a) => a.sessionId === sessionId);
    if (!own.length) return;
    this.sync();
    for (const a of own) Object.assign(a, { projectId: this.project(a), sessionId: null });
    this.write();
  }

  // Save a version of whatever changed. `turn`: the conversation whose turn this is, if any.
  sync(turn = null) {
    let dirty = false;
    for (const a of this.items) {
      try { dirty = this.syncOne(a, turn) || dirty; } catch (err) { console.error('artifact:', err.message); }   // cannot be read now
    }
    if (dirty) this.write();
  }

  syncOne(a, turn) {
    const dirty = this.relocate(a);
    const real = resolveInside(a.cwd, a.rel);
    const st = real && fs.statSync(real, { throwIfNoEntry: false });
    if (!st?.isFile()) return dirty;
    const stamp = `${st.size}/${st.mtimeMs}`;
    if (this.seen.get(a.id) === stamp) return dirty;
    const saved = this.store.snapshot(a.id, a.cwd, a.rel, { any: true });
    this.seen.set(a.id, stamp);
    if (!saved) return dirty;
    const by = this.writer(a, real, turn);
    a.updatedAt = Date.now();
    if (by && by.id === a.sessionId) delete a.notice;
    else if (a.sessionId) a.notice = { by: by?.title || null };   // say so; the version before it is kept
    return true;
  }

  // Whose work a change most likely is: its own session's when that is busy, else another one's here.
  writer(a, real, turn) {
    const busy = [turn, ...this.tasks.tasks.values()].filter((t) => t && (t === turn || WORKING.has(t.status)));
    return busy.find((t) => t.id === a.sessionId) || busy.find((t) => this.roots(t).some((dir) => { try { return within(fs.realpathSync(dir), real); } catch { return false; } }));
  }

  // A merged worktree is gone, but its files are in the folder it came from. Only when the file there is
  // what was last saved here: a worktree discarded without merging leaves the original's older file, and
  // the document must not quietly become that one. It then stays missing, with its saved versions.
  relocate(a) {
    const w = this.tasks.get(a.sessionId)?.worktree;
    if (!w?.removed || !within(w.root, a.cwd)) return false;
    const cwd = path.join(w.source, path.relative(w.root, a.cwd));
    const file = resolveInside(cwd, a.rel);
    const st = file && fs.statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) return false;
    // This is asked at every look at the list. A file found to be another one is not looked at again
    // until it changes.
    const stamp = `${file}\0${st.size}/${st.mtimeMs}`;
    if (this.unlike.get(a.id) === stamp) return false;
    // Its branch was merged when the worktree was put away: what Git keeps came over with the merge,
    // also where the merge joined it with other changes to the same file. A file Git does not keep
    // (ignored, as built reports often are) did not: the one of that name in the original folder is an
    // older one, and the document must not quietly become it.
    // Git could not say a moment ago: not asked at every look (it may take seconds), but again later,
    // after half a minute, then two minutes, eight, and from then on every ten. When the file has changed
    // meanwhile, after half a minute: a file that grows at every look must not have Git asked at every look.
    const doubt = this.unsure.get(a.id);
    if (doubt && Date.now() - doubt.at < (doubt.stamp === stamp ? Math.min(600000, 30000 * 4 ** (doubt.tries - 1)) : 30000)) return false;
    const kept = w.merged ? tracked(w.source, file) : false;
    if (!kept) {
      let last;
      try { last = this.store.index(a.id).files[a.rel]?.at(-1); } catch { return false; }
      if (last?.hash && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 24) !== last.hash) {
        // Remembered as another file only when that is known. Where Git gave no answer, the file may
        // be the document after all, joined with other changes by the merge.
        if (kept === false) this.unlike.set(a.id, stamp);
        else this.unsure.set(a.id, { at: Date.now(), stamp, tries: (doubt?.stamp === stamp ? doubt.tries : 0) + 1 });
        return false;
      }
    }
    this.unlike.delete(a.id);
    this.unsure.delete(a.id);
    a.cwd = cwd;
    return true;
  }

  // ---------- what agents are told and what they ask for ----------

  context(t) {
    // Only of its own project: folders can be shared, names of another project's documents must not be.
    const others = this.items.filter((a) => a.sessionId && a.sessionId !== t.id && this.project(a) === (t.projectId || null) && this.roots(t).some((dir) => within(dir, path.join(a.cwd, a.rel)))).slice(0, 40);
    if (!others.length) return PROMPT;
    return `${PROMPT}\nThese Artifacts are worked on in other conversations. You may read them, but do not change them unless the user explicitly asks you to: ${JSON.stringify(others.map((a) => path.join(a.cwd, a.rel)))}`;
  }

  // Take the request out of a reply. Returns what to say in the conversation, one line per file.
  take(t, ev, done, outputs) {
    const { text, files, deliveries = [] } = takeMarks(ev.text);
    ev.text = text;
    for (const file of deliveries) outputs.add(file);
    const fresh = files.filter((f) => !done.has(f));
    if (!fresh.length) return [];
    const asked = this.asked(t);
    return fresh.map((f) => {
      done.add(f);
      const name = path.basename(f);
      if (!asked) return `Not added to Artifacts: ${name}. To keep it there, choose Add to Artifacts in its menu.`;
      try {
        const { added } = this.add(t.id, path.resolve(t.cwd, f));
        outputs.add(f);
        return `${added ? 'Added to Artifacts' : 'Already in Artifacts'}: ${name}`;
      } catch (err) { return `Not added to Artifacts: ${err.message}`; }
    });
  }

  // Did the user ask, in this turn or by agreeing to what the last reply proposed?
  asked(t) {
    const events = this.tasks.events(t.id);
    const start = events.findLastIndex((e) => e.kind === 'user' && !e.steered);
    const before = events.slice(0, Math.max(0, start)).findLast((e) => e.kind === 'text');
    return [before, ...events.slice(Math.max(0, start)).filter((e) => e.kind === 'user')].some((e) => ASKED.test(e?.text || ''));
  }
}

module.exports = { Shelf, takeMarks, PREFIX };
