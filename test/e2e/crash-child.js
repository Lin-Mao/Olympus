// Used by crash.js. Olympus at work, to be killed at any moment: conversations, notes and drafts being written.
process.env.OLYMPUS_BACKGROUND = '1';
const { app } = require('electron');
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '../..');
const data = process.argv.find((a) => a.startsWith('--data='))?.slice(7);
app.setPath('userData', data);
Object.assign(process.env, { OLYMPUS_SESSION_FACTORY: path.join(root, 'test/fixtures/fake-session.js'), CLAUDE_CONFIG_DIR: path.join(data, '..', 'claude'), CODEX_HOME: path.join(data, '..', 'codex') });
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const { LiveMonitor, Traffic } = require(root + '/src/main/live');
LiveMonitor.prototype.discover = async () => {}; Traffic.prototype.start = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.once('browser-window-created', (_e, win) => {
  const wc = win.webContents; wc.setBackgroundThrottling(false);
  const js = (code) => wc.executeJavaScript(`(async () => { const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], api = window.olympus; ${code} })()`).catch(() => null);
  wc.once('did-finish-load', async () => {
    for (let i = 0; i < 100 && !await js(`return !!$('#new-session')`); i++) await sleep(50);
    process.stdout.write('READY\n');
    const { created } = require(root + '/test/fixtures/fake-session');
    for (let round = 0; ; round++) {
      const list = (await js(`return (await api.tasks.list()).map(t => [t.id, t.status])`)) || [];
      if (list.length < 6) await js(`await api.tasks.create({ prompt: 'long reply ${round}', agent: 'claude', autonomy: 'read' })`);
      for (const [id, status] of list.slice(0, 6)) {
        if (!['queued', 'running', 'waiting', 'stopping'].includes(status)) await js(`await api.tasks.send(${JSON.stringify(id)}, ${JSON.stringify(['long text', 'work on it', 'files now', 'docs too', 'plain'][round % 5] + ' ' + round)}, [])`);
        else if (Math.random() < 0.3) await js(`await api.drafts.write(${JSON.stringify(id)}, { parts: [], tail: 'draft ${round}', attachments: [] })`);
      }
      for (const s of created) if (s.next && Math.random() < 0.5) s.next();
      const notes = (await js(`return (await api.notes.list()).map(n => n.id)`)) || [];
      if (notes.length < 4) await js(`await api.notes.create(null, 'Note ${round}', null)`);
      for (const id of notes) { const r = await js(`return await api.notes.read(${JSON.stringify(id)})`); if (r) await js(`await api.notes.write(${JSON.stringify(id)}, ${JSON.stringify('text '.repeat(200) + round)}, ${JSON.stringify(r.hash)})`); }
      await js(`await api.settings.set({ idleMinutes: ${30 + (round % 5)} })`);
      await sleep(30);
    }
  });
});
require(root + '/src/main/main');
