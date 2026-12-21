// Loaded into every unit test process (package.json), and by each end-to-end test. The tests make many temporary folders and not all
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

// End-to-end tests load this too (their first line). Most of them never removed their folder, a whole
// profile each: a night of them in a loop left thousands of folders and gigabytes. One that fails keeps
// its folder, to be looked at, and says where it is. OLYMPUS_KEEP_TEMP=1 keeps it after a pass as well.
const endToEnd = !!process.versions.electron || /[\\/]test[\\/]e2e[\\/]/.test(process.argv[1] || '');
process.on('exit', (code) => {
  if (!made.size) return;
  if (endToEnd && (code !== 0 || process.env.OLYMPUS_KEEP_TEMP === '1')) {
    const there = [...made].filter((dir) => fs.existsSync(dir));
    if (there.length) console.error(`Temporary folders kept: ${there.join(' ')}`);
    // Screenshots and reports are not in them unless --out says so (see `out` in each test).
    const results = path.join(os.tmpdir(), 'olympus-out');
    if (process.exitCode !== 0 && code !== 0 && fs.existsSync(results)) console.error(`What the test wrote for a look, if anything: ${results}`);
    return;
  }
  // The app is still putting things in order when it says it ends (agents being stopped write their last
  // lines, Chromium its own files into the profile): its folder goes from outside, once the process is gone.
  if (process.versions.electron) {
    try {
      require('child_process').spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; sleep 1; rm -rf -- "$@"', String(process.pid), ...made],
        { detached: true, stdio: 'ignore' }).unref();
    } catch { /* left behind this once */ }
    return;
  }
  for (const dir of made) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use or gone */ }
  }
});
