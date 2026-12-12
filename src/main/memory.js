// One private Markdown document per scope. Only the main process writes it.
// Version and provenance stay local. Only selected headings and bodies go to a session.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');

const TYPES = ['design', 'tabs', 'test', 'branch', 'layers', 'chat', 'file', 'person', 'book'];
const PROVIDERS = ['Claude', 'Codex', 'Both'];
const HASH = value => createHash('sha256').update(value).digest('hex');
const MAX_SIZE = 8 * 1024 * 1024;
const defaults = () => ({
  prefs: { enabled: true, personal: true, suggest: true, auto: false, model: 'Local only' },
  items: [],
  pending: [],
  log: [],
  dismissed: [],
});
const canRead = (item, provider) => item.allowed === 'Both' || item.allowed === provider;
const same = (a, b) => a.trim().normalize('NFC') === b.trim().normalize('NFC');
const copyFields = ({ heading, content, core, allowed, type, arch }) => ({ heading, content, core, allowed, type, arch });

function safeText(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw Error(`Enter 1–${limit} characters.`);
  const assignedSecret =
    /(?:password|passwd|passphrase|api[_ -]?key|access[_ -]?token|secret|密码|密钥|令牌|\btoken)\s*["']?\s*(?:[:=：]|is\b|是)/i;
  const secret =
    /-----BEGIN .*PRIVATE KEY|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[\w-]{15,}|github_pat_\w+|AKIA[A-Z0-9]{16}|xox[baprs]-\S+|bearer\s+\S{8,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/i;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]|<!-- olympus-/i.test(value) || assignedSecret.test(value) || secret.test(value)) {
    throw Error('Cannot save credentials or reserved markup in memory.');
  }
  return value.trim();
}

function fields(input) {
  const heading = safeText(input.heading, 90);
  if (/[\r\n]/.test(heading) || !PROVIDERS.includes(input.allowed) || !TYPES.includes(input.type))
    throw Error('Check the title, category and provider.');
  return { heading, content: safeText(input.content, 2400), type: input.type, core: input.core === true, allowed: input.allowed };
}

