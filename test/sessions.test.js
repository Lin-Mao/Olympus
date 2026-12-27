const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { TaskManager } = require('../src/main/tasks');
const { CodexSession } = require('../src/main/sessions/codex-session');
const { ClaudeSession, InputQueue } = require('../src/main/sessions/claude-session');
const { claudeOptions, codexPolicy } = require('../src/main/sessions/policy');
const { mapClaudeOAuth, mapClaudeEvent, mapCodex, UsageService } = require('../src/main/usage');
const fake = require('./fixtures/fake-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(10); }
  throw new Error('timed out waiting');
}
function manager(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-tm-'));
  const data = { taskRoot: path.join(dir, 'Olympus'), maxParallel: 1, defaultAutonomy: 'ask', idleMinutes: 30, ...extra };
  const settings = { get: () => ({ ...data }) };
  return new TaskManager(dir, settings, { sessionFactory: fake.createSession });
}
const kinds = (tm, id) => tm.events(id).map((e) => e.kind);

test('one session carries a whole conversation, and messages sent while busy wait their turn', async () => {
  const tm = manager();
  const t = tm.create({ autonomy: 'read', prompt: 'slow hello' });
  await until(() => tm.get(t.id).status === 'running');
  tm.send(t.id, 'second');
  tm.send(t.id, 'third');
  assert.strictEqual(tm.get(t.id).pending.length, 2);
  await until(() => tm.get(t.id).status === 'done' && tm.get(t.id).pending.length === 0 && tm.events(t.id).filter((e) => e.kind === 'result').length === 3);
  const session = fake.created.at(-1);
  assert.deepStrictEqual(session.sent, ['slow hello', 'second', 'third']);
  assert.strictEqual(fake.created.filter((s) => s.task.id === t.id).length, 1, 'one process for the whole chat');
  assert.strictEqual(tm.get(t.id).sessionId, session.sid);
  assert.strictEqual(tm.get(t.id).costUsd.toFixed(2), '0.03');
});

test('steering can follow immediately, promote a queued file exactly once, and keep later messages queued', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'slow first' });
  await tm.steer(t.id, { turn: 1, text: 'only read' });
  // The time the message was sent, which is kept with it: the line is written when the agent has taken it,
  // a moment later. (Compared with that moment, this failed whenever a millisecond had passed between.)
  const steered = tm.events(t.id).find(e => e.steered);
  assert.equal(t.lastMessageAt, steered.sentAt);
  assert.ok(steered.t >= steered.sentAt);
  const s = fake.created.at(-1);
  tm.send(t.id, 'include this file', [{ name: 'data.txt', data: Buffer.from('data').toString('base64') }]);
  tm.send(t.id, 'afterwards');
  const [pending] = t.pending;
  const at = t.pending[1].t;
  assert.equal(t.lastMessageAt, at);
  await sleep(5);
  await tm.steer(t.id, { turn: 1, pendingId: pending.id });
  assert.equal(t.lastMessageAt, at, 'promoting an older message must not bump the session');
  assert.deepStrictEqual(s.sent, ['slow first']);
  assert.equal(s.steered[0], 'only read');
  assert.ok(s.steered[1].includes(path.join(t.uploadsDir, 'data.txt')), 'the agent gets the upload\'s full path');
  assert.equal(t.turns, 1);
  assert.deepStrictEqual(t.pending.map((p) => p.text), ['afterwards']);
  assert.equal(tm.events(t.id).filter((e) => e.steered).length, 2);
  await assert.rejects(tm.steer(t.id, { turn: 1, pendingId: pending.id }), /left the queue/);
  await until(() => t.status === 'done' && t.turns === 2);
  assert.deepStrictEqual(s.sent, ['slow first', 'afterwards']);
  await assert.rejects(tm.steer(t.id, { turn: 1, text: 'late' }), /matching turn/);
});

test('failed steer leaves a message queued and turn completion cannot race its promotion', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'slow first' });
  await until(() => t.sessionId);
  tm.send(t.id, 'queued');
  const s = fake.created.at(-1);
  const pendingId = t.pending[0].id;
  s.steer = async () => { throw new Error('rejected'); };
  await assert.rejects(tm.steer(t.id, { turn: 1, pendingId }), /rejected/);
  assert.equal(t.pending[0].id, pendingId);
  s.steer = async () => {
    s.turn.stopped = true;
    await sleep(5);
    s.emit('turnEnd', { isError: false });
    await sleep(80);
  };
  await tm.steer(t.id, { turn: 1, pendingId });
  assert.equal(t.status, 'done');
  assert.equal(t.turns, 1);
  assert.equal(t.pending.length, 0);
});

test('approvals pause the conversation until answered', async () => {
  const tm = manager();
  const attention = [];
  tm.on('attention', (task, kind) => attention.push(kind));
  const t = tm.create({ prompt: 'approve the test run' });
  await until(() => tm.get(t.id).status === 'waiting');
  const req = tm.events(t.id).find((e) => e.kind === 'request');
  assert.strictEqual(req.tool, 'Bash');
  assert.deepStrictEqual(tm.get(t.id).openRequests, [req.id]);
  assert.strictEqual(tm.waitingCount(), 1);
  await assert.rejects(tm.steer(t.id, { turn: t.turns, text: 'do it' }), /matching turn/);
  tm.respond(t.id, req.id, { decision: 'allow' });
  assert.strictEqual(tm.get(t.id).status, 'running');
  await until(() => tm.get(t.id).status === 'done');
  assert.ok(kinds(tm, t.id).includes('request_resolved'));
  assert.throws(() => tm.respond(t.id, req.id, { decision: 'allow' }), /no longer waiting/);
  assert.deepStrictEqual(attention, ['request', 'done']);
});

