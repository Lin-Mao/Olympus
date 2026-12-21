// Isolated profiles, two unrelated projects and a note. No personal data, model or system clipboard.
require('../fixtures/temp-cleanup');
process.env.OLYMPUS_BACKGROUND = '1';
const { app, nativeTheme } = require('electron');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { LiveMonitor, Traffic } = require('../../src/main/live');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-artifact-links-'));
const work = path.join(dir, 'work');
const out = process.argv.find(a => a.startsWith('--out='))?.slice(6) || path.join(os.tmpdir(), 'olympus-out', 'artifact-links');
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', dir);
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.resolve(__dirname, '../fixtures/fake-session.js'),
  CLAUDE_CONFIG_DIR: path.join(dir,'claude'), CODEX_HOME: path.join(dir,'codex') });
fs.writeFileSync(path.join(dir,'settings.json'), JSON.stringify({ notifications:false, taskRoot:work, sessionCards:false,
  usageCheckMinutes:0, claudeUsagePolling:false, claudePath:path.join(__dirname,'bin/claude'), codexPath:path.join(__dirname,'bin/codex') }));
const projects = ['Research','Audio'].map((name,i) => ({ name, cwd:path.join(dir,name), id:randomUUID(), pinned:true, color:i?'blue':'sage' }));
for (const p of projects) fs.mkdirSync(p.cwd);
fs.writeFileSync(path.join(dir,'projects.json'), JSON.stringify(projects));
const target = path.join(projects[1].cwd,'Latency.md');
fs.writeFileSync(target,'# Latency\n\nFirst run');
fs.writeFileSync(path.join(projects[0].cwd,'Summary.md'),'# Summary');
LiveMonitor.prototype.discover = async () => {};
Traffic.prototype.start = () => {};

app.once('browser-window-created', (_event,win) => {
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  const errors=[];
  wc.on('console-message', e => { if(e.level==='error') errors.push(e.message); });
  const js = body => wc.executeJavaScript(`(async()=>{const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],api=window.olympus;${body}})()`);
  async function wait(condition) {
    for(let i=0;i<130;i++) { if(await js('return !!('+condition+')')) return; await sleep(60); }
    throw Error('Timeout: '+condition);
  }
  const click = async sel => { await wait(`$(${JSON.stringify(sel)})`); await js(`$(${JSON.stringify(sel)}).click()`); };
  // A window resized a moment ago can refuse one capture. That says nothing about the app.
  const shot = async name => {
    for (let i = 0; ; i++) {
      await sleep(180);
      try { fs.writeFileSync(path.join(out,name+'.png'),(await wc.capturePage()).toPNG()); return; }
      catch (err) { if (i >= 5) throw err; }
    }
  };
  const pick = async () => {
    await click('.notes-main [data-more]');
    await js("all('.ws-menu button').find(b=>b.textContent==='Insert Artifact…').click()");
    await wait("$('.art-picker .art-select')");
  };
  async function run() {
    await wait("$('#composer textarea')");
    const [a,b] = projects;
    await js(`await api.artifacts.add('project-${a.id}','Summary.md',null)`);
    const id = await js(`return api.artifacts.add('project-${b.id}','Latency.md',null)`);
    fs.writeFileSync(target, '# Latency\n\nSecond run');
    const note = await js(`return api.notes.create('${a.id}', 'Reading list')`);
    await click('[data-view=artifacts]');
    await wait("all('#view-artifacts .art-select').length===2");
    await js("const f=$('#view-artifacts input');f.value='LATENCY';f.dispatchEvent(new Event('input'))");
    assert.equal(await js("return all('#view-artifacts .art-select').length"),1);
    await click('#view-artifacts .art-select');
    await wait("$('#artifact-pv-iframe:not(.loading)') && all('.art-reader [data-ver]').length===2");
    await click('.art-reader [data-menu=versions]');
    await click('.art-reader [data-ver="1"]');
    await wait("$('#artifact-pv-iframe:not(.loading)')?.src.includes('v=1')");
    await shot('library');
    // Capture only the simulated copy event, never change the real clipboard.
    await js("Object.defineProperty(navigator.clipboard,'writeText',{value:async s=>{window.copied=s}})");
    await click('.art-reader [data-copy-link]');
    assert.equal(await js('return window.copied'), 'olympus://artifact/'+id);
    await click('[data-view=notes]');
    await wait("$('.notes-main .note-title')?.value==='Reading list'");
    await pick();
    assert.equal(await js("return $('.art-picker select').value"),a.id);
    assert.equal(await js("return all('.art-picker .art-select').length"),1);
    await js("const p=$('.art-picker select');p.value='';p.dispatchEvent(new Event('change'))");
    await click(`.art-picker [data-art-id="${id}"] .art-select`);
    await wait("$('.ref-card .ref-open')?.textContent.includes('Latency.md')");
    await wait(`(await api.notes.read('${note}')).text.includes('${id}')`);
    const md = await js(`return (await api.notes.read('${note}')).text`);
    assert.doesNotMatch(md,/Audio|Latency|First run|Second run/);
    await click('.ref-card .ref-open');
    await wait("$('.notes-main #artifact-pv-iframe:not(.loading)')");
    assert.ok(!await js("return $('#artifact-pv-iframe').src.includes('v=1')"));
    await shot('beside-note');
    await click('.art-reader [data-close]');
    await click('.ref-unlink');
    await wait(`!(await api.notes.read('${note}')).text.includes('${id}')`);
    assert.equal((await js("return api.artifacts.list()")).length,2);
    await js("const d=new DataTransfer();d.setData('text/plain',window.copied);$('.notes-main .cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,cancelable:true,bubbles:true}))");
    await wait("$('.ref-card')");
    await pick();
    await js(`const d=new DataTransfer(),paper=$('.notes-main .note-paper');
      $('.art-picker .art-select').dispatchEvent(new DragEvent('dragstart',{dataTransfer:d,bubbles:true}));
      paper.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));`);
    await wait("all('.notes-main .ref-card').length===2");
    const loaded = new Promise(done=>wc.once('did-finish-load',done));
    wc.reload(); await loaded; await wait("$('#composer textarea')");
    await click('[data-view=notes]');
    await wait("all('.notes-main .ref-card').length===2");
    nativeTheme.themeSource='dark';
    win.setSize(950,690);
    fs.unlinkSync(target);
    await click(`[data-ref="${id}"] .ref-open`);
    await wait("$('#artifact-pv-iframe:not(.loading)')?.src.includes('v=2')");
    await shot('saved-version');
    await js(`await api.artifacts.remove('${id}')`);
    await wait(`$('[data-ref="${id}"] .ref-open:disabled') && !$('.art-reader')`);
    assert.deepEqual(errors,[]);
    console.log('Artifact search, versions, note links, drop, reload, saved copies and unlink passed');
  }
  wc.once('did-finish-load',()=>run().then(()=>app.exit(0),async e=>{console.error(e,errors);await shot('failure');app.exit(1)}));
});
require('../../src/main/main');
