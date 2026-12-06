// End-to-end test: launches the real app, drives the UI, and saves screenshots.
// Claude conversations run on the real Agent SDK against a fake Messages API (fake-anthropic.js);
// Codex conversations talk to a fake `codex app-server` (bin/codex).
// Run with:  npx electron test/e2e/run.js --out=/tmp/olympus-e2e   (--dark for the dark theme)
const { app, BrowserWindow, nativeTheme } = require('electron');
const fs = require('fs');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-e2e'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-e2e-'));
const bin = path.join(__dirname, 'bin');
const userData = path.join(tmp, 'userData');
const projCwd = path.join(tmp, 'MoE Project');
fs.mkdirSync(projCwd, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  claudePath: path.join(bin, 'claude'), codexPath: path.join(bin, 'codex'), taskRoot: path.join(tmp, 'Olympus'), notifications: false,
  usageCheckMinutes: 0, // No automatic account checks to mask a broken Refresh button.
}));

// Seed session history.
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
const w = (f, rows) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); };
w(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p', '11111111-2222-3333-4444-555555555555.jsonl'), [
  { type: 'user', sessionId: '11111111-2222-3333-4444-555555555555', cwd: projCwd, gitBranch: 'moesim-aws', timestamp: '2026-12-10T10:00:00Z', message: { role: 'user', content: 'Profile the AWS fused-ring matmul in MoeSim and find why decode latency regresses at 64 experts.' } },
  { type: 'assistant', sessionId: '11111111-2222-3333-4444-555555555555', timestamp: '2026-12-10T10:00:05Z', message: { content: [{ type: 'text', text: 'The regression comes from **ring hop count** growing with mesh width.\n\n| Experts | Hops |\n|---|---|\n| 32 | 4 |\n| 64 | 8 |' }, { type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'python -m moesim --experts 64' } }] } },
]);
w(path.join(process.env.CODEX_HOME, 'sessions', '2026', '12', '12', 'rollout-2026-12-12T08-00-00-0199aaaa-1111-2222-3333-444455556666.jsonl'), [
  { timestamp: '2026-12-12T08:00:00Z', type: 'session_meta', payload: { id: '0199aaaa-1111-2222-3333-444455556666', cwd: projCwd, timestamp: '2026-12-12T08:00:00Z' } },
  { timestamp: '2026-12-12T08:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'Add synctex-based PDF sync scrolling to LocalTeX' } },
  { timestamp: '2026-12-12T08:00:03Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Implemented forward and inverse search via synctex.' } },
]);

app.setPath('userData', userData);
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Claude conversations run on the real Agent SDK and its bundled Claude Code, talking to a fake API.
const fakeApi = require('./fake-anthropic');
let api;
async function setup() {
  api = await fakeApi.start();
  Object.assign(process.env, {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`, ANTHROPIC_API_KEY: 'sk-ant-fake',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '', NO_PROXY: '127.0.0.1,localhost',
    OLYMPUS_CLAUDE_USAGE_URL: `http://127.0.0.1:${api.port}/api/oauth/usage`, OLYMPUS_CLAUDE_USAGE_TOKEN: 'fake-oauth',
  });
}

app.once('browser-window-created', (_e, win) => {   // later ones draw thumbnails
  if (process.argv.includes('--dark')) nativeTheme.themeSource = 'dark';
  win.webContents.on('console-message', (e) => {
    const level = e.level ?? e.params?.level;
    if (level === 'error' || level === 3) errors.push(e.message || e.params?.message);
  });
  win.webContents.once('did-finish-load', () => drive(win).catch((err) => { console.error(err); console.error('PAGE ERRORS', JSON.stringify(errors)); app.exit(1); }));
});