test('questions are answered from the conversation', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'ask me about the format' });
  await until(() => tm.get(t.id).status === 'waiting');
  const req = tm.events(t.id).find((e) => e.kind === 'request');
  assert.strictEqual(req.kind, 'request');
  assert.strictEqual(req.questions[0].options.length, 2);
  tm.respond(t.id, req.id, { answers: { 'Which format?': ['LaTeX'] } });
  await until(() => tm.get(t.id).status === 'done');
  assert.ok(tm.events(t.id).some((e) => e.kind === 'text' && e.text.includes('LaTeX')));
  const resolved = tm.events(t.id).find((e) => e.kind === 'request_resolved');
  assert.deepStrictEqual(resolved.answers, { 'Which format?': ['LaTeX'] });
});

test('stop ends the turn but keeps the session and the queue', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'approve something risky' });
  await until(() => tm.get(t.id).status === 'waiting');
  tm.send(t.id, 'queued after');
  await tm.stop(t.id);
  await until(() => tm.get(t.id).status === 'stopped');
  assert.deepStrictEqual(tm.get(t.id).openRequests, []);
  assert.strictEqual(tm.get(t.id).pending.length, 1, 'queued message is kept, not sent');
  const pid = tm.get(t.id).pending[0].id;
  tm.sendPendingNow(t.id, pid);
  await until(() => tm.get(t.id).status === 'done' && tm.get(t.id).pending.length === 0);
});

test('idle sessions close and the next message resumes the same conversation', async () => {
  const tm = manager();
  const t = tm.create({ autonomy: 'read', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const first = fake.created.at(-1);
  tm.closeSession(t.id);
  assert.strictEqual(first.closed, true);
  assert.strictEqual(tm.get(t.id).live, false);
  tm.send(t.id, 'are you still there?');
  await until(() => tm.get(t.id).status === 'done' && tm.events(t.id).filter((e) => e.kind === 'result').length === 2);
  const second = fake.created.at(-1);
  assert.notStrictEqual(first, second);
  assert.strictEqual(second.resumed, true);
  assert.strictEqual(second.sid, first.sid);
});

test('sessions share the parallel limit while read-only requests can proceed', async () => {
  const tm = manager({ maxParallel: 1 });
  const a = tm.create({ prompt: 'slow one' });
  const b = tm.create({ prompt: 'slow two' });
  const c = tm.create({ autonomy: 'read', prompt: 'slow chat' });
  await until(() => tm.get(a.id).status === 'running');
  assert.strictEqual(tm.get(b.id).status, 'queued');
  await until(() => tm.get(c.id).status === 'running' || tm.get(c.id).status === 'done');
  await until(() => tm.get(b.id).status === 'done', 5000);
});

test('permission level changes reach the live session', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'hello', autonomy: 'ask' });
  await until(() => tm.get(t.id).status === 'done');
  await tm.setAutonomy(t.id, 'edits');
  assert.strictEqual(fake.created.at(-1).autonomy, 'edits');
  await assert.rejects(() => tm.setAutonomy(t.id, 'invalid'), /Unknown permission/);
  await tm.setAutonomy(t.id, 'read');
  assert.strictEqual(t.live, false);
  assert.strictEqual(t.autonomy, 'read');
});

test('policy maps levels to each CLI', () => {
  const task = { cwd: '/w', addDirs: ['/ctx'] };
  assert.strictEqual(claudeOptions({ ...task, autonomy: 'ask' }).permissionMode, 'default');
  assert.strictEqual(claudeOptions({ ...task, autonomy: 'edits' }).permissionMode, 'acceptEdits');
  assert.strictEqual(claudeOptions({ ...task, autonomy: 'full' }).permissionMode, 'bypassPermissions');
  assert.deepStrictEqual(claudeOptions({ ...task, autonomy: 'ask' }).additionalDirectories, ['/ctx']);
  const read = claudeOptions({ ...task, autonomy: 'read' });
  assert.ok(read.tools.includes('WebSearch') && read.tools.includes('Read'));
  assert.ok(!read.tools.includes('Bash') && !read.tools.includes('Write'));
  assert.equal(claudeOptions({ ...task, autonomy: 'ask' }).tools, undefined);
  // Only Codex has to be told that results of background commands come to it.
  const extra = codexPolicy(task).developerInstructions.replace(claudeOptions(task).append, '');
  assert.match(extra, /^\n\nWhen the user asks to run something in the background/);
  assert.equal(codexPolicy({ ...task, autonomy: 'read' }).developerInstructions, read.append);
  assert.ok(read.append.includes(claudeOptions(task).append));
  assert.strictEqual(codexPolicy({ ...task, autonomy: 'ask' }).approvalPolicy, 'untrusted');
  assert.strictEqual(codexPolicy({ ...task, autonomy: 'auto' }).approvalsReviewer, 'auto_review');
  assert.deepStrictEqual(codexPolicy({ ...task, autonomy: 'full' }).sandboxPolicy, { type: 'dangerFullAccess' });
  assert.strictEqual(codexPolicy({ autonomy: 'read' }).sandbox, 'read-only');
});

// ---------- Codex adapter against a fake JSON-RPC peer ----------

class FakeRpc extends EventEmitter {
  constructor() { super(); this.calls = []; this.replies = []; }
  async initialize() { this.calls.push(['initialize']); }
  async call(method, params) {
    this.calls.push([method, params]);
    if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: params.threadId || 'thr-1' } };
    if (method === 'turn/start') return { turn: { id: 'turn-1' } };
    return {};
  }
  reply(id, result) { this.replies.push([id, result]); }
  replyError(id, msg) { this.replies.push([id, { error: msg }]); }
  close() {}
}

