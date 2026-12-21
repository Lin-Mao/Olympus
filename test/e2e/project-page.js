// The page of a project, the page with all projects, and what the sidebar lists: the real app with
// scripted sessions (test/fixtures/fake-session.js). Run with:
//   npx electron test/e2e/project-page.js --out=/tmp/olympus-project-page
require('../fixtures/temp-cleanup');
const { app, nativeTheme, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Run in the background: never take keyboard focus or post notifications while you work.
process.env.OLYMPUS_BACKGROUND = '1';
const outDir = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-project-page'));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-pp-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ taskRoot: path.join(tmp, 'Olympus'), usageCheckMinutes: 0, claudeUsagePolling: false, sessionCards: false, notifications: false }));
process.env.OLYMPUS_SESSION_FACTORY = path.join(__dirname, '..', 'fixtures', 'fake-session.js');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-home');
process.env.CODEX_HOME = path.join(tmp, 'codex-home');
app.setPath('userData', userData);
nativeTheme.themeSource = 'light';
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let started = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (e) => { const level = e.level ?? e.params?.level; if (level === 'error' || level === 3) errors.push(e.message || e.params?.message); });
  win.webContents.once('did-finish-load', () => {
    if (started) return;
    started = true;
    drive(win).catch((err) => { console.error(err, errors); app.exit(1); });
  });
});

