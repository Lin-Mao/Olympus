// Notes on their page and as tabs, the menu of the plus, and terminals as tabs. Real files in a
// temporary folder, a plain shell and fake agents. Run: npx electron test/e2e/notes.js --out=/tmp/n
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
process.env.SHELL = '/bin/sh';
const { app, nativeTheme, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LiveMonitor, Traffic } = require('../../src/main/live');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-notes-'));
const out = process.argv.find(s => s.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'notes');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', dir);
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex') });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
  taskRoot: path.join(dir, 'work'), notifications: false, sessionCards: false, usageCheckMinutes: 0, claudeUsagePolling: false,
  claudePath: path.join(__dirname, 'bin/claude'), codexPath: path.join(__dirname, 'bin/codex'),
}));
const folder = path.join(dir, 'work', 'Notes');
const project = path.join(dir, 'MoE project');
fs.mkdirSync(project);
const trashed = [];
shell.trashItem = async p => { trashed.push(path.basename(p)); fs.rmSync(p); };
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = name => fs.readFileSync(path.join(folder, name), 'utf8');
const files = () => fs.readdirSync(folder).filter(f => f.endsWith('.md')).sort();

app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  const errors = [];
  wc.setBackgroundThrottling(false);
  wc.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  const js = code => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`);
  const wait = async (condition, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await js(`return !!(${condition})`)) return;
    throw Error('Timeout: ' + condition);
  };
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { try { if (fn()) return; } catch { /* not yet */ } await sleep(50); } throw Error('Timeout: ' + (what || fn)); };
  const click = s => js(`$(${JSON.stringify(s)}).click()`);
  const shot = async name => { await sleep(350); fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG()); };
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  const type = text => cdp('Input.insertText', { text });
  const press = async (key, code = key, modifiers = 0, vk = { Enter: 13, Escape: 27, Tab: 9, z: 90, 2: 50, n: 78 }[key]) => {
    const commands = key === 'Enter' ? { text: '\r' } : {};
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode: vk, ...commands });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk });
    await sleep(40);
  };
  const row = title => `all('.note-row').find(r => r.querySelector('b').textContent === ${JSON.stringify(title)})`;
  const PAGE = '.notes-main', TAB = '.ws-group.open .note-pane:not([hidden])';
  async function checkNoteWidth(box, expectedGutter) {
    const metrics = await js(`
      const paper = $('${box} .note-paper');
      const elements = paper.querySelectorAll('.note-title, .cm-content, .note-pre');
      const title = elements[0].getBoundingClientRect();
      return {
        gutter: parseFloat(getComputedStyle(paper).paddingLeft),
        withinLimit: title.width <= 960,
        aligned: [...elements].every(el => {
          const r = el.getBoundingClientRect();
          return Math.abs(r.left - title.left) < 1 && Math.abs(r.width - title.width) < 1;
        }),
        overflow: paper.scrollWidth > paper.clientWidth + 1
      };
    `);
    assert.deepEqual(metrics, { gutter: expectedGutter, withinLimit: true, aligned: true, overflow: false });
  }
  async function checkPageWidths() {
    try {
      for (const [width, gutter] of [[1400, 26], [1512, 38], [1880, 140], [1920, 160], [2560, 480]]) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 0, mobile: false });
        await wait(`innerWidth === ${width} && $('.notes-main .note-pre')`);
        await js('await new Promise(resolve => requestAnimationFrame(resolve))');
        assert.equal(await js("return $('.notes-side').offsetWidth"), 340);
        await checkNoteWidth(PAGE, gutter);
      }
    } finally {
      await cdp('Emulation.clearDeviceMetricsOverride');
    }
  }
  async function checkPin(box, pinned) {
    const selector = box + ' [data-pin]';
    await wait(`$('${selector}')?.getAttribute('aria-pressed') === '${pinned}'`);
    const label = pinned ? 'Unpin' : 'Pin to top';
    const [title, aria, fill, color, listFill] = await js(`
      const button = $('${selector}'), icon = getComputedStyle(button.querySelector('svg'));
      const mark = $('.note-row.on .note-pin');
      return [button.title, button.ariaLabel, icon.fill, icon.color, mark && getComputedStyle(mark).fill];
    `);
    assert.deepEqual([title, aria, fill], [label, label, pinned ? color : 'none']);
    if (box === PAGE) assert.equal(listFill, pinned ? color : null);
  }
  // Who may read a note is seen and changed on the note.
  async function checkLink() {
    const pick = async (entry, value) => {
      await click(TAB + ' [data-more]');
      await js(`all('.ws-menu button').find(b => b.textContent === '${entry}').click()`);
      await wait("$('.modal [data-project]')");
      if (value === '') await shot('link');
      await js(`const s = $('.modal [data-project]'); if (${JSON.stringify(value)} !== undefined) s.value = ${JSON.stringify(value)}; $('.modal [data-ok]').click()`);
      await wait("!$('.modal')");
    };
    await shot('linked');
    await pick('Change project…', '');
    await wait(`$('${TAB} .note-project').textContent === ''`);
    await pick('Link to project…');   // offers the project you are in
    await wait(`$('${TAB} .note-project').textContent === 'AWS Sonic IR'`);
  }
  const lines = box => js(`return all('${box} .cm-line').map(l => l.textContent)`);
  const add = async (kind, group = '#primary-group') => { await click(`${group} [data-ws=new]`); await wait(`$('.add-menu [data-add=${kind}]')`); await click(`.add-menu [data-add=${kind}]`); };

  async function checkGroups() {
    const section = name => `all('.note-group').find(g => g.querySelector('.note-fold span').textContent === '${name}')`;
    const action = async name => {
      const b = `all('.ws-menu button').find(b => b.textContent === '${name}')`;
      await wait(b);
      await js(`${b}.click()`);
    };
    const create = async name => {
      await click('.notes-side [data-new-group]');
      await wait("document.activeElement === $('.note-group-name')");
      await type(name);
      await press('Enter');
      await wait(section(name));
    };
    const drag = async (from, to) => js(`
      const source = ${from}, target = ${to}, dt = new DataTransfer();
      const fire = (el,type) => el.dispatchEvent(new DragEvent(type, {bubbles:true, cancelable:true, dataTransfer:dt,
        clientY:target.getBoundingClientRect().top+2}));
      fire(source,'dragstart'); fire(target,'dragover'); fire(target,'drop'); fire(source,'dragend');
    `);
    await wait("$('.project-toggle') && !$('.modal-back')");
    await click('[data-view=notes]');
    await wait(row('Control group'));
    const original = read('Control group.md');
    await create('Follow up');
    await create('Ideas');
    await drag(row('Control group'), section('Follow up') + ".querySelector('.note-fold')");
    await wait(`${section('Follow up')}.querySelector('.note-row b')?.textContent==='Control group'`);
    await drag(section('Ideas') + ".querySelector('.note-fold')", section('Follow up'));
    await wait("$('.note-group .note-fold span').textContent === 'Ideas'");
    await js(`${section('Ideas')}.querySelector('.note-group-menu').click()`);
    await action('Rename group…');
    await wait("document.activeElement === $('.note-group-name')");
    await type('Research');
    await press('Enter');
    await wait(section('Research'));
    await js(`${row('Control group')}.click()`);
    await wait(`$('${PAGE} .note-title').value==='Control group'`);
    await click(PAGE + ' [data-pin]');
    await wait(`$('.note-row.on .note-home')?.textContent==='Follow up'`);
    await click('.note-row.on + .note-options');
    await action('Research');
    await wait("$('.note-row.on .note-home')?.textContent==='Research'");
    assert.deepEqual(await js(`return [all('.note-row b').filter(b=>b.textContent==='Control group').length,
      $('.note-row.on .note-source').textContent, $('.note-row.on').closest('section').dataset.group]`), [1, 'AWS Sonic IR', 'pinned']);
    // Changing the project color should update the source dot in place, even on the global page.
    await js("$('.project-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))");
    await action('Project color');
    await action('Sage');
    await wait("$('.note-row.on .note-source[data-project-color=sage]')");
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait(`matchMedia('(prefers-color-scheme: ${theme})').matches`);
      const palette = await js(`
        const dot = $('.note-row.on .note-source');
        const tabDot = $('.note-tab.active .note-source');
        const fill = el => getComputedStyle(el, '::before').backgroundColor;
        const before = fill(dot);
        const folder = getComputedStyle($('.project-row .project-fold svg')).fill;
        const colors = ['', ...${JSON.stringify(Object.keys(require('../../src/project-colors.mjs').projectColors))}];
        const allColors = colors.map(color => {
          dot.dataset.projectColor = tabDot.dataset.projectColor = color;
          return fill(dot) === fill(tabDot) && fill(dot);
        });
        dot.dataset.projectColor = tabDot.dataset.projectColor = 'sage';
        return [before, folder, new Set(allColors.filter(Boolean)).size];
      `);
      assert.equal(palette[0], palette[1]);
      assert.equal(palette[2], 13);
    }
    const size = win.getSize();
    win.setSize(900, 600);
    await wait('innerWidth === 900');
    assert.ok(await js("return all('.notes-side header,.note-row,.note-group-head,.notes-main .note-bar').every(n => n.scrollWidth <= n.clientWidth + 1)"));
    await shot('groups-dark-narrow');
    win.setSize(...size);
    nativeTheme.themeSource = 'light';
    await wait('innerWidth > 900');
    await js(`${section('Follow up')}.querySelector('.note-group-menu').click()`);
    await action('New note in group');
    await wait(`document.activeElement === $('${PAGE} .note-title')`);
    await type('Work Tasks'); await press('Enter');
    await type('Do not include this excerpt');
    await until(() => read('Work Tasks.md') === 'Do not include this excerpt');
    await wait(`${section('Follow up')}.querySelector('.note-row b')?.textContent==='Work Tasks'`);
    const metrics = await js(`return all('.note-row').map(r => {
      const rect = r.getBoundingClientRect();
      const center = el => { const b = el.getBoundingClientRect(); return b.top + b.height/2 - rect.top; };
      return { height: rect.height, label: !!r.querySelector('.note-meta').textContent,
        centers: [center(r.querySelector('b')), center(r.querySelector('.note-top span')), center(r.nextElementSibling)] };
    })`);
    assert.deepEqual([...new Set(metrics.map(m => m.height))].sort(), [30, 42]);
    for (const m of metrics) {
      assert.equal(m.height, m.label ? 42 : 30);
      assert.ok(m.centers.every(c => Math.abs(c - (m.label ? 13 : 15)) < 1), JSON.stringify(m));
    }
    assert.equal(await js(`return ${row('Work Tasks')}.querySelector('.note-meta').textContent`), '');
    await shot('groups');
    await js(`${section('Follow up')}.querySelector('.note-fold').click()`);
    await wait(`!${row('Work Tasks')}`);
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload(); await loaded;
    await wait("$('.project-toggle')");
    await click('[data-view=notes]');
    await wait(`${section('Follow up')}?.querySelector('.note-fold').ariaExpanded==='false'`);
    assert.deepEqual(await js("return all('.note-fold span').map(x=>x.textContent)"), ['Pinned','Research','Follow up','Ungrouped']);
    await js(`${row('Control group')}.click()`);
    await wait(`$('${PAGE} .note-title').value==='Control group'`);
    await click(PAGE + ' [data-pin]');
    await wait(`${section('Research')}.querySelector('.note-row b')?.textContent==='Control group'`);
    assert.equal(read('Control group.md'), original);
    await js(`const filter=$('.note-filter'); filter.value=${section('Follow up')}.dataset.group; filter.dispatchEvent(new Event('change'))`);
    await wait(`all('.note-row').length===1 && ${row('Work Tasks')}`);
    await js(`${section('Follow up')}.querySelector('.note-group-menu').click()`);
    await action('Delete group…');
    await click('.modal [data-ok]');
    await wait(`${section('Ungrouped')}?.textContent.includes('Work Tasks')`);
    assert.equal(read('Work Tasks.md'), 'Do not include this excerpt');
    assert.deepEqual(trashed, ['From outside.md']);
  }

  async function checkNoteTabs() {
    const tabs = () => js("return all('.note-tab').map(t=>t.querySelector('.note-pick span').textContent)");
    const checkMarkers = async () => {
      // Compare visible sidebar rows with real Notes tabs, including the temporary one.
      await wait(`all('.note-row').every(r => {
        const tab = all('.note-tab').find(t => t.dataset.tabNote === r.dataset.note);
        const marker = getComputedStyle(r.querySelector('.note-in-tab'));
        const background = !!tab && !tab.classList.contains('active');
        return (marker.display !== 'none') === background && (!background || marker.fill === 'none')
          && (!tab || r.classList.contains('on') === tab.classList.contains('active'));
      })`);
    };
    const shown = name => wait(`$('.notes-main .note-title').value===${JSON.stringify(name)} && !$('.notes-main').hidden`);
    const open = async name => { await js(`${row(name)}.click()`); await shown(name); };
    const double = async target => js(`const b=${target}; b.click(); await new Promise(done=>setTimeout(done,60));
      if(!b.isConnected) throw Error('Double-click target changed');
      b.click(); b.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))`);
    const shortcut = () => wc.send('app:shortcut', { key:'w', shiftKey:false });
    await js("const f=$('.note-filter'); f.value=''; f.dispatchEvent(new Event('change'))");
    await wait(row('读书'));
    // Start without kept tabs. Closing the last one must leave the window and files alone.
    const before = files();
    const initial = await tabs();
    for (let i = 0; i < initial.length; i++) await click('.note-close');
    await wait("$('.notes-empty').hidden===false");
    assert.deepEqual(await tabs(), []);
    assert.deepEqual(files(), before);
    fs.writeFileSync(path.join(folder, '消融实验.md'), '下一组实验\n\n- [ ] 复查基线\n\n' + '实验数据\n'.repeat(90));
    fs.writeFileSync(path.join(folder, '投稿计划.md'), '确定截稿时间\n');
    await wait(row('投稿计划'));
    await open('读书');
    assert.ok(await js("return $('.note-tabs').hidden"));
    await double(row('Control group'));
    await shown('Control group');
    assert.deepEqual(await tabs(), ['Control group']);
    await open('投稿计划');
    await open('消融实验');
    assert.deepEqual(await tabs(), ['Control group','消融实验']);
    await checkMarkers();
    assert.equal(await js("return getComputedStyle($('.note-tab.temporary .note-pick span')).fontStyle"), 'italic');
    await js("$('.notes-main .note-box').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))");
    await until(() => read('消融实验.md').includes('[x]'));
    await click('.notes-main [data-pin]');
    await wait("$('.notes-main [data-pin]').ariaPressed==='true'");
    assert.ok(await js("return !!$('.note-tab.active.temporary')"));
    await double("$('.note-tab.temporary .note-pick')");
    assert.equal(await js("return $('.note-tab.temporary')"), null);
    await js("$('.notes-main .note-paper').scrollTop=450");
    await sleep(140);
    await open('投稿计划');
    await click('.note-tab:nth-child(2) .note-pick');
    await shown('消融实验');
    await sleep(100);
    assert.ok(await js("return Math.abs($('.notes-main .note-paper').scrollTop - 450)<5"), 'reading position restored');
    await click('[data-view=settings]');
    await click('[data-view=notes]');
    await shown('消融实验');
    await sleep(100);
    assert.ok(await js("return Math.abs($('.notes-main .note-paper').scrollTop - 450)<5"), 'reading position after leaving Notes');
    assert.deepEqual(await tabs(), ['Control group','消融实验','投稿计划']);
    await checkMarkers();
    assert.ok(await js(`return ${row('投稿计划')}.classList.contains('also-open')`));
    await click('.note-tab.temporary .note-pick');
    await shown('投稿计划');
    await checkMarkers();
    // Hover a resting row in the background renderer, without moving the pointer.
    const resting = '.note-item:has(.note-row:not(.on,.also-open))';
    const rowStyle = () => js(`const r = $('${resting} .note-row'), rect = r.getBoundingClientRect();
      return [getComputedStyle(r).boxShadow, rect.top, rect.height, rect.width]`);
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: resting });
    const [shadow, ...layout] = await rowStyle();
    assert.notEqual(shadow, 'none');
    await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
    await shot('tabs-light');
    const [raised, ...after] = await rowStyle();
    assert.notEqual(raised, shadow);
    assert.deepEqual(after, layout);
    nativeTheme.themeSource='dark';
    await wait("matchMedia('(prefers-color-scheme: dark)').matches");
    await shot('tabs-dark');
    await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
    nativeTheme.themeSource='light';
    const size = win.getSize();
    win.setSize(900, 600);
    await wait('innerWidth===900');
    await wait(`$('.note-tab.active').getBoundingClientRect().right <= $('.note-tabs').getBoundingClientRect().right+1`);
    await shot('tabs-narrow');
    await js(`const b=${row('读书')}.closest('.note-item').querySelector('.note-options'); b.click();
      all('.ws-menu button').find(el=>el.textContent==='Keep Open').click()`);
    await shown('读书');
    await open('投稿计划');
    await wait('$(".note-tabs").scrollWidth>$(".note-tabs").clientWidth');
    assert.deepEqual(await js("return all('.note-pick span').filter(e => e.scrollWidth > e.clientWidth && e.closest('.note-tab').offsetWidth < 119).map(e => e.textContent)"), [], 'titles stay readable: the tabs scroll instead');
    await wait(`$('.note-tab.active').getBoundingClientRect().right <= $('.note-tabs').getBoundingClientRect().right+1`);
    assert.equal(await js("return getComputedStyle($('.note-tabs')).webkitAppRegion"), 'no-drag');
    assert.ok(await js("return all('.note-tabs *').every(e => getComputedStyle(e).webkitAppRegion === 'none')"), 'Only the visible strip excludes window dragging');
    await click('.note-tab:nth-child(3) .note-close');
    await shown('投稿计划');
    await checkMarkers();
    assert.ok(await js(`return !${row('读书')}.classList.contains('also-open')`));
    win.setSize(...size);
    await wait('innerWidth>900');
    await js("$('.notes-main .cm-content').focus()");
    await type('待办');
    await wait("!$('.note-tab.temporary')");
    await until(() => read('投稿计划.md').includes('待办'));
    await js(`const source=$('.note-tab:last-child'), target=$('.note-tab'), dt=new DataTransfer();
      for(const [node,type] of [[source,'dragstart'],[target,'dragover'],[target,'drop'],[source,'dragend']])
        node.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientX:target.getBoundingClientRect().left+2}))`);
    const kept = ['投稿计划','Control group','消融实验'];
    assert.deepEqual(await tabs(), kept);
    await open('读书');
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload(); await loaded; await wait("$('.project-toggle')");
    await click('[data-view=notes]');
    await wait("all('.note-tab').length===3");
    assert.deepEqual(await tabs(), kept);
    await checkMarkers();
    await open('读书');
    await click('.notes-main [data-more]');
    await js("all('.ws-menu button').find(b=>b.textContent==='Keep Open').click()");
    await wait("!$('.note-tab.temporary')");
    shortcut();
    await wait("all('.note-tab').length===3");
    assert.deepEqual(await tabs(), kept);
    assert.ok(files().includes('读书.md'));
    // A paste can finish after switching away. It must stay with the note where it started.
    await shown('消融实验');
    const original = read('Control group.md');
    await js(`const png=await new Promise(done=>document.createElement('canvas').toBlob(done));
      const clip=new DataTransfer(); clip.items.add(new File([png],'result.png',{type:'image/png'}));
      $('.notes-main .cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:clip, bubbles:true, cancelable:true}));
      ${row('Control group')}.click()`);
    await shown('Control group');
    await until(() => read('消融实验.md').includes('![](assets/image-'));
    assert.equal(read('Control group.md'),original);
    fs.renameSync(path.join(folder,'投稿计划.md'),path.join(folder,'新计划.md'));
    await wait("$('.note-tab .note-pick span').textContent==='新计划'");
    fs.unlinkSync(path.join(folder,'消融实验.md'));
    await wait("all('.note-tab').length===2");
    assert.deepEqual(await tabs(), ['新计划','Control group']);
    await shown('Control group');
  }

  // Links to a session, a message in it and another note, a pasted table, and the three looks side by side.
  async function checkLinks(task, folder) {
    await press('2', 'Digit2', 4);
    await wait(row('Control group'));
    await js(`${row('Control group')}.click()`);
    await wait(`$('${PAGE} .note-title').value === 'Control group'`);
    const caretAtEnd = () => js(`$('${PAGE} .cm-content').focus(); const s = getSelection(); s.selectAllChildren(all('${PAGE} .cm-line').at(-1)); s.collapseToEnd()`);
    await caretAtEnd(); await sleep(80);
    await press('Enter');
    await type('[');
    await type('[');
    await wait("$('.ref-picker input') === document.activeElement");
    await type('Own folder');
    await wait("$('.ref-picker .ref-row.ref-session')");
    await press('Enter');
    await wait(`$('${PAGE} .ref-card.ref-session .art-name')?.textContent === 'Own folder'`);
    await until(() => read('Control group.md').includes(`[Session](olympus://session/${task.id})`), 'session link saved');
    // Another note, from the picker opened with the menu.
    await caretAtEnd();
    await press('Enter');
    await click(PAGE + ' [data-more]');
    await js("all('.ws-menu button').find(b => b.textContent === 'Insert Link…').click()");
    await wait("$('.ref-picker .ref-row.ref-note')");
    const other = await js("return $('.ref-picker .ref-row.ref-note .art-name').textContent");
    await js("$('.ref-picker .ref-row.ref-note').click()");
    await wait(`$('${PAGE} .ref-card.ref-note .art-name')?.textContent === ${JSON.stringify(other)}`);
    // An artifact, from the same picker.
    fs.writeFileSync(path.join(folder, 'report.html'), '<h1>Report</h1>');
    await js(`await api.artifacts.add(${JSON.stringify(task.id)}, 'report.html', ${JSON.stringify(task.id)})`);
    await wait("[...document.querySelectorAll('.art-row')].length || true");
    await caretAtEnd();
    await press('Enter');
    await type('[');
    await type('[');
    await type('report');
    await wait("$('.ref-picker .ref-row.ref-artifact')");
    await press('Enter');
    await wait(`$('${PAGE} .ref-card.ref-artifact .art-name')?.textContent === 'report.html'`);
    // A message, pasted as a link inside a line.
    const seq = await js(`return (await api.tasks.events(${JSON.stringify(task.id)})).find(e => e.kind === 'text').seq`);
    await caretAtEnd();
    await press('Enter');
    await type('See ');
    const paste = (types) => js(`const d = new DataTransfer(); for (const [k, v] of Object.entries(${JSON.stringify(types)})) d.setData(k, v);
      $('${PAGE} .cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))`);
    await paste({ 'text/plain': `olympus://session/${task.id}#${seq}` });
    await wait(`$('${PAGE} .ref-inline.ref-session .ref-at')`);
    // A table copied from a reply.
    await caretAtEnd();
    await press('Enter');
    await paste({
      'text/plain': '时间\t内容\n10-27 起\t编译器：读 agicl',
      'text/html': '<meta charset="utf-8"><p><strong>有哪些 session</strong></p><table><thead><tr><th>时间</th><th>内容</th></tr></thead><tbody><tr><td>10-27 起</td><td><strong>编译器</strong>：读 <code>agicl</code> | x</td></tr></tbody></table>',
    });
    await until(() => read('Control group.md').includes('| 时间 | 内容 |\n| --- | --- |\n| 10-27 起 | **编译器**：读 `agicl` \\| x |'), 'table pasted as Markdown');
    assert.ok(read('Control group.md').includes('**有哪些 session**'));
    await wait(`$('${PAGE} table, ${PAGE} .note-table')`);
    // ⇧⌘V pastes the same clipboard as plain text.
    await caretAtEnd();
    await press('Enter');
    await js(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'plain\\tcells\\r\\nsecond\\tline', writeText: async () => {} } });
      $('${PAGE} .cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
    await until(() => read('Control group.md').includes('plain\tcells\nsecond\tline'), 'plain paste');
    assert.ok(!read('Control group.md').includes('| plain'));
    // The three kinds look different.
    await js(`$('${PAGE} .note-title').focus()`);
    const looks = await js(`return ['artifact', 'note', 'session'].map(k => { const n = document.body.appendChild(Object.assign(document.createElement('i'), { className: 'ref-row ref-' + k })); const v = getComputedStyle(n).getPropertyValue('--ref').trim(); n.remove(); return v; })`);
    assert.equal(new Set(looks).size, 3, looks.join());
    await shot('links');
    nativeTheme.themeSource = 'dark'; await shot('links-dark'); nativeTheme.themeSource = 'light';
    // Clicking goes there: the other note on this page, the session at its message.
    await js(`$('${PAGE} .ref-card.ref-note .ref-open').click()`);
    await wait(`$('${PAGE} .note-title').value === ${JSON.stringify(other)}`);
    await js(`${row('Control group')}.click()`);
    await wait(`$('${PAGE} .ref-inline.ref-session')`);
    await js(`$('${PAGE} .ref-inline.ref-session .ref-open').click()`);
    await wait(`$('#view-chat.active') && $('.session-row.selected[data-session="${task.id}"]') && $('#chat-timeline [data-key="e${seq}"]')`);
    await shot('link-message');
    // The message's own menu gives the same link.
    await js(`$('#chat-timeline [data-key="e${seq}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 }))`);
    assert.ok(await js("return all('.ws-menu button').some(b => b.textContent === 'Copy Link to Message')"));
    await press('Escape');
  }

  // A ``` gets its end with it, so that what is below does not turn into code meanwhile.
  async function checkFences() {
    const saved = await js(`return (await import('@codemirror/view')).EditorView.findFromDOM($('${PAGE} .cm-editor')).state.doc.toString()`);
    // `|` is where the cursor is.
    const put = marked => js(`const v = (await import('@codemirror/view')).EditorView.findFromDOM($('${PAGE} .cm-editor')), t = ${JSON.stringify(marked)}, at = t.indexOf('|');
      v.focus(); v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: t.replace('|', '') }, selection: { anchor: at } });`);
    const now = () => js(`const v = (await import('@codemirror/view')).EditorView.findFromDOM($('${PAGE} .cm-editor')), t = v.state.doc.toString(), at = v.state.selection.main.head;
      return t.slice(0, at) + '|' + t.slice(at);`);
    const code = () => js(`return all('${PAGE} .cm-line').filter(l => l.classList.contains('note-pre')).map(l => l.textContent)`);
    const backspace = () => press('Backspace', 'Backspace', 0, 8);
    const tick = async (n = 1) => { for (let i = 0; i < n; i++) await type('`'); };
    const is = async (expected, what) => assert.equal(await now(), expected, what);

    // The third backtick brings the end; the cursor waits for a language, and Enter goes inside.
    await put('before\n|\nafter\n# Still a heading');
    await tick(3);
    await is('before\n```|\n```\nafter\n# Still a heading', 'the end comes with the beginning');
    await wait(`$('${PAGE} .note-h1')?.textContent.includes('Still a heading')`);
    assert.deepEqual(await code(), ['```', '```'], 'what is below stays as it was');
    await type('js'); await press('Enter'); await type('let a = 1');
    await is('before\n```js\nlet a = 1|\n```\nafter\n# Still a heading');
    // Ending it by hand, out of habit, goes over the end that is there.
    await press('Enter'); await tick(3);
    await is('before\n```js\nlet a = 1\n```|\nafter\n# Still a heading', 'typed over, not doubled');

    // Taking the fence back takes the end with it. One undo of the pair does the same.
    await put('before\n|\nafter');
    await tick(3); await backspace();
    await is('before\n``|\nafter', 'an empty pair goes together');
    await sleep(700);   // a step of its own in the history
    await tick(1); await is('before\n```|\n```\nafter');
    await press('z', 'KeyZ', 4);
    await is('before\n``|\nafter', 'undone as one, no end left behind');
    // With a language behind it, Backspace is just Backspace.
    await put('```j|\n```\nafter'); await backspace(); await is('```|\n```\nafter'); await backspace(); await is('``|\nafter');
    // The end of one block above the beginning of another is not a pair.
    await put('```\na\n```|\n```\nb\n```'); await backspace(); await is('```\na\n``|\n```\nb\n```');

    // Ending a block that is open adds nothing, indented or not.
    await put('```js\nlet a = 1\n``|\nafter'); await tick(1); await is('```js\nlet a = 1\n```|\nafter', 'no second end');
    await put('```js\n  let a = 1\n  ``|\nafter'); await tick(1); await is('```js\n  let a = 1\n```|\nafter', 'the end is brought to the margin');
    // In a list item the end stays under the item's text: at the margin it would end nothing.
    await put('- item\n  ```js\n  let a = 1\n  ``|\n\nafter'); await tick(1); await is('- item\n  ```js\n  let a = 1\n  ```|\n\nafter', 'an end in a list item');
    await put('- item\n  ```js\n      let a = 1\n      ``|\n\nafter'); await tick(1); await is('- item\n  ```js\n      let a = 1\n  ```|\n\nafter', 'brought back to the item, not to the margin');
    await wait(`![...document.querySelectorAll('${PAGE} .cm-line')].some(l => l.textContent === 'after' && l.classList.contains('note-pre'))`);
    // A fence below without a beginning is given one, not left over.
    await put('``|\nlet a = 1\n```\nafter'); await tick(1); await is('```|\nlet a = 1\n```\nafter', 'pairs with the stray fence');
    // In the middle of a block that is whole, and inside a longer fence, a backtick is a backtick.
    await put('```\na\n``|\nb\n```'); await tick(1); await is('```\na\n```|\nb\n```');
    await put('````md\na\n``|\n````'); await tick(1); await is('````md\na\n```|\n````', 'part of what a longer fence holds');
    // Not alone on its line: left alone.
    await put('say ``|'); await tick(1); await is('say ```|');
    await put('``| tail'); await tick(1); await is('```| tail');
    await put('    ``|'); await tick(1); await is('    ```|', 'indented code is not a fence');

    // In a list and in a quote the end stands where the block does.
    await put('- item\n- ``|\n\nafter'); await tick(1); await is('- item\n- ```|\n  ```\n\nafter');
    await backspace(); await is('- item\n- ``|\n\nafter');
    await put('1. ``|'); await tick(1); await is('1. ```|\n   ```');
    await put('> quoted\n> ``|\n\nafter'); await tick(1); await is('> quoted\n> ```|\n> ```\n\nafter');
    await backspace(); await is('> quoted\n> ``|\n\nafter');
    await put('- item\n\n  ``|\n\nafter'); await tick(1); await is('- item\n\n  ```|\n  ```\n\nafter');

    await put(saved + '|');
    await until(() => read('读书 list.md') === saved, 'fences: put back');
  }

  // The notes folder cannot be written for a while (a disk taken out, a sync that stopped), then can again.
  // What was written meanwhile is said not to be saved, once, and is saved by itself when it can be.
  async function checkAway() {
    const id = await js(`const n = await api.notes.create(null, 'Away', null); const id = n?.id || n; await api.notes.write(id, 'first\\n', null); return id;`);
    await js("$('.rail-btn[data-view=\"notes\"]').click()");
    await wait(row('Away'));
    await js(`${row('Away')}.click()`);
    await wait(`$('${PAGE} .note-title').value === 'Away' && $('${PAGE} .cm-content')`);
    await js(`const v = (await import('@codemirror/view')).EditorView.findFromDOM($('${PAGE} .cm-editor')); v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } });`);
    const file = path.join(folder, 'Away.md');
    fs.chmodSync(folder, 0o555);
    try {
      await type('written while it could not be saved');
      await wait(`$('#toast.show')?.textContent.startsWith('Could not save “Away”')`);
      assert.equal(fs.readFileSync(file, 'utf8'), 'first\n');
      await type(' and more');
      await sleep(2600);
      assert.equal(fs.readFileSync(file, 'utf8'), 'first\n');
    } finally { fs.chmodSync(folder, 0o755); }
    // Nothing more is typed: it is saved all the same, and says so.
    for (let i = 0; i < 150 && fs.readFileSync(file, 'utf8') === 'first\n'; i++) await sleep(100);   // it tries again after some seconds
    assert.equal(fs.readFileSync(file, 'utf8'), 'first\nwritten while it could not be saved and more', 'saved by itself once the folder could be written');
    await wait(`$('#toast.show')?.textContent === '“Away” is saved now.'`);
    await js(`await api.notes.remove(${JSON.stringify(id)})`);
  }

  async function checkHeadingColors() {
    const text = [
      '# MSIC', '## 重要概念', '### Sonic 的 IR 分两层', '使用 **graph op** 和 `kernel op`。',
      '#### 常见的 graph op', '##### 数据移动', '###### `sonic.move` 示例', '',
      '一级标题', '===', '', '二级标题', '---', '', '```md', '# Plain code', '```',
    ].join('\n');
    fs.writeFileSync(path.join(folder, 'Sonic IR.md'), text);
    await wait(row('Sonic IR'));
    await js(`${row('Sonic IR')}.click()`);
    await wait("$('.notes-main .note-h6')");
    const colors = {
      light: ['#202841', '#50449e', '#086f70', '#355d86', '#505e74'],
      dark: ['#edf0ff', '#b6abfa', '#72d0c1', '#91bce6', '#b0bed2'],
    };
    async function check(scope, mode) {
      nativeTheme.themeSource = mode;
      await wait(`matchMedia('(prefers-color-scheme: ${mode})').matches`);
      const [title, h1, h2, h3, minor] = colors[mode];
      const actual = await js(`
        const app=$('#app'), saved=app.dataset.projectColor, pane=$('${scope}');
        const color = node => getComputedStyle(node).color;
        const variants=['', ...${JSON.stringify(Object.keys(require('../../src/project-colors.mjs').projectColors))}];
        return variants.map(key => {
          if(key) app.dataset.projectColor=key; else delete app.dataset.projectColor;
          const nodes=pane.querySelectorAll('.note-title, .note-h, .note-h1, .note-h2');
          const palette=Array.from(nodes, color);
          const plain=Array.from(pane.querySelectorAll('.note-strong, .note-code')).every(n=>color(n)===color(pane));
          if(saved) app.dataset.projectColor=saved; else delete app.dataset.projectColor;
          return {palette,plain};
        });`);
      const expected = [title,h1,h2,h3,minor,minor,minor,h1,h2].map(hex =>
        'rgb(' + hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(', ') + ')');
      for (const sample of actual) assert.deepEqual(sample, { palette: expected, plain: true });
    }
    await check(PAGE, 'light');
    await shot('headings-light');
    await check(PAGE, 'dark');
    await click('.notes-main [data-beside]');
    await wait(`$('${TAB} .note-h6')`);
    await check(TAB, 'dark');
    await shot('headings-dark');
    await check(TAB, 'light');
    assert.equal(read('Sonic IR.md'), text);
  }

  async function checkTables() {
    const sample = [
      '## 每周计划', '',
      '| 事项 | 状态 | 工时 |', '| :--- | :---: | ---: |',
      '| **资料整理** | 进行中 | 3 |',
      '| 设计 \\| 复核 | | 1.5 |',
      '| [项目说明](https://example.org) | `a\\|b` | 2 |',
      '', '用竖线分栏的纯文本 a | b', '',
      '```md', 'A | B', '--- | ---', '1 | 2', '```', '',
      '一 | 二 | 三 | 四 | 五 | 六 | 七 | 八 | 九 | 十',
      '---|---|---|---|---|---|---|---|---|---',
      '合计 | <img src=x> | ![](https://example.org/image.png) | **done**',
    ].join('\n');
    await press('n', 'KeyN', 4);
    await wait("document.activeElement === $('.notes-main .note-title')");
    await type('Tables'); await press('Enter');
    await until(() => files().includes('Tables.md'));
    const paste = text => js(`const data=new DataTransfer(); data.setData('text/plain',${JSON.stringify(text)});
      $('.notes-main .cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))`);
    await paste(sample);
    await wait("all('.notes-main .note-table').length === 2");
    await until(() => read('Tables.md') === sample, 'paste kept its Markdown');
    const grid = '.notes-main .note-table';
    const edit = selector => js(`$('${selector}').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`);
    const header = () => js(`return all('${grid} th').slice(0,3).map(c => [c.textContent,getComputedStyle(c).textAlign])`);
    assert.deepEqual(await header(), [['事项','left'],['状态','center'],['工时','right']]);
    assert.deepEqual(await js(`return all('${grid} td').slice(0,9).map(c => c.textContent)`),
      ['资料整理','进行中','3','设计 | 复核','','1.5','项目说明','a|b','2']);
    assert.equal(await js(`return $('${grid} .note-link').dataset.url`), 'https://example.org');
    assert.ok(await js(`return !!$('${grid} strong') && !!$('${grid} code') && !$('${grid} img')`));
    const fits = scope => js(`const p=$('${scope} .note-paper'), w=all('${scope} .note-table')[1];
      return !!w && w.scrollWidth>w.clientWidth && p.scrollWidth<=p.clientWidth+1 && w.offsetWidth<=p.clientWidth`);
    const size = win.getSize();
    win.setSize(900, 680);
    await wait('innerWidth === 900');
    await js("$('.notes-main .note-paper').scrollTop=0");
    await shot('tables-page');
    assert.ok(await fits(PAGE), 'wide table scrolls inside the note');
    // A cell is written in where it is: the table stays, and the cell shows its Markdown in a box.
    const box = `${grid} textarea.note-cell`;
    const cell = (r, c, t = 0) => `all('${grid}')[${t}].querySelectorAll('tr')[${r}].children[${c}]`;
    const tap = async target => {   // a click of the pointer, at the middle of what is given
      const { x, y } = await js(`const r = ${target}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }`);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      await sleep(60);
    };
    const boxIs = value => wait(`document.activeElement === $('${box}') && $('${box}').value === ${JSON.stringify(value)}`);
    const arrow = (key, code = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 }[key]) => press(key, key, 0, code);
    const textOnly = `!$('${box}') && document.activeElement === $('${PAGE} .cm-content') && all('${grid}').length === 2`;
    await tap(cell(1, 1));
    await boxIs('进行中');
    assert.ok(await js(`return $('${box}').closest('td') === ${cell(1, 1)} && all('${grid}').length === 2`));
    await shot('tables-editing');
    await js(`$('${box}').select()`);
    await cdp('Input.imeSetComposition', { text: 'yi wan', selectionStart: 6, selectionEnd: 6 });
    await sleep(600);
    assert.ok(!read('Tables.md').includes('yi'), 'the letters of an unfinished composition stay out of the note');
    await type('已完成');
    await press('Tab');
    await boxIs('3');
    assert.ok(await js(`return $('${box}').selectionStart === 0 && $('${box}').selectionEnd === 1`), 'Tab selects the next cell');
    await type('4');
    await press('Escape');
    await wait(textOnly);
    const edited = sample.replace('进行中 | 3', '已完成 | 4');
    await until(() => read('Tables.md') === edited, 'edit selected cells only');
    assert.deepEqual(await js(`return [${cell(1, 1)}.textContent, ${cell(1, 2)}.textContent]`), ['已完成', '4']);
    await tap(cell(2, 1));
    await boxIs('');
    await type('新增');
    await until(() => read('Tables.md') === edited.replace('复核 | |', '复核 | 新增 |'), 'an empty cell, written with a space each side');
    await press('z', 'KeyZ', 4);
    await until(() => read('Tables.md') === edited, 'undo cell edit');
    await boxIs('');
    // A click elsewhere in the note ends it; arrows cross the table's edges into its nearest cell and out.
    await tap(`all('${PAGE} .cm-line').find(l => l.textContent.startsWith('用竖线'))`);
    await wait(textOnly);
    await tap(cell(0, 0));
    await boxIs('事项');
    await arrow('ArrowDown');
    await boxIs('**资料整理**');
    await arrow('ArrowUp'); await boxIs('事项');
    await arrow('ArrowUp');
    await wait(textOnly);
    await arrow('ArrowDown');
    await boxIs('事项');
    await js(`const b = $('${box}'); b.setSelectionRange(2, 2)`);
    await arrow('ArrowRight');
    await boxIs('状态');
    assert.equal(await js(`return $('${box}').selectionStart`), 0);
    await arrow('ArrowLeft');
    await boxIs('事项');
    assert.equal(await js(`return $('${box}').selectionStart`), 2);
    // The menu of a cell adds and removes rows and columns, leaving the rest of each line as it was.
    const choose = async (target, label) => {
      await js(`${target}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))`);
      await wait(`all('.ws-menu button').some(b => b.textContent === ${JSON.stringify(label)})`);
      const labels = await js("return all('.ws-menu button').map(b => b.textContent)");
      await js(`all('.ws-menu button').find(b => b.textContent === ${JSON.stringify(label)}).click()`);
      return labels;
    };
    const lines = (from, to) => read('Tables.md').split('\n').slice(from, to);
    assert.deepEqual(await choose(cell(0, 0), 'Insert column right'), ['Insert row below', 'Insert column left', 'Insert column right', 'Delete column', 'Edit Markdown source']);
    await boxIs('');
    await type('负责人');
    await until(() => lines(2, 7).join('\n') === ['| 事项 | 负责人 | 状态 | 工时 |', '| :--- | --- | :---: | ---: |', '| **资料整理** |  | 已完成 | 4 |',
      '| 设计 \\| 复核 |  | | 1.5 |', '| [项目说明](https://example.org) |  | `a\\|b` | 2 |'].join('\n'), 'a column added');
    await choose(cell(0, 1), 'Delete column');
    await until(() => read('Tables.md') === edited, 'the column removed');
    await boxIs('状态');
    assert.deepEqual(await choose(cell(1, 0), 'Insert row below'), ['Insert row above', 'Insert row below', 'Insert column left', 'Insert column right', 'Delete row', 'Delete column', 'Edit Markdown source']);
    await boxIs('');
    await type('x');
    await until(() => lines(5, 6)[0] === '| x |  |  |', 'a row added');
    await choose(cell(2, 0), 'Delete row');
    await until(() => read('Tables.md') === edited, 'the row removed');
    // Columns copied from a spreadsheet fill the cells to the right and below, adding a row;
    // lines in one cell are kept apart with <br>. Each paste is one step to undo.
    const pasteIn = text => js(`const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(text)});
      $('${box}').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))`);
    await tap(cell(3, 1));
    await boxIs('`a|b`');
    await pasteIn('p\tq\nr\ts\n');
    await until(() => read('Tables.md') === edited.replace('| `a\\|b` | 2 |', '| p | q |\n|  | r | s |'), 'a block pasted');
    await boxIs('s');
    await press('z', 'KeyZ', 4);
    await until(() => read('Tables.md') === edited, 'undo the block');
    await boxIs('`a|b`');
    await js(`$('${box}').select()`);
    await pasteIn('l1\nl2');
    await until(() => read('Tables.md') === edited.replace('| `a\\|b` |', '| l1<br>l2 |'), 'lines in one cell');
    await press('z', 'KeyZ', 4);
    await until(() => read('Tables.md') === edited, 'undo the lines');
    // The source of the table, from the menu, and Escape back to the cell at the cursor.
    await choose(cell(1, 0), 'Edit Markdown source');
    await wait(`all('${grid}').length === 1 && document.activeElement === $('${PAGE} .cm-content') && getSelection().toString() === '**资料整理**'`);
    await press('Escape');
    await boxIs('**资料整理**');
    // A short row of the wide table gets the cell it lacks; the table ends the note, so Escape makes a line after it.
    await js(`all('${grid}')[1].querySelector('tbody td:last-child').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
    await boxIs('');
    assert.ok(await js(`const b = $('${box}').getBoundingClientRect(), w = all('${grid}')[1].getBoundingClientRect(); return b.left >= w.left && b.right <= w.right + 1`), 'the box is in sight');
    await type('z');
    await until(() => read('Tables.md') === edited.replace('| **done**', '| **done** | z'), 'a short row');
    await press('Escape');
    await until(() => read('Tables.md') === edited.replace('| **done**', '| **done** | z') + '\n', 'a line after the table');
    await wait(`!$('${box}') && document.activeElement === $('${PAGE} .cm-content')`);
    await press('z', 'KeyZ', 4); await press('z', 'KeyZ', 4);
    await until(() => read('Tables.md') === edited, 'undo the short row');
    await js("$('.notes-main .note-title').focus()");
    await click('.notes-main [data-beside]');
    await wait("$('#view-chat.active') && $('.ws-group.open .note-pane:not([hidden]) .note-table')");
    await wait(`all('${TAB} .note-table').length===2`);
    assert.ok(await fits(TAB), 'table also fits a project tab');
    const themes = ['', ...Object.keys(require('../../src/project-colors.mjs').projectColors)];
    for (const mode of ['light', 'dark']) {
      nativeTheme.themeSource = mode;
      await wait(`matchMedia('(prefers-color-scheme: ${mode})').matches`);
      const sizes = await js(`const app=$('#app'), original=app.dataset.projectColor;
        const result=${JSON.stringify(themes)}.map(key=>{
          if(key) app.dataset.projectColor=key; else delete app.dataset.projectColor;
          const th=$('${TAB} .note-table th'), table=$('${TAB} .note-table');
          return [table.offsetWidth,table.offsetHeight,getComputedStyle(th).color,getComputedStyle(th).backgroundColor];
        });
        if(original) app.dataset.projectColor=original; else delete app.dataset.projectColor;
        return result;`);
      for (const size of sizes) assert.deepEqual(size, sizes[0]);
      assert.notEqual(sizes[0][2], sizes[0][3]);
    }
    await shot('tables-tab-dark');
    nativeTheme.themeSource = 'light';
    win.setSize(...size);
    await press('2', 'Digit2', 4);
    await wait("$('#view-notes.active')");
    await press('n', 'KeyN', 4);
    await wait("document.activeElement === $('.notes-main .note-title')");
    await type('Inserted'); await press('Enter');
    await until(() => files().includes('Inserted.md'));
    await click('.notes-main [data-more]');
    await js("all('.ws-menu button').find(b => b.textContent==='Insert table').click()");
    await boxIs('Column 1');
    assert.ok(await js(`return $('${box}').selectionEnd - $('${box}').selectionStart === 8`), 'the first label selected');
    await type('Task'); await press('Tab'); await boxIs('Column 2'); await press('Tab', 'Tab', 8); await boxIs('Task'); await press('Tab'); await type('Owner');
    await press('Tab'); await type('Today'); await press('Tab'); await type('Jane');
    await press('Tab'); await type('Next'); await press('Tab'); await type('John');
    await press('Escape');
    await wait("!$('.notes-main textarea.note-cell') && all('.notes-main .note-table tbody tr').length===2");
    assert.deepEqual(await js("return all('.notes-main .note-table :is(td,th)').map(c=>c.textContent)"),
      ['Task','Owner','Today','Jane','Next','John']);
    await until(() => read('Inserted.md') === '| Task | Owner |\n| --- | --- |\n| Today | Jane |\n| Next | John |\n\n', 'the table as typed');
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload(); await loaded;
    await wait(`all('${TAB} .note-table').length === 2`);
    await click('[data-view=notes]');
    await wait(`all('${grid} tbody tr').length === 2`);
    await js(`${row('Tables')}.click()`);
    await wait(`all('${grid}').length === 2`);
    assert.equal(await js(`return all('${grid} td')[1].textContent`), '已完成');
    assert.equal(read('Tables.md'), edited);
  }

  async function run() {
    wc.debugger.attach('1.3');
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });   // the window itself never takes focus
    await wait("$('#composer textarea')");
    assert.deepEqual(await js("return all('.library-foot .rail-btn').map(b => b.textContent.trim())"), ['Notes', 'Artifacts', 'Live', 'Settings']);

    // ---------- the page ----------
    await press('2', 'Digit2', 4);
    await wait("$('#view-notes.active') && !$('.notes-empty').hidden");
    await click('.notes-empty [data-new]');
    await wait(`document.activeElement === $('${PAGE} .note-title')`);
    assert.equal(await js(`return $('${PAGE} .note-title').placeholder`), 'Untitled');
    await type('读书 list');
    assert.ok(await js("return !$('.note-tabs').hidden && !!$('.note-tab.active:not(.temporary)')"));
    await press('Enter');
    await until(() => files().join() === '读书 list.md');
    await type('# Heading'); await press('Enter');
    await type('plain **bold** text'); await press('Enter');
    await type('* [ ] 第一条');
    await press('Enter');
    // Half-typed Chinese in a to-do, then Enter for the next one.
    await cdp('Input.imeSetComposition', { text: 'di er tiao', selectionStart: 10, selectionEnd: 10 });
    await sleep(120);
    await type('第二条'); await press('Enter'); await press('Enter');
    const text = '# Heading\nplain **bold** text\n* [ ] 第一条\n* [ ] 第二条\n';
    await until(() => read('读书 list.md').trimEnd() === text.trimEnd(), 'saved as written: ' + JSON.stringify(read('读书 list.md')));
    assert.deepEqual((await lines(PAGE)).slice(0, 4), ['Heading', 'plain bold text', ' 第一条', ' 第二条']);
    await wait(`${row('读书 list')}.title.includes('2 to do')`);
    assert.equal(await js(`return ${row('读书 list')}.textContent.includes('Heading')`), false);
    // The count remains available on hover without taking up a line.
    await js(`$('${PAGE} .note-box').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
    await until(() => read('读书 list.md').includes('* [x] 第一条\n* [ ] 第二条'));
    await wait(`${row('读书 list')}.title.includes('1 to do') && $('${PAGE} .note-done')`);
    await press('z', 'KeyZ', 4);
    await until(() => read('读书 list.md').includes('* [ ] 第一条'), 'undo');

    // Code, colored once its language is there, and a pasted picture.
    await type('```python'); await press('Enter'); await type('def route(x):'); await press('Enter'); await type('return 1'); await press('Enter'); for (const c of '```') await type(c); await press('Enter'); await type('end'); await press('Enter');
    await until(() => /```python\ndef route\(x\):\n {2,4}return 1\n```\nend\n/.test(read('读书 list.md')), 'code block: ' + JSON.stringify(read('读书 list.md')));
    await wait(`$('${PAGE} .note-pre .hl-key')?.textContent === 'def' && $('${PAGE} .note-lang')`);
    await checkFences();
    await js(`const c = document.createElement('canvas'); c.width = 240; c.height = 90; const g = c.getContext('2d'); g.fillStyle = '#a386ea'; g.fillRect(0, 0, 240, 90);
      const blob = await new Promise(r => c.toBlob(r)); const data = new DataTransfer(); data.items.add(new File([blob], 'x.png', { type: 'image/png' }));
      $('${PAGE} .cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));`);
    await wait(`$('${PAGE} .note-picture img')?.naturalWidth === 240`);
    await checkPageWidths();
    assert.match(read('读书 list.md') + '![](assets/image-', /!\[\]\(assets\/image-/);
    assert.equal(fs.readdirSync(path.join(folder, 'assets')).length, 1);
    nativeTheme.themeSource = 'light';
    await checkPin(PAGE, false);
    await click(PAGE + ' [data-pin]');
    await checkPin(PAGE, true);
    await shot('1-page');
    // Exercise the generic icon-button hover rule without moving the user's pointer.
    await cdp('DOM.enable');
    await cdp('CSS.enable');
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: PAGE + ' [data-pin]' });
    await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
    nativeTheme.themeSource = 'dark'; await shot('2-page-dark');
    await checkPin(PAGE, true);
    await cdp('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
    await click(PAGE + ' [data-pin]');
    await checkPin(PAGE, false);
    nativeTheme.themeSource = 'light';

    // An untouched new note is gone when you turn away, one with words is not.
    await press('n', 'KeyN', 4);
    await wait(`${row('Untitled')} && document.activeElement === $('${PAGE} .note-title')`);
    await js(`${row('读书 list')}.click()`);
    await wait(`!${row('Untitled')}`);
    assert.deepEqual(files(), ['读书 list.md']);

    // Other programs: a new file, a rename and an edit, without losing the place.
    fs.writeFileSync(path.join(folder, 'From outside.md'), 'Ablation plan\n');
    await wait(row('From outside'));
    fs.writeFileSync(path.join(folder, '读书 list.md'), 'Added above\n' + read('读书 list.md'));
    await wait(`$('${PAGE} .cm-line').textContent === 'Added above'`);
    fs.renameSync(path.join(folder, '读书 list.md'), path.join(folder, '读书.md'));
    await wait(`$('${PAGE} .note-title').value === '读书'`);
    await js("const s = $('.notes-side input'); s.value = 'ablation'; s.dispatchEvent(new Event('input'))");
    await wait("all('.note-row').length === 1 && all('.note-row b')[0].textContent === 'From outside'");
    await js("const s = $('.notes-side input'); s.value = ''; s.dispatchEvent(new Event('input'))");
    await wait("all('.note-row').length === 2");

    // ⌘2 again: back to where you were.
    await press('2', 'Digit2', 4);
    await wait("$('#view-chat.active')");

    // ---------- tabs in a project ----------
    await js(`await api.projects.save({ name: 'AWS Sonic IR', cwd: ${JSON.stringify(project)}, pinned: true })`);
    wc.reload();
    await sleep(600);
    await wait("$('.project-toggle')");
    await click('.project-toggle');
    await wait("$('.project-page')");
    await click('#primary-group [data-ws=new]');
    await wait("$('.add-menu')");
    assert.deepEqual(await js("return all('.add-menu button').map(b => b.querySelector('span').textContent)"), ['New session', 'Terminal', 'Note']);
    assert.equal(await js("return document.activeElement.dataset.add"), 'session', 'Enter takes the first');
    assert.equal(await js("return $('[data-add=terminal] small').textContent"), 'MoE project');
    await shot('3-menu');
    await click('[data-add=note]');
    await wait(`document.activeElement === $('${TAB} .note-title') && $('.ws-tab.active .ws-pick').textContent === 'Untitled'`);
    await press('Enter');
    await type('Try without communication');
    await until(() => files().includes('Untitled.md') && read('Untitled.md') === 'Try without communication');
    await js(`const t = $('${TAB} .note-title'); t.focus(); t.value = 'Control group'; t.blur()`);
    await wait("$('.ws-tab.active .ws-pick').textContent === 'Control group'");
    assert.equal(await js(`return $('${TAB} .note-project').textContent`), 'AWS Sonic IR');
    await checkLink();
    await click(TAB + ' [data-pin]');
    await checkPin(TAB, true);

    // A terminal beside it, in the project's folder.
    await add('terminal');
    await wait("$('.term-holder:not([hidden]) .xterm-rows')");
    await js("const [t] = await api.terms.list(); api.terms.write(t.id, 'pwd; echo in-$((20 + 3))\\n')");
    await wait("$('.term-holder:not([hidden]) .xterm-rows').textContent.includes('in-23')");
    assert.ok(await js("return $('.term-holder:not([hidden]) .xterm-rows').textContent.replace(/\\s/g, '').includes('MoEproject')"));
    await wait("$('.session-row.selected .session-title')?.textContent.includes('MoE project')");
    await click('#primary-group [data-ws=split]');
    await wait("$('#side.open .term-holder:not([hidden]) .xterm-rows') && $('#primary-group .project-page')");
    await js("all('#primary-group .ws-tab').find(t => t.textContent.trim() === 'Control group').querySelector('.ws-pick').click()");
    await wait("$('#primary-group .note-pane:not([hidden])')");
    await js("const t = $('#primary-group .note-text .cm-content'); t.focus()");
    await checkNoteWidth(TAB, 26);
    await shot('4-split');

    // The same note on the page and in the tab is one document.
    await press('2', 'Digit2', 4);
    await wait(row('Control group'));
    await js(`${row('Control group')}.click()`);
    await wait(`$('${PAGE} .cm-line')?.textContent === 'Try without communication'`);
    await checkPin(PAGE, true);
    await click(PAGE + ' [data-pin]');
    await checkPin(PAGE, false);
    await js(`$('${PAGE} .cm-content').focus()`);
    await js("const s = getSelection(); s.selectAllChildren($('.notes-main .cm-line')); s.collapseToEnd()"); await sleep(80);
    await type('!');
    await press('2', 'Digit2', 4);
    await wait(`$('${TAB} .cm-line').textContent === 'Try without communication!'`);
    await checkPin(TAB, false);
    await until(() => read('Control group.md') === 'Try without communication!');

    // Reload: both tabs are there again, the terminal with what it said.
    wc.reload(); await sleep(600);
    await wait("all('.ws-tab .ws-pick').some(b => b.textContent === 'Control group') && $('#side .term-holder:not([hidden]) .xterm-rows')?.textContent.includes('in-23')");

    // The project's page lists the notes started in it, not the others.
    await click('.project-toggle'); await add('session');
    await wait("$('.project-page [data-do=notes]')");
    await click('.project-page [data-do=notes]');
    assert.deepEqual(await js("return all('.project-page [data-do=note] .page-title').map(n => n.textContent)"), ['Control group']);
    await shot('5-project');

    // A session works in its own folder: a terminal opened from it starts there.
    const own = path.join(dir, 'elsewhere'); fs.mkdirSync(own);
    const task = await js(`return api.tasks.create({ title: 'Own folder', prompt: 'hello', cwd: ${JSON.stringify(own)}, agent: 'claude', autonomy: 'read' })`);
    await wait(`$('[data-session="${task.id}"]')`);
    await click(`[data-session="${task.id}"] .session-open`);
    await wait("$('#chat-timeline .ev.text') && !$('#chat-timeline .working')");
    await click('.ws-group.focused [data-ws=new]');
    await wait("$('[data-add=terminal]')");
    assert.equal(await js("return $('[data-add=terminal] small').textContent"), 'elsewhere');
    await click('[data-add=terminal]');
    await wait("$('.ws-tab.active .ws-pick').textContent === 'elsewhere'");
    await sleep(400);

    // Closing its tab ends a terminal at its prompt, and asks while a command runs.
    const count = () => js('return (await api.terms.list()).length');
    const before = await count();
    await js("const t = (await api.terms.list()).at(-1); api.terms.write(t.id, \"/bin/sh -c 'sleep 30; true'\\n\")");
    await sleep(500);
    await click('.ws-tab.active .ws-x');
    await wait("$('.modal-back')");
    await click('.modal-back [data-x]');
    assert.equal(await count(), before);
    await js("const t = (await api.terms.list()).at(-1); api.terms.write(t.id, '\\x03')"); await sleep(400);
    await click('.ws-tab.active .ws-x');
    for (let i = 0; i < 40 && await count() === before; i++) await sleep(50);
    assert.equal(await count(), before - 1);

    // Beside a chat from the page, and the Trash closes its tab.
    await press('2', 'Digit2', 4);
    await wait(row('From outside'));
    await js(`${row('From outside')}.click()`);
    await wait(`$('${PAGE} .note-title').value === 'From outside'`);
    await click('[data-beside]');
    await wait("$('#view-chat.active') && $('#side.open .note-pane:not([hidden]) .note-title')?.value === 'From outside' && $('#primary-group #chat-timeline')");
    await shot('6-beside');
    await click('#side .note-pane [data-more]');
    await js("all('.ws-menu button').find(b => b.textContent === 'Move to Trash').click()");
    await wait("!all('.ws-tab .ws-pick').some(b => b.textContent === 'From outside')");
    assert.deepEqual(trashed, ['From outside.md']);

    // Words typed just before the window goes away are saved.
    await press('2', 'Digit2', 4);
    await js(`${row('Control group')}.click()`);
    await wait(`$('${PAGE} .note-title').value === 'Control group'`);
    await js(`$('${PAGE} .cm-content').focus(); const s = getSelection(); s.selectAllChildren($('.notes-main .cm-line')); s.collapseToEnd()`); await sleep(80);
    await type(' last words');
    wc.reload();
    await until(() => read('Control group.md').endsWith('last words'), 'flushed');
    await checkGroups();
    await checkNoteTabs();
    await checkTables();
    await checkHeadingColors();
    await checkLinks(task, own);
    await checkAway();
    // Let the test shell's native exit callback finish before Electron tears down Node.
    await js("for (const t of await api.terms.list()) if (!t.exited) api.terms.write(t.id, 'exit\\n')");
    await wait("(await api.terms.list()).every(t => t.exited)");
    assert.deepEqual(errors, []);
    console.log('Notes, groups, 30/42px rows, project colors, tab markers, preview and kept tabs, terminals, outside edits, pictures, Chinese input and recovery passed.');
  }
  wc.once('did-finish-load', () => run().then(() => app.exit(0), async err => { console.error(err); console.error('PAGE', errors); await shot('failure').catch(() => {}); app.exit(1); }));
});
require('../../src/main/main');