test('a recent Fast-only catalog is refreshed immediately and still works offline', async () => {
  const { ModelCatalog } = require('../src/main/models');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-models-'));
  const old = { id: 'sol', fast: { tier: 'priority', label: 'Fast' } };
  fs.writeFileSync(path.join(dataDir, 'model-catalog.json'), JSON.stringify({ codex: { at: Date.now(), models: [old] } }));
  const catalog = new ModelCatalog({ dataDir });
  catalog.fetchCodex = async () => { throw new Error('offline'); };
  const offline = await catalog.list('codex');
  assert.equal(offline.error, 'offline');
  assert.deepStrictEqual(offline.models[0].speeds, [old.fast]);
  catalog.fetchCodex = async () => [{ id: 'sol', speeds: [old.fast, { tier: 'ultrafast' }] }];
  const fresh = await catalog.list('codex');
  assert.equal(fresh.models[0].speeds[1].tier, 'ultrafast');
});

test('Opus 4.8 stays available without the Fast speed Anthropic removed', () => {
  const { ModelCatalog, mapClaude } = require('../src/main/models');
  const listed = mapClaude([{ value: 'claude-opus-4-8', supportsFastMode: true }, { value: 'claude-opus-5', supportsFastMode: true }]);
  assert.deepStrictEqual(listed.map((m) => [m.id, m.speeds.length]), [['claude-opus-4-8', 0], ['claude-opus-5', 1]]);
  // A list saved before this change is corrected as it loads.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-models-'));
  fs.writeFileSync(path.join(dataDir, 'model-catalog.json'), JSON.stringify({ claude: { at: 1, models: [{ id: 'claude-opus-4-8', speeds: [{ tier: 'fast' }] }] } }));
  assert.deepStrictEqual(new ModelCatalog({ dataDir }).cache.claude.models[0].speeds, []);
});