// Current bodies are readable Markdown. Comments keep the administrative
// fields and old revisions out of exported Markdown and out of prompts.
function encode(doc) {
  // JSON leaves the line separators of Word and PDF text as they are, which would end the line here.
  const comment = obj => JSON.stringify(obj).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  const { items, ...rest } = doc;
  return (
    [
      '# Olympus memory',
      '<!-- olympus-meta ' + comment(rest) + ' -->',
      ...items.map(({ heading, content, ...meta }) => '<!-- olympus-entry ' + comment(meta) + ' -->\n## ' + heading + '\n\n' + content),
    ].join('\n\n') + '\n'
  );
}
function decode(raw) {
  if (!raw) throw Error('Memory file is empty.');
  const [header, ...blocks] = raw.split('\n\n<!-- olympus-entry ');
  const metadata = header.match(/^# Olympus memory\n\n<!-- olympus-meta ([^\n]+) -->\s*$/);
  if (!metadata) throw Error('Unrecognized memory file.');
  const doc = JSON.parse(metadata[1]);
  if (!doc.prefs || !Array.isArray(doc.log) || !Array.isArray(doc.pending) || !Array.isArray(doc.dismissed))
    throw Error('Invalid memory metadata.');
  if (
    !['Local only', 'Follow source', 'Claude', 'Codex'].includes(doc.prefs.model) ||
    ['auto', 'suggest', 'personal', 'enabled'].some(k => typeof doc.prefs[k] !== 'boolean')
  )
    throw Error('Invalid memory settings.');
  const ids = new Set();
  const checkId = item => {
    if (!/^[a-f0-9-]{36}$/.test(item.id) || ids.has(item.id) || !Array.isArray(item.sources)) throw Error('Invalid memory identifier.');
    ids.add(item.id);
  };
  for (const p of doc.pending) {
    fields(p);
    checkId(p);
    if (!Array.isArray(p.ids) || !Array.isArray(p.versions)) throw Error('Invalid proposal.');
  }
  doc.items = blocks.map(block => {
    const match = block.match(/^([^\n]+) -->\n## ([^\n]+)\n\n([\s\S]+)$/);
    if (!match) throw Error('Invalid entry.');
    const m = { ...JSON.parse(match[1]), heading: match[2], content: match[3].trim() };
    fields(m);
    checkId(m);
    if (!Array.isArray(m.history) || !Number.isSafeInteger(m.rev)) throw Error('Invalid entry metadata.');
    for (const old of m.history) {
      fields(old);
      if (!Number.isSafeInteger(old.rev)) throw Error('Invalid revision.');
    }
    return m;
  });
  return doc;
}

function createEntry(input, sources = []) {
  return { ...fields(input), id: randomUUID(), arch: false, rev: 1, created: Date.now(), when: Date.now(), sources, history: [] };
}

function revise(m, patch) {
  m.history.unshift({ ...copyFields(m), when: m.when, rev: m.rev });
  m.history.length = Math.min(m.history.length, 30);
  Object.assign(m, patch, { when: Date.now(), rev: m.rev + 1 });
}
const version = m => HASH(JSON.stringify([m.rev, copyFields(m)]));
const candidates = (doc, ids) =>
  ids.map(id => {
    const m = doc.items.find(r => r.id === id);
    if (!m) throw Error('This entry no longer exists.');
    return m;
  });
function stale(doc, proposal) {
  if (!proposal.ids.length) return doc.items.some(m => !m.arch && same(m.heading, proposal.heading));
  return proposal.ids.some((id, i) => {
    const m = doc.items.find(v => v.id === id);
    return !m || m.arch || version(m) !== proposal.versions[i];
  });
}
function uniqueSources(sources) {
  return [...new Map(sources.map(s => [s.task + ':' + s.seq, s])).values()].slice(-30);
}
function record(doc, message) {
  doc.log.unshift({ at: Date.now(), message });
  doc.log.length = Math.min(doc.log.length, 50);
}
function propose(doc, input, ids, sources, why, action = 'edit') {
  const value = fields(input);
  const old = candidates(doc, ids);
  if (old.some(m => m.arch || m.allowed !== value.allowed || m.core !== value.core)) return false;
  if (action !== 'edit' && (old.length !== 1 || !['archive', 'promote'].includes(action))) return false;
  if (action === 'promote' && old[0].core) return false;
  const signature = HASH(JSON.stringify([value, ids, old.map(version), action]));
  if (doc.dismissed.includes(signature) || doc.pending.some(p => p.signature === signature)) return false;
  if (action === 'edit' && old.length === 1 && same(old[0].content, value.content) && same(old[0].heading, value.heading)) return false;
  if (doc.pending.length >= 100) throw Error('Review pending memory suggestions first.');
  doc.pending.unshift({
    ...value,
    action,
    id: randomUUID(),
    ids,
    versions: old.map(version),
    sources,
    why: safeText(why, 300),
    signature,
    when: Date.now(),
  });
  return true;
}

// A model can only offer a candidate. Direct saves come exclusively from a
// user action or an explicit, scoped user message parsed before model output.
function capture(doc, input, source, direct) {
  const value = fields(input);
  const sameAccess = doc.items.filter(m => !m.arch && m.allowed === value.allowed);
  const match = sameAccess.find(m => same(m.content, value.content));
  if (match) {
    if (direct) match.sources = uniqueSources([...match.sources, source]);
    return 'duplicate';
  }
  const existing = doc.items.find(m => !m.arch && canRead(m, value.allowed) && same(m.heading, value.heading));
  if (direct && !existing) {
    doc.items.unshift(createEntry(value, [source]));
    return 'saved';
  }
  if (existing) Object.assign(value, { core: existing.core, type: existing.type, allowed: existing.allowed });
  const why = existing
    ? 'A saved entry has the same title. Review the new wording.'
    : 'Suggested in a conversation. Confirm the wording and access.';
  return propose(doc, value, existing ? [existing.id] : [], [source], why) ? 'pending' : 'duplicate';
}

function applyReview(doc, ids, accept) {
  const seen = new Set();
  const newTitles = new Set();
  const selected = ids.map(id => {
    const p = doc.pending.find(row => row.id === id);
    if (!p || (accept && stale(doc, p))) throw Error('The source changed. Refresh and review the latest version.');
    if (accept && !p.ids.length) {
      if (newTitles.has(p.heading)) throw Error('Review suggestions for the same topic separately.');
      newTitles.add(p.heading);
    }
    for (const target of p.ids) {
      if (accept && seen.has(target)) throw Error('Review overlapping changes separately.');
      seen.add(target);
    }
    return p;
  });
  for (const p of selected) {
    if (!accept) {
      doc.dismissed.unshift(p.signature);
      doc.dismissed = doc.dismissed.slice(0, 100);
    } else {
      const [first, ...rest] = candidates(doc, p.ids);
      if (!first) doc.items.unshift(createEntry(p, p.sources));
      else {
        const old = [first, ...rest];
        if (old.some(m => m.allowed !== p.allowed || m.core !== p.core)) throw Error('The access rules changed.');
        if (p.action === 'promote') revise(first, { core: true });
        else if (p.action === 'archive') revise(first, { arch: true });
        else revise(first, fields(p));
        first.sources = uniqueSources([...old.flatMap(m => m.sources), ...p.sources]);
        for (const other of rest) revise(other, { arch: true });
      }
    }
    doc.pending = doc.pending.filter(c => c.id !== p.id);
  }
  record(doc, (accept ? 'Accepted' : 'Dismissed') + ' · ' + ids.length);
}

class MemoryStore extends EventEmitter {
  constructor(dataDir, projects) {
    super();
    this.root = path.join(dataDir, 'memory');
    this.projects = projects;
    this.backups = new Map();
    this.cache = new Map();
  }

  file(scope) {
    if (scope === 'user') return path.join(this.root, 'USER.md');
    if (typeof scope !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scope) || !this.projects.get(scope)) throw Error('Unknown memory scope.');
    return path.join(this.root, 'projects', scope, 'MEMORY.md');
  }

  // Deletion confirmation displays headings only, never the source conversation.
  affectedBy(taskId) {
    const scopes = ['user', ...this.projects.items.map(p => p.id)];
    return scopes.flatMap(scope => {
      const doc = this.readable(scope);
      if (!doc) return [];
      return doc.items
        .filter(m => m.sources.some(s => s.task === taskId))
        .map(m => ({
          id: m.id,
          scope,
          heading: m.heading,
        }));
    });
  }

  // A damaged file of one project must not stand in the way of the others.
  readable(scope) {
    try { return this.read(scope); } catch { return null; }
  }

  read(scope) {
    const file = this.file(scope);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
      this.cache.delete(scope);
      return { ...defaults(), stamp: '' };
    }
    if (!stat.isFile() || stat.size > MAX_SIZE) throw Error('Cannot open this memory file.');
    const key = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
    const prior = this.cache.get(scope);
    if (prior?.key === key) return prior.doc;
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const doc = { ...decode(raw), stamp: HASH(raw) };
      this.cache.set(scope, { key, doc });
      return doc;
    } catch {
      throw Error('Memory could not be read. Check the local file before making changes.');
    }
  }

  // Called synchronously by the one main process holding the user-data lock.
  edit(scope, stamp, fn, undoable = true) {
    const file = this.file(scope);
    const before = this.read(scope);
    if (before.stamp !== stamp) throw Error('Memory changed in another session. Reload before saving.');
    const doc = structuredClone(before);
    delete doc.stamp;
    const result = fn(doc);
    const content = encode(doc);
    if (before.stamp === HASH(content)) return result;
    if (Buffer.byteLength(content) > MAX_SIZE) throw Error('Memory file is full. Export and remove unused entries.');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, content, { mode: 0o600, flag: 'wx', flush: true });
      if (this.read(scope).stamp !== stamp) throw Error('Memory changed during save. Reload and try again.');
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    this.cache.delete(scope);
    this.backups.delete(scope);
    if (undoable) this.backups.set(scope, { before, stamp: HASH(content) });
    this.emit('change', scope);
    return result;
  }

  // The settings tab needs counts, never the contents of unrelated projects.
  pendingCounts() {
    const counts = {};
    for (const scope of ['user', ...this.projects.items.map(p => p.id)]) {
      try {
        const n = this.read(scope).pending.length;
        if (n) counts[scope] = n;
      } catch { /* Opening that scope will show its read error. Other scopes still work. */ }
    }
    return counts;
  }

  list(scope) {
    const doc = this.read(scope);
    return {
      ...doc,
      pending: doc.pending.map(p => ({ ...p, stale: stale(doc, p) })),
      undoable: this.backups.get(scope)?.stamp === doc.stamp,
    };
  }

  mutate(scope, stamp, cmd) {
    const { op, id } = cmd;
    this.edit(
      scope,
      stamp,
      doc => {
        if (op === 'undo') {
          const saved = this.backups.get(scope);
          if (!saved || saved.stamp !== stamp) throw Error('This change can no longer be undone.');
          const { stamp: ignored, ...undo } = saved.before;
          for (const k of Object.keys(doc)) delete doc[k];
          Object.assign(doc, undo);
        } else if (op === 'prefs') {
          for (const k of ['enabled', 'personal', 'auto', 'suggest']) {
            if (typeof cmd[k] === 'boolean') doc.prefs[k] = cmd[k];
          }
          if (['Local only', 'Follow source', 'Claude', 'Codex'].includes(cmd.model)) doc.prefs.model = cmd.model;
        } else if (op === 'review') {
          if (!Array.isArray(cmd.ids) || !cmd.ids.length || new Set(cmd.ids).size !== cmd.ids.length)
            throw Error('Select suggestions first.');
          applyReview(doc, cmd.ids, cmd.accept === true);
        } else if (op === 'rewrite') {
          const p = doc.pending.find(x => x.id === id);
          if (!p) throw Error('This suggestion no longer exists.');
          if (p.action !== 'edit' || stale(doc, p)) throw Error('Refresh and review the latest version.');
          if (cmd.content !== undefined) p.content = safeText(cmd.content, 2400);
          // A new suggestion has no saved access rules. Changing its proposed
          // settings must not activate it or widen access to existing entries.
          if (cmd.allowed !== undefined || cmd.core !== undefined) {
            if (p.ids.length) throw Error('Change access on the saved memory instead.');
            if (cmd.allowed !== undefined) {
              if (!PROVIDERS.includes(cmd.allowed)) throw Error('Choose a provider.');
              p.allowed = cmd.allowed;
            }
            if (typeof cmd.core === 'boolean') p.core = cmd.core;
          }
        } else if (op === 'add') {
          const value = fields(cmd);
          const duplicate = doc.items.find(m => !m.arch && m.allowed === value.allowed && same(m.content, value.content));
          if (duplicate) throw Error('This memory is already saved.');
          const sameTitle = doc.items.some(m => !m.arch && same(m.heading, value.heading));
          if (sameTitle) throw Error('An active memory has this title. Edit the existing version or give this entry a distinct title.');
          doc.items.unshift(createEntry(value, cmd.source ? [cmd.source] : []));
        } else {
          const m = candidates(doc, [id])[0];
          if (op === 'delete') {
            doc.items = doc.items.filter(x => x.id !== id);
            doc.pending = doc.pending.filter(p => !p.ids.includes(id));
          } else if (op === 'archive') revise(m, { arch: !m.arch });
          else if (op === 'restore') {
            const old = m.history.find(x => x.rev === cmd.rev);
            if (!old) throw Error('No such version.');
            revise(m, { ...fields(old), arch: old.arch });
          } else if (op === 'update') revise(m, fields(cmd));
          else throw Error('Unknown memory action.');
        }
      },
      !['delete', 'undo'].includes(op)
    );
    return this.list(scope);
  }

  detach(taskId, remove = false) {
    for (const scope of ['user', ...this.projects.items.map(p => p.id)]) {
      const doc = this.readable(scope);
      if (!doc) continue;
      const from = m => m.sources.some(s => s.task === taskId);
      const backup = this.backups.get(scope)?.before;
      if (backup && (backup.pending.some(from) || backup.items.some(from))) this.backups.delete(scope);
      if (doc.pending.some(from) || doc.items.some(from)) {
        this.edit(
          scope,
          doc.stamp,
          d => {
            const gone = new Set(remove ? d.items.filter(from).map(m => m.id) : []);
            d.pending = d.pending.filter(p => !from(p) && !p.ids.some(id => gone.has(id)));
            d.items = d.items.filter(m => !gone.has(m.id));
            for (const m of d.items)
              for (const s of m.sources)
                if (s.task === taskId) {
                  delete s.task;
                  delete s.seq;
                  s.deleted = true;
                }
          },
          false
        );
      }
    }
  }

  forgetScope(scope) {
    this.cache.delete(scope);
    this.backups.delete(scope);
    this.emit('change', scope);
  }
}

module.exports = { MemoryStore, propose, capture, canRead, version, safeText, record, fields, createEntry, TYPES };
