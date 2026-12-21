// Offline integration: real Claude Agent SDK and Codex app-server, only
// synthetic memories, temporary homes and local model responses.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const zlib = require('node:zlib');
const { TaskManager } = require('../../src/main/tasks');
const { ClaudeSession } = require('../../src/main/sessions/claude-session');
const { CodexSession } = require('../../src/main/sessions/codex-session');
const { claudeName, codexTool, unavailable } = require('../../src/main/sessions/memory-tool');
const { start } = require('./fake-anthropic');

async function codexEndpoint(plan) {
  let count = 0;
  const server = http.createServer((req, res) => {
    const data = [];
    req.on('data', b => data.push(b));
    req.on('end', () => {
      if (!req.url.includes('responses')) return res.writeHead(404).end('{}');
      const buf = Buffer.concat(data);
      const body = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(buf) : buf);
      const result = plan(body);
      const id = 'resp_' + ++count;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
      send('response.created', { response: { id, status: 'in_progress', output: [] } });
      const item = result.tool
        ? { type: 'function_call', call_id: 'call_' + count, name: result.tool.name, arguments: JSON.stringify(result.tool.input) }
        : { type: 'message', id: 'msg_' + count, role: 'assistant', content: [{ type: 'output_text', text: result.text }] };
      send('response.output_item.done', { item });
      send('response.completed', { response: { id, status: 'completed', output: [] } });
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}

async function exercise(agent, autonomy) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oly-lookup-'));
  const cwd = path.join(tmp, 'work');
  fs.mkdirSync(cwd);
  const config = path.join(tmp, '.codex');
  fs.mkdirSync(config);
  const calls = [];
  const name = agent === 'claude' ? claudeName : codexTool.name;
  const ask = 'SyntheticCheck442';
  let marker = 'SAMPLE_ENTRY_1792';
  let prompt = ask;
  const hidden = 'DO_NOT_DISCLOSE_8691';
  let available, denied;
  const reply = body => {
    const raw = JSON.stringify(body);
    if (!raw.includes(prompt)) return { text: 'Done.' };
    calls.push({
      registered: JSON.stringify(body.tools || []).includes(name),
      index: raw.includes(available),
      body: raw.includes(marker),
      leaked: raw.includes(hidden),
      refused: raw.includes(unavailable),
    });
    if (calls.length > 2) return { text: 'Done.' };
    return { tool: { name, input: { id: calls.length === 1 ? denied : available } } };
  };
  const api = agent === 'claude' ? await start(0, reply) : await codexEndpoint(reply);
  const url = 'http://127.0.0.1:' + api.port;
  const env = {
    PATH: process.env.PATH,
    HOME: tmp,
    CODEX_HOME: config,
    CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'),
    USER: 'test',
    LANG: 'en_US.UTF-8',
    NO_PROXY: 'localhost,127.0.0.1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    ANTHROPIC_API_KEY: 'sk-ant-fake',
    ANTHROPIC_BASE_URL: url,
    LOCAL_SAMPLE_KEY: 'mock',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
  };
  fs.writeFileSync(
    path.join(config, 'config.toml'),
    [
      'model_provider = "offline"',
      'model = "gpt-5.4"',
      '[model_providers.offline]',
      'name = "Offline"',
      'wire_api = "responses"',
      'env_key = "LOCAL_SAMPLE_KEY"',
      'base_url = "' + url + '/v1"',
      '[projects.' + JSON.stringify(cwd) + ']',
      'trust_level = "trusted"',
    ].join('\n')
  );
  const settings = { get: () => ({ taskRoot: tmp, maxParallel: 1, idleMinutes: 5, notifications: false }) };
  const tm = new TaskManager(tmp, settings, {
    sessionFactory(task, { readMemory }) {
      return agent === 'claude'
        ? new ClaudeSession(task, { env, readMemory })
        : new CodexSession(task, { env, readMemory, bin: 'codex' });
    },
  });
  try {
    const projectId = tm.projects.save({ name: 'Sample', cwd }).id;
    const add = (heading, content) =>
      tm.memory.mutate(projectId, tm.memory.read(projectId).stamp, { op: 'add', type: 'file', heading, content, allowed: 'Both' })
        .items[0].id;
    available = add('Kite', marker);
    denied = add('Balloon', hidden);
    const task = tm.create({ prompt: ask, agent, autonomy, projectId, memory: { [denied]: 'skip' } });
    async function verify(stage) {
      const end = Date.now() + 18000;
      while (task.status === 'running' && Date.now() < end) await new Promise(r => setTimeout(r, 50));
      assert.equal(task.status, 'done', task.error || 'did not finish');
      assert.ok(calls[0]?.registered && calls[0].index && !calls[0].body, stage + ' registration: ' + JSON.stringify(calls));
      assert.ok(calls[1]?.refused && !calls[1].body);
      assert.ok(calls[2]?.body && !calls.some(r => r.leaked));
      assert.deepEqual(
        task.lastMemory.refs.filter(r => r.id === available).map(r => r.mode),
        ['lookup']
      );
      assert.ok(!JSON.stringify(tm.events(task.id)).includes(marker));
      console.log(agent, autonomy, stage, 'passed');
    }
    await verify('new');
    const sid = task.sessionId;
    assert.ok(sid);
    tm.closeSession(task.id);
    await new Promise(r => setTimeout(r, 350));
    marker = 'SECOND_ENTRY_7490';
    prompt = 'AnotherCheck7490';
    available = add('Eagle', marker);
    calls.length = 0;
    tm.send(task.id, prompt, [], { [denied]: 'skip' });
    await verify('resume');
    assert.equal(task.sessionId, sid);
  } finally {
    tm.stopAll();
    api.server.close();
    await new Promise(r => setTimeout(r, 250));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

(async () => {
  for (const agent of ['codex', 'claude']) {
    for (const level of ['read', 'edits']) {
      try {
        await exercise(agent, level);
      } catch (err) {
        console.error(err);
        process.exitCode = 1;
      }
    }
  }
})();