test('Codex preserves all model speed tiers, steers the same turn and resets speed', async () => {
  const { mapCodex: catalog, mapClaude } = require('../src/main/models');
  const [model] = catalog([{ model: 'test', serviceTiers: [{ id: 'default' }, { id: 'priority', name: 'Fast' }, { id: 'ultrafast', name: 'Ultrafast' }] }]);
  assert.deepStrictEqual(model.speeds.map((s) => s.tier), ['priority', 'ultrafast']);
  assert.deepStrictEqual(mapClaude([{ value: 'opus', supportsFastMode: true }])[0].speeds.map((s) => s.tier), ['fast']);
  const rpc = new FakeRpc();
  const task = { agent: 'codex', cwd: '/w', autonomy: 'ask', addDirs: [], fast: true, fastTier: 'ultrafast' };
  const s = new CodexSession(task, { bin: 'codex', env: {}, rpcFactory: () => rpc });
  await s.start();
  await s.send('plan');
  assert.equal(rpc.calls.at(-1)[1].serviceTier, 'ultrafast');
  await s.steer('limit it');
  assert.deepStrictEqual(rpc.calls.at(-1), ['turn/steer', {
    threadId: 'thr-1', expectedTurnId: 'turn-1', input: [{ type: 'text', text: 'limit it', text_elements: [] }],
  }]);
  rpc.emit('notification', 'turn/completed', { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed' } });
  await assert.rejects(s.steer('late'), /no longer/);
  await s.configure({ ...task, fast: false, fastTier: '' });
  await s.send('regular');
  assert.equal(rpc.calls.at(-1)[1].serviceTier, 'default');
  s.close();
});

test('codex: thread, turn, items and approvals over app-server', async () => {
  const rpc = new FakeRpc();
  const s = new CodexSession({ agent: 'codex', cwd: '/w', autonomy: 'ask', addDirs: [] }, { bin: 'codex', env: {}, rpcFactory: () => rpc });
  const evs = []; const reqs = []; let end = null; let sid = null;
  s.on('event', (e) => evs.push(e)); s.on('request', (r) => reqs.push(r)); s.on('turnEnd', (e) => { end = e; }); s.on('session', (x) => { sid = x; });
  await s.start();
  assert.strictEqual(sid, 'thr-1');
  const start = rpc.calls.find((c) => c[0] === 'thread/start')[1];
  assert.strictEqual(start.approvalPolicy, 'untrusted');
  await s.send('build it');
  const turn = rpc.calls.find((c) => c[0] === 'turn/start')[1];
  assert.deepStrictEqual(turn.input, [{ type: 'text', text: 'build it', text_elements: [] }]);
  assert.strictEqual(turn.sandboxPolicy.type, 'workspaceWrite');

  rpc.emit('notification', 'item/started', { threadId: 'thr-1', item: { type: 'commandExecution', id: 'c1', command: 'make' } });
  rpc.emit('request', 'item/commandExecution/requestApproval', { threadId: 'thr-1', itemId: 'c1', command: 'make', reason: 'needs network' }, 77);
  assert.strictEqual(reqs[0].summary, 'make');
  s.respond(reqs[0].id, { decision: 'always' });
  assert.deepStrictEqual(rpc.replies[0], [77, { decision: 'acceptForSession' }]);

  rpc.emit('request', 'item/tool/requestUserInput', { questions: [{ id: 'q1', header: 'Pick', question: 'Which?', options: [{ label: 'A', description: '' }] }] }, 78);
  s.respond(reqs[1].id, { answers: { q1: ['A'] } });
  assert.deepStrictEqual(rpc.replies[1], [78, { answers: { q1: { answers: ['A'] } } }]);

  rpc.emit('request', 'mcpServer/elicitation/request', {}, 79);
  assert.strictEqual(rpc.replies[2][0], 79);

  rpc.emit('notification', 'item/completed', { threadId: 'thr-1', item: { type: 'commandExecution', id: 'c1', aggregatedOutput: 'ok', exitCode: 0, status: 'completed' } });
  rpc.emit('notification', 'item/completed', { threadId: 'thr-1', item: { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: '/w/a.md', kind: { type: 'add' }, diff: '' }] } });
  rpc.emit('notification', 'turn/plan/updated', { threadId: 'thr-1', plan: [{ step: 'one', status: 'completed' }, { step: 'two', status: 'inProgress' }] });
  rpc.emit('notification', 'item/completed', { threadId: 'thr-1', item: { type: 'agentMessage', id: 'm', text: 'Done.' } });
  rpc.emit('notification', 'thread/tokenUsage/updated', { threadId: 'thr-1', tokenUsage: { last: { inputTokens: 900, cachedInputTokens: 600, outputTokens: 50 }, total: { inputTokens: 5000, cachedInputTokens: 3400, outputTokens: 300 } } });
  rpc.emit('notification', 'turn/completed', { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed' } });
  assert.deepStrictEqual(evs.map((e) => e.kind), ['tool', 'tool_result', 'file_change', 'todo', 'text', 'usage', 'result']);
  assert.strictEqual(evs[2].changes[0].change, 'add');
  assert.strictEqual(evs[3].items[1].active, true);
  assert.strictEqual(evs[5].inputTokens, 900);
  assert.deepStrictEqual([evs[5].cachedInputTokens, evs[5].totalCachedInputTokens], [600, 3400]);
  assert.deepStrictEqual([evs[5].totalInputTokens, evs[5].totalOutputTokens], [5000, 300]);
  assert.deepStrictEqual(end, { isError: false, text: 'Done.', interrupted: false });

  // A later turn picks up a new permission level.
  await s.setAutonomy({ agent: 'codex', cwd: '/w', autonomy: 'full', addDirs: [] });
  await s.send('again');
  const t2 = rpc.calls.filter((c) => c[0] === 'turn/start')[1][1];
  assert.strictEqual(t2.approvalPolicy, 'never');
  rpc.emit('notification', 'turn/completed', { threadId: 'thr-1', turn: { status: 'interrupted' } });
  const interrupted = evs.findLast(ev => ev.kind === 'usage');
  assert.strictEqual(interrupted.totalCachedInputTokens, undefined);
  assert.strictEqual(interrupted.totalInputTokens, undefined);
});

test('codex: resume uses thread/resume', async () => {
  const rpc = new FakeRpc();
  const s = new CodexSession({ agent: 'codex', autonomy: 'read', cwd: '/c', sessionId: 'old-thread', projectContext: 'Resume with instructions' }, { bin: 'codex', env: {}, rpcFactory: () => rpc });
  await s.start();
  const r = rpc.calls.find((c) => c[0] === 'thread/resume')[1];
  assert.strictEqual(r.threadId, 'old-thread');
  assert.match(r.developerInstructions, /Resume with instructions/);
  assert.strictEqual(r.sandbox, 'read-only');
});

test('Codex memory requests are restricted to the registered tool on the active thread and turn', async () => {
  const rpc = new FakeRpc();
  let calls = 0;
  const s = new CodexSession({ agent:'codex', cwd:'/w', autonomy:'read', managedMemory:true }, {
    bin:'codex', env:{}, rpcFactory:()=>rpc, readMemory: () => { calls++; return 'example'; },
  });
  await s.start();
  const tool = rpc.calls.find(([key])=>key==='thread/start')[1].dynamicTools[0];
  assert.equal(tool.name, 'olympus_memory_read');
  await s.send('test');
  const call = args => {
    rpc.emit('request','item/tool/call',{threadId:'thr-1',turnId:'turn-1',namespace:null,tool:tool.name,arguments:{id:'test'},...args},10);
    return rpc.replies.at(-1)[1].success;
  };
  assert.equal(call({threadId:'other'}),false);
  assert.equal(call({turnId:'other'}),false);
  assert.equal(call({namespace:'other'}),false);
  assert.equal(call({tool:'unrelated'}),false);
  assert.equal(call({}),true);
  rpc.emit('notification','turn/completed',{threadId:'thr-1',turn:{id:'turn-1',status:'completed'}});
  assert.equal(call({}),false);
  assert.equal(calls,1);
});

test('older Codex rejects the optional dynamic tool without preventing chat', async () => {
  const rpc = new FakeRpc();
  const orig=rpc.call.bind(rpc);
  rpc.call=async (method,params) => {
    if (params.dynamicTools) throw Object.assign(Error('dynamicTools requires experimentalApi'),{code:-32600});
    return orig(method,params);
  };
  const s=new CodexSession({agent:'codex',cwd:'/w',autonomy:'edits',managedMemory:true}, {bin:'codex',env:{},rpcFactory:()=>rpc,readMemory:()=>null});
  const notes=[];
  s.on('event',e=>notes.push(e));
  await s.start();
  assert.equal(s.threadId,'thr-1');
  assert.equal(notes[0].kind,'note');
  assert.equal(rpc.calls.find(([key])=>key==='thread/start')[1].dynamicTools,undefined);
});

test('codex: a resumed thread exposes the boundary before its first local request', async () => {
  const rpc = new FakeRpc();
  const s = new CodexSession({ agent: 'codex', autonomy: 'read', cwd: '/c', sessionId: 'old' }, { bin: 'codex', env: {}, rpcFactory: () => rpc });
  const usage = [];
  s.on('event', e => { if (e.kind === 'usage') usage.push(e); });
  await s.start();
  await s.send('resume');
  const request = { inputTokens: 100, cachedInputTokens: 90, outputTokens: 10 };
  for (const n of [20, 21]) {
    rpc.emit('notification', 'thread/tokenUsage/updated', { threadId: 'old', turnId: 'turn-1', tokenUsage: {
      last: request, total: { inputTokens: 100 * n, cachedInputTokens: 90 * n, outputTokens: 10 * n },
    } });
  }
  rpc.emit('notification', 'turn/completed', { threadId: 'old', turn: { id: 'turn-1', status: 'completed' } });
  assert.deepEqual(usage[0].resumeBase, { inputTokens: 1900, cachedInputTokens: 1710, outputTokens: 190 });
  assert.equal(usage[0].totalInputTokens, 2100); // Chat still shows the full thread.
  s.close();
});

// ---------- Claude adapter: permission and question callbacks ----------

test('claude: canUseTool waits for approval and maps answers', async () => {
  const s = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [] }, { env: {} });
  const reqs = [];
  s.on('request', (r) => reqs.push(r));
  const ac = new AbortController();
  const p1 = s.canUseTool('Bash', { command: 'rm -rf build' }, { signal: ac.signal, suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf build' }], behavior: 'allow', destination: 'session' }] });
  assert.strictEqual(reqs[0].summary, 'rm -rf build');
  s.respond(reqs[0].id, { decision: 'always' });
  const r1 = await p1;
  assert.strictEqual(r1.behavior, 'allow');
  assert.strictEqual(r1.updatedPermissions[0].type, 'addRules');

  const p2 = s.canUseTool('Write', { file_path: '/w/a' }, { signal: ac.signal });
  s.respond(reqs[1].id, { decision: 'deny' });
  assert.strictEqual((await p2).behavior, 'deny');

  const p3 = s.canUseTool('AskUserQuestion', { questions: [{ question: 'Pick one?', header: 'Pick', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] }, { signal: ac.signal });
  assert.strictEqual(reqs[2].kind, 'question');
  s.respond(reqs[2].id, { answers: { 'Pick one?': ['A', 'B'] } });
  const r3 = await p3;
  assert.deepStrictEqual(r3.updatedInput.answers, { 'Pick one?': 'A, B' });

  const ac2 = new AbortController();
  let cancelled = null; s.on('requestCancelled', (id) => { cancelled = id; });
  const p4 = s.canUseTool('Bash', { command: 'x' }, { signal: ac2.signal });
  ac2.abort();
  assert.strictEqual((await p4).behavior, 'deny');
  assert.strictEqual(cancelled, reqs[3].id);
});

test('claude: "always" is offered only with a rule to keep, and never opens a whole tool', async () => {
  const s = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [] }, { env: {} });
  const reqs = [];
  s.on('request', (r) => reqs.push(r));
  const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' };
  s.canUseTool('Bash', { command: 'npm test' }, { suggestions: [rule] });
  assert.equal(reqs[0].canAlways, true);
  for (const opts of [{}, { suggestions: [] }]) {
    const first = s.canUseTool('Bash', { command: 'npm test' }, opts);
    assert.equal(reqs.at(-1).canAlways, false);
    // Answered so all the same: this once.
    s.respond(reqs.at(-1).id, { decision: 'always' });
    assert.deepEqual(await first, { behavior: 'allow', updatedInput: { command: 'npm test' } });
    const asked = reqs.length;
    const next = s.canUseTool('Bash', { command: 'rm -rf build' }, opts);
    assert.equal(reqs.length, asked + 1, 'the next command is asked about');
    s.respond(reqs.at(-1).id, { decision: 'deny' });
    assert.equal((await next).behavior, 'deny');
  }
});

test('claude: read-only permission allows web search and denies write tools in the callback', async () => {
  const s = new ClaudeSession({ agent: 'claude', autonomy: 'read', cwd: '/c' }, { env: {} });
  let asked = false; s.on('request', () => { asked = true; });
  const r = await s.canUseTool('WebSearch', { query: 'moe' }, { signal: new AbortController().signal });
  assert.strictEqual(r.behavior, 'allow');
  for (const tool of ['Bash', 'Edit', 'Write', 'Agent']) assert.equal((await s.canUseTool(tool, {})).behavior, 'deny');
  assert.strictEqual(asked, false);
});

test('InputQueue stays open between turns', async () => {
  const q = new InputQueue();
  const it = q[Symbol.asyncIterator]();
  q.push(1);
  assert.deepStrictEqual(await it.next(), { value: 1, done: false });
  const later = it.next();
  setTimeout(() => q.push(2), 10);
  assert.deepStrictEqual(await later, { value: 2, done: false });
  q.end();
  assert.strictEqual((await it.next()).done, true);
});

// ---------- usage ----------

test('usage: maps Claude and Codex readings', () => {
  const o = mapClaudeOAuth({ five_hour: { utilization: 42.5, resets_at: '2026-12-15T05:00:00Z' }, seven_day: { utilization: 18, resets_at: '2026-12-20T00:00:00Z' }, limits: [{ kind: 'weekly_scoped', percent: 7, resets_at: '2026-12-20T00:00:00Z', scope: { model: { display_name: 'Fable' } } }], extra_usage: { is_enabled: true, used_credits: 3, monthly_limit: 50 } });
  assert.deepStrictEqual(o.windows.map((w) => [w.label, w.usedPercent]), [['5h', 42.5], ['Week', 18], ['Week · Fable', 7]]);
  assert.strictEqual(o.windows[0].resetsAt, Date.parse('2026-12-15T05:00:00Z'));
  assert.deepStrictEqual(o.credits, { used: 3, limit: 50 });
  const e = mapClaudeEvent({ status: 'allowed_warning', unifiedWindows: { five_hour: { utilization: 0.81, resetsAt: 1900000000 } } });
  assert.strictEqual(Math.round(e.windows[0].usedPercent), 81);
  assert.strictEqual(e.windows[0].resetsAt, 1900000000 * 1000);
  assert.strictEqual(e.warning, true);
  const single = mapClaudeEvent({ status: 'rejected', rateLimitType: 'seven_day', utilization: 1, resetsAt: 1900000000 });
  assert.strictEqual(single.blocked, true);
  assert.strictEqual(single.windows[0].label, 'Week');
  const c = mapCodex({ rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 63, windowDurationMins: 10080 }, planType: 'plus', credits: { hasCredits: true, unlimited: false, balance: '12.5' } } });
  assert.deepStrictEqual(c.windows.map((w) => [w.label, w.usedPercent]), [['5h', 10], ['Week', 63]]);
  assert.strictEqual(c.plan, 'plus');
  assert.deepStrictEqual(c.credits, { balance: '12.5' });
});

