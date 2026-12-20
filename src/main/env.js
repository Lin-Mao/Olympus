// Resolve the user's real shell environment and locate agent CLIs.
// Apps launched from Finder/Dock get a minimal PATH, so `claude` and `codex`
// installed via npm, Homebrew or nvm would otherwise not be found.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RETRY_MS = 60 * 1000;
let shellEnv = null;   // { env, ok, at }
let reading = null;

// { env, ok }: not ok when the shell did not answer, for example because it was slow to start.
function readLoginShellEnv() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') return resolve({ env: { ...process.env }, ok: true });
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    const marker = '__OLYMPUS_ENV__';
    execFile(shell, ['-ilc', `printf '${marker}'; env; printf '${marker}'`],
      { timeout: 8000, maxBuffer: 4 * 1024 * 1024, env: process.env },
      (err, stdout) => {
        const env = { ...process.env };
        let ok = false;
        if (!err && stdout) {
          const parts = stdout.split(marker);
          if (parts.length >= 3) {
            ok = true;
            for (const line of parts[1].split('\n')) {
              const i = line.indexOf('=');
              if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
            }
          }
        }
        resolve({ env, ok });
      });
  });
}

async function loadEnv(read) {
  const { env, ok } = await read();
  // Common install locations, in case the shell profile does not export them.
  const extra = [
    '/opt/homebrew/bin', '/usr/local/bin',
    path.join(os.homedir(), '.local/bin'),
    path.join(os.homedir(), '.npm-global/bin'),
    path.join(os.homedir(), '.homebrew/bin'),
    path.join(os.homedir(), '.claude/local'),
  ];
  const parts = (env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const p of extra) if (!parts.includes(p)) parts.push(p);
  env.PATH = parts.join(path.delimiter);
  env.TERM = env.TERM || 'xterm-256color';
  env.COLORTERM = 'truecolor';
  shellEnv = { env, ok, at: Date.now() };
}

// Callers that arrive together share one shell. When it did not answer, what we have is used and the
// shell is asked again later, so that a slow start does not hide the CLIs until Olympus restarts.
async function getEnv(read = readLoginShellEnv) {
  if (!shellEnv || (!shellEnv.ok && Date.now() - shellEnv.at >= RETRY_MS)) {
    reading ||= loadEnv(read).finally(() => { reading = null; });
    if (!shellEnv) await reading;
  }
  return shellEnv.env;
}

function which(cmd, envPath) {
  cmd = typeof cmd === 'string' ? cmd.trim() : '';
  if (!cmd) return null;
  // A path typed in Settings: ~ is the home folder, and it has to be a program, not a folder.
  if (cmd === '~' || cmd.startsWith('~/')) cmd = path.join(require('os').homedir(), cmd.slice(1));
  if (cmd.includes('/')) { try { return path.isAbsolute(cmd) && fs.statSync(cmd).isFile() ? cmd : null; } catch { return null; } }
  for (const dir of (envPath || '').split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, cmd);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch { /* keep looking */ }
  }
  return null;
}

async function resolveAgents(settings) {
  const env = await getEnv();
  return {
    claude: which(settings.claudePath?.trim() || 'claude', env.PATH),
    codex: which(settings.codexPath?.trim() || 'codex', env.PATH),
    shell: env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash'),
  };
}

function claudeHome(env) {
  return (env && env.CLAUDE_CONFIG_DIR) || path.join(os.homedir(), '.claude');
}

function codexHome(env) {
  return (env && env.CODEX_HOME) || path.join(os.homedir(), '.codex');
}

module.exports = { getEnv, which, resolveAgents, claudeHome, codexHome };
