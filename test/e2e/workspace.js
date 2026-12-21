// Isolated workspace interactions. No personal projects, real accounts or foreground windows.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-ws-'));
const out = process.argv.find(s => s.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'workspace');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', tmp);
Object.assign(process.env, {
  OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), CODEX_HOME: path.join(tmp, 'codex'),
});
const projects = ['Research', 'Review'].map(name => {
  const cwd = path.join(tmp, name);
  fs.mkdirSync(path.join(cwd, 'Papers'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'Papers', 'paper.md'), '# ' + name + ' paper');
  fs.writeFileSync(path.join(cwd, 'abstract.txt'), 'A short text');
  fs.writeFileSync(path.join(cwd, '.secret'), 'hidden');
  return { id: randomUUID(), name, cwd, sources: [], pinned: true };
});
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
  taskRoot: path.join(tmp, 'sessions'), defaultAutonomy: 'edits', notifications: false,
  sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
projects[0].color = 'sage';
fs.writeFileSync(path.join(tmp, 'projects.json'), JSON.stringify(projects));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors = [];
  wc.on('console-message', e => { if ((e.level ?? e.params?.level) === 'error') errors.push(e.message || e.params.message); });
  const js = code => wc.executeJavaScript(code);
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = selector => js(el(selector) + '.click()');
  const pickPane = selector => js(el(selector) + ".dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  const exists = selector => js('!!' + el(selector));
  const wait = async expr => {
    for (let i = 0; i < 100; i++) { if (await js('!!(' + expr + ')')) return; await sleep(70); }
    throw Error('Timeout ' + expr);
  };
  const shot = async name => {
    await sleep(250);
    fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG());
  };
  const type = (selector, value, send = false) => js(`(() => {
    const input = ${el(selector)};
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input'));
    if (${send}) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  const switchTo = i => click('[data-project="' + projects[i].id + '"] [data-action=workspace]');
  const open = id => click('[data-session="' + id + '"] .session-open');
  const hasPencil = id => exists(`[data-session="${id}"] .session-draft`);
  const sidebarOrder = () => js("[...document.querySelectorAll('#session-list .session-row')].map(row => row.dataset.session)");
  const selected = () => js(el('.session-row.selected') + '.dataset.session');
  const ready = async id => {
    await wait(el('[data-session="' + id + '"].selected') + ' && ' + el('#chat-timeline .ev.text'));
  };
  const left = '#composer [data-input]';
  const pin = '#side .pv-tab.active .ws-pin';
  async function sessionPreviews() {
    // A tree-opened PDF must not override the page selected from B's chat card.
    fs.writeFileSync(path.join(projects[1].cwd, 'main.pdf'), await wc.printToPDF({ pageRanges: '1' }));
    await switchTo(1);
    await type(left, 'review paper', true);
    await wait(el('#chat-timeline .ev.text'));
    const a = await selected();
    const pdf = '#side-files .file[data-rel="main.pdf"]';
    await wait(el(pdf)); await click(pdf);
    await wait(el('#side .pv-tab.active[data-rel="main.pdf"]'));
    await click('#explorer [data-ws=files]');
    await click('[data-ws=left]');
    await click('#primary-group [data-ws=new]');
    await click('.add-menu [data-add=session]');
    assert.equal(await js(el('#composer [data-pick]') + '.title'), projects[1].cwd);
    assert.equal(await exists('#side.open'), false);
    assert.equal(await exists('#explorer[hidden]'), false);
    await type(left, 'make report.html', true);
    const card = '#chat-timeline .artifact-card[data-rel="report.html"]';
    await wait(el(card));
    const b = await selected();
    await ready(b);
    assert.equal(await js(el('#c-cwd') + '.title'), projects[1].cwd);
    assert.ok(fs.existsSync(path.join(projects[1].cwd, 'report.html')));
    await wait(el('#side .pv-tab.active[data-rel="report.html"]'));
    await click('#side .pv-tab.active .pv-tab-x');
    const thumb = '#chat-timeline .file-thumb[data-rel="report.html"]';
    await wait(el(thumb + ' img'));
    await click(thumb);
    await wait(el('#pv-iframe:not(.loading)') + '?.src.includes("report.html")');
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload();
    await loaded;
    await ready(b);
    await wait(el('#pv-iframe:not(.loading)') + '?.src.includes("report.html")');
    const tab = id => click('#primary-group [data-key="chat:' + id + '"] .ws-pick');
    for (const select of [tab, open]) {
      await select(a); await ready(a);
      assert.equal(await exists('#explorer[hidden]'), true);
      assert.equal(await exists('#side.open'), false);
      assert.equal(await exists('#side .pv-tab.active[data-rel="main.pdf"]'), true);
      await select(b); await ready(b);
      assert.equal(await exists('#explorer[hidden]'), false);
      assert.equal(await exists('#side.open .pv-tab.active[data-rel="report.html"]'), true);
      assert.equal(await exists('#side [data-rel="main.pdf"]'), false);
    }
    await click('#side .pv-tab.active .pv-tab-x');
    await tab(a); await ready(a);
    await click('[data-ws=split]');
    assert.equal(await exists('#side.open .pv-tab.active[data-rel="main.pdf"]'), true);
    await tab(b); await ready(b);
    assert.equal(await exists('#side.open'), false);
    await click(card);
    await wait(el('#pv-iframe:not(.loading)') + '?.src.includes("report.html")');
    await tab(a); await ready(a);
    assert.equal(await exists('#side.open .pv-tab.active[data-rel="main.pdf"]'), true);
    await tab(b); await ready(b);
    assert.equal(await exists('#side.open .pv-tab.active[data-rel="report.html"]'), true);
  }
  const toggle = '[data-ws=rail]';
  const layoutState = () => js(`(() => {
    const switcher = document.querySelector('.ws-layout');
    const files = document.querySelector('[data-ws=files]');
    return {
      buttons: [...document.querySelectorAll('.ws-layout button')].map(b => b.dataset.ws),
      pressed: [...switcher.querySelectorAll('[aria-pressed=true]')].map(b => b.dataset.ws),
      groups: [...document.querySelectorAll('.ws-group.open')].map(g => g.id),
      tabs: [...document.querySelectorAll('.ws-group')].map(g => g.querySelector('.ws-tab.active')?.dataset.key),
      x: switcher.getBoundingClientRect().left,
      filesX: files.getBoundingClientRect().left,
      filesCount: document.querySelectorAll('[data-ws=files]').length,
    };
  })()`);
  const topBar = async host => {
    const layout = await js(`(() => {
      const buttons = document.querySelectorAll('[data-ws=rail]');
      const b = buttons[0], rect = b.getBoundingClientRect();
      const bars = [...document.querySelectorAll('.library-head, .ws-head, .tree-head')].filter(h => h.offsetWidth);
      return {
        count: buttons.length, host: b.parentNode.matches(${JSON.stringify(host)}),
        x: rect.left, center: rect.top + rect.height / 2,
        aligned: bars.every(h => h.offsetHeight === 52 && h.getBoundingClientRect().top === 0 && h.scrollWidth <= h.clientWidth),
        region: bars.every(h => getComputedStyle(h).webkitAppRegion === 'drag' &&
          [...h.querySelectorAll('button:not([hidden])')].every(c =>
            getComputedStyle(c.closest('.ws-tabs, .ws-layout') || c).webkitAppRegion === 'no-drag')),
      };
    })()`);
    assert.equal(layout.count, 1);
    assert.ok(layout.host && layout.aligned && layout.region, JSON.stringify(layout));
    assert.ok(Math.abs(layout.center - 26) <= 1);
    assert.equal(layout.x, process.platform === 'darwin' ? 84 : 12);
  };
  async function checkTabDragRegions() {
    // Start with a short strip. The gap before + must still belong to the title bar.
    const strip = el('#primary-group .ws-tabs');
    const add = '#primary-group [data-ws=new]';
    const plusX = await js(el(add) + '.getBoundingClientRect().left');
    assert.ok(await js(strip + '.getBoundingClientRect().right') < plusX - 20);
    for (let i = 0; i < 8; i++) {
      const count = await js(strip + '.childElementCount');
      await click(add);
      await click('.add-menu [data-add=note]');
      await wait(strip + '.childElementCount > ' + count);
    }
    // Electron does not clip a descendant's no-drag region to the scrollport.
    // Reproduce tabs crossing the sidebar in layout while visibly clipped.
    await wait(strip + '.firstElementChild.getBoundingClientRect().right < 0');
    assert.equal(await js(el(add) + '.getBoundingClientRect().left'), plusX);
    await topBar('.library-head');
    const regions = await js(`[...document.querySelectorAll('.ws-group.open .ws-tabs *')]
      .filter(e => getComputedStyle(e).webkitAppRegion !== 'none').map(e => e.tagName)`);
    assert.deepEqual(regions, [], 'Scrolled tabs must not register their own drag regions');
  }
  async function checkSidebars() {
    const dimensions = () => js("['#rail','#workspace','#explorer'].map(s => document.querySelector(s).offsetWidth)");
    const viewport = async (width, height = 900, deviceScaleFactor = 0) => {
      await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
      await wait(`innerWidth === ${width} && innerHeight === ${height}`);
      await js('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    };
    const divider = async (selector, dx = 0) => {
      const x = await js(el(selector) + '.getBoundingClientRect().left + 3');
      const mouse = (type, at, clickCount = 1) => wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type, x: at, y: 150, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount,
      });
      await mouse('mousePressed', x);
      if (dx) await mouse('mouseMoved', x + dx);
      await mouse('mouseReleased', x + dx);
      if (!dx) {
        await mouse('mousePressed', x, 2);
        await mouse('mouseReleased', x, 2);
      }
    };
    wc.debugger.attach('1.3');
    try {
      for (const [width, height, scale] of [[1920, 1080, 1], [1512, 982, 2]]) {
        await viewport(width, height, scale);
        assert.deepEqual(await dimensions(), [300, width - 550, 250]);
        const half = (width - 550) / 2;
        assert.deepEqual(await js("['#primary-group','#side'].map(s => document.querySelector(s).offsetWidth)"), [half, half]);
        await topBar('.library-head');
      }
      await viewport(1450);
      assert.deepEqual(await dimensions(), [300, 900, 250]);
      await topBar('.library-head');
      await divider('#rail-resize', 24);
      await divider('#tree-resize', -30);
      assert.deepEqual(await dimensions(), [324, 846, 280]);
      await viewport(1400);
      assert.deepEqual(await dimensions(), [324, 796, 280]);
      await divider('#rail-resize');
      assert.deepEqual(await dimensions(), [256, 864, 280]);
      await viewport(1600);
      assert.deepEqual(await dimensions(), [300, 1020, 280]);
      await divider('#tree-resize');
      assert.deepEqual(await dimensions(), [300, 1050, 250]);
      await viewport(1400);
      assert.deepEqual(await dimensions(), [256, 898, 246]);
    } finally {
      await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
      wc.debugger.detach();
    }
  }
  async function run() {
    await wait(el(left));
    await topBar('.library-head');
    const longTitle = await js(`(() => {
      const bar = document.querySelector('#primary-group .ws-tabs');
      const tab = bar.firstElementChild, label = tab.querySelector('.ws-pick span');
      const text = label.textContent;
      label.textContent = 'Long title '.repeat(50);
      const widths = [tab.offsetWidth, bar.offsetWidth];
      label.textContent = text;
      return widths;
    })()`);
    assert.deepEqual(longTitle, [200, 200], 'A long title must leave the rest of the header draggable');
    if (process.platform === 'darwin') {
      assert.deepEqual(win.getWindowButtonPosition(), { x: 14, y: 19 });
      // Exercise the renderer inset without moving the test window into a new macOS Space.
      wc.send('window:traffic-lights', false);
      await wait(`${el(toggle)}.getBoundingClientRect().left === 12`);
      wc.send('window:traffic-lights', true);
      await wait(`${el(toggle)}.getBoundingClientRect().left === 84`);
    }
    await switchTo(0);
    assert.ok(await exists('[data-ws=right]:disabled'));
    assert.deepEqual((await layoutState()).pressed, ['left']);
    await wait(el('[data-rel="Papers"]'));
    assert.equal(await exists('[data-rel=".secret"]'), false);
    await click('[data-rel="Papers"]');
    await wait(el('.file[data-rel="Papers/paper.md"]'));
    await click('.file[data-rel="Papers/paper.md"]');
    await wait(el('#pv-iframe') + '?.src.includes("project-")');
    assert.equal(await exists('#app[data-project-color=sage]'), true);
    assert.equal(await js('window.olympus.tasks.list().then(x=>x.length)'), 0);
    await checkSidebars();
    await topBar('.library-head');
    await click(toggle);
    await topBar('#primary-group .ws-head');
    assert.ok(await js(`parseFloat(getComputedStyle(${el('#side .ws-head')}).paddingLeft) < 12`));
    const initial = await layoutState();
    assert.deepEqual(initial.buttons, ['left', 'split', 'right']);
    assert.equal(initial.filesCount, 1);
    for (const mode of ['split', 'left', 'right', 'left', 'split']) {
      await click('[data-ws=' + mode + ']');
      const now = await layoutState();
      assert.deepEqual(now.pressed, [mode]);
      assert.deepEqual(now.groups, mode === 'split' ? ['primary-group', 'side'] : [mode === 'right' ? 'side' : 'primary-group']);
      assert.deepEqual(now.tabs, initial.tabs);
      assert.equal(now.x, initial.x);
      await topBar(mode === 'right' ? '#side .ws-head' : '#primary-group .ws-head');
    }
    await click('#explorer [data-ws=files]');
    assert.equal((await layoutState()).filesX, initial.filesX);
    await click('#side [data-ws=files]');
    assert.ok(await exists('#explorer [data-ws=files][aria-expanded=true]'));
    await click(toggle);
    await topBar('.library-head');
    await shot('project');
    const frame = wc.mainFrame.framesInSubtree.find(f => f.url.startsWith('olympus-preview://project-'));
    assert.match(await frame.executeJavaScript('document.body.innerText'), /Research paper/);
    await click('.file[data-rel="abstract.txt"]');
    assert.equal(await js("document.querySelectorAll('.pv-tab').length"), 1);
    await click('.pv-tab-x');
    await type(left, 'make first report', true);
    await wait(el('#side .pv-tab[data-rel="report.html"]'));
    const a = await selected();
    await ready(a);
    await click('[data-ws=new]');
    await click('.add-menu [data-add=session]');
    await type(left, 'script another chart', true);
    await wait(el('#side .pv-tab[data-rel="chart.svg"]'));
    const b = await selected();
    await ready(b);
    assert.notEqual(a, b);
    await open(a);
    await ready(a);
    await click(pin);
    await open(b);
    await ready(b);
    assert.equal(await exists('#side .active[data-rel="chart.svg"]'), true);
    await click('#side [data-rel="report.html"] .ws-pick');
    assert.equal(await exists('#side .active[data-rel="report.html"]'), true);
    await shot('pinned');
    win.setSize(960, 680);
    await wait(el('#view-chat.overlay-files'));
    const overlay = await layoutState();
    assert.ok(await js(`(() => {
      const right = ${el('[data-ws=right]')}, r = right.getBoundingClientRect();
      return right.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })()`));
    await click('[data-ws=left]');
    assert.equal((await layoutState()).x, overlay.x);
    await click('[data-ws=split]');
    await click('[data-ws=files]');
    await topBar('.library-head');
    const narrow = await layoutState();
    assert.equal(narrow.x, overlay.x);
    await click('[data-ws=right]');
    assert.equal((await layoutState()).x, narrow.x);
    await click('[data-ws=split]');
    assert.deepEqual((await layoutState()).tabs, narrow.tabs);
    assert.ok(await js(`(() => {
      const tab = ${el('#side .ws-tab.active')}.getBoundingClientRect();
      const bar = ${el('#side .ws-tabs')}.getBoundingClientRect();
      return tab.left >= bar.left - 1 && tab.right <= bar.right + 1;
    })()`));
    await shot('narrow');
    assert.ok(await js("[...document.querySelectorAll('.ws-group')].every(g => g.scrollWidth <= g.clientWidth+1)"));
    win.setSize(1400, 900);
    await wait('!' + el('#view-chat.overlay-files'));
    await click('#side [data-ws=files]');
    await click(pin);
    assert.equal(await selected(), b);
    assert.equal(await exists('#side .active[data-rel="chart.svg"]'), true);
    await open(a);
    await ready(a);
    assert.equal(await exists('#side .active[data-rel="report.html"]'), true);
    const beforeDraft = await sidebarOrder();
    await type(left, 'my private draft');
    assert.equal(await hasPencil(a), false);
    await switchTo(1);
    await wait(el(left));
    assert.equal(await hasPencil(a), true);
    assert.deepEqual(await sidebarOrder(), beforeDraft);
    assert.ok(await js(`(() => {
      const row = ${el(`[data-session="${a}"]`)};
      const mark = row.querySelector('.session-draft');
      return mark.offsetWidth === 14 && mark.getAttribute('aria-label') === 'Unsent draft'
        && row.getBoundingClientRect().height === 25.5 && !row.outerHTML.includes('my private draft');
    })()`));
    assert.equal(await exists('#app[data-project-color]'), false);
    assert.equal(await js(el(left) + '.value'), '');
    await switchTo(0);
    await ready(a);
    assert.equal(await js(el(left) + '.value'), 'my private draft');
    assert.equal(await hasPencil(a), false);
    await wait(el('.file[data-rel="Papers/paper.md"]'));
    await click('#side .pv-tab.active .pv-tab-x');
    // With only chats open the button never puts two of them side by side.
    assert.equal(await js(el('#primary-group [data-ws=split]') + '.disabled'), true);
    await js(el('#primary-group [data-ws=split]') + '.click()');
    assert.equal(await exists('#side.open'), false);
    assert.equal(await selected(), a);
    // Dragging the tab into the conversation does.
    await js(`(() => {
      const dataTransfer = new DataTransfer(), fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      const tab = ${el('#primary-group .chat-tab.active')}, chat = ${el('#primary-group .chat-pane')};
      fire(tab, 'dragstart'); fire(chat, 'dragover'); fire(chat, 'drop');
    })()`);
    const right = '#right-composer [data-input]';
    await wait(el(right));
    await wait(el(left));
    assert.equal(await js(el(right) + '.value'), 'my private draft');
    assert.equal(await js(el(left) + '.value'), '');
    await pickPane(left);
    assert.equal(await selected(), b);
    assert.equal(await hasPencil(a), true);
    await type(left, '   ');
    await pickPane(right);
    assert.equal(await selected(), a);
    assert.equal(await hasPencil(b), false);
    assert.equal(await hasPencil(a), false);
    await type(left, 'left hand draft');
    assert.equal(await hasPencil(b), true);
    await type(right, 'right hand chat', true);
    await wait('document.querySelectorAll("#right-chat-timeline .ev.user").length === 2');
    await wait(el(right) + ".value === ''");
    await pickPane(left);
    assert.equal(await hasPencil(a), false, 'sending clears the draft');
    await pickPane(right);
    assert.equal(await js(el(left) + '.value'), 'left hand draft');
    assert.equal(await js("document.querySelectorAll('#right-chat-timeline .ev.user')[1].textContent"), 'right hand chat');
    // Each pane owns its own total, including when the other composer has focus.
    await wait(el('#right-session-tokens .token-total') + "?.textContent.trim() === '220'");
    assert.equal(await js(el('#session-tokens .token-total') + '.textContent.trim()'), '110');
    assert.equal(await js(`[...document.querySelectorAll('.chat-facts')].some(el => el.innerText.includes('$'))`), false);
    const total = '#right-session-tokens .token-total';
    const details = '#right-session-tokens .token-details:popover-open';
    await js(el(total) + ".dispatchEvent(new PointerEvent('pointerenter', { pointerType:'mouse' }))");
    await wait(el(details));
    assert.deepEqual(await js(`[...document.querySelectorAll('${details} b')].map(el => el.textContent)`), ['220','50','150','20']);
    assert.equal(await js(el(details + ' small') + '.hidden'), true);
    await js(el('#right-session-tokens') + ".dispatchEvent(new PointerEvent('pointerleave'))");
    await wait('!' + el(details));
    await js(el(total) + ".dispatchEvent(new PointerEvent('pointerenter', { pointerType:'mouse' }))");
    await click(total);
    await js(el('#right-session-tokens') + ".dispatchEvent(new PointerEvent('pointerleave'))");
    await shot('session-tokens');
    const positioned = await js(`(() => {
      const button = ${el(total)}.getBoundingClientRect();
      const panel = ${el(details)}.getBoundingClientRect();
      return Math.abs(panel.left + panel.width / 2 - button.left - button.width / 2) < 2 &&
        panel.top > button.bottom && panel.right <= innerWidth && panel.bottom <= innerHeight &&
        panel.width <= 190 && panel.height <= 115;
    })()`);
    assert.ok(positioned, 'Token details should open below the button in the right pane');
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}))");
    assert.equal(await exists(details), false);
    await click(total);
    await click(total);
    assert.equal(await exists(details), false);
    assert.equal(await js(el(left) + '.value'), 'left hand draft');
    // Text quoted from the right-hand chat goes to its own message box, not the left one.
    const leftDraft = await js("document.querySelector('#composer [data-input]')?.value ?? null");
    await js(`(() => { const range = document.createRange(); range.selectNodeContents(document.querySelectorAll('#right-chat-timeline .ev.user .bubble')[1]); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); })()`);
    await wait("document.querySelector('.ask-btn:not([hidden])')");
    await js("document.querySelector('.ask-btn').click()");
    await wait("document.activeElement?.matches('.reply-box textarea')");
    await js("document.querySelector('.reply-box [data-add]').click()");
    assert.equal(await js("document.querySelector('#right-composer .q-chip .q-label.q-only').textContent"), 'right hand chat');
    assert.equal(await js("document.querySelector('#right-composer [data-input]').value"), '');
    assert.equal(await exists('#composer .q-chip'), false);
    await pickPane(left);
    assert.equal(await hasPencil(a), true, 'a quote alone is a draft');
    assert.equal(await hasPencil(b), false);
    await pickPane(right);
    assert.equal(await hasPencil(a), false);
    assert.equal(await js("document.querySelector('#composer [data-input]')?.value ?? null"), leftDraft);
    await click('#right-composer .q-open');
    await wait("document.activeElement?.matches('.reply-box textarea')");
    await js(`(() => { const t = document.querySelector('.reply-box textarea'); t.value = 'Edited reply\\nsecond line'; t.dispatchEvent(new Event('input'));
      t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await type(right, 'Right-hand reply');
    await switchTo(1);
    await wait('!' + el(right));
    const savedDraft = await js(`window.olympus.drafts.read('${a}')`);
    assert.deepEqual([savedDraft.parts.at(-1).text, savedDraft.parts.at(-1).reply], ['right hand chat', 'Edited reply\nsecond line']);
    assert.equal(savedDraft.tail, 'Right-hand reply');
    await switchTo(0);
    await wait(el('#right-composer .q-chip'));
    assert.equal(await js(el('#right-composer .q-label') + '.textContent'), 'Edited reply second line');
    assert.equal(await js(el(right) + '.value'), 'Right-hand reply');
    assert.equal(await js(el(left) + '.value'), leftDraft);
    // Pasting into the right-hand box returns to that field and pane.
    await js(`(async () => {
      const field = document.querySelector('#right-composer [data-input]');
      field.focus(); field.setSelectionRange(2, 5);
      const dt = new DataTransfer();
      const blob = await new Promise(done => document.createElement('canvas').toBlob(done));
      dt.items.add(new File([blob], 'quote.png', { type: 'image/png' }));
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await wait(el('#right-composer .att-preview'));
    await click('#right-composer .att-preview');
    await wait(el('.image-zoom') + '?.textContent');
    await click('.image-preview [data-close]');
    await wait('!' + el('.image-preview'));
    assert.deepEqual(await js(`[document.activeElement.matches('#right-composer [data-input]'),
      document.activeElement.selectionStart, document.activeElement.selectionEnd]`), [true, 2, 5]);
    await click('#right-composer .q-x');
    assert.equal(await exists('#right-composer .q-chip'), false);
    assert.equal(await js(el(right) + '.value'), 'Right-hand reply');
    await type(right, '');
    await pickPane(left);
    assert.equal(await hasPencil(a), true, 'an attachment alone is a draft');
    await click('#right-composer .image-chip .x');
    assert.equal(await hasPencil(a), false, 'removing the last attachment clears the draft');
    await pickPane(right);
    await type(right, 'Right-hand reply');
    await shot('two-chats');
    assert.equal(await js("new Set([...document.querySelectorAll('.library-head,.ws-head,.tree-head,.project-row:has([aria-current=true])')].map(n => getComputedStyle(n).backgroundColor)).size"), 1);
    assert.equal(await js("getComputedStyle(document.querySelector('#composer')).backgroundColor"), await js("getComputedStyle(document.querySelector('#right-composer')).backgroundColor"));
    await click('#side .chat-tab.active .ws-x');
    await wait(el('.file[data-rel="Papers/paper.md"]'));
    await click('.file[data-rel="Papers/paper.md"]');
    await click(pin);
    await sleep(350);
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload();
    await loaded;
    await wait(el('#side .ws-pin[aria-pressed=true]'));
    await wait(el('.file[data-rel="Papers/paper.md"]'));
    assert.equal(await js(el('.pv-tab.active') + '.dataset.rel'), 'Papers/paper.md');
    assert.equal(await exists('#app[data-project-color=sage]'), true);
    await shot('restored');
    assert.equal(await hasPencil(a), true);
    // The paper stays accessible without reopening A's closed preview.
    await open(a);
    await ready(a);
    assert.equal(await js(el(left) + '.value'), 'Right-hand reply');
    assert.equal(await exists('#side.open'), false);
    await click('#primary-group [data-rel="Papers/paper.md"] .ws-pick');
    assert.equal(await exists('.pv-tab.active[data-rel="Papers/paper.md"]'), true);
    await click('[data-tab=changes]');
    await wait(el('#side-files .file[data-rel="report.html"]'));
    assert.equal(await exists('#side-files .file[data-rel="chart.svg"]'), false);
    await click('[data-tab=files]');
    await type('#explorer input', 'abstract');
    await wait(el('#side-files .file[data-rel="abstract.txt"]') + ' && !' + el('#side-files .tree-dir'));
    await js(el('#side-files .file') + ".dispatchEvent(new MouseEvent('contextmenu', {bubbles:true}))");
    await js("[...document.querySelectorAll('.ws-menu button')].find(b => b.textContent === 'Add to chat').click()");
    await wait(el('#composer .att-chip .nm'));
    assert.equal(await js(el('#composer .att-chip .nm') + '.textContent'), 'abstract.txt');
    // Separate chats and their associated tabs from the current project.
    await click('#new-session');
    await wait(el(left));
    assert.equal(await exists('#app[data-project-color]'), false);
    await type(left, 'make standalone', true);
    await wait(el('#side .pv-tab[data-rel="report.html"]'));
    await wait('!' + el('#c-del') + '?.disabled');
    const actions = await js("[...document.querySelectorAll('.chat-actions button')].map(b => [b.getAttribute('aria-label'), b.textContent.trim(), !!b.querySelector('svg')])");
    // A button's own padding once pushed wide icons off the middle of narrow buttons.
    assert.deepEqual(await js(`[...document.querySelectorAll('button')].filter(b => b.matches('.icon-btn') && b.getClientRects().length && b.querySelector('svg') && !b.textContent.trim()).flatMap(b => {
      const a = b.getBoundingClientRect(), c = b.querySelector('svg').getBoundingClientRect();
      return Math.abs(c.x + c.width / 2 - a.x - a.width / 2) > .6 || Math.abs(c.y + c.height / 2 - a.y - a.height / 2) > .6 ? [b.title || b.className] : [];
    })`), []);
    assert.deepEqual(actions, [['Archive', '', true], ['Delete…', '', true]]);
    const aside = await selected();
    // Its tab closes. Undo puts it back where it was.
    const keys = () => js("[...document.querySelectorAll('.ws-tab')].map(t => t.dataset.key)");
    const before = await keys();
    await click('#c-archive');
    await wait(`!${el('[data-session="' + aside + '"]')} && ${el('#toast.show button')}`);
    assert.ok(!(await keys()).some(key => key.includes(aside)));
    await shot('archived-undo');
    await click('#toast button');
    await wait(el('[data-session="' + aside + '"]') + ' && ' + el('.chat-head h1:not(.archived)') + "?.textContent === 'make standalone'");
    assert.deepEqual(await keys(), before);
    await wait('!' + el('#toast.show'));
    await click('#c-archive');
    // Without a project, only a search finds it.
    await wait('!' + el('[data-session="' + aside + '"]'));
    await type('#session-search', 'standalone');
    await wait(el('[data-session="' + aside + '"]'));
    await click('[data-session="' + aside + '"] .session-open, [data-session="' + aside + '"]');
    await wait(el('.archived-pill'));
    await type('#session-search', '');
    await wait('!' + el('[data-session="' + aside + '"]'));
    await wait('!' + el('#toast.show'));
    await wait(el('.pv-frame iframe:not(.loading)'));
    const shown = wc.mainFrame.framesInSubtree.find(f => f.url.includes('/report.html'));
    assert.match(await shown.executeJavaScript('document.body.innerText'), /make standalone/, 'its files can still be read');
    await shot('archived');
    await click('#c-archive');
    await wait(el('[data-session="' + aside + '"]'));
    await click(pin);
    await click('#c-del');
    await shot('delete');
    await click('.modal [data-ok]');
    await wait(el('.ws-pin[aria-pressed=true]') + ' && !' + el('.modal') + ' && !' + el('#chat-timeline'));
    await click('.ws-pin');
    assert.equal(await exists('.pv-tab.active[data-rel="report.html"]'), true);
    assert.equal(await exists('.ws-pin[aria-pressed=true]'), false);
    await click('[data-reload]');
    await wait(el('.pv-frame iframe:not(.loading)'));
    assert.ok(await js("document.querySelector('.pv-tab.active').getClientRects().length > 0"), 'and in view');
    await shot('kept-after-delete');
    const kept = wc.mainFrame.framesInSubtree.find(f => f.url.includes('/report.html'));
    assert.match(await kept.executeJavaScript('document.body.innerText'), /make standalone/);
    await sessionPreviews();
    await checkTabDragRegions();
    assert.deepEqual(errors, []);
    console.log('Project without chat, file preview, temporary tabs, session follow, pin, unpin, switch, dual chat and reload passed.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0)).catch(async e => {
    console.error(e, errors);
    await shot('failure');
    app.exit(1);
  }));
});
require('../../src/main/main.js');