test('usage: polls Claude with the CLI sign-in and reads Codex from a live session', async () => {
  const tm = manager();
  const seen = [];
  const usage = new UsageService({
    settings: { get: () => ({ claudeUsagePolling: true }) }, tasks: tm,
    readToken: async () => ({ accessToken: 'tok', expiresAt: Date.now() + 60000, subscriptionType: 'max' }),
    fetchImpl: async (url, opts) => { seen.push([url, opts.headers]); return { ok: true, json: async () => ({ five_hour: { utilization: 30, resets_at: '2026-12-15T05:00:00Z' } }) }; },
  });
  const t = tm.create({ autonomy: 'read', agent: 'codex', prompt: 'hi' });
  await until(() => tm.get(t.id).status === 'done');
  // The fake session also emitted a live rate-limit event for Claude.
  assert.strictEqual(Math.round(usage.get().claude.windows[0].usedPercent), 42);
  await usage.refresh();
  const u = usage.get();
  assert.strictEqual(seen[0][0], 'https://api.anthropic.com/api/oauth/usage');
  assert.strictEqual(seen[0][1].Authorization, 'Bearer tok');
  assert.strictEqual(seen[0][1]['anthropic-beta'], 'oauth-2025-04-20');
  assert.strictEqual(u.claude.windows.find((w) => w.id === 'five_hour').usedPercent, 30);
  assert.ok(u.claude.windows.some((w) => w.id === 'seven_day'), 'keeps the window only the live event reported');
  assert.strictEqual(u.claude.plan, 'max');
  assert.deepStrictEqual(u.codex.windows.map((w) => w.usedPercent), [10, 63]);
});