async function drive(win) {
  win.webContents.setBackgroundThrottling(false);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (name) => { await sleep(350); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG()); };
  const waitFor = async (expr, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await sleep(150); }
    throw new Error(`timed out: ${expr}`);
  };
  const type = (sel, text) => js(`(() => { const t = document.querySelector(${JSON.stringify(sel)}); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const report = {};
  // Choose Claude or Codex for a new session through the model picker.
  const pickAgent = (agent) => js(`(async () => {
    const wait = async (f) => { for (let i = 0; i < 200; i++) { const x = f(); if (x) return x; await new Promise((r) => setTimeout(r, 50)); } throw new Error('model picker did not show ${agent}: ' + String(f).slice(6, 90) + ' pops=' + document.querySelectorAll('#model-pop').length + ' composers=' + document.querySelectorAll('#composer').length + ' button=' + document.querySelector('#composer [data-model]')?.textContent); };
    document.querySelector('#composer [data-model]').click();
    (await wait(() => document.querySelector('#model-pop [data-provider=${agent}]'))).click();
    // The list re-renders when a catalog finishes loading, so click whatever row is on screen until it takes.
    await wait(() => { if (document.querySelector('#composer [data-model] .agent-ico.${agent}')) return true; document.querySelector('#model-pop .mp-row[data-agent=${agent}]')?.click(); return false; });
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  })()`);
  const IDLE = "!document.querySelector('#chat-timeline .working')";
  await sleep(1500);
  assert.equal(app.getName(), 'Olympus');
  assert.equal(await js('document.title'), 'Olympus');
  assert.ok(await js("document.querySelector('.library-head > #new-session svg') && !document.querySelector('.library-head > .badge')"));
  assert.ok(await js(`(() => {
    const head = document.querySelector('.library-head');
    return head.offsetHeight === 52 && head.querySelector('#new-session').textContent.trim() === ''
      && getComputedStyle(head).webkitAppRegion === 'drag'
      && [...head.querySelectorAll('button')].every(b => getComputedStyle(b).webkitAppRegion === 'no-drag')
      && document.querySelector('#session-search').getBoundingClientRect().top > head.getBoundingClientRect().bottom;
  })()`));
  assert.equal(await js("document.querySelector('#composer [data-level]').value"), 'ask');
  assert.ok(await js("!document.querySelector('[data-mode], #new-chat-btn, #new-task-btn') && !!document.querySelector('#composer [data-pick]')"));
  await shot('new-session');

  // Refresh both accounts before the first message, using the actual popover button.
  await js(`document.querySelector('#usage .u-chip').click()`);
  assert.equal(await js(`document.querySelector('#u-refresh').textContent`), 'Refresh');
  assert.equal(await js(`(() => {
    document.querySelector('#u-refresh').click();
    return document.querySelector('#u-refresh').textContent;
  })()`), 'Refreshing…');
  await waitFor(`document.querySelector('#u-refresh:disabled')?.textContent.startsWith('Refresh in ')`);
  const readings = await js(`[...document.querySelectorAll('#usage-pop .u-sec')].map(el => el.textContent)`);
  assert.match(readings[0], /42% used[\s\S]*from your account/);
  assert.match(readings[1], /23% used[\s\S]*from your account/);
  assert.equal(api.log.filter(r => r.url === '/api/oauth/usage').length, 1);
  await shot('usage-before-chat');
  await js('document.body.click()');

  // --- Chat with Claude: a long conversation in one session; a second message waits in the queue.
  await type('#chat-main [data-input]', 'Tell me slowly about mixture of experts');
  await waitFor(`document.querySelector('#chat-timeline .working')`);
  await type('#chat-main [data-input]', 'And how many experts are active per token?');
  await waitFor(`document.querySelector('#chat-main .pending-item')`);
  assert.equal(await js(`document.querySelector('#composer [data-input]').placeholder`), 'Queue a message…');
  await shot('a-chat-queued');
  report.queuedShown = await js(`document.querySelector('#chat-main .pending-item .ptext').textContent`);
  report.firstBubbleWhileThinking = await js(`document.querySelector('#chat-timeline .ev.user')?.textContent`);
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.text').length >= 2 && !document.querySelector('#chat-timeline .working')`, 40000);
  await type('#chat-main [data-input]', 'Thanks, one more question');
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.text').length >= 3 && !document.querySelector('#chat-timeline .working')`, 40000);
  await sleep(300);
  // One mark per message you sent; a click goes to that message.
  assert.deepEqual(await js(`[...document.querySelectorAll('#turn-marks button')].map((b) => b.className)`), ['', '', 'on']);
  await js(`document.querySelector('#turn-marks button').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
  assert.equal(await js(`document.querySelector('.mark-tip').textContent`), 'Tell me slowly about mixture of experts');
  await shot('b-chat-claude');
  await js(`document.querySelector('#chat-timeline').insertAdjacentHTML('beforeend', '<div id="filler" style="height:3000px"></div>')`);
  for (const i of [1, 0]) {
    await js(`document.querySelectorAll('#turn-marks button')[${i}].click()`);
    await sleep(100);
    assert.equal(await js(`[...document.querySelectorAll('#turn-marks button')].findIndex((b) => b.classList.contains('on'))`), i);
    const gap = await js(`document.querySelectorAll('#chat-timeline .ev.user')[${i}].getBoundingClientRect().top - document.querySelector('#chat-timeline').getBoundingClientRect().top`);
    assert.ok(gap >= 0 && gap < 24, `message ${i} is ${gap}px from the top`);
  }
  await js(`document.querySelector('#filler').remove()`);
  await js(`document.querySelector('#turn-marks').dispatchEvent(new MouseEvent('mouseleave'))`);
  report.chatClaude = await js(`[...document.querySelectorAll('#chat-timeline .ev.user, #chat-timeline .ev.text')].map(e => e.textContent.trim().slice(0, 60))`);

  // The summary lives in the sidebar tooltip. The conversation has no card row.
  await waitFor(`document.querySelector('.session-row.selected .session-open')?.title.includes('Explained routing and active experts')`);
  assert.ok(await js(`document.querySelector('.session-row.selected .session-open').title.includes('Learn how <b>mixture of experts</b> works')`));
  assert.ok(await js(`document.querySelector('.chat-facts + .timeline-wrap') && !document.querySelector('#chat-card, .session-card')`));
  assert.equal(await js(`document.querySelector('.session-row.selected .session-end').textContent`), 'now');
  assert.ok(await js(`document.querySelector('.session-row.selected').offsetHeight <= 34`));
  await js(`document.querySelector('.session-row.selected [data-action=edit]').click()`);
  await shot('b2-session-summary-menu');
  await js(`document.querySelector('[data-card-refresh]').click()`);
  await waitFor(`document.querySelector('[data-card-refresh]:not(:disabled)')`);
  await js(`document.querySelector('.modal [data-x]').click()`);
  report.card = 'passed';

  // --- Chat with Codex over app-server.
  await js(`document.querySelector('#new-session').click()`);
  await sleep(200);
  await pickAgent('codex');
  await type('#chat-main [data-input]', '帮我分析这篇论文');
  await waitFor(`document.querySelector('#chat-timeline .ev.text')`);
  const paper = await js("window.olympus.tasks.list().then(rows => rows.find(t => ['分析这篇论文', '论文解读'].includes(t.title)))");
  assert.ok(paper.ownFolder);
  report.folder = path.basename(paper.cwd);
  assert.match(report.folder, /^\d{4}-\d{2}-\d{2}-(?:session|[a-z]+(?:-[a-z]+){1,4})-[a-f0-9]{4}$/);
  assert.ok(report.folder.endsWith('-' + paper.id.slice(0, 4)));
  await type('#chat-main [data-input]', 'Still there?');
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.text').length >= 2`);
  await waitFor(`document.querySelector('.chat-head h1').textContent === '论文解读' && document.querySelector('#session-list .selected .session-title').textContent === '论文解读'`);
  await waitFor(`document.querySelector('.chat-facts .token-total')?.textContent.trim() === '2.5M'`);
  assert.deepEqual(await js(`[...document.querySelectorAll('.chat-facts .token-details b')].map(el => el.textContent)`),
    ['2,501,280', '500,000', '2,000,000', '1,280']);
  await shot('c-chat-codex');
  await js("document.querySelector('.chat-facts .token-total').click()");
  await waitFor("document.querySelector('.token-details:popover-open')");
  await shot('c-session-tokens');
  await js("document.querySelector('.chat-facts .token-total').click()");
  // Lists and headers show the provider's mark alone; the name is in its label.
  const marks = (where) => js(`[...document.querySelectorAll('${where} .agent-mark')].map((m) => [m.getAttribute('aria-label'), m.textContent, !!m.querySelector('svg')])`);
  for (const where of ['.chat-facts', '#session-list .session-row.selected']) {
    const [m] = await marks(where);
    if (!m || !m[0].startsWith('Codex') || m[1] || !m[2]) throw new Error(`${where}: expected only the Codex mark, got ${JSON.stringify(m)}`);
  }
  await waitFor(`document.querySelector('.session-row.selected .session-open')?.title.includes('分析这篇论文')`);
  report.chatCodex = await js(`[...document.querySelectorAll('#chat-timeline .ev.text')].map(e => e.textContent.trim())`);

  // Speed choices follow the model. Changing an existing session rebuilds the composer.
  await js(`document.querySelector('#composer [data-model]').click()`);
  await waitFor("document.querySelector('[data-speed=ultrafast]')");
  await js(`(() => {
    localStorage.setItem('olympus.speedAck.codex.ultrafast', '1');
    document.querySelector('[data-speed=ultrafast]').click();
  })()`);
  await waitFor("document.querySelector('#composer [data-model]').textContent.includes('Ultrafast')");
  await shot('c-speed');
  await js("document.querySelector('[data-id=gpt-fake-mini]').click()");
  await waitFor("!document.querySelector('[data-speed]') && !document.querySelector('#composer .mb-flag.fast')");
  await js("document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))");
  await type('#composer [data-input]', 'hold for steer');
  await waitFor("document.querySelector('#composer [data-send][data-icon=stop]') && document.querySelector('#composer [data-steer][hidden]')");   // shown once there is something to send
  const key = (key, modifiers = {}, draft = '') => js(`(() => {
    const input = document.querySelector('#composer [data-input]');
    input.value = ${JSON.stringify(draft)};
    input.dispatchEvent(new Event('input'));
    return input.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${JSON.stringify(modifiers)} }));
  })()`);
  assert.ok(await key('Enter', { shiftKey: true }, 'new line'));
  assert.ok(await key('Enter', { isComposing: true }, '输入'));
  await js("document.querySelector('.token-total').dispatchEvent(new PointerEvent('pointerenter', {pointerType:'mouse'}))");
  await waitFor("document.querySelector('.token-details:popover-open')");
  await key('Escape');
  assert.ok(await js("!document.querySelector('.token-details:popover-open') && !!document.querySelector('#chat-timeline .working')"));
  await type('#composer [data-input]', 'promote me');
  await waitFor("document.querySelector('#composer .pending-item') && !document.querySelector('#composer [data-input]').disabled");
  await shot('c-queued-steer');
  const mod = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  await key('Enter', mod);
  await waitFor("!document.querySelector('#composer .pending-item') && !document.querySelector('#composer [data-input]').disabled");
  await key('Enter', mod, 'also check the figures');
  await waitFor("document.querySelectorAll('#chat-timeline .ev.user[title]').length === 2");
  await key('Escape');
  await waitFor(IDLE);
  assert.equal(await js(`window.olympus.tasks.list().then(rows => rows.find(t => t.id === '${paper.id}').turns)`), 3);
  report.steer = 'passed';

  // Files and progress live in the side pane's Files tab.
  const sideFiles = async (tab = 'changes') => {
    if (!(await js(`!!document.querySelector('#explorer:not([hidden])')`))) await js(`document.querySelector('#primary-group [data-ws=files]').click()`);
    await js(`document.querySelector('#explorer [data-tab=${tab}]').click()`);
    await waitFor(`document.querySelector('#side-files .file, #side-files .pv-none')`);
    await sleep(300);
    return js(`[...document.querySelectorAll('#side-files .file .name')].map(e => e.textContent)`);
  };
  await sideFiles();   // nothing made yet
  await shot('c2-pane-empty');
  const startSession = async (agent, level, text) => {
    await js(`document.querySelector('#new-session').click()`);
    await sleep(200);
    await pickAgent(agent);
    await js(`(() => { const s = document.querySelector('#composer [data-level]'); s.value = '${level}'; s.dispatchEvent(new Event('change')); })()`);
    await type('#composer [data-input]', text);
  };

  // Go from discussing a topic to running a command in the same Claude session.
  await js("document.querySelector('#session-list .session-row:last-child .session-open').click()");
  await waitFor("document.querySelectorAll('#chat-timeline .ev.text').length >= 3");
  const before = await js("document.querySelector('#session-list .session-row.selected').dataset.session");
  await type('#composer [data-input]', 'Please run ls in this folder');
  await waitFor(`document.querySelector('#chat-timeline .ev.req.open')`);
  await sleep(300);
  await shot('d-task-approval');
  // The message box keeps its two rows, with nothing cut off or overlapping, down to the narrowest split.
  await js(`(() => {
    document.querySelector('#composer [data-model] .mb-name').outerHTML = '<span class="mb-name">GPT-6.3-Astra</span><span class="mb-effort">Extra high</span><span class="mb-flag fast">⚡<span class="mb-speed"> Ultrafast</span></span>';
    document.querySelector('#composer [data-level]').value = 'edits';
  })()`);
  for (const width of [860, 540, 400, 324]) {
    await js(`(() => { const g = document.querySelector('#composer').closest('.ws-group'); g.style.flex = 'none'; g.style.width = '${width}px'; })()`);
    await sleep(150);
    const bad = await js(`(() => {
      const out = [];
      for (const row of document.querySelectorAll('#composer .tools, #composer .composer-settings')) {
        const box = row.getBoundingClientRect();
        const items = [...row.children].filter((e) => e.offsetWidth && !e.classList.contains('spacer')).map((e) => [e.className, e.getBoundingClientRect()]);
        if (box.height > 40 || row.scrollWidth > row.clientWidth + 1) out.push([row.className, box.height, row.scrollWidth, row.clientWidth]);
        items.forEach(([name, r], i) => { if (r.right > box.right + 1 || (i && r.left < items[i - 1][1].right - 1)) out.push([name, r.left, r.right]); });
      }
      return out;
    })()`);
    assert.deepEqual(bad, [], `message box at ${width}px`);
    await shot(`d2-composer-${width}`);
  }
  await js(`document.querySelector('#composer').closest('.ws-group').removeAttribute('style')`);
  await js(`document.querySelector('#composer [data-level]').value = 'ask'`);
  report.approval = await js(`document.querySelector('#chat-timeline .ev.req.open .req-sum')?.textContent`);
  report.statusWhileWaiting = await js(`document.querySelector('.status-pill.waiting')?.textContent`);
  report.waiting = await js("document.querySelector('#sb-waiting').textContent");
  assert.equal(report.waiting, '1 waiting for you');
  assert.equal(await js("document.querySelector('#session-list .session-row.selected').dataset.session"), before);
  await require('./live')({ js, waitFor, shot, projCwd });
  report.live = 'passed';
  await js(`document.querySelector('#chat-timeline .ev.req.open [data-d=allow]').click()`);
  await waitFor(`${IDLE}`);
  await sleep(1200);
  // Bash created a plain .txt file. Files lists it even without a versioned artifact in Changes.
  report.files = await sideFiles('files');
  assert.ok(report.files.includes('made-by-claude.txt'));
  report.approvalStatus = await js(`document.querySelector('#chat-timeline .ev.req .req-status').textContent`);
  await type('#composer [data-input]', 'Now ask me which format I want');
  await waitFor(`document.querySelector('#chat-timeline .ev.req.question.open')`);
  await shot('e-task-question');
  await js(`(() => { const q = document.querySelector('#chat-timeline .ev.req.question.open'); [...q.querySelectorAll('input[type=radio]')].find(i => i.value === 'LaTeX').click(); q.querySelector('[data-submit]').click(); })()`);
  await waitFor(`!document.querySelector('#chat-timeline .ev.req.question.open') && ${IDLE}`);
  await sleep(300);
  await shot('f-task-answered');
  report.questionStatus = await js(`document.querySelector('#chat-timeline .ev.req.question .req-status').textContent`);
  report.lastReply = await js(`[...document.querySelectorAll('#chat-timeline .ev.text')].pop()?.textContent.slice(0, 120)`);
  await js(`(() => { const s = document.querySelector('#composer [data-level]'); s.value = 'edits'; s.dispatchEvent(new Event('change')); })()`);
  await sleep(500);
  report.levelAfter = await js(`document.querySelector('#composer [data-level]').value`);

  // --- Codex command approval over app-server.
  await startSession('codex', 'ask', 'Run the build please');
  await waitFor(`document.querySelector('#chat-timeline .ev.req.open')`);
  await shot('g-codex-approval');
  await js(`document.querySelector('#chat-timeline .ev.req.open [data-d=always]').click()`);
  await waitFor(`!document.querySelector('#chat-timeline .ev.req.open') && ${IDLE}`);
  await sleep(1200);
  await shot('h-codex-done');
  report.codexStatus = await js(`document.querySelector('#chat-timeline .ev.req .req-status').textContent`);
  report.codexFiles = await sideFiles();
  report.progress = await js(`[...document.querySelectorAll('#side-files h3')].map(h => h.textContent.trim().replace(/\\s+/g, ' ')).join(' | ')`);

  await shot('h2-pane-progress');

  // --- Usage bar and popover.
  await js(`window.olympus.usage.refresh()`);
  await sleep(800);
  report.usageBar = await js(`document.querySelector('#usage').textContent.replace(/\\s+/g, ' ').trim()`);
  await js(`document.querySelector('#usage .u-chip').click()`);
  await sleep(300);
  await shot('i-usage');
  report.usagePopover = await js(`document.querySelector('#usage-pop')?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 400)`);
  // A limit the latest reading left out says when it was read; one that has started over shows no percentage.
  const now = Date.now();
  const usageNow = await js(`window.olympus.usage.get()`);
  win.webContents.send('usage:update', { ...usageNow, claude: { ...usageNow.claude, blocked: true, updatedAt: now, windows: [
    { id: 'five_hour', label: '5h', usedPercent: 100, resetsAt: now - 1000, at: now - 3600e3 },
    { id: 'seven_day', label: 'Week', usedPercent: 13.4, resetsAt: now + 4e8, at: now },
    { id: 'weekly_fable', label: 'Week · Fable', usedPercent: 7, resetsAt: now + 4e8, at: now - 42 * 60000 },
  ] } });
  await waitFor(`document.querySelectorAll('#usage-pop .u-sec:first-child .u-row').length === 3`);
  const rows = await js(`[...document.querySelectorAll('#usage-pop .u-sec:first-child .u-row')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`);
  assert.match(rows[0], /^5h *– *Reset since the last reading$/);
  assert.match(rows[1], /13\.4% used · 86\.6% left *resets in/);
  assert.match(rows[2], /7% used · 93% left *Read 42m ago · resets in/);
  assert.ok(!await js(`document.querySelector('#usage-pop').textContent.includes('limit reached')`));
  await shot('i2-usage-ages');
  await js(`document.body.click()`);

  // --- History: continue a Codex CLI session as a task, with its transcript shown first.
  await js(`document.querySelector('[data-view=history]').click()`);
  await sleep(1000);
  report.histCount = await js(`document.querySelectorAll('#hist-list .item').length`);
  await js(`[...document.querySelectorAll('#hist-list .item')].find(e => e.textContent.includes('synctex')).click()`);
  await sleep(500);
  await shot('j-history');
  for (const where of ['#hist-list', '#hist-main .facts']) {
    const m = await marks(where);
    if (!m.length || m.some(([label, text, svg]) => !label || text || !svg)) throw new Error(`${where}: expected marks without names, got ${JSON.stringify(m)}`);
  }
  await js(`document.querySelector('#h-task').click()`);
  await sleep(300);
  await js(`(() => { const m = document.querySelector('.modal'); m.querySelector('#m-prompt').value = 'Now add the inverse search keybinding'; m.querySelector('[data-ok]').click(); })()`);
  await waitFor(`document.querySelector('#view-chat.active #chat-timeline .ev.imported') && document.querySelectorAll('#chat-timeline .ev.text:not(.imported)').length && ${IDLE}`);
  await shot('j2-continued');
  report.continued = await js(`({ imported: document.querySelectorAll('#chat-timeline .ev.imported').length, reply: [...document.querySelectorAll('#chat-timeline .ev.text:not(.imported)')].pop()?.textContent.trim().slice(0, 100) })`);
  await js(`document.querySelector('[data-view=settings]').click()`);
  await sleep(600);
  await shot('k-settings');

  // A past draft's Full access must not silently override the configured default.
  await js("localStorage.setItem('olympus.newConv', JSON.stringify({mode: 'task', autonomy: 'full'}))");
  await require('./projects')({ js, waitFor, shot, type, projCwd, win });
  report.projects = 'passed';
  report.errors = errors;
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  api.server.close();
  app.exit(0);
}

setup().then(() => require('../../src/main/main.js'));
