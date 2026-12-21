// Run with electron test/e2e/profile.js. Only temporary, synthetic data.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { LiveMonitor, Traffic } = require('../../src/main/live');
// The parent has already created an isolated userData with notifications off.
if (process.env.OLYMPUS_TEST_SECOND_PROFILE) {
  app.setPath('userData', process.env.OLYMPUS_TEST_SECOND_PROFILE);
  app.once('browser-window-created', () => app.exit(2));
  require('../../src/main/main');
  return;
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-profile-'));
const out = process.argv.find(s => s.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'profile');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', dir);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'),
});
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false,
  usageCheckMinutes: 0, claudeUsagePolling: false, worktreeMode: 'queue',
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const timeout = setTimeout(() => { console.error('Profile timed out'); app.exit(1); }, 30000);

let expected = 0;
for (const agent of ['claude', 'codex']) {
  const folder = path.join(dir, 'tasks', agent);
  fs.mkdirSync(folder, { recursive: true });
  const log = [];
  let total = 0, cached = 0, output = 0;
  for (let i = 360; i >= 0; i--) {
    if (i > 6 && (i * 17 + i ** 2) % 13 < 5) continue;
    const t = Date.now() - i * 86400000;
    const n = (1 + (i * 773 + i ** 2) % 99) * (agent === 'codex' ? 23000 : 12000);
    total += n;
    cached += n * .75;
    output += 300;
    expected += n + 300;
    log.push({ seq: log.length + 1, t, kind: 'user', text: 'test' });
    log.push({
      seq: log.length + 1, t, kind: 'usage', durationMs: n / 4,
      activity: { models: agent === 'claude' ? 'Opus' : 'GPT', effort: i % 3 ? 'high' : 'medium', speed: i % 5 ? 'standard' : 'fast' },
      inputTokens: n, cachedInputTokens: n * .75, outputTokens: 300,
      ...(agent === 'codex' ? { totalInputTokens: total, totalOutputTokens: output, totalCachedInputTokens: cached } : {}),
    });
  }
  fs.writeFileSync(path.join(folder, 'task.json'), JSON.stringify({
    id: agent, agent, title: agent, cwd: folder, status: 'done', turns: log.length / 2,
    createdAt: log[0].t, updatedAt: log.at(-1).t, addDirs: [], openRequests: [], pending: [],
  }));
  fs.writeFileSync(path.join(folder, 'events.jsonl'), log.map(e => JSON.stringify(e)).join('\n') + '\n');
}
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = code => wc.executeJavaScript(`(async () => {
    const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus;
    ${code}
  })()`);
  async function wait(condition) {
    for (let i = 0; i < 100; i++) {
      if (await js('return !!(' + condition + ')')) return;
      await sleep(80);
    }
    throw Error('Timeout: ' + condition);
  }
  async function shot(name) {
    await sleep(250);
    const rect = await js(`const { x, y, width, height } = $('#settings-main').getBoundingClientRect();
      return {x, y, width, height};`);
    fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage(rect)).toPNG());
  }
  async function run() {
    await wait("$('#composer textarea')");
    nativeTheme.themeSource = 'light';
    await js(`localStorage.setItem('olympus.profileName','Demo User'); $('[data-view=settings]').click()`);
    await wait("$('.profile-stats b')");
    assert.equal(await js("return $('.profile-stats div').title"), expected.toLocaleString('en-US'));
    assert.equal(await js("return all('.settings-tabs button').length"), 5);
    assert.equal(await js("return $('.profile-name').textContent"), 'Demo User');
    await execFile(process.execPath, [__filename], {
      env: { ...process.env, OLYMPUS_TEST_SECOND_PROFILE: dir }, timeout: 8000,
    });
    assert.equal(await js("return $('.profile-name').textContent"), 'Demo User');
    // The past year up to today comes first; a calendar year is a choice.
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const last = () => js("return [all('.profile-marks > *').at(-1).getAttribute('aria-label') || '', $('.profile-range').textContent, all('.profile-marks > .ahead').length]");
    assert.deepEqual([(await last())[0].split(' · ')[0], ...(await last()).slice(1)], [today, 'Past year', 0]);
    assert.ok(await js("const r = $('.plot-months'); return r.scrollWidth <= r.clientWidth && new Set([...r.children].map(c => c.offsetTop)).size === 1"));
    await js("const s = $('.profile-heading select'); s.value = new Date().getFullYear(); s.dispatchEvent(new Event('change'))");
    assert.equal((await last())[1], String(new Date().getFullYear()));
    await shot('profile-year');
    await js("const s = $('.profile-heading select'); s.value = ''; s.dispatchEvent(new Event('change'))");
    await shot('profile');
    for (const mode of ['Weekly', 'Cumulative', 'Daily']) {
      await js(`$('[data-view-mode=${mode}]').click(); all('[data-period]').at(-1).click()`);
      assert.equal(await js("return $('.profile-scale button').hidden"), false);
      assert.ok(await js("return $('.profile-range').textContent.length > 4"));
      await js("$('.profile-scale button').click()");
    }
    await js(`$('[data-format=Exact]').click(); $('[data-group=effort] summary').click();
      $('#settings-main').scrollTop = 2000`);
    assert.match(await js("return $('[data-group=effort]').textContent"), /Runtime/);
    // The heading and the tabs stay where they are from one tab to the next, scroll bar or not.
    for (const [width, height] of [[1400, 900], [1400, 1600], [900, 760]]) {
      win.setSize(width, height);
      await sleep(200);
      const places = [];
      for (const tab of ['Profile', 'Memory', 'General', 'Agents', 'Sessions']) {
        await js(`$('[data-tab=${tab}]').click()`);
        await sleep(150);
        places.push(await js(`const r = $('.settings-tabs').getBoundingClientRect(), h = $('.settings h1').getBoundingClientRect(); return [r.left, r.width, r.top, h.left, ...all('.settings-tabs button').map(b => b.getBoundingClientRect().left)].map(x => x.toFixed(1)).join()`));
        if (height === 900) await shot('tab-' + tab);
      }
      assert.equal(new Set(places).size, 1, `${width}x${height}: ${places.join(' | ')}`);
    }
    await js("$('[data-tab=Profile]').click()");
    nativeTheme.themeSource = 'dark';
    win.setSize(900, 760);
    await shot('profile-dark');
    assert.ok(await js("return $('#settings-main').scrollWidth <= $('#settings-main').clientWidth"));
    for (const tab of ['Memory', 'Agents', 'Sessions', 'General']) {
      await js(`$('[data-tab=${tab}]').click()`);
      assert.ok(await js(`return !$('#settings-${tab}').hidden`));
    }
    await js(`$('[data-k=documentPreview]').value = 'off'; $('[data-k=documentPreview]').dispatchEvent(new Event('change'))`);
    await wait("(await api.settings.get()).documentPreview === 'off'");
    await js("$('[data-tab=Profile]').click()");
    const task = await js("return api.tasks.create({agent:'claude',prompt:'hello',model:'test-model',effort:'high'})");
    await wait(`(await api.tasks.list()).find(t=>t.id==='${task.id}').status==='done'`);
    await wait(`$('.profile-stats div').title === '${(expected + 110).toLocaleString('en-US')}'`);
    assert.ok(await js("return $('[data-group=models]').textContent.includes('test-model')"));
    await js(`await api.tasks.remove('${task.id}')`);
    assert.ok(fs.existsSync(path.join(dir, 'activity', 'today.json')));
    const { ActivityStore } = require('../../src/main/activity');
    const { overview } = await import('../../src/renderer/profile-data.mjs');
    const saved = new ActivityStore(dir);
    assert.equal(overview(saved.days, new Date().toLocaleDateString('sv-SE')).sum, expected + 110);
    console.log('Single instance, Profile history, themes, selection, effort runtime, settings, live updates and deletion passed.');
  }
  wc.once('did-finish-load', () => run().then(() => {
    clearTimeout(timeout);
    app.quit();
  }).catch(async e => {
    console.error(e);
    await shot('failure').catch(() => {});
    app.exit(1);
  }));
});
require('../../src/main/main');