test('usage: expired sign-in is reported, not fetched', async () => {
  let fetched = false;
  const usage = new UsageService({ settings: { get: () => ({}) }, readToken: async () => ({ accessToken: 't', expiresAt: Date.now() - 1 }), fetchImpl: async () => { fetched = true; } });
  await usage.refreshOne('claude');
  assert.strictEqual(fetched, false);
  assert.match(usage.get().claude.error, /expired/);
});

test('cost follows the running total Claude reports, and totals saved by older versions are corrected', async () => {
  const tm = manager();
  const t = tm.create({ autonomy: 'read', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const session = fake.created.at(-1);
  const cost = (m) => m.get(t.id).costUsd.toFixed(2);
  for (const [total, shown] of [[0.31, '0.31'], [0, '0.31'], [0.73, '0.73'], [0.05, '0.78'], [0.06, '0.79']]) {
    session.emit('event', { kind: 'usage', costUsd: total });
    assert.strictEqual(cost(tm), shown);
  }
  tm.save(tm.get(t.id));
  const reopen = () => new TaskManager(path.dirname(tm.dir), tm.settings, { sessionFactory: fake.createSession });
  assert.strictEqual(cost(reopen()), '0.79');
  // As saved by a version that added the totals up.
  const file = path.join(tm.dir, t.id, 'task.json');
  const { reported, ...old } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...old, costUsd: 1.16 }));
  assert.strictEqual(cost(reopen()), '0.79');
});

