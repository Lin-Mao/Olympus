// One text response without a resumable provider session. Used by cards, memory review and Quick Ask.
const { managedEnv, providerArgs } = require('./memory-context');
const os = require('os');
const { InputQueue } = require('./sessions/claude-session');
const { CodexRpc } = require('./sessions/codex-rpc');

async function withTimeout(promise, signal, timeout = 60000) {
  let timer, stop;
  const cancelled = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The request timed out. Please try again.')), timeout);
    stop = () => reject(new Error('Cancelled.'));
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
  try { return await Promise.race([promise, cancelled]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

async function runClaude(prompt, { env, executable, signal, system, model, measure, timeout, cwd = os.tmpdir(), isolated, web }) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  signal?.throwIfAborted();
  const input = new InputQueue();
  input.push({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' });
  const options = {
    cwd, env: { ...managedEnv(env, true), CLAUDE_AGENT_SDK_CLIENT_APP: 'olympus' },
    model: model || undefined, effort: 'low', systemPrompt: system, maxTurns: 1,
    tools: [], settingSources: [], strictMcpConfig: true, persistSession: false,
  };
  if (isolated) options.settings = { disableAllHooks: true, autoMemoryEnabled: false };
  if (web) {
    // A search, one or more page reads, then a final answer all need separate turns.
    options.maxTurns = 10;
    options.tools = ['WebSearch', 'WebFetch'];
    options.canUseTool = web.allowTool;
  }
  if (executable) options.pathToClaudeCodeExecutable = executable;
  const q = query({ prompt: input, options });
  const read = async () => {
    for await (const msg of q) {
      if (web && msg.type === 'assistant') {
        for (const block of msg.message?.content || []) {
          if (block.type === 'tool_use' && block.name === 'WebSearch') web.progress('search');
          if (block.type === 'tool_use' && block.name === 'WebFetch') web.progress('read');
        }
      }
      if (web && msg.type === 'user' && msg.tool_use_result) {
        const result = msg.tool_use_result;
        if (result.code >= 200 && result.code < 300) web.source(result.url);
        if (Array.isArray(result.results)) {
          for (const group of result.results) {
            if (Array.isArray(group?.content)) for (const hit of group.content) web.source(hit?.url);
          }
        }
      }
      if (msg.type !== 'result') continue;
      if (msg.is_error || msg.subtype !== 'success') throw new Error(msg.result || msg.errors?.join('\n') || 'Claude could not answer.');
      const u = msg.usage || {};
      measure?.((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0));
      return msg.result;
    }
    throw new Error('Claude Code exited without an answer.');
  };
  try { return await withTimeout(read(), signal, timeout); }
  finally { input.end(); try { q.close(); } catch { /* gone */ } }
}

async function runCodex(prompt, { env, bin, model, signal, system, schema, measure, timeout, cwd = os.tmpdir(), isolated, web, rpcFactory = (b, o) => new CodexRpc(b, o) }) {
  if (!bin) throw new Error('Could not find the codex CLI.');
  signal?.throwIfAborted();
  const args = ['app-server', '-c', 'features.hooks=false', ...providerArgs(true)];
  if (isolated) {
    for (const feature of ['shell_tool', 'shell_snapshot', 'apps', 'plugins', 'multi_agent', 'view_image', 'image_generation', 'goals']) {
      args.push('-c', 'features.' + feature + '=false');
    }
    args.push('-c', web ? 'web_search="live"' : 'web_search="disabled"', '-c', 'mcp_servers={}', '-c', 'history.persistence="none"');
  }
  const rpc = rpcFactory(bin, { cwd, env, args });
  const work = async () => {
    let text = '';
    const done = new Promise((resolve, reject) => {
      rpc.on('notification', (method, p) => {
        if (web && p.item?.type === 'webSearch') {
          const { action, results } = p.item;
          if (method === 'item/started') web.progress(action?.url ? 'read' : 'search');
          if (method === 'item/completed') {
            web.source(action?.url);
            if (Array.isArray(results)) for (const hit of results) web.source(hit?.url);
          }
        }
        if (method === 'thread/tokenUsage/updated') measure?.(p.tokenUsage?.total?.totalTokens);
        if (method === 'item/completed' && p.item?.type === 'agentMessage') text = p.item.text || text;
        if (method === 'error' && !p.willRetry) reject(new Error(p.error?.message || 'Codex could not answer.'));
        if (method === 'turn/completed') {
          if (p.turn?.status === 'completed') resolve(); else reject(new Error(p.turn?.error?.message || 'Codex could not answer.'));
        }
      });
      // Nothing here needs approval; refuse anything that asks.
      rpc.on('request', (_m, _p, id) => rpc.replyError(id, 'Not available.'));
      rpc.on('exit', ({ error }) => reject(new Error(error)));
    });
    done.catch(() => {});   // also reported by the calls below when they fail first
    await rpc.initialize(isolated ? { experimentalApi: true } : undefined);
    const params = { cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, baseInstructions: system };
    if (isolated) {
      params.environments = [];
      params.config = { project_doc_max_bytes: 0 };
    }
    if (model) params.model = model.id;
    const r = await rpc.call('thread/start', params, 30000);
    signal?.throwIfAborted();
    if (isolated && r?.thread?.ephemeral !== true) throw new Error('This Codex version did not confirm a temporary thread. Please update Codex.');
    const turn = { threadId: r?.thread?.id, input: [{ type: 'text', text: prompt, text_elements: [] }] };
    if (schema) turn.outputSchema = schema;
    if (!model || model.efforts?.includes('low')) turn.effort = 'low';
    await rpc.call('turn/start', turn, 30000);
    await done;
    return text;
  };
  try { return await withTimeout(work(), signal, timeout); } finally { rpc.close(); }
}

module.exports = { runClaude, runCodex };
