// All paths for review/merge/removal come from a workspace Olympus created, never from the renderer.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { getEnv } = require('./env');

const git = (cwd, ...args) => gitWith({}, cwd, ...args);
async function gitWith(extra, cwd, ...args) {
  const env = { ...await getEnv(), GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name];
  Object.assign(env, extra);
  const result = await exec('git', ['-c', 'core.quotepath=false', ...args], {
    cwd, env, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  });
  return result.stdout.replace(/\r?\n$/, '');
}

const head = (cwd) => git(cwd, 'rev-parse', '--verify', 'HEAD');
const currentBranch = (cwd) => git(cwd, 'branch', '--show-current');
const status = (cwd) => git(cwd, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all');

async function sourceInfo(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('Choose a local Git repository first.');
  const root = fs.realpathSync(await git(cwd, 'rev-parse', '--show-toplevel'));
  const subdir = path.relative(root, fs.realpathSync(cwd));
  const base = await head(root);
  if (subdir && (subdir.startsWith('..' + path.sep) || subdir === '..' ||
      await git(root, 'cat-file', '-t', base + ':' + subdir.split(path.sep).join('/')) !== 'tree')) {
    throw new Error('This folder is missing from the last commit.');
  }
  return { source: root, target: await currentBranch(root), base, subdir };
}

async function worktreeParent(source) {
  // Only use a repository's private checkout directory when it already exists
  // and Git ignores it. Never follow a symlink to a different location.
  const local = path.join(source, '.local');
  const dir = path.join(local, 'worktrees');
  if (fs.lstatSync(local, { throwIfNoEntry: false })?.isDirectory() &&
      fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    try {
      await git(source, 'check-ignore', '-q', '--', '.local/worktrees/');
      return dir;
    } catch (err) {
      if (err.code !== 1) throw err;
    }
  }
  return path.join(path.dirname(source), path.basename(source) + '-worktrees');
}

async function addWorktree(info, branch) {
  const { source, target, base, subdir } = info;
  if (!branch || branch.startsWith('-') || branch.startsWith('@{')) throw new Error('Enter a new Git branch name.');
  await git(source, 'check-ref-format', '--branch', branch);
  const parent = await worktreeParent(source);
  const root = path.join(parent, branch.replaceAll('/', '-'));
  if (fs.existsSync(root)) throw new Error('The worktree folder already exists. Choose another branch name.');
  if (fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The worktree location is a symbolic link.');
  if (await currentBranch(source) !== target || await head(source) !== base) throw new Error('The starting branch changed. Try again.');
  await git(source, 'worktree', 'add', '-b', branch, root, base);
  return { ...info, root, branch, cwd: path.join(root, subdir) };
}

async function checkWorktree(w) {
  if (w.removed) throw new Error('This worktree has been removed.');
  const { source, root, branch } = w;
  if (fs.realpathSync(root) !== root || fs.realpathSync(source) !== source ||
      !fs.lstatSync(path.join(root, '.git')).isFile() ||
      await git(root, 'rev-parse', '--show-toplevel') !== root ||
      await currentBranch(root) !== branch) {
    throw new Error('The worktree location or checked-out branch has changed.');
  }
  const common = async (dir) => fs.realpathSync(await git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  if (await common(root) !== await common(source)) throw new Error('The worktree belongs to another repository.');
  const entries = (await git(source, 'worktree', 'list', '--porcelain', '-z')).split('\0\0');
  const entry = entries.find((row) => row.startsWith('worktree ' + root + '\0'));
  if (!entry || entry.includes('\0locked')) throw new Error('The worktree is missing or locked.');
}

// A text diff omits the contents of untracked and binary files. Include their
// metadata in the review token so a later save invalidates the confirmation.
async function pendingFiles(root) {
  const names = await git(root, 'ls-files', '--modified', '--others', '--exclude-standard', '-z');
  return [...new Set(names.split('\0').filter(Boolean))].map((name) => {
    const st = fs.lstatSync(path.join(root, name), { bigint: true, throwIfNoEntry: false });
    return [name, st ? String(st.ctimeNs) : null];
  });
}

// Every file that differs from `since`, edits first in the order of the diff, then new files Git does
// not track yet: { path, added, removed } (null for binary files) or { path, untracked: true }.
async function changedFiles(root, since) {
  const [edits, others] = await Promise.all([
    git(root, '--no-optional-locks', 'diff', '--numstat', '--no-renames', '--no-ext-diff', '-z', since, '--'),
    git(root, 'ls-files', '--others', '--exclude-standard', '-z'),
  ]);
  const count = (n) => (n === '-' ? null : Number(n));
  return [
    ...edits.split('\0').filter(Boolean).map((row) => {
      const [added, removed, ...name] = row.split('\t');
      return { path: name.join('\t'), added: count(added), removed: count(removed) };
    }),
    ...others.split('\0').filter(Boolean).map((name) => ({ path: name, untracked: true })),
  ];
}

// Files that would conflict if this checkout were merged into `target` now, edits included. Nothing
// is touched: uncommitted edits go through a private copy of the index into a commit no branch has.
// New untracked files are left out (they can be large); merging checks those itself.
async function conflictsWith(root, target, tip, since, edited) {
  if (since === target) return [];   // the other side has not moved
  let tmp;
  try {
    let commit = tip;
    if (edited) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-index-'));
      const index = path.join(tmp, 'index');
      fs.copyFileSync(await git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'index'), index);
      const env = { GIT_INDEX_FILE: index };
      for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(env, { [`GIT_${who}_NAME`]: 'Olympus', [`GIT_${who}_EMAIL`]: 'olympus@localhost' });
      await gitWith(env, root, 'add', '--update', '--', ':/');
      const tree = await gitWith(env, root, 'write-tree');
      commit = await gitWith(env, root, '-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', tip, '-m', 'Olympus conflict check');
    }
    await git(root, 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', target, commit);
    return [];
  } catch (err) {
    if (err.code !== 1 || !err.stdout) return [];   // could not tell; merging checks again
    return [...new Set(err.stdout.split('\0').slice(1).filter(Boolean))];
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// What the button and the sidebar show, without the diff itself:
//   none | changed (not committed) | ready (committed, not merged) | conflict | merged
async function worktreeState(w) {
  await checkWorktree(w);
  const { root, target, base } = w;
  const [tip, changes] = await Promise.all([head(root), status(root)]);
  let destination = null;
  if (target) try { destination = await git(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${target}`); } catch { /* deleted */ }
  const since = destination ? await git(root, 'merge-base', destination, tip) : base;
  if (since === tip && !changes) return { state: tip === base ? 'none' : 'merged', files: 0 };
  const files = (await changedFiles(root, since)).length;
  if (destination && (await conflictsWith(root, destination, tip, since, !!changes)).length) return { state: 'conflict', files };
  return { state: changes ? 'changed' : 'ready', files };
}

async function reviewWorktree(w, paths) {
  await checkWorktree(w);
  const { source, root, target, base } = w;
  const [tip, destination, checkedOut, changes] = await Promise.all([head(root), head(source), currentBranch(source), status(root)]);
  const targetOK = !!target && checkedOut === target;
  const since = targetOK ? await git(root, 'merge-base', destination, tip) : base;
  let diff;
  try {
    // Only reading: without taking the index's lock, which would make the agent's own git commands fail.
    diff = await git(root, '--no-optional-locks', 'diff', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', since, '--');
  } catch (err) {
    if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw err;
    diff = err.stdout;
  }
  const merged = since === tip && targetOK;
  const [files, conflicts] = await Promise.all([
    changedFiles(root, since), targetOK ? conflictsWith(root, destination, tip, since, !!changes) : [],
  ]);
  // Files still in conflict (a stash popped onto edits, say) would be committed with their markers. A new
  // folder that is a repository of its own would be merged as a bare pointer, without its files.
  const unresolved = changes ? [...new Set((await git(root, 'ls-files', '-u', '-z')).split('\0').filter(Boolean).map((row) => row.split('\t').slice(1).join('\t')))] : [];
  const nested = files.filter((f) => f.untracked && (f.path.endsWith('/') || fs.existsSync(path.join(root, f.path, '.git')))).map((f) => f.path);
  const list = (names) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  const blocked = !targetOK ? 'The original folder must still be on its original named branch.'
    : merged && !changes ? 'No changes to merge.'
    : unresolved.length ? `Some files are still in conflict: ${list(unresolved)}. Resolve them in this session, then review again.`
    : nested.length ? `${list(nested)} ${nested.length === 1 ? 'is a Git repository' : 'are Git repositories'} of its own. A merge would keep only a pointer, not the files: move ${nested.length === 1 ? 'it' : 'them'} out of the worktree or add ${nested.length === 1 ? 'it' : 'them'} as a submodule, then review again.`
    : conflicts.length ? `There are conflicts with ${target}. Ask this session to merge ${target} and resolve them, then review again.`
    : await status(source) ? 'Commit or stash changes in the original folder before merging.' : '';
  const [pending, index] = changes ? await Promise.all([
    pendingFiles(root), git(root, 'diff', '--cached', '--raw', '--no-abbrev', '-z'),
  ]) : [[], ''];
  if (paths) for (const [name] of pending) paths.push(name);
  const token = crypto.createHash('sha256').update(JSON.stringify([tip, destination, checkedOut, changes, diff, pending, index])).digest('hex');
  const limit = 180000;
  return { token, tip, destination, merged, blocked, changes, files, conflicts, untouched: tip === base && !changes,
    diff: diff.length > limit ? diff.slice(0, limit) + '\n… Preview truncated' : diff };
}

async function checkIdleGit(cwd) {
  const dir = await git(cwd, 'rev-parse', '--absolute-git-dir');
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock', 'sequencer'].some((name) => fs.existsSync(path.join(dir, name)))) {
    throw new Error('Finish the pending Git operation first.');
  }
}

async function changeWorktree(w, action, token, trashItem) {
  const { root, source, branch, target } = w;
  const paths = [];
  const review = await reviewWorktree(w, paths);
  if (token !== review.token) throw new Error('The checkout changed. Review the changes again.');
  await checkIdleGit(root);
  if (action === 'discard') {
    // Move the entire checkout (including ignored files) to the system Trash.
    // Git can unregister a missing checkout without forcing a recursive removal.
    if (!trashItem) throw new Error('The system Trash is unavailable.');
    // Submodules keep their history in the worktree's own Git folder, outside the checkout. Git deletes
    // that folder with the worktree, for good: it goes to the Trash with the checkout.
    const own = await git(root, 'rev-parse', '--absolute-git-dir');
    const modules = path.join(own, 'modules');
    await trashItem(root);
    if (fs.existsSync(root)) throw new Error('The worktree could not be moved to the Trash.');
    w.removed = true;
    // All of its work is in the folder it came from: documents kept from it are found there (shelf.js).
    w.merged = !!review.merged && !review.changes;
    if (fs.existsSync(modules)) await trashItem(modules);
    await git(source, 'worktree', 'remove', root);
    if (review.merged && await head(source) === review.destination) {
      try {
        await git(source, 'branch', '-d', '--', branch);
        return 'Worktree moved to Trash. Merged branch removed.';
      } catch { /* keep the branch if Git cannot delete it safely */ }
    }
    return 'Worktree moved to Trash. Git branch kept: ' + branch;
  }
  if (action !== 'merge' && action !== 'commit-merge') throw new Error('Unknown worktree action.');
  if (review.blocked) throw new Error(review.blocked);
  await checkIdleGit(source);
  if (review.changes) {
    if (action !== 'commit-merge') throw new Error('Review the uncommitted files before merging.');
    // In parts: tens of thousands of new files would not fit on one command line.
    for (let i = 0; i < paths.length; i += 500) await git(root, '--literal-pathspecs', 'add', '--all', '--', ...paths.slice(i, i + 500));
    await git(root, 'commit', '-m', 'Save work from ' + branch);
  }
  const tip = await head(root);
  if (await status(root)) throw new Error('There are still local changes. Review the worktree again.');
  // Preflight conflicts without touching the original checkout or its index.
  const fork = await git(root, 'merge-base', review.destination, tip);
  if (fork !== review.destination && fork !== tip) {
    try { await git(root, 'merge-tree', '--write-tree', review.destination, tip); }
    catch (err) {
      if (err.code !== 1) throw err;
      throw new Error('Merge conflicts. Your commits are on ' + branch + '. Resolve them there before merging again.');
    }
  }
  if (await currentBranch(source) !== target || await head(source) !== review.destination || await status(source) ||
      await currentBranch(root) !== branch || await head(root) !== tip) {
    throw new Error('The checkout changed. Review the changes again.');
  }
  await git(source, 'merge', '--no-edit', '--no-overwrite-ignore', tip);
  return 'Merged ' + branch + ' into ' + target + '. The worktree is still available.';
}

module.exports = { sourceInfo, status, addWorktree, worktreeState, reviewWorktree, changeWorktree };