async function drive(win) {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const js = (code) => wc.executeJavaScript(code);
  const shot = async (name) => { await sleep(300); fs.writeFileSync(path.join(outDir, `${name}.png`), (await wc.capturePage()).toPNG()); };
  const waitFor = async (expr) => {
    for (const end = Date.now() + 10000; Date.now() < end; await sleep(60)) if (await js(`!!(${expr})`)) return;
    throw new Error(`timed out: ${expr}`);
  };
  const $ = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const click = async (sel) => { await waitFor($(sel)); await js(`${$(sel)}.click()`); };
  const say = (text) => js(`(() => { const t = [...document.querySelectorAll('#composer [data-input], #right-composer [data-input]')].find((x) => x.offsetWidth); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const tasks = () => js('window.olympus.tasks.list()');
  const idle = async (n) => { for (let i = 0; i < 200; i++) { const l = await tasks(); if (l.length === n && l.every((t) => t.status === 'done')) return l; await sleep(50); } throw new Error('not idle'); };
  const rightClick = (sel) => js(`${$(sel)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 }))`);
  const choose = (label) => js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const idleIn = (title) => waitFor(`window.olympus && [...document.querySelectorAll('#session-list .session-row')].some((r) => r.textContent.includes(${JSON.stringify(title)}) && !r.querySelector('.session-dot'))`);
  const texts = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((n) => n.offsetWidth).map((n) => n.textContent.trim().replace(/\\s+/g, ' '))`);
  const fill = (sel, value) => js(`(() => { const f = ${$(sel)}; f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const side = () => js(`[...document.querySelectorAll('#session-list > .session-row')].map((r) => [r.querySelector('.session-title').firstChild.textContent, r.querySelector('small')?.textContent || ''])`);
  const doIn = (what) => js(`document.querySelector('.project-page [data-do=${what}]').click()`);
  const pick = (label) => js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const colors = async (selector = '.project-block .project-row') => {
    await (selector.endsWith('.project-row') ? rightClick(selector) : click(selector)); await pick('Project color');
    await waitFor(`document.querySelectorAll('.project-colors button').length === 13`);
  };
  const theme = () => js(`${$('#app')}.dataset.projectColor || null`);
  const background = sel => js(`getComputedStyle(${$(sel)}).backgroundColor`);
  const page = async () => { await click('.project-block [data-action=menu]'); await pick('Project page'); await waitFor(`document.querySelector('.project-page')`); };
  const ok = async () => { await js(`document.querySelector('.modal [data-ok]').click()`); await waitFor(`!document.querySelector('.modal')`); };
  const options = async () => { await doIn('more'); await pick('Session options…'); };
  const workingFolder = () => js(`${$('#composer [data-pick]')}.title`);

  // The heading opens the overview. Its grid takes no space from New project.
  const heading = $('#session-list .all-projects');
  await waitFor(heading);
  assert.equal(await js(`${heading}.closest('.library-section').textContent.trim()`), 'Projects');
  assert.equal(await js(`getComputedStyle(${heading}.querySelector('svg')).opacity`), '0');
  const addLeft = await js(`${$('#new-project')}.getBoundingClientRect().left`);
  // Background windows don't match :focus-visible. Emulate focus in this
  // renderer only, keeping the foreground application and pointer untouched.
  wc.debugger.attach('1.3');
  try {
    await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await js(`${heading}.focus({focusVisible: true})`);
    assert.equal(await js(`getComputedStyle(${heading}.querySelector('svg')).opacity`), '1');
    assert.equal(await js(`${heading}.getBoundingClientRect().right`), addLeft);
    assert.equal(await js(`${$('#new-project')}.getBoundingClientRect().left`), addLeft);
    await js(`${heading}.querySelector('svg').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
    await waitFor(`document.querySelector('#view-projects.active .projects-all')`);
    assert.ok(await js(`document.activeElement === ${heading} && ${heading}.getAttribute('aria-current') === 'true'`));
  } finally {
    wc.debugger.detach();
  }

  // A new project opens its page and stays in the sidebar.
  const cwd = path.join(tmp, 'CPU notes');
  fs.mkdirSync(cwd);
  await click('#new-project');
  await fill('#project-name', 'On-die CPU');
  await fill('#project-folder', cwd);
  await shot('1-new-project');
  await ok();
  await waitFor(`document.querySelector('.project-page h1')?.textContent === 'On-die CPU'`);
  assert.equal(await js(`${$('#composer [data-input]')}.placeholder`), 'New session in On-die CPU');
  assert.deepEqual(await texts('.page-about button'), ['InstructionsAdd', 'KnowledgeAdd', 'MemoryView', 'ArtifactsView', 'FolderCPU notesChange']);
  assert.deepEqual(await texts('.project-name'), ['On-die CPU']);

  // Carry the message from the global composer, without carrying its working
  // folder into the project. A default draft tracks project folder changes.
  const projectId = await js(`${$('.project-page')}.dataset.page`);
  await click('#new-session');
  await click('#session-options');
  await fill('#c-folder', tmp);
  await ok();
  assert.equal(await workingFolder(), tmp);
  await fill('#composer [data-input]', 'Move this draft');
  await js(`${$('#ch-project')}.value = '${projectId}'; ${$('#ch-project')}.dispatchEvent(new Event('change'))`);
  assert.equal(await workingFolder(), cwd);
  const changeFolder = async path => { await doIn('folder'); await fill('#project-folder', path); await ok(); };
  await changeFolder('');
  assert.deepEqual(await texts('#composer [data-pick]'), ['Separate folder']);
  await changeFolder(cwd);
  assert.equal(await workingFolder(), cwd);
  assert.equal(await js(`${$('#composer [data-input]')}.value`), 'Move this draft');
  await fill('#composer [data-input]', '');

  // The project composer is near the top. Use the space below it, and keep
  // the picker inside the workspace when the window shrinks while it is open.
  const model = $('#composer [data-model]');
  const pickerFits = `(() => {
    const panel = ${$('#model-pop')};
    if (!panel) return false;
    const r = panel.getBoundingClientRect(), pane = ${$('#chat-main')}.getBoundingClientRect();
    return r.top >= pane.top + 7 && r.bottom <= pane.bottom - 7 && r.left >= 7 && r.right <= innerWidth - 7
      && panel.querySelector('.mp-list').clientHeight >= 200;
  })()`;
  await click('#composer [data-model]');
  await waitFor(`${pickerFits} && ${$('#model-pop')}.getBoundingClientRect().top >= ${model}.getBoundingClientRect().bottom`);
  await shot('project-models');
  const originalSize = win.getSize();
  win.setSize(900, 560);
  await waitFor(`innerHeight <= 560 && ${pickerFits}`);
  // A longer model label leaves slightly less than the picker's normal width.
  await js(`${model}.style.width = '200px'`);
  await waitFor(`${pickerFits} && ${$('#model-pop')}.getBoundingClientRect().left >= ${model}.getBoundingClientRect().right`);
  await shot('project-models-short');
  await js(`${model}.style.width = ''`);
  win.setSize(...originalSize);
  await waitFor(`innerHeight > 560 && ${pickerFits} && ${$('#model-pop')}.getBoundingClientRect().top >= ${model}.getBoundingClientRect().bottom`);
  await click('#composer [data-model]');

  // One thing is edited at a time, and what is typed in the message box stays.
  await fill('#composer [data-input]', 'Unsent question');
  nativeTheme.themeSource = 'light';
  await waitFor('matchMedia("(prefers-color-scheme: light)").matches');
  const neutral = await background('.ws-head');
  await colors();
  assert.equal(await theme(), null);
  assert.equal(await js(`${$('.project-colors [aria-pressed=true]')}.textContent`), 'Default');
  await js(`window.draftInput = ${$('#composer [data-input]')}`);
  // Preview every swatch without writing anything, then cancel.
  const previewColors = async () => {
    const samples = await js(`[...document.querySelectorAll('.project-colors button')].map(b => {
      b.dispatchEvent(new PointerEvent('pointermove'));
      const layout = document.querySelector('.ws-layout');
      const active = layout.querySelector('[aria-pressed=true]');
      return {
        name: b.textContent, bar: getComputedStyle(layout.closest('.ws-head')).backgroundColor,
        swatch: getComputedStyle(b, '::before').backgroundColor,
        track: getComputedStyle(layout).backgroundColor,
        icon: getComputedStyle(active.querySelector('svg')).fill,
        surface: getComputedStyle(active).backgroundColor,
        idle: getComputedStyle(layout.querySelector('[aria-pressed=false]')).color,
      };
    })`);
    const dark = nativeTheme.shouldUseDarkColors;
    const [standard, ...colored] = samples;
    for (const sample of colored) {
      assert.notEqual(sample.track, standard.track, sample.name);
      assert.equal(sample.idle, 'rgb(255, 255, 255)', sample.name);
      assert.equal(dark ? sample.surface : sample.icon, sample.swatch, sample.name);
      assert.equal(dark ? sample.icon : sample.surface, standard.surface, sample.name);
    }
    return samples.map(s => s.bar);
  };
  const bars = await previewColors();
  assert.equal(new Set(bars).size, 13);
  assert.equal((await js('window.olympus.projects.list()'))[0].color, undefined);
  wc.debugger.attach('1.3');
  try {
    await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await js(`${$('.project-colors [aria-pressed=true]')}.focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
    assert.equal(await theme(), 'blue');
  } finally {
    wc.debugger.detach();
  }
  await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
  assert.equal(await background('.ws-head'), neutral);
  await colors('.page-head [data-do=more]');
  await pick('Sage');
  await waitFor(`${$('#app')}.dataset.projectColor === 'sage'`);
  assert.equal(await background('.ws-head'), 'rgb(64, 116, 92)');
  assert.equal(await background('#composer [data-send]'), await background('.ws-head'));
  assert.ok(await js(`window.draftInput === ${$('#composer [data-input]')}`));
  await colors();
  await shot('color-menu');
  await pick('Default');
  await waitFor(`!${$('#app')}.dataset.projectColor`);
  assert.equal(await background('.ws-head'), neutral);
  await colors(); await pick('Mist blue');
  await waitFor(`${$('#app')}.dataset.projectColor === 'blue'`);
  await doIn('instructions'); await fill('#project-instructions', 'Answer in Chinese.'); await shot('2-instructions'); await ok();
  await doIn('knowledge'); await fill('#project-notes', 'Use 64 experts.'); await ok();
  await waitFor(`document.querySelector('.page-about').textContent.includes('1 source')`);
  // New session is the first entry, and puts the cursor in the message box of a page that is open already.
  await js('document.activeElement.blur()');
  await click('.project-block [data-action=menu]');
  assert.deepEqual((await texts('.ws-menu button')).slice(0, 2), ['New session', 'Project page']);
  await pick('New session');
  await waitFor(`document.activeElement === ${$('#composer [data-input]')}`);
  assert.deepEqual((await texts('.page-about button')).slice(0, 3), ['Instructions1 ruleManage', 'Knowledge1 sourceManage', 'MemoryView']);
  assert.equal(await js(`${$('#composer [data-input]')}.value`), 'Unsent question');
  const [p] = await js('window.olympus.projects.list()');
  assert.equal(p.color, 'blue');
  assert.deepEqual([p.instructions, p.notes, p.cwd, p.pinned], ['Answer in Chinese.', 'Use 64 experts.', cwd, true]);

  // Keep edits isolated until Save, including when switching between the two tabs.
  await doIn('instructions');
  await click('.context-toggle');
  await click('[data-context=knowledge]');
  await click('.context-entry summary');
  await click('.context-remove');
  await click('.context-editor [data-x]');
  const context = () => js('window.olympus.projects.list().then(ps=>ps[0].context)');
  assert.deepEqual(await context(), p.context);
  await doIn('instructions');
  await click('.context-entry summary');
  await fill('.context-entry input', 'Language');
  await click('[data-add]');
  await fill('.context-entry:last-child input', 'Compare models');
  await fill('.context-entry:last-child textarea', 'Report throughput and P99 latency.');
  await click('.context-entry:last-child .context-toggle');
  await click('[data-context=knowledge]');
  await click('[data-add]');
  await fill('.context-entry:last-child input', 'Hardware');
  await fill('.context-entry:last-child textarea', '8 GPUs');
  await click('.context-entry:last-child .context-remove');
  await click('[data-undo]');
  await click('[data-context=rules]');
  assert.equal(await js(`${$('.context-entry:last-child .context-toggle')}.ariaChecked`), 'false');
  await ok();
  assert.deepEqual((await context()).rules.map(r => [r.name, r.enabled]), [['Language', true], ['Compare models', false]]);
  await doIn('knowledge');
  assert.deepEqual(await texts('.context-label b'), ['Background', 'Hardware']);
  await shot('context-sources');
  await click('[data-context=rules]');
  await shot('context-rules');
  // Theme changes should affect the selected tab and enabled switch only, without reflow.
  const checkContextColors = async () => {
    const palette = await js(`(() => {
      const editor = document.querySelector('.context-editor'), saved = editor.dataset.projectColor;
      const sample = ['', ...${JSON.stringify(Object.keys(require('../../src/project-colors.mjs').projectColors))}].map(key => {
        if (key) editor.dataset.projectColor = key;
        else delete editor.dataset.projectColor;
        const track = on => getComputedStyle(editor.querySelector('[role=switch][aria-checked='+on+']'), '::before').backgroundColor;
        const selected = editor.querySelector('[data-context][aria-pressed=true]');
        return [track(true), track(false), getComputedStyle(selected).color, editor.offsetHeight, selected.offsetWidth];
      });
      editor.dataset.projectColor = saved;
      return sample;
    })()`);
    const different = i => new Set(palette.map(row => row[i])).size;
    assert.deepEqual([0, 1, 2, 3, 4].map(different), [13, 1, 13, 1, 1]);
  };
  await checkContextColors();
  nativeTheme.themeSource = 'dark';
  await waitFor('matchMedia("(prefers-color-scheme: dark)").matches');
  await checkContextColors();
  await click('[data-context=knowledge]');
  await click('.context-entry summary');
  await click('.context-entry:last-child summary');
  win.setSize(900, 560);
  await waitFor('innerHeight <= 560');
  assert.ok(await js(`(() => {
    const panel = document.querySelector('.context-editor');
    const items = panel.querySelector('.context-list');
    return panel.scrollHeight <= panel.clientHeight + 1 && items.scrollHeight > items.clientHeight
      && panel.querySelector('[data-ok]').getBoundingClientRect().bottom < innerHeight;
  })()`));
  await shot('context-dark-narrow');
  win.setSize(...originalSize);
  nativeTheme.themeSource = 'light';
  await waitFor('innerHeight > 560 && matchMedia("(prefers-color-scheme: light)").matches');
  await click('.context-editor [data-x]');
  assert.equal(await js(`${$('#composer [data-input]')}.value`), 'Unsent question');
  const file = path.join(tmp, 'reference.md');
  const originalPicker = dialog.showOpenDialog;
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    fs.writeFileSync(file, 'original');
    await doIn('knowledge');
    await click('#import-sources');
    await waitFor(`${$('.context-entry[data-kind=file] textarea')}?.value==='original'`);
    await click('.context-entry[data-kind=file] .context-toggle');
    await ok();
    fs.writeFileSync(file, 'replacement');
    await doIn('knowledge');
    await click('#import-sources');
    await waitFor(`${$('.context-entry[data-kind=file] textarea')}?.value==='replacement'`);
    assert.equal(await js(`${$('.context-entry[data-kind=file] .context-toggle')}.ariaChecked`), 'false');
    await fill('.context-entry[data-kind=file] textarea', 'Project copy');
    await ok();
    const files = (await context()).knowledge.filter(k => k.kind === 'file');
    assert.deepEqual(files, [{ name: 'reference.md', text: 'Project copy', enabled: false, kind: 'file' }]);
    assert.equal(fs.readFileSync(file, 'utf8'), 'replacement');
  } finally { dialog.showOpenDialog = originalPicker; }

  // Sessions start from the page and are listed on it.
  assert.equal(await workingFolder(), cwd);
  assert.equal(await js(`!!${$('#composer [data-clear]')}`), false);
  await options();
  await fill('#c-folder', tmp);
  await ok();
  assert.equal(await workingFolder(), tmp);
  await click('#composer [data-clear]');
  assert.equal(await workingFolder(), cwd);
  await options();
  await fill('#c-folder', '');
  await ok();
  assert.equal(await workingFolder(), cwd);
  await say('make a review');
  const [first] = await idle(1);
  assert.equal(first.cwd, cwd);
  assert.equal(first.ownFolder, false);
  assert.ok(fs.existsSync(path.join(cwd, 'report.html')));
  assert.equal(await background('.ev.user .bubble'), await background('#rail'));
  // A wide chat used to gain a project label before its tabs on every non-default swatch.
  const split = await js(`!!${$('#side.open')}`);
  if (split) await click('[data-ws=left]');
  assert.ok(await js(`${$('#primary-group')}.clientWidth >= 610`));
  assert.deepEqual(await texts('#chat-main .session-project'), ['On-die CPU']);
  await colors();
  const tabPositions = await js(`[...document.querySelectorAll('.project-colors button')].map(b => {
    b.dispatchEvent(new PointerEvent('pointermove'));
    const { x, width } = document.querySelector('#primary-group .ws-tabs').getBoundingClientRect();
    return [x, width];
  })`);
  for (const position of tabPositions) assert.deepEqual(position, tabPositions[0]);
  await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
  assert.equal(await theme(), 'blue');
  if (split) await click('[data-ws=split]');
  await click('#composer [data-model]');
  await waitFor(`${pickerFits} && ${$('#model-pop')}.getBoundingClientRect().bottom <= ${model}.getBoundingClientRect().top`);
  await click('#composer [data-model]');
  // The folder toggles the list without opening the project page or leaving the chat.
  await waitFor(`${$('.project-children .session-row.selected')}?.dataset.session === '${first.id}'`);
  const folder = $('.project-fold');
  const nameX = () => js(`${$('.project-name')}.getBoundingClientRect().left`);
  const left = await nameX();
  assert.equal(await js("document.querySelectorAll('.project-fold svg').length"), 1);
  assert.ok(await js("!document.querySelector('.project-row .chevron, .project-toggle svg')"));
  assert.ok(await js(`${folder}.querySelector('path[fill]') && ${folder}.ariaExpanded === 'true'`));
  await js(`${folder}.focus(); ${folder}.querySelector('path').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  assert.ok(await js(`${folder}.ariaExpanded === 'false' && !${folder}.querySelector('path[fill]') && !${$('.project-children')}`));
  assert.ok(await js(`document.activeElement === ${folder}`));
  assert.equal(await nameX(), left);
  assert.equal(await js(`${$('#chat-main h1')}.textContent`), 'make a review');
  await click('.project-fold');
  assert.equal(await js(`${$('.project-children .session-row.selected')}.dataset.session`), first.id);
  await page();
  await waitFor(`document.querySelectorAll('.page-sessions button').length === 1`);
  // Leave a separate-folder draft and start again from the project's menu.
  // With real draft content the override survives, with only whitespace it expires.
  await options();
  await click('#c-separate');
  await shot('session-folder');
  await ok();
  const reopen = async () => {
    await click('.project-children .session-open');
    await waitFor(`${$('#c-cwd')}?.title === ${JSON.stringify(cwd)}`);
    await click('.project-block [data-action=menu]');
    await pick('New session');
    await waitFor($('.project-page'));
  };
  await fill('#composer [data-input]', 'Keep my draft');
  await reopen();
  assert.equal(await js(`${$('#composer [data-input]')}.value`), 'Keep my draft');
  assert.deepEqual(await texts('#composer [data-pick]'), ['Separate folder']);
  await fill('#composer [data-input]', '  ');
  await reopen();
  assert.equal(await workingFolder(), cwd);
  await say('approve the benchmark');
  await waitFor(`document.querySelector('.ev.req.open')`);
  assert.ok((await tasks()).every(task => task.cwd === cwd && !task.ownFolder));
  await page();
  await waitFor(`document.querySelector('.page-sessions .state-waiting')`);
  assert.deepEqual(await texts('.page-sessions button'), ['approve the benchmark Needs you', 'make a review just now']);
  const count = $('.project-toggle[aria-current=true] .needs');
  await waitFor(`${count}?.textContent === '1'`);
  assert.deepEqual(await js(`[${count}.offsetWidth, ${count}.offsetHeight]`), [14, 14]);
  await shot('3-page');
  await js(`document.querySelector('.page-sessions [data-id="${first.id}"]').click()`);
  await waitFor(`document.querySelector('#chat-main h1')?.textContent === 'make a review'`);

  // A project's name goes back to the session you were in, not to the page.
  await click('#session-list .all-projects');
  await waitFor(`document.querySelector('#view-projects.active .project-card')`);
  assert.equal(await theme(), null);
  assert.equal(await js(`${$('.project-card')}.dataset.projectColor`), 'blue');
  await click('.project-toggle');
  await waitFor(`document.querySelector('#view-chat.active #chat-main h1')?.textContent === 'make a review' && !document.querySelector('.project-page')`);

  // A second project, not kept in the sidebar.
  await click('#new-project');
  await fill('#project-name', 'Reading'); await ok();
  assert.equal(await theme(), null);
  await colors(); await pick('Amber');
  await waitFor(`${$('.project-row')}.dataset.projectColor === 'amber'`);
  assert.equal(await theme(), null);
  assert.equal(await js(`${$('.project-page h1')}.textContent`), 'Reading');
  await doIn('pin');
  await waitFor(`document.querySelectorAll('.project-name').length === 1`);
  await say('read the survey');
  await idleIn('read the survey');
  assert.deepEqual(await texts('.project-name'), ['On-die CPU']);
  assert.deepEqual(await side(), [['read the survey', 'Reading']]);

  // Dragging a project above another, and the order stays.
  await click('#new-project'); await fill('#project-name', 'Writing'); await ok();
  assert.deepEqual(await texts('.project-name'), ['On-die CPU', 'Writing']);
  await js(`(() => {
    const [to, from] = [...document.querySelectorAll('.project-block')];
    const dataTransfer = new DataTransfer();
    const fire = (node, type, y) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientY: y, dataTransfer }));
    fire(from.querySelector('.project-row'), 'dragstart', 0);
    window.over = () => fire(to, 'dragover', to.getBoundingClientRect().top + 2);
    window.over();
    window.finish = () => { fire(to, 'drop', to.getBoundingClientRect().top + 2); from.isConnected && fire(from, 'dragend', 0); };
  })()`);
  assert.ok(await js(`!!document.querySelector('.project-block.drop-before')`));
  await shot('4-drag');
  await js('window.finish()');
  await waitFor(`document.querySelector('.project-name').textContent === 'Writing'`);
  await sleep(200);
  assert.deepEqual((await js('window.olympus.projects.list()')).filter((x) => x.pinned).sort((x, y) => x.order - y.order).map((x) => x.name), ['Writing', 'On-die CPU']);
  await js(`window.olympus.projects.list().then((l) => window.olympus.projects.remove(l.find((x) => x.name === 'Writing').id))`);
  wc.reload(); await sleep(1500);
  assert.deepEqual(await texts('.project-name'), ['On-die CPU']);

  // Taking a project out of the sidebar moves its sessions to Recents in message order.
  await page(); await doIn('pin');
  await waitFor(`!document.querySelector('.project-name')`);
  assert.deepEqual(await side(), [['read the survey', 'Reading'], ['approve the benchmark', 'On-die CPU'], ['make a review', 'On-die CPU']]);
  // Two lines, with the name of the project, take little more than one.
  assert.deepEqual(await js(`[...document.querySelectorAll('#session-list > .session-row')].map((r) => r.offsetHeight)`), [36, 36, 36]);
  await shot('4-sidebar');

  // All projects: what needs you, search, and back into the sidebar.
  await js(`document.querySelector('#session-list .all-projects').click()`);
  await waitFor(`document.querySelectorAll('.project-card').length === 2`);
  assert.deepEqual((await texts('.project-card .page-title')).sort(), ['On-die CPU', 'Reading']);
  assert.ok((await texts('.project-card .page-when')).includes('1 needs you'));
  await shot('5-all');
  await fill('.projects-all input', 'read');
  assert.deepEqual(await texts('.project-card .page-title'), ['Reading']);
  await fill('.projects-all input', '');
  await js(`[...document.querySelectorAll('.project-card')].find((c) => c.textContent.includes('On-die')).querySelector('.project-pin').click()`);
  await waitFor(`document.querySelector('.project-name')?.textContent === 'On-die CPU'`);
  assert.deepEqual(await side(), [['read the survey', 'Reading']]);
  // The sidebar search still finds what is not listed.
  await fill('#session-search', 'reading');
  await waitFor(`document.querySelectorAll('.found-row').length === 2`);
  assert.deepEqual(await texts('.found-title'), ['Reading', 'read the survey']);
  await fill('#session-search', '');
  await waitFor(`!document.querySelector('.found-row')`);

  // An archived session leaves the sidebar and is folded away on the page, from where it comes back.
  await js(`document.querySelector('[data-session="${first.id}"] .session-open').click()`);
  await click('#c-archive');
  await waitFor(`!document.querySelector('[data-session="${first.id}"]')`);
  await page();
  await waitFor(`document.querySelector('.page-archived')`);
  assert.deepEqual(await texts('.page-sessions .page-title'), ['approve the benchmark']);
  assert.deepEqual(await texts('.page-archived'), ['›Archived1']);
  await click('.page-archived');
  assert.deepEqual(await texts('.page-sessions .page-title'), ['approve the benchmark', 'make a review']);
  await js(`document.querySelector('.page-row [data-do=restore]').focus()`);
  await sleep(2300); await shot('6-archived');
  await click('.page-row [data-do=restore]');
  await waitFor(`!document.querySelector('.page-archived') && document.querySelector('[data-session="${first.id}"]')`);

  // Renaming and deleting from the page's menu.
  await page(); await doIn('more'); await shot('6-menu');
  await js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === 'Rename…').click()`);
  await fill('#project-name', 'CPU necessity'); await ok();
  await waitFor(`document.querySelector('.project-page h1').textContent === 'CPU necessity' && document.querySelector('.ws-tab.active').textContent.trim() === 'CPU necessity'`);
  // Narrow: one column, nothing cut off.
  await js(`document.querySelector('.project-page').style.maxWidth = '420px'`); await sleep(150);
  assert.ok(await js(`(() => { const g = document.querySelector('.project-page'); return g.scrollWidth <= g.clientWidth && getComputedStyle(g.firstElementChild).gridTemplateColumns.split(' ').length === 1; })()`));
  await shot('7-narrow');
  await js(`document.querySelector('.project-page').style.maxWidth = ''`);
  nativeTheme.themeSource = 'dark';
  await waitFor('matchMedia("(prefers-color-scheme: dark)").matches');
  assert.equal(await background('.ws-head'), 'rgb(112, 75, 10)');
  await colors();
  const darkBars = await previewColors();
  assert.equal(new Set([...bars.slice(1), ...darkBars.slice(1)]).size, 24);
  await js("document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}))");
  assert.equal(await theme(), 'amber');
  await shot('8-dark');
  await js(`document.querySelector('#session-list .all-projects').click()`);
  await shot('9-all-dark');
  assert.deepEqual(errors, []);
  console.log('project page: passed');
  app.exit(0);
}

require('../../src/main/main.js');
