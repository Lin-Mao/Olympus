// A path in a reply is a reference, never permission to browse its parent.
// External previews have their own origin and do not enter the task's files.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { kindOf, relInside, resolveInside } = require('./artifacts');

const grants = new Map();
const invalid = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;

function forgetLinks(owner) {
  for (const [scope, grant] of grants) if (!owner || grant.owner === owner) grants.delete(scope);
}

function linkedRoot(tasks, scope, rel) {
  const grant = grants.get(scope);
  if (!grant || grant.rel !== rel || !tasks.get(grant.owner)) return null;
  // Recheck the exact real path, including on reload, after a symlink change.
  return resolveInside(grant.cwd, rel) === grant.file ? { cwd: grant.cwd, project: true } : null;
}

async function openDocumentLink(tasks, id, target, { confirm, open, reveal }) {
  const task = tasks.get(id);
  if (!task?.cwd || typeof target !== 'string' || !target || invalid.test(target) ||
      /^(?:[a-z][\w+.-]*:|\/\/)|\\/i.test(target)) throw Error('Invalid local file link.');
  const requested = target.startsWith('~/') ? path.join(os.homedir(), target.slice(2)) : path.resolve(task.cwd, target);
  let file, stat;
  try {
    file = fs.realpathSync(requested);
    stat = fs.statSync(file);
  } catch { throw Error('File not found or no longer accessible. Check the path and try again.'); }
  if (invalid.test(file) || (!stat.isFile() && !stat.isDirectory())) throw Error('Cannot open this path.');
  const kind = stat.isFile() && kindOf(file);
  if (!kind) {
    // Only send known document types to a default application. Never launch
    // an executable, app bundle or script supplied in a model response.
    const document = stat.isFile() && /\.(?:docx?|xlsx?|pptx?|pages|numbers|key|rtf|odt|ods|odp)$/i.test(file);
    if (!await confirm(document ? 'Open in the default app?' : 'Show in Finder?', file, document ? 'Open' : 'Show in Finder')) return null;
    if (document) {
      const error = await open(file);
      if (error) throw Error(error);
    } else reveal(file);
    return null;
  }
  const rel = !task.worktree?.removed && task.cwd !== tasks.chatDir && relInside(task.cwd, file);
  if (rel && !/^__(?:inline|uploads|view)\//.test(rel)) return { scope: id, rel, kind };
  const upload = task.uploadsDir && relInside(task.uploadsDir, file);
  if (upload && !upload.includes('/')) return { scope: id, rel: '__uploads/' + upload, kind };

  for (const [scope, grant] of grants) {
    if (grant.owner === id && grant.file === file) return { scope, rel: grant.rel, cwd: grant.cwd, kind };
  }
  if (!await confirm('Preview a file outside this session’s folder?',
    file + '\n\nAllow this preview to read only this file until the window closes or reloads. This does not give the agent access.', 'Preview')) return null;
  if (tasks.get(id) !== task || fs.realpathSync(file) !== file) throw Error('The file or session changed. Try again.');
  const scope = 'linked-' + randomUUID();
  const link = { scope, cwd: path.dirname(file), rel: path.basename(file), kind };
  grants.set(scope, { ...link, owner: id, file });
  return link;
}

module.exports = { openDocumentLink, linkedRoot, forgetLinks };
