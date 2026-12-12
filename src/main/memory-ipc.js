const { dialog } = require('electron');
const fs = require('node:fs');
const { MemoryReviewer } = require('./memory-review');
const { propose, fields } = require('./memory');

function registerMemory({ tasks, models, getEnv, resolveAgents, handle, send, getWindow }) {
  const store = tasks.memory;
  const reviewer = new MemoryReviewer({ tasks, models, getEnv, resolveAgents });
  store.on('change', scope => send('memory:changed', scope));
  tasks.on('remembered', (id, result) => send('memory:saved', id, result));
  handle('memory:list', scope => store.list(scope));
  handle('memory:pendingCounts', () => store.pendingCounts());
  handle('memory:affected', id => store.affectedBy(id));
  handle('memory:change', (scope, stamp, action) => {
    if (action.source) {
      const t = tasks.must(action.source.task);
      if (scope !== 'user' && scope !== t.projectId) throw Error('Project changed. Select the source again.');
      const seq = action.source.seq;
      if (seq && !tasks.events(t.id).some(e => e.seq === seq && ['user', 'text', 'result'].includes(e.kind)))
        throw Error('Missing source message.');
      action.source = { task: t.id, seq: seq || null, agent: t.agent, at: Date.now() };
    }
    return store.mutate(scope, stamp, action);
  });
  handle('memory:preview', (target, text, picks) => {
    const task = target.id ? tasks.must(target.id) : { agent: target.agent, projectId: target.projectId || null };
    if (!['claude', 'codex'].includes(task.agent)) throw Error('Choose an agent.');
    return tasks.previewMemory(task, text, picks);
  });
  handle('memory:review', (scope, stamp) => reviewer.review(scope, stamp));
  handle('memory:export', async scope => {
    const res = await dialog.showSaveDialog(getWindow(), {
      title: 'Export active memories without history or source conversations',
      defaultPath: scope === 'user' ? 'Personal memories.md' : 'Project memories.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled) return false;
    const rows = store.read(scope).items.filter(m => !m.arch);
    const md = rows.map(m => '## ' + m.heading + '\n\n' + m.content.replace(/^(\\*)## /gm, '\\$1## ')).join('\n\n');
    if (!md) throw Error('No active memories to export.');
    if (res.filePath.startsWith(store.root + '/')) throw Error('Export outside the active memory directory.');
    fs.writeFileSync(res.filePath, '# Olympus memories\n\n' + md + '\n', { mode: 0o600 });
    return true;
  });
  handle('memory:import', async (scope, stamp) => {
    const res = await dialog.showOpenDialog(getWindow(), {
      title: 'Import Markdown into review',
      properties: ['openFile'],
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled) return null;
    const file = res.filePaths[0];
    if (fs.statSync(file).size > 256 * 1024) throw Error('Select up to 256 KB of Markdown.');
    const raw = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    const rows = raw
      .split(/^## /m)
      .slice(1)
      .map(s => {
        const [heading, ...body] = s.split('\n');
        return fields({
          heading,
          content: body.join('\n').replace(/^\\(\\*)## /gm, '$1## '),
          core: false,
          type: 'file',
          allowed: tasks.settings.get().defaultAgent === 'codex' ? 'Codex' : 'Claude',
        });
      });
    if (!rows.length) throw Error('Use a Markdown file with a ## heading for each memory.');
    store.edit(scope, stamp, doc => {
      for (const row of rows) {
        if (doc.items.some(m => m.content === row.content)) continue;
        const match = doc.items.find(m => !m.arch && m.heading === row.heading);
        if (match) Object.assign(row, { core: match.core, allowed: match.allowed, type: match.type });
        propose(doc, row, match ? [match.id] : [], [], 'Imported Markdown. Review content and provider access before accepting.');
      }
    });
    return store.list(scope);
  });
  return reviewer;
}
module.exports = { registerMemory };
