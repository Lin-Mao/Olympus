// Resolve the user's real shell environment and locate agent CLIs.
// Apps launched from Finder/Dock get a minimal PATH, so `claude` and `codex`
// installed via npm, Homebrew or nvm would otherwise not be found.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let shellEnv = null;

function readLoginShellEnv() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') return resolve({ ...process.env });
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    const marker = '__OLYMPUS_ENV__';
    execFile(shell, ['-ilc', `printf '${marker}'; env; printf '${marker}'`],
      { timeout: 8000, maxBuffer: 4 * 1024 * 1024, env: process.env },
      (err, stdout) => {
        const env = { ...process.env };
        if (!err && stdout) {
          const parts = stdout.split(marker);
          if (parts.length >= 3) {
            for (const line of parts[1].split('\n')) {
              const i = line.indexOf('=');
              if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
            }
          }
        }
        resolve(env);
      });
  });
}

async function getEnv() {
  if (!shellEnv) {
    shellEnv = await readLoginShellEnv();
    // Common install locations, in case the shell profile does not export them.
    const extra = [
      '/opt/homebrew/bin', '/usr/local/bin',
      path.join(os.homedir(), '.local/bin'),
      path.join(os.homedir(), '.npm-global/bin'),
      path.join(os.homedir(), '.homebrew/bin'),
      path.join(os.homedir(), '.claude/local'),
    ];
    const parts = (shellEnv.PATH || '').split(path.delimiter).filter(Boolean);
    for (const p of extra) if (!parts.includes(p)) parts.push(p);
    shellEnv.PATH = parts.join(path.delimiter);
    shellEnv.TERM = shellEnv.TERM || 'xterm-256color';
    shellEnv.COLORTERM = 'truecolor';
  }
  return shellEnv;
}

function which(cmd, envPath) {
  if (!cmd) return null;
  if (cmd.includes('/')) return fs.existsSync(cmd) ? cmd : null;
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
    claude: which(settings.claudePath || 'claude', env.PATH),
    codex: which(settings.codexPath || 'codex', env.PATH),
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