test('Codex tokens follow the session total, which also corrects sessions saved by older versions', async () => {
  const tm = manager();
  const t = tm.create({ autonomy: 'read', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const session = fake.created.at(-1);
  Object.assign(tm.get(t.id), { inputTokens: 630, outputTokens: 2 });   // only each turn's last request
  const usage = (input, output) => {
    session.emit('event', { kind: 'usage', inputTokens: 90, outputTokens: 1, totalInputTokens: input, totalOutputTokens: output });
    return [tm.get(t.id).inputTokens, tm.get(t.id).outputTokens];
  };
  assert.deepStrictEqual(usage(5486, 22), [5486, 22]);
  assert.deepStrictEqual(usage(5486, 22), [5486, 22]);
  assert.deepStrictEqual(usage(6000, 30), [6000, 30]);
});

test('per-turn cache reads survive a restart and gaps never turn into zero hits', async () => {
  const tm = manager();
  const t = tm.create({ autonomy: 'read', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const session = fake.created.at(-1);
  const task = tm.get(t.id);
  assert.strictEqual(task.cachedInputTokens, 75);
  session.emit('event', { kind: 'usage', inputTokens: 100, cachedInputTokens: 0, outputTokens: 10 });
  tm.save(task);
  const saved = new TaskManager(path.dirname(tm.dir), tm.settings, { sessionFactory: fake.createSession }).get(t.id);
  assert.deepStrictEqual([saved.inputTokens, saved.cachedInputTokens, saved.outputTokens], [200, 75, 20]);
  session.emit('event', { kind: 'usage', inputTokens: 10 });
  session.emit('event', { kind: 'usage', inputTokens: 30, cachedInputTokens: 15 });
  assert.strictEqual(task.inputTokens, 240);
  assert.strictEqual(task.cachedInputTokens, null);
  delete task.cachedInputTokens; // Prior release stored only the combined input.
  session.emit('event', { kind: 'usage', inputTokens: 10, cachedInputTokens: 10 });
  assert.strictEqual(task.cachedInputTokens, null);
});

test('Codex thread snapshots recover missing data, deduplicate and carry exact reads across resets', async () => {
  const tm = manager();
  const t = tm.create({ agent: 'codex', autonomy: 'read', prompt: 'hello' });
  await until(() => tm.get(t.id).status === 'done');
  const session = fake.created.at(-1);
  const task = tm.get(t.id);
  const usage = (input, reads) => {
    session.emit('event', { kind: 'usage', inputTokens: 40, cachedInputTokens: 10, totalInputTokens: input, totalCachedInputTokens: reads });
    return [task.inputTokens, task.cachedInputTokens];
  };
  assert.deepStrictEqual(usage(1000, undefined), [1000, null]);
  assert.deepStrictEqual(usage(1200, 950), [1200, 950]);
  assert.deepStrictEqual(usage(1200, 950), [1200, 950]);
  assert.deepStrictEqual(usage(0, 0), [1200, 950]);
  assert.deepStrictEqual(usage(100, 0), [1300, 950]);
  assert.deepStrictEqual(usage(160, 30), [1360, 980]);
  assert.deepStrictEqual(usage(200, undefined), [1400, null]);
  assert.deepStrictEqual(usage(220, 70), [1420, 1020]);
  assert.deepStrictEqual(usage(230, 250), [1430, null]);
  assert.deepStrictEqual(usage(10, 5), [1440, null]);
});

test('sidebar time ignores background activity, interruptions and queue dispatch, including on reload', async () => {
  const tm = manager({ maxParallel: 1 });
  const a = tm.create({ prompt: 'work on A' });
  await until(() => tm.events(a.id).some(e => e.kind === 'tool'));
  const b = tm.create({ prompt: 'work on B' });
  assert.equal(b.status, 'queued');
  const sent = b.pending[0].t;
  const before = a.lastMessageAt;
  const session = tm.live.get(a.id).session;
  await sleep(5);
  for (const kind of ['thinking', 'text', 'tool_result', 'usage', 'note', 'file_change', 'artifact']) {
    session.emit('event', { kind, text: 'Progress only' });
  }
  assert.ok(a.updatedAt > before);
  assert.equal(a.lastMessageAt, before);
  await tm.stop(a.id);
  await until(() => a.status === 'stopped' && b.status === 'running');
  assert.equal(a.lastMessageAt, before);
  assert.equal(b.lastMessageAt, sent);
  assert.ok(b.updatedAt > sent);
  const dispatched = tm.events(b.id).find(e => e.kind === 'user');
  assert.equal(dispatched.sentAt, sent);
  assert.ok(dispatched.t > sent);
  await tm.stop(b.id);
  await until(() => b.status === 'stopped');
  const restored = new TaskManager(path.dirname(tm.dir), tm.settings, { sessionFactory: fake.createSession });
  assert.equal(restored.get(a.id).lastMessageAt, before);
  assert.equal(restored.get(b.id).lastMessageAt, sent);
});

test('old conversations recover only sent messages and final answers, even with newer events', async () => {
  const tm = manager();
  const t = tm.create({ prompt: 'hello' });
  await until(() => t.status === 'done');
  const answer = tm.events(t.id).find(e => e.kind === 'result');
  assert.equal(t.lastMessageAt, answer.t);
  tm.stopAll();
  const reload = () => new TaskManager(path.dirname(tm.dir), tm.settings, { sessionFactory: fake.createSession }).get(t.id);
  const file = path.join(tm.dir, t.id, 'task.json');
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete snapshot.lastMessageAt;
  fs.writeFileSync(file, JSON.stringify(snapshot));
  const later = answer.t + 500;
  for (const event of [
    { kind: 'request' }, { kind: 'request_resolved' }, { kind: 'text', text: 'progress' },
    { kind: 'result', isError: true, text: 'Stopped.' }, { kind: 'result', text: '  ' },
    { kind: 'user', imported: true, text: 'from history' }, { kind: 'note' },
  ]) tm.appendEvent(t, { ...event, t: later });
  assert.equal(reload().lastMessageAt, answer.t);
  snapshot.pending = [{ text: 'waiting', t: later + 10 }];
  fs.writeFileSync(file, JSON.stringify(snapshot));
  assert.equal(reload().lastMessageAt, later + 10);
  // Simulate a crash after the reply was appended but before task.json was saved.
  tm.save(t);
  tm.appendEvent(t, { kind: 'result', text: 'Final reply', t: later + 20 });
  tm.appendEvent(t, { kind: 'artifact', t: later + 30 });
  const restored = reload();
  assert.equal(restored.lastMessageAt, later + 20);
  assert.equal(restored.updatedAt, later + 30);
});

test('only activity in a conversation moves its time and place in the list', async () => {
  const tm = manager({ maxParallel: 2 });
  const old = tm.create({ prompt: 'hello' });
  await until(() => tm.get(old.id).status === 'done' && tm.get(old.id).context);
  const recent = tm.create({ prompt: 'hello again' });
  await until(() => tm.get(recent.id).status === 'done' && tm.get(recent.id).context);
  const at = tm.get(old.id).updatedAt;
  const order = () => tm.list().map((t) => t.id);
  await sleep(20);
  await tm.configure(old.id, { model: 'opus' });
  tm.update(old.id, { title: 'Renamed', pinned: true });
  tm.closeSession(old.id);   // what falling asleep does
  assert.strictEqual(tm.get(old.id).live, false);
  assert.strictEqual(tm.get(old.id).updatedAt, at);
  assert.deepStrictEqual(order(), [recent.id, old.id]);
  // A session saved by a version that counted falling asleep is put right when it is loaded.
  const file = path.join(tm.dir, old.id, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), updatedAt: at + 30 * 60000 }));
  const again = new TaskManager(path.dirname(tm.dir), tm.settings, { sessionFactory: fake.createSession });
  assert.ok(Math.abs(again.get(old.id).updatedAt - at) < 1000);
  // A new message counts.
  tm.send(old.id, 'one more');
  assert.ok(tm.get(old.id).updatedAt > at);
  assert.deepStrictEqual(order(), [old.id, recent.id]);
  await until(() => tm.get(old.id).status === 'done');
});

test('work the agent starts by itself can be seen, stopped and kept apart from other writers', async () => {
  const tm = manager({ maxParallel: 4 });
  const t = tm.create({ prompt: 'hello' });
  await until(() => t.status === 'done' && t.context);
  const s = fake.created.at(-1);
  const go = () => {
    s.turn = { stopped: false };
    s.emit('turnStart');
    s.emit('event', { kind: 'text', text: 'The build finished.' });
  };
  go();
  assert.equal(t.status, 'running');
  assert.equal(t.turns, 1, 'it answers no new message');
  const other = tm.create({ cwd: t.cwd, prompt: 'edit the same folder' });
  assert.equal(other.status, 'queued');
  tm.send(t.id, 'next');
  assert.equal(t.pending.length, 1);
  s.emit('turnEnd', { isError: false, text: '' });
  await until(() => t.status === 'done' && t.turns === 2 && other.status === 'done');
  go();
  await tm.stop(t.id);
  await until(() => t.status === 'stopped');
});

test('an idle session with something still running in the background is not put to sleep', async (ctx) => {
  const tm = manager();
  const t = tm.create({ prompt: 'hello' });
  await until(() => t.status === 'done' && t.context);
  const s = fake.created.at(-1);
  assert.deepEqual(tm.working(), []);
  s.background = true;
  assert.deepEqual(tm.working(), [t], 'quitting would end it');
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  tm.scheduleIdle(t.id);
  ctx.mock.timers.tick(31 * 60000);
  assert.ok(tm.live.has(t.id));
  s.background = false;
  ctx.mock.timers.tick(31 * 60000);
  assert.ok(!tm.live.has(t.id));
});

test('claude: a turn without a message is announced once, and "in this conversation" stays there', async () => {
  const s = new ClaudeSession({ agent: 'claude', cwd: '/w', autonomy: 'ask', addDirs: [] }, { env: {} });
  const seen = [];
  for (const name of ['turnStart', 'turnEnd']) s.on(name, () => seen.push(name));
  const reply = (extra) => ({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] }, ...extra });
  s.query = (async function* () {
    yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a' }] };
    assert.equal(s.background, true);
    yield reply({ parent_tool_use_id: 'agent' });
    yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b', ambient: true }] };
    assert.equal(s.background, false);
    yield reply(); yield reply();
    yield { type: 'result', subtype: 'success', result: 'x' };
  })();
  await s.read();
  assert.deepEqual(seen, ['turnStart', 'turnEnd']);

  let request;
  s.on('request', (r) => { request = r; });
  const answer = s.canUseTool('Bash', { command: 'npm test' }, { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }] });
  s.respond(request.id, { decision: 'always' });
  assert.equal((await answer).updatedPermissions[0].destination, 'session');
});

