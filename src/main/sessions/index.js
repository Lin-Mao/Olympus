const { ClaudeSession } = require('./claude-session');
const { CodexSession } = require('./codex-session');

// Tests can swap in fake sessions with OLYMPUS_SESSION_FACTORY=/path/to/module.js
// (the module exports `createSession(task, ctx)`).
function createSession(task, ctx) {
  if (process.env.OLYMPUS_SESSION_FACTORY) return require(process.env.OLYMPUS_SESSION_FACTORY).createSession(task, ctx);
  if (task.agent === 'codex') return new CodexSession(task, { bin: ctx.bins.codex, env: ctx.env, readMemory: ctx.readMemory, readNotes: ctx.readNotes });
  return new ClaudeSession(task, { env: ctx.env, executable: ctx.claudeExecutable, readMemory: ctx.readMemory, readNotes: ctx.readNotes });
}

module.exports = { createSession };
