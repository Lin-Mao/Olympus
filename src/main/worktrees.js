// All paths for review/merge/removal come from a workspace Olympus created, never from the renderer.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { getEnv } = require('./env');

async function git(cwd, ...args) {
  const env = { ...await getEnv(), GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name];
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

async function reviewWorktree(w, paths) {
  await checkWorktree(w);
  const { source, root, target, base } = w;
  const [tip, destination, checkedOut, changes] = await Promise.all([head(root), head(source), currentBranch(source), status(root)]);
  const targetOK = !!target && checkedOut === target;
  const since = targetOK ? await git(root, 'merge-base', destination, tip) : base;
  let diff;
  try {
    diff = await git(root, 'diff', '--no-color', '--no-ext-diff', '--no-textconv', since, '--');
  } catch (err) {
    if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw err;
    diff = err.stdout;
  }
  const merged = since === tip && targetOK;
  const blocked = !targetOK ? 'The original folder must still be on its original named branch.'
    : await status(source) ? 'Commit or stash changes in the original folder before merging.'
    : merged && !changes ? 'No changes to merge.' : '';
  const [pending, index] = changes ? await Promise.all([
    pendingFiles(root), git(root, 'diff', '--cached', '--raw', '--no-abbrev', '-z'),
  ]) : [[], ''];
  if (paths) for (const [name] of pending) paths.push(name);
  const token = crypto.createHash('sha256').update(JSON.stringify([tip, destination, checkedOut, changes, diff, pending, index])).digest('hex');
  const limit = 180000;
  return { token, tip, destination, merged, blocked, changes,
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
    await trashItem(root);
    if (fs.existsSync(root)) throw new Error('The worktree could not be moved to the Trash.');
    w.removed = true;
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
    if (paths.length) await git(root, '--literal-pathspecs', 'add', '--all', '--', ...paths);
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

module.exports = { sourceInfo, status, addWorktree, reviewWorktree, changeWorktree };