test('codex: closed paths use permission profiles, or the plain sandbox with a Codex that lacks them', async () => {
  const task = { agent: 'codex', cwd: '/w', autonomy: 'edits', addDirs: ['/more'], closedPaths: ['/home/Notes'] };
  const run = async (rpcs) => {
    const args = [], events = [];
    let used;
    const s = new CodexSession(task, { bin: 'codex', env: {}, rpcFactory: (_, o) => { args.push(o.args); return (used = rpcs.shift()); } });
    s.on('event', (e) => events.push(e.text));
    s.on('exit', () => events.push('exit'));
    await s.start();
    await s.send('go');
    const of = (m) => used.calls.find((c) => c[0] === m)[1];
    return { args, events, start: of('thread/start'), turn: of('turn/start') };
  };
  const able = new FakeRpc();
  const call = able.call;
  able.call = async function (m, p) { return m === 'permissionProfile/list' ? { data: ['olympus_read', 'olympus_write'].map((id) => ({ id, allowed: true })) } : call.call(this, m, p); };
  let r = await run([able]);
  assert.ok(r.args[0].some((a) => a.includes('"/home/Notes"="deny"')));
  assert.deepEqual([r.start.permissions, r.start.sandbox, r.turn.permissions, r.turn.sandboxPolicy], ['olympus_write', undefined, 'olympus_write', undefined]);
  assert.deepEqual(r.start.runtimeWorkspaceRoots, ['/w', '/more']);
  assert.deepEqual(r.events, []);

  // It does not know profiles, or does not start with them.
  const broken = new FakeRpc();
  broken.initialize = async function () { this.emit('exit', { error: 'x' }); throw new Error('unknown config: permissions'); };
  for (const rpcs of [[new FakeRpc()], [broken, new FakeRpc()]]) {
    r = await run(rpcs);
    assert.deepEqual([r.start.sandbox, r.turn.sandboxPolicy.type, r.turn.permissions], ['workspace-write', 'workspaceWrite', undefined]);
    assert.equal(r.events.length, 1);
    assert.match(r.events[0], /notes folder/);
  }
});
