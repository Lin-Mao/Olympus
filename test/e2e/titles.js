// Exercise both visible titles and sidebar search with scripted card classifications.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SessionCards } = require('../../src/main/session-cards');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-title-test-'));
app.setPath('userData', dir);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'),
});
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: true,
  usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
const results = [
  ['same', '工作区与分屏'], ['same', '标签栏按钮'], ['candidate', '会话标题优化'],
  ['confirm', '聊天自动命名'], ['switch', '不能覆盖手动标题'],
  ['same', '手动刷新'], ['same', '手动生成'],
];
let calls = 0;
SessionCards.prototype.run = async function (_agent, prompt) {
  const [topic, title] = results[calls++];
  if (calls === 4) assert.match(prompt, /Pending topic: 会话标题优化/);
  return JSON.stringify({ topic, title, goal: 'Latest request', progress: 'Reply ' + calls });
};
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = expression => wc.executeJavaScript('(() => { const $ = s => document.querySelector(s); ' + expression + ' })()');
  const wait = async expression => {
    for (let i = 0; i < 140; i++) {
      if (await js('return !!(' + expression + ')')) return;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw Error('Timed out: ' + expression);
  };
  const search = q => js(`$('#session-search').value = ${JSON.stringify(q)}; $('#session-search').dispatchEvent(new Event('input'));`);
  async function turn(text, number, expected) {
    await js(`const el = $('#composer textarea'); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input')); $('#composer [data-send]').click();`);
    await wait(`$('.session-row.selected .session-open')?.title.includes('Reply ${number}')`);
    assert.ok(await js("return !!$('.chat-facts + .timeline-wrap') && !$('#chat-card, .session-card, [data-card-refresh]')"));
    assert.deepEqual(await js("return ['.session-title', '.chat-tab.active .ws-pick span', '.chat-head h1'].map(s=>$(s).textContent)"), [expected, expected, expected]);
  }
  async function run() {
    await wait("$('#composer textarea')");
    await turn('设计双栏布局', 2, '工作区与分屏');
    await turn('为什么每次发送消息后都会改名？', 3, '工作区与分屏');
    await turn('应该等几轮再改名？', 4, '会话标题优化');
    await search('工作区与分屏');
    await wait("$('.found-title')");
    assert.equal(await js("return $('.found-title').textContent"), '会话标题优化');
    await search('');
    await wait("$('.session-row')");
    await js("$('.session-row [data-action=edit]').click(); $('#session-title').value='我的笔记'; $('.modal [data-ok]').click();");
    await wait("!$('.modal') && $('.session-title')?.textContent === '我的笔记'");
    await turn('换个话题，开始讨论 GPU 性能', 5, '我的笔记');
    await search('工作区与分屏');
    await wait("$('#session-list .empty-note')");
    assert.equal(await js("return $('.found-row')"), null);
    assert.equal(calls, 5);
    await search('');
    await wait("$('.session-row')");
    await js("$('.session-row.selected [data-action=edit]').click()");
    assert.equal(await js("return $('[data-card-refresh]').textContent"), 'Update summary');
    await js("const b = $('[data-card-refresh]'); b.click(); b.click()");
    await wait("$('.session-open').title.includes('Reply 6') && !$('[data-card-refresh]').disabled");
    await js("$('.modal [data-x]').click()");
    assert.equal(await js("return $('.chat-head h1').textContent"), '我的笔记');
    await js("return window.olympus.settings.set({sessionCards:false})");
    await js("$('#new-session').click()");
    await wait("$('#composer textarea')");
    await js("const el=$('#composer textarea'); el.value='测试手动生成'; el.dispatchEvent(new Event('input')); $('#composer [data-send]').click()");
    await wait("$('.chat-head') && $('#composer [data-send][data-icon=send]') && $('.session-row.selected')");
    assert.equal(await js("return !!$('#chat-card, .session-card, [data-card-refresh]')"), false);
    await js("$('.chat-tab.active').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true}))");
    assert.equal(await js("return $('.ws-menu button').textContent"), 'Summarize session');
    await js("$('.ws-menu button').click()");
    await wait("$('.session-row.selected .session-open').title.includes('Reply 7')");
    assert.equal(calls, 7);
    console.log('Titles, sidebar summaries and search, both manual actions and automatic summaries off passed.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); }));
});
require('../../src/main/main');
