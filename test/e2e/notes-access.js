// Offline integration: what Claude Code and Codex can read of the user's notes. The real CLIs, temporary
// homes, made-up notes and local model responses; nothing is sent anywhere.
// Run with: node test/e2e/notes-access.js
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Notes } = require('../../src/main/notes');
const { TaskManager } = require('../../src/main/tasks');
const { ClaudeSession } = require('../../src/main/sessions/claude-session');
const { CodexSession } = require('../../src/main/sessions/codex-session');
const notesTool = require('../../src/main/sessions/notes-tool');
const { start } = require('./fake-anthropic');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The commands of the processes started from here, and of theirs.
function children(pid = process.pid) {
  const { execFileSync } = require('node:child_process');
  let rows = [];
  try { rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean); } catch { return []; }
  const out = [];
  const walk = (parent) => { for (const [, id, ppid, command] of rows) if (+ppid === parent && !/^ps /.test(command)) { out.push(command.slice(0, 80)); walk(+id); } };
  walk(pid);
  return out;
}

async function codexEndpoint(plan) {
  let count = 0;
  const server = http.createServer((req, res) => {
    const data = [];
    req.on('data', (b) => data.push(b));
    req.on('end', () => {
      if (!req.url.includes('responses')) return res.writeHead(404).end('{}');
      const raw = Buffer.concat(data);
      const { tool, text } = plan(JSON.parse(req.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(raw) : raw));
      const id = `resp_${++count}`;
      const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      send('response.created', { response: { id, status: 'in_progress', output: [] } });
      send('response.output_item.done', { item: tool ? { type: 'function_call', call_id: `call_${count}`, name: tool.name, arguments: JSON.stringify(tool.input) }
        : { type: 'message', id: `msg_${count}`, role: 'assistant', content: [{ type: 'output_text', text }] } });
      send('response.completed', { response: { id, status: 'completed', output: [] } });
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

// What the last tool call gave back, as the model sees it.
function lastResult(agent, body) {
  if (agent === 'codex') return JSON.stringify(body.input.findLast((x) => /_output$/.test(x.type))?.output ?? '');
  const blocks = (body.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : []));
  return JSON.stringify(blocks.findLast((b) => b.type === 'tool_result')?.content ?? '');
}

async function exercise(agent, autonomy) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oly-access-')));
  const cwd = path.join(tmp, 'work');
  const home = path.join(tmp, '.codex');
  const dir = path.join(tmp, 'My [Notes] 1');
  const added = path.join(tmp, 'added [x] {y}');
  for (const d of [cwd, home, added]) fs.mkdirSync(d);
  let steps = [], results = [], tools = '';
  const reply = (body) => {
    if (!steps.length && !results.waiting) return { text: 'Done.' };
    tools = JSON.stringify(body.tools || []);
    if (results.waiting) results.push(lastResult(agent, body));
    const tool = steps.shift();
    results.waiting = !!tool;
    return tool ? { tool } : { text: 'Done.' };
  };
  const api = agent === 'claude' ? await start(0, (body) => (body.tools?.length ? reply(body) : { text: 'Done.' })) : await codexEndpoint(reply);
  const url = `http://127.0.0.1:${api.port}`;
  const env = {
    PATH: process.env.PATH, HOME: tmp, CODEX_HOME: home, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'), SHELL: '/bin/zsh', USER: 'test', LANG: 'en_US.UTF-8',
    NO_PROXY: 'localhost,127.0.0.1', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    ANTHROPIC_API_KEY: 'sk-ant-fake', ANTHROPIC_BASE_URL: url, LOCAL_SAMPLE_KEY: 'mock',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
  };
  // sandbox_mode: an old setting of the user's must not get in the way.
  fs.writeFileSync(path.join(home, 'config.toml'), ['model_provider = "offline"', 'model = "gpt-5.4"', 'sandbox_mode = "workspace-write"', '[model_providers.offline]', 'name = "Offline"',
    'wire_api = "responses"', 'env_key = "LOCAL_SAMPLE_KEY"', `base_url = "${url}/v1"`].join('\n'));
  let notes;
  const tm = new TaskManager(tmp, { get: () => ({ taskRoot: path.join(tmp, 'tasks'), maxParallel: 1, idleMinutes: 5 }) }, {
    notes: () => notes,
    sessionFactory: (task, ctx) => (agent === 'claude' ? new ClaudeSession(task, { ...ctx, env, executable: null }) : new CodexSession(task, { ...ctx, env, bin: 'codex' })),
  });
  notes = new Notes({ dataDir: tmp, folder: () => dir, watch: false, hasProject: (id) => !!tm.projects.get(id) });
  const note = (project, title, text) => { const id = notes.create(project, title); notes.write(id, text); return id; };
  const requests = [];
  tm.on('attention', (t, kind) => {
    if (kind !== 'request') return;
    const ev = tm.events(t.id).findLast((e) => e.kind === 'request');
    requests.push(ev);
    setImmediate(() => tm.respond(t.id, ev.id, { decision: 'deny' }));
  });
  // Runs the calls in one turn and returns what each gave the model.
  let task;
  const turn = async (...calls) => {
    steps = [...calls]; results = []; results.waiting = false;
    if (task) tm.send(task.id, 'go on'); else task = tm.create({ prompt: 'look', agent, autonomy, projectId: mine, addDirs: [added] });
    for (const end = Date.now() + 40000; Date.now() < end; await sleep(40)) if (['done', 'failed', 'stopped'].includes(task.status)) break;
    assert.equal(task.status, 'done', task.error || `still ${task.status}`);
    assert.equal(results.length, calls.length);
    return results;
  };
  const name = agent === 'claude' ? notesTool.claudeName : notesTool.codexTool.name;
  const ask = (input) => ({ name, input });
  const shell = (cmd) => (agent === 'claude' ? { name: 'Bash', input: { command: cmd, description: 'x' } } : { name: 'exec_command', input: { cmd, yield_time_ms: 4000 } });
  let mine, other;
  try {
    mine = tm.projects.save({ name: 'Mine', cwd }).id;
    const elsewhere = path.join(tmp, 'elsewhere'); fs.mkdirSync(elsewhere);
    other = tm.projects.save({ name: 'Other', cwd: elsewhere }).id;
    const linked = note(mine, 'Linked title', 'LINKED_BODY');
    const foreign = note(other, 'Foreign title', 'SECRET_FOREIGN');
    const loose = note(null, 'Loose title', 'SECRET_LOOSE');
    const file = path.join(dir, 'Loose title.md');

    const [list, read, ...refused] = await turn(ask({}), ask({ id: linked }), ask({ id: foreign }), ask({ id: loose }));
    assert.ok(tools.includes(name), 'the tool is there');
    assert.match(list, /Linked title/);
    assert.doesNotMatch(list, /Foreign|Loose/);
    assert.match(read, /LINKED_BODY/);
    for (const r of refused) { assert.ok(r.includes(notesTool.unavailable)); assert.doesNotMatch(r, /SECRET/); }
    const events = JSON.stringify(tm.events(task.id));
    assert.match(events, /"name":"Note","summary":"Linked title"/);
    assert.doesNotMatch(events, /LINKED_BODY|SECRET/);

    // Unlinked: out of reach in the same conversation. Linked: there at once.
    notes.link(linked, null);
    notes.link(loose, mine);
    const [after, gone, now] = await turn(ask({}), ask({ id: linked }), ask({ id: loose }));
    assert.ok(/Loose title/.test(after) && !/Linked title/.test(after));
    assert.doesNotMatch(gone, /LINKED_BODY/);
    assert.match(now, /SECRET_LOOSE/);
    notes.link(loose, null);

    // Straight to the files. What was read before is in the CLI's own log of the conversation, so not there.
    const q = (p) => `'${p}'`;
    const direct = agent === 'claude'
      ? [{ name: 'Read', input: { file_path: file } }, { name: 'Grep', input: { pattern: 'SECRET', path: tmp, output_mode: 'content' } }, { name: 'Glob', input: { pattern: '**/*title.md', path: tmp } },
        ...(autonomy === 'read' ? [] : [shell(`cat ${q(file)}`), shell(`ls ${q(dir)}`), shell(`cd ${q(dir)} && cat *.md`), { name: 'Write', input: { file_path: file, content: 'CHANGED' } }])]
      : [shell(`cat ${q(file)}`), shell(`ls ${q(dir)}`), shell(`grep -r --exclude-dir=.codex SECRET ${q(tmp)} 2>&1 | head`), shell(`python3 -c "print(open(${q(file)}).read())"`), shell(`cat ${q(path.join(tmp, 'notes.json'))}`), shell(`echo CHANGED > ${q(file)}`)];
    const got = await turn(...direct);
    const open = got.map((r, i) => (/SECRET_|Foreign title\.md|"Foreign title"/.test(r) ? JSON.stringify(direct[i]) : null)).filter(Boolean);
    if (agent === 'codex' && autonomy === 'full') assert.ok(open.length, 'Full access has no sandbox, as documented');
    else {
      assert.deepEqual(open, []);
      assert.equal(fs.readFileSync(file, 'utf8'), 'SECRET_LOOSE');
    }
    // The rest works as before.
    if (autonomy !== 'read') {
      for (const made of [path.join(cwd, 'made.txt'), path.join(added, 'made.txt')]) {
        await turn(agent === 'claude' ? { name: 'Write', input: { file_path: made, content: 'ok' } } : shell(`echo ok > ${q(made)}`));
        assert.equal(fs.readFileSync(made, 'utf8').trim(), 'ok');
      }
    }
    // Other settings changed on the way do not open it.
    if (agent === 'claude' && autonomy === 'full') {
      await tm.live.get(task.id).session.configure({ ...task, effort: 'low' }, ['effort']);
      assert.doesNotMatch((await turn({ name: 'Read', input: { file_path: file } }))[0], /SECRET/);
    }
    if (agent === 'codex' && autonomy === 'edits') {
      await tm.setAutonomy(task.id, 'auto');
      assert.doesNotMatch((await turn(shell(`cat ${q(file)}`)))[0], /SECRET/);
      await tm.setAutonomy(task.id, 'read');
      const [a, b] = await turn(shell(`cat ${q(file)}`), shell('echo no > no.txt'));
      assert.doesNotMatch(a, /SECRET/);
      assert.ok(!fs.existsSync(path.join(cwd, 'no.txt')), b);
    }
    // After a sleep the same conversation goes on in a new process, with the folder still closed and
    // the linked notes still there.
    if (autonomy === 'edits') {
      const sid = task.sessionId;
      assert.ok(sid);
      tm.closeSession(task.id);
      await sleep(400);
      notes.link(loose, mine);
      const [again, listed] = await turn(agent === 'claude' ? { name: 'Read', input: { file_path: path.join(dir, 'Foreign title.md') } } : shell(`cat ${q(path.join(dir, 'Foreign title.md'))}`), ask({}));
      assert.equal(task.sessionId, sid, 'the same conversation');
      assert.doesNotMatch(again, /SECRET/);
      assert.match(listed, /Loose title/);
      notes.link(loose, null);
    }
    assert.doesNotMatch(JSON.stringify(tm.events(task.id).filter((e) => e.kind === 'note')), /cannot keep your notes/);
    console.log('passed:', agent, autonomy, requests.length ? `(${requests.length} requests denied)` : '');
  } catch (err) {
    console.error(agent, autonomy, err, results.map((r) => r.slice(0, 260)));
    process.exitCode = 1;
  } finally {
    tm.stopAll();
    notes?.close();
    api.server.close();
    api.server.closeAllConnections();
    // No agent process may be left behind when its session is closed.
    let left = [];
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(150)) {
      left = children().filter((c) => /codex|claude/i.test(c));
      if (!left.length) break;
    }
    if (left.length) { console.error(agent, autonomy, 'left running:', left); process.exitCode = 1; }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

(async () => {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));   // options from a runner are no filter
  for (const agent of ['codex', 'claude']) {
    for (const level of ['read', 'edits', 'full']) {
      if (!only.length || only.includes(agent) || only.includes(`${agent}-${level}`)) await exercise(agent, level);
    }
  }
})();
