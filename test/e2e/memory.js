// Isolated memory manager and per-message delivery. No personal projects, real accounts or foreground windows.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, nativeTheme, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-memory-'));
const out = process.argv.find(s => s.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'memory');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', tmp);
const exportPath = path.join(tmp, 'export.md');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportPath });
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportPath] });
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'),
  CODEX_HOME: path.join(tmp, 'codex'),
});
const projects = ['Olympus', 'Research'].map(name => {
  const cwd = path.join(tmp, name);
  fs.mkdirSync(path.join(cwd, 'Papers'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'Papers', 'paper.md'), '# ' + name + ' paper');
  fs.writeFileSync(path.join(cwd, 'abstract.txt'), 'A short text');
  fs.writeFileSync(path.join(cwd, '.secret'), 'hidden');
  return { id: randomUUID(), name, cwd, sources: [], pinned: true };
});
fs.writeFileSync(
  path.join(tmp, 'settings.json'),
  JSON.stringify({
    taskRoot: path.join(tmp, 'sessions'),
    defaultAutonomy: 'edits',
    notifications: false,
    sessionCards: false,
    usageCheckMinutes: 0,
    claudeUsagePolling: false,
    claudePath: path.join(__dirname, 'bin/claude'),
    codexPath: path.join(__dirname, 'bin/codex'),
  })
);
fs.writeFileSync(path.join(tmp, 'projects.json'), JSON.stringify(projects));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', e => {
    if ((e.level ?? e.params?.level) === 'error') errors.push(e.message || e.params.message);
  });
  const js = code => wc.executeJavaScript(code);
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = selector => js(el(selector) + '.click()');
  const exists = selector => js('!!' + el(selector));
  const wait = async expr => {
    for (let i = 0; i < 100; i++) {
      if (await js('!!(' + expr + ')')) return;
      await sleep(70);
    }
    throw Error('Timeout ' + expr);
  };
  const shot = async name => {
    await sleep(250);
    fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).resize({ width: win.getContentSize()[0] }).toPNG());
  };
  const type = (selector, value, send = false) =>
    js(`(() => {
    const input = ${el(selector)};
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input',{bubbles:true}));
    if (${send}) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  const switchTo = i => click('[data-project="' + projects[i].id + '"] [data-action=workspace]');
  const action = key => click('[data-do="' + key + '"]');
  const waitUI = async selector => wait(el(selector) + ' && !' + el('#mm-main') + '.inert');
  const task = '#composer [data-input]';
  const settings = async () => {
    await click('[data-view=settings]');
    await wait(el('.settings-tabs [data-tab=Memory]'));
    await click('.settings-tabs [data-tab=Memory]');
    await waitUI('[data-do=add]');
  };
  const scope = JSON.stringify(projects[0].id);
  const contents = () => js('window.olympus.memory.list(' + scope + ')');
  const badge = n => wait(el('#mm-count') + (n ? '.textContent === "' + n + '"' : '.hidden'));
  const listShare = () => js('document.querySelector("#mm-results .list").offsetWidth / document.querySelector("#mm-results .split").clientWidth');
  async function run() {
    nativeTheme.themeSource = 'light';
    await wait(el(task));
    await switchTo(0);
    await wait(el(task));
    await type(task, '记住：开发测试在后台运行，不抢占键盘焦点。', true);
    await wait(el('#chat-timeline .ev.text') + ' && !' + el('#chat-timeline .working'));
    await wait(el('[data-undo-memory]'));
    const saved = await contents();
    assert.equal(saved.items.length, 1);
    assert.equal(saved.items[0].allowed, 'Claude');
    await settings();
    await badge(0);
    await action('add');
    await type('[name=heading]', '工作区与文件预览');
    await type('[name=content]', '新文件跟随来源会话。固定后，切换会话时继续显示。');
    await action('core');
    await click('[data-do=agent][data-value=Codex]');
    await click('#mm-form button[type=submit]');
    await waitUI('#mm-results .row');
    assert.equal((await contents()).items[0].allowed, 'Both');
    await action('edit');
    await type('[name=heading]', '工作区预览规则');
    await click('#mm-form button[type=submit]');
    await waitUI('#mm-results .row');
    await click('[data-value=History]');
    await waitUI('[data-do=revert]');
    await action('revert');
    await action('restore-now');
    await waitUI('#mm-results .row');
    assert.equal((await contents()).items[0].heading, '工作区与文件预览');
    const add = (heading, content, type, core, allowed) =>
      js(`(async()=>{
      const api=window.olympus.memory, scope=${scope};
      const {stamp}=await api.list(scope);
      await api.change(scope,stamp,${JSON.stringify({ op: 'add', heading, content, type, core, allowed })});
    })()`);
    await add('后台运行测试', '开发测试在后台运行，不抢占键盘焦点。窗口保持隐藏。', 'test', false, 'Claude');
    await add('会话标题的更新时机', '只有主题明显偏移时才修改会话标题。', 'chat', false, 'Both');
    await add('会话用量统计', '输入、缓存读取和输出分别展示，避免重复计数。', 'layers', true, 'Codex');
    await add(
      'Live 排队状态颜色',
      'Queued 使用灰蓝色 #708DA6，避免与 Running 和 Needs you 混淆。其他界面沿用主题色。',
      'design',
      false,
      'Both'
    );
    await wait('document.querySelectorAll("#mm-results .row").length===6');
    await action('organize');
    await waitUI('.review-item');
    await wait("!document.querySelector('#toast.show')");
    await shot('review');
    await action('back');
    await waitUI('#mm-results .row');
    await badge(1);
    await action('pick');
    assert.ok(await exists('#mm-results .suggestion[aria-current=true]'));
    assert.ok(await exists('.inline-review .diff.old'));
    assert.ok(Math.abs(await listShare() - .30) < .005);
    await js("document.querySelector('.mm-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
    assert.ok(Math.abs(await listShare() - .31) < .005);
    const grip = await js(`(() => {
      const r = document.querySelector('.mm-divider').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    wc.debugger.attach('1.3');
    try {
      for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased']) {
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
          type, x: grip.x + (type === 'mousePressed' ? 0 : 42), y: grip.y,
          button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
        });
      }
    } finally { wc.debugger.detach(); }
    await click('#mm-results .row:not(.suggestion)');
    assert.ok(Math.abs(await listShare() - .36) < .01, 'dragged width survives changing rows');
    await action('pick');
    await js("document.querySelector('.mm-divider').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    assert.ok(Math.abs(await listShare() - .30) < .005);
    await shot('review-inline');
    await click('#mm-results .row:not(.suggestion)');
    await shot('library');
    nativeTheme.themeSource = 'dark';
    await click('[data-value=Context]');
    await shot('context-dark');
    await action('review');
    await click('[data-review]');
    await action('batch');
    await waitUI('#mm-results .row');
    await badge(0);
    await action('undo');
    await waitUI('[data-do=review]');
    await action('settings');
    await action('export');
    await sleep(180);
    assert.match(fs.readFileSync(exportPath, 'utf8'), /708DA6/);
    assert.doesNotMatch(fs.readFileSync(exportPath, 'utf8'), /olympus-meta|olympus-entry/);
    await action('back');
    await js(
      "(()=>{const s=document.querySelector('#mm-project');s.value='" +
        projects[1].id +
        "';s.dispatchEvent(new Event('change',{bubbles:true}))})()"
    );
    await waitUI('#mm-results .empty');
    await action('import');
    await waitUI('.review-item');
    assert.equal(await js("document.querySelectorAll('.review-item').length"), 6);
    await action('back');
    await waitUI('.inline-review');
    assert.equal(await js('document.querySelectorAll("#mm-results .suggestion").length'), 6);
    await badge(7);
    await wait("!document.querySelector('#toast.show')");
    assert.equal(await js(el('#mm-scopes .scopepick .mm-count') + '.textContent'), '6');
    await shot('review-new-dark');
    await action('revise');
    await type('.inline-review textarea', 'Reviewed in the current project.');
    await action('save-revision');
    await waitUI('.inline-review .new span');
    await action('core');
    await waitUI('.inline-review [data-do=core][aria-pressed=true]');
    await click('.inline-review [data-do=agent][data-value=Codex]');
    await waitUI('.inline-review [data-value=Codex][aria-pressed=true]');
    const research = () => js('window.olympus.memory.list(' + JSON.stringify(projects[1].id) + ')');
    assert.equal((await research()).items.length, 0);
    await action('accept');
    await badge(6);
    await waitUI('.inline-review');
    const entry = (await research()).items[0];
    assert.deepEqual([entry.content, entry.core, entry.allowed], ['Reviewed in the current project.', true, 'Both']);
    await action('dismiss');
    await badge(5);
    await waitUI('.inline-review');
    await action('undo');
    await badge(6);
    await waitUI('.inline-review');
    await action('personal');
    await waitUI('.empty');
    assert.equal(await js(el('#mm-scopes .scopepick .mm-count') + '.textContent'), '6');
    await js(
      "(()=>{const s=document.querySelector('#mm-project'); s.value=" +
        scope +
        "; s.dispatchEvent(new Event('change',{bubbles:true}))})()"
    );
    await waitUI('#mm-results .row');
    win.setSize(820, 720);
    await js("document.querySelector('.settings').style.maxWidth = '610px'");
    await sleep(180);
    await action('pick');
    assert.equal(await js(el('.split .list') + '.offsetWidth'), 0);
    assert.ok(await js(el('.inline-review') + '.offsetWidth > 0'));
    assert.ok(await js("document.querySelector('#mm-browser').scrollWidth<=document.querySelector('#mm-browser').clientWidth+1"));
    await action('backList');
    await js("document.querySelector('.settings').style.maxWidth = ''");
    win.setSize(1400, 900);
    await sleep(150);
    await type('#mm-search', 'Queued');
    await wait('document.querySelectorAll("#mm-results .row").length===1');
    assert.match(await js(el('#mm-results .row') + '.innerText'), /Live/);
    await action('more');
    await action('archive');
    await waitUI('[data-do=undo]');
    await action('undo');
    await waitUI('#mm-results .row');
    await action('knowledge');
    await wait(el('.project-page'));
    await click('.project-page [data-do=memory]');
    await waitUI('#mm-results .row');
    await switchTo(0);
    await wait(el('.page-sessions [data-id]'));
    await click('.page-sessions [data-id]');
    await wait(el('#chat-timeline .ev.text'));
    await type(task, 'Live 排队状态颜色');
    await click('#composer [data-memory]');
    await wait(el('[data-pick-memory]'));
    assert.equal(await js('document.querySelectorAll(".mem-pick").length'), 5);
    await wait("!document.querySelector('#toast.show')");
    await shot('message');
    const first = (await contents()).items[0];
    await js(
      `(()=>{const s=document.querySelector('[data-pick-memory="${first.id}"]');s.value="skip";s.dispatchEvent(new Event("change",{bubbles:true}))})()`
    );
    await wait(el('.mem-plan') + '.textContent.includes("Excluded")');
    await click('.modal [data-ok]');
    await click('#composer [data-send]');
    await wait('document.querySelectorAll("#chat-timeline .ev.user").length===2 && !' + el('#chat-timeline .working'));
    const sent = require('../fixtures/fake-session').created.at(-1).sent.at(-1);
    assert.doesNotMatch(sent, /708DA6|会话用量统计/);
    assert.match(sent, /新文件跟随/);
    await js(
      `(()=>{const r=document.createRange();r.selectNodeContents(document.querySelectorAll('#chat-timeline .bubble')[1]);getSelection().removeAllRanges();getSelection().addRange(r)})()`
    );
    await wait(el('.memory-save'));
    await click('.memory-save');
    await wait(el('[data-memory-text]'));
    await type('[data-memory-text]', 'Use clear colors for Live.');
    await click('.modal [data-ok]');
    await wait(el('[data-memory-error]') + '.textContent.includes("title")');
    await type('.modal [data-title]', 'Live color accessibility');
    await click('.modal [data-ok]');
    await wait('!' + el('.modal'));
    assert.equal((await contents()).items[0].content, 'Use clear colors for Live.');
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload();
    await loaded;
    await wait(el(task));
    await settings();
    await waitUI('#mm-results .row');
    assert.equal((await contents()).items[0].content, 'Use clear colors for Live.');
    // After the last suggestion in this project, the tab finds another pending scope.
    await badge(6);
    await action('dismiss');
    await badge(5);
    await waitUI('.detail');
    assert.equal(await js(el('#mm-project') + '.value'), projects[0].id);
    await click('.settings-tabs [data-tab=Memory]');
    await waitUI('.inline-review');
    assert.equal(await js(el('#mm-project') + '.value'), projects[1].id);
    await action('personal');
    await waitUI('.empty');
    fs.writeFileSync(exportPath, '## 阅读偏好\n\n保留英文术语，用中文解释图表。');
    await action('import');
    await waitUI('.review-item');
    await action('back');
    await waitUI('.inline-review');
    await badge(6);
    assert.equal(await js(el('[data-do=personal] .mm-count') + '.textContent'), '1');
    await js('window.confirm = () => { window.personalConfirmation = true; return false; }; void 0');
    await action('accept');
    assert.equal(await js('window.personalConfirmation'), true);
    const personal = await js("window.olympus.memory.list('user')");
    assert.deepEqual([personal.pending.length, personal.items.length], [1, 0]);
    assert.equal((await research()).pending.length, 5);
    // A chat's suggestion is reviewed in a dialog over the chat, which is never left.
    await switchTo(0);
    await wait(el(task));
    const fake = require('../fixtures/fake-session');
    await type(task, 'slow 确认预览布局', true);
    await wait(el('#chat-timeline .working'));
    const reply = fake.created.at(-1).turn;
    reply.replyText = '好的。\n<olympus-memory>{"heading":"论文阅读 APP：恢复阅读位置","content":"重新打开论文时，回到上次阅读的页码和缩放比例。独立窗口中的阅读位置单独保存。"}</olympus-memory>';
    await wait(el('[data-view-memory]') + '?.textContent === "Review"');
    await js(`(() => { const f = ${el('#composer [data-input]')}; f.value = 'half a question'; f.dispatchEvent(new Event('input')); f.focus(); f.setSelectionRange(4, 4); })()`);
    const dialogOpen = () => wait(el('.mem-dialog [data-memory-text]') + '?.value.startsWith("重新打开论文") && document.activeElement === ' + el('.mem-dialog [data-ok]'));
    await click('[data-view-memory]');
    await dialogOpen();
    assert.equal(await js(el('.mem-where') + '.textContent'), 'Olympus');
    assert.deepEqual(await js("[...document.querySelectorAll('.mem-dialog .foot button')].map(b => b.textContent)"), ['Dismiss', 'Later', 'Save']);
    assert.equal(await js("new Set([...document.querySelectorAll('.mem-dialog .foot button')].map(b => { const r = b.getBoundingClientRect(); return r.width + 'x' + r.height; })).size"), 1, 'the three buttons share one size');
    nativeTheme.themeSource = 'light';
    await shot('review-dialog');
    // The notice is a tab above the message box, as wide as it and tucked behind it.
    assert.ok(await js(`(() => { const n = ${el('.mem-notice')}, a = n.getBoundingClientRect(), c = ${el('#composer')}, b = c.getBoundingClientRect(), t = n.querySelector('span').getBoundingClientRect(); return a.left === b.left && a.right === b.right && a.top < b.top && a.bottom > b.top && t.bottom < b.top; })()`));
    // Later changes nothing: the line stays, and so does what was being typed.
    await click('.mem-dialog [data-x]');
    const back = async () => {
      await wait('!' + el('.modal-back') + ' && document.activeElement === ' + el('#composer [data-input]'));
      assert.ok(await exists('#view-chat.active'));
      assert.deepEqual(await js(`[${el('#composer [data-input]')}.value, ${el('#composer [data-input]')}.selectionStart]`), ['half a question', 4]);
    };
    await back();
    assert.equal(await js(el('.mem-notice') + '.hidden'), false);
    // Settings still lists it, with its source.
    await settings();
    await waitUI('.inline-review .source');
    await badge(7);
    assert.ok(await js(el('#mm-main .bottom') + '.getBoundingClientRect().bottom <= ' + el('#settings-main') + '.getBoundingClientRect().bottom'));
    assert.equal(await js(el('#mm-project') + '.value'), projects[0].id);
    assert.equal(await js(el('.inline-review h2') + '.textContent'), '论文阅读 APP：恢复阅读位置');
    assert.equal(await js(el('[data-do=personal] .mm-count') + '.textContent'), '1');
    nativeTheme.themeSource = 'light';
    await wait("!document.querySelector('#toast.show')");
    await shot('review-chat');
    await action('source');
    await wait(el('#chat-timeline [data-memory-jump]'));
    // Edited and saved from the chat: the line goes, and nothing else moves.
    await click('[data-view-memory]');
    await dialogOpen();
    await js(`(() => { ${el('.mem-dialog [data-memory-text]')}.value = '重新打开论文时，回到上次阅读的页码。'; ${el('.mem-dialog [data-agent]')}.value = 'Both'; })()`);
    await click('.mem-dialog [data-ok]');
    await back();
    await wait(el('.mem-notice') + '.hidden');
    const own = await js(`window.olympus.memory.list('${projects[0].id}')`);
    assert.deepEqual([own.pending.length, own.items[0].content, own.items[0].allowed], [0, '重新打开论文时，回到上次阅读的页码。', 'Both']);
    // Two at once come one after the other, and a credential is refused in place.
    const offer = async (heading, content) => {
      await js(`(() => { const f = ${el('#composer [data-input]')}; f.value = ''; f.dispatchEvent(new Event('input')); })()`);
      await type(task, 'slow ' + heading, true);
      await wait(el('#chat-timeline .working'));
      fake.created.at(-1).turn.replyText = `好。\n<olympus-memory>${JSON.stringify({ heading, content })}</olympus-memory>`;
      await wait('!' + el('#chat-timeline .working'));
    };
    await offer('第一条', '先做第一件事');
    await offer('第二条', '再做第二件事');
    await wait('!' + el('.mem-notice') + '.hidden');
    await click('[data-view-memory]');
    await wait(el('.modal h3') + '?.textContent === "Review memory · 1 of 2"');
    await js(el('.mem-dialog [data-memory-text]') + '.value = "password: hunter2"');
    await click('.mem-dialog [data-ok]');
    await wait(el('[data-memory-error]') + '.textContent.includes("credentials")');
    await click('.mem-drop');
    await wait(el('.modal h3') + '?.textContent === "Review memory · 2 of 2"');
    await click('.mem-dialog [data-ok]');
    await wait('!' + el('.modal-back') + ' && ' + el('.mem-notice') + '.hidden');
    const after = await js(`window.olympus.memory.list('${projects[0].id}')`);
    assert.deepEqual([after.pending.length, after.items.filter(m => /第.条/.test(m.heading)).map(m => m.heading)], [0, ['第一条']]);
    // New wording for a saved entry is shown beside the old one.
    await offer('第一条', '先做第一件事，再写测试');
    await wait('!' + el('.mem-notice') + '.hidden');
    await click('[data-view-memory]');
    await wait(el('.mem-old') + '?.textContent === "先做第一件事" && !' + el('.mem-dialog [data-agent]'));
    nativeTheme.themeSource = 'dark';
    await wait("!document.querySelector('#toast.show')");
    await shot('review-update-dark');
    nativeTheme.themeSource = 'light';
    await click('.mem-dialog [data-ok]');
    await wait(el('.mem-notice') + '.hidden');
    // Saved on request: View shows it here too.
    await type(task, '记住：图表用浅色背景', true);
    await wait(el('[data-view-memory]') + '?.textContent === "View" && !' + el('.mem-notice') + '.hidden');
    await click('[data-view-memory]');
    await wait(el('.modal h3') + '?.textContent === "Saved memory" && ' + el('.mem-dialog [data-memory-text]') + '.value === "图表用浅色背景"');
    await click('.mem-dialog [data-x]');
    assert.ok(await exists('#view-chat.active'));
    assert.deepEqual(errors, []);
    console.log('Memory settings, versions, provider filtering, review, undo, context, selection and reload passed.');
  }
  wc.once('did-finish-load', () =>
    run()
      .then(() => app.exit(0))
      .catch(async e => {
        console.error(e, errors);
        await shot('failure').catch(() => {});
        app.exit(1);
      })
  );
});
require('../../src/main/main.js');
