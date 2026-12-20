// A folder somebody chose: for a project, a conversation, a terminal, or where sessions and notes are kept.
const fs = require('fs');
const path = require('path');

// The whole disk is no folder to work in or keep things in.
const isRoot = (p) => path.resolve(p) === path.parse(path.resolve(p)).root;

// A full path, written one way: no "..", no slash at the end. A relative one would depend on where
// Olympus was started, which is / for the installed app.
function fullFolder(value, what = 'The folder') {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) throw new Error(`${what} must be a full path.`);
  if (isRoot(value)) throw new Error(`${what} cannot be the whole disk. Choose a folder on it.`);
  return path.resolve(value);
}

const isFolder = (p) => !!fs.statSync(p, { throwIfNoEntry: false })?.isDirectory();

// Whether a path as written from a folder (path.relative) leads out of it. Only ".." itself does: a
// name may begin with two dots, and "..notes.md" or "..drafts/plan.md" is in the folder.
const leaves = (rel) => rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);

module.exports = { fullFolder, isFolder, isRoot, leaves };
