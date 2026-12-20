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

module.exports = { fullFolder, isFolder, isRoot };
