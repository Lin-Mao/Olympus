// Only Save as chat crosses into the task store. No native thread ID, project
// context, card, memory lookup or working folder is needed for a question.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getEnv, resolveAgents } = require('./env');
const { runClaude, runCodex } = require('./ephemeral');

const SYSTEM = [
  'Answer the user directly in their language. Use Markdown where helpful.',
  'This is a temporary text conversation. Do not use tools, access files or store memories.',
  'The earlier exchanges, if provided, are context. Answer only the new message.',
].join(' ');

function withHistory(turns, text) {
  if (!turns.length) return text;
  return 'Previous exchanges in this chat (JSON):\n' + JSON.stringify(turns.map(({ question, answer }) => ({ question, answer })))
    + '\n\nNew user message:\n' + text;
}

async function askProvider(agent, prompt, signal, settings) {
  const [env, bins] = await Promise.all([getEnv(), resolveAgents(settings)]);
  signal.throwIfAborted();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-ask-'));
  const options = { cwd, env, signal, system: SYSTEM, timeout: 120000, isolated: true };
  try {
    if (agent === 'codex') {
      const model = settings.codexModel ? { id: settings.codexModel } : null;
      return await runCodex(prompt, { ...options, bin: bins.codex, model });
    }
    return await runClaude(prompt, { ...options, model: settings.claudeModel, executable: settings.claudeUseInstalled ? bins.claude : null });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

class QuickAsk {
  constructor(tasks, settings, run = askProvider) {
    this.tasks = tasks;
    this.settings = settings;
    this.run = run;
    this.turns = [];
  }

  async ask(agent, text) {
    if (this.request) throw new Error('A reply is already in progress.');
    if (!['claude', 'codex'].includes(agent) || (this.agent && agent !== this.agent)) throw new Error('Start a new Quick Ask to change provider.');
    const question = typeof text === 'string' && text.trim();
    if (!question) throw new Error('Write a question first.');
    const at = Date.now();
    const request = this.request = new AbortController();
    try {
      const answer = (await this.run(agent, withHistory(this.turns, question), request.signal, this.settings.get()))?.trim();
      request.signal.throwIfAborted();
      if (!answer) throw new Error('No answer received. Please try again.');
      this.agent = agent;
      this.turns.push({ question, answer, at, answeredAt: Date.now() });
      return answer;
    } finally {
      if (this.request === request) this.request = null;
    }
  }

  stop() {
    this.request?.abort();
    this.request = null;
  }

  discard() {
    this.stop();
    this.agent = null;
    this.turns = [];
  }

  save() {
    if (this.request || !this.turns.length) throw new Error('Wait for an answer before saving.');
    const task = this.tasks.saveQuickAsk(this.agent, this.turns);
    this.discard();
    return task.id;
  }
}

module.exports = { QuickAsk, withHistory };
