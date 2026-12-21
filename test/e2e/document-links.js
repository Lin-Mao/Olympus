// Historical and new local links in a real background window, using a fake provider.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, dialog, nativeTheme, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { projectColors } = require('../../src/project-colors.mjs');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-links-')));
const root = path.join(tmp, 'worktree');
const out = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'document-links'));
const handbook = path.join(tmp, '.local/design/Olympus.html');
for (const dir of [root, out, path.dirname(handbook)]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(handbook, '<h1>Olympus 设计手册</h1>');
fs.writeFileSync(path.join(path.dirname(handbook), 'private.txt'), 'not available');
fs.writeFileSync(path.join(root, '总结 (2).md'), '# Results');
fs.writeFileSync(path.join(root, 'a.ts'), 'const amount = 12;');
fs.writeFileSync(path.join(root, 'report.docx'), 'example');
app.setPath('userData', tmp);
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.CODEX_HOME = path.join(tmp, 'codex');
process.env.OLYMPUS_SESSION_FACTORY = path.resolve(__dirname, '../fixtures/fake-session.js');
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
  taskRoot: root, sessionCards: false, notifications: false, usageCheckMinutes: 0, claudeUsagePolling: false,
}));
nativeTheme.themeSource = 'light';
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const prompts = [], opened = [];
let approve = false;
dialog.showMessageBox = async (_win, options) => { prompts.push(options); return { response: Number(approve) }; };
shell.openPath = async file => { opened.push(file); return ''; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () => drive(win).then(() => app.exit(0)).catch(error => {
    console.error(error);
    app.exit(1);
  }));
});
async function drive(win) {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = code => wc.executeJavaScript(code);
  const wait = async expr => {
    for (let i = 0; i < 180; i++) { if (await js('!!(' + expr + ')')) return; await sleep(60); }
    throw Error('Timeout: ' + expr);
  };
  const file = (name) => 'document.querySelector(\'#chat-timeline [data-local-path$="' + name + '"]\')';
  const click = async name => { await js(file(name) + '.click()'); await wait('!' + file(name) + '?.disabled'); };
  const shown = (text) => wait("document.querySelector('#pv-iframe:not(.loading)')?.src.includes(" + JSON.stringify(text) + ')');
  const shot = async name => { await sleep(200); fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); };
  const checkColors = async () => {
    const colors = ['', ...Object.keys(projectColors)];
    const samples = await js(`(() => {
      const app = document.querySelector('#app'), card = ${file('Olympus.html')}, link = ${file('a.ts')};
      const luminance = color => color.match(/\\d+/g).slice(0, 3).map(c => c / 255)
        .reduce((sum, x, i) => sum + [.2126, .7152, .0722][i] * (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4), 0);
      const contrast = (text, bg) => {
        const a = luminance(text), b = luminance(bg);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      };
      const samples = ${JSON.stringify(colors)}.map(color => {
        if (color) app.dataset.projectColor = color;
        const bg = getComputedStyle(card).backgroundColor;
        const chat = getComputedStyle(app).getPropertyValue('--bg').trim();
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.fillStyle = chat;
        canvas.fillRect(0, 0, 1, 1);
        const rgb = [...canvas.getImageData(0, 0, 1, 1).data].join(',');
        return [card.offsetHeight, card.scrollWidth <= card.clientWidth, contrast(getComputedStyle(card).color, bg),
          contrast(getComputedStyle(card.querySelector('.art-meta')).color, bg), contrast(getComputedStyle(link).color, rgb)];
      });
      delete app.dataset.projectColor;
      return samples;
    })()`);
    for (const [height, fits, ...ratios] of samples) {
      assert.equal(height, samples[0][0]);
      assert.ok(fits && ratios.every(value => value >= 4.5), JSON.stringify({ height, fits, ratios }));
    }
  };
  await wait("document.querySelector('#composer [data-input]')");
  const prompt = ['请查看文档', '', '[查看设计手册](' + pathToFileURL(handbook).href + ')', '',
    '[总结](<./总结 (2).md>)', '', '还有 [源代码](a.ts#L1) 和 [报告](report.docx)。', '',
    '[已删除的文档](missing.html)'].join('\n');
  const id = await js('window.olympus.tasks.create(' + JSON.stringify({ prompt, cwd: root, agent: 'codex' }) + ').then(t=>t.id)');
  await wait("document.querySelector('[data-session=\""+id+"\"] .session-open')");
  await js("document.querySelector('[data-session=\""+id+"\"] .session-open').click()");
  await wait(file('Olympus.html'));
  assert.equal(await js(file('Olympus.html') + '.querySelector(".art-name").textContent'), '查看设计手册');
  assert.ok(!await js("document.querySelector('.ev.text').textContent.includes('file://')"));
  assert.ok(!await js("!!document.querySelector('.artifact-card, #pv-iframe')"));
  assert.equal(prompts.length, 0);
  await click('Olympus.html');
  assert.ok(prompts[0].detail.includes(handbook));
  assert.ok(!await js("!!document.querySelector('#pv-iframe')"));
  approve = true;
  await click('Olympus.html');
  await shown('Olympus.html');
  const frame = wc.mainFrame.framesInSubtree.find(f => f.url.includes('Olympus.html'));
  assert.equal(await frame.executeJavaScript('document.querySelector("h1").textContent'), 'Olympus 设计手册');
  assert.equal(await frame.executeJavaScript("fetch('private.txt').then(r=>r.status)"), 404);
  await wait(file('.md') + '.querySelector("img")?.naturalWidth > 0');
  await checkColors();
  await shot('links-light');
  await click('.md');
  await shown('__view/');
  await click('a.ts');
  await shown('/a.ts');
  await click('report.docx');
  assert.deepEqual(opened, [path.join(root, 'report.docx')]);
  await click('missing.html');
  await shown('/a.ts');
  await click('Olympus.html');
  await shown('Olympus.html');
  assert.equal(prompts.length, 3);
  nativeTheme.themeSource = 'dark';
  await wait('matchMedia("(prefers-color-scheme: dark)").matches');
  await checkColors();
  await shot('links-dark');
  await sleep(250);
  const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
  wc.reload();
  await loaded;
  await wait(file('Olympus.html'));
  assert.ok(!await js("!!document.querySelector('#pv-iframe[src*=\"linked-\"]')"));
  await click('Olympus.html');
  await shown('Olympus.html');
  assert.equal(prompts.length, 4);
  assert.equal(win.isFocused(), false);
  console.log('PASS: document links, approval, single-file isolation, default app and history');
}
require('../../src/main/main.js');
