// Loaded into every unit test process (package.json). The tests make many temporary folders and not all
// of them remove theirs, also because a manager stopped after the cleanup writes its folder again:
// hundreds were left by every run. Each folder made in the system temp folder goes when its process ends.
const fs = require('fs');
const os = require('os');
const path = require('path');

const roots = [os.tmpdir(), fs.realpathSync(os.tmpdir())].map((p) => p + path.sep);
const made = new Set();
const note = (dir) => { if (typeof dir === 'string' && roots.some((r) => path.resolve(dir).startsWith(r))) made.add(dir); return dir; };

const mkdtempSync = fs.mkdtempSync;
fs.mkdtempSync = function (...args) { return note(mkdtempSync.apply(this, args)); };
const mkdtemp = fs.promises.mkdtemp;
fs.promises.mkdtemp = async function (...args) { return note(await mkdtemp.apply(this, args)); };
const mkdtempCb = fs.mkdtemp;
fs.mkdtemp = function (prefix, ...rest) {
  const cb = rest.pop();
  return mkdtempCb.call(this, prefix, ...rest, (err, dir) => cb(err, err ? dir : note(dir)));
};

process.on('exit', () => {
  for (const dir of made) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use or gone */ }
  }
});
