// Random sequences of what a person does with tabs: open, start, pin, move, close and select, in any
// order. After every step the layout must still make sense. A failure prints the seed and the steps.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUNS = Number(process.env.FUZZ_RUNS || 400);
const STEPS = Number(process.env.FUZZ_STEPS || 60);

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

function check(w, chatKey) {
  const where = JSON.stringify({ active: w.active, focused: w.focused, zoom: w.zoom, chat: w.chat, tabs: w.tabs.map(t => [t.key, t.group, t.owner || '', t.pinned ? 'p' : '', t.borrowed ? 'b' : '', t.temporary ? 't' : '']) });
  for (const t of w.tabs) {
    assert.ok(t.group === 0 || t.group === 1, `tab ${t.key} in group ${t.group}: ${where}`);
    if (!t.chat && !t.term && !t.note) assert.ok(t.owner, `document ${t.key} without an owner: ${where}`);
  }
  // A tab is found by its key, once for each chat it belongs to.
  const seen = new Set();
  for (const t of w.tabs) {
    const id = `${t.key}|${t.owner || ''}`;
    assert.ok(!seen.has(id), `two tabs ${id}: ${where}`);
    seen.add(id);
  }
  // At most one tab per chat, and none for 'new' twice.
  assert.ok(w.tabs.filter(t => t.chat).length === new Set(w.tabs.filter(t => t.chat).map(t => t.chat)).size, `a chat in two tabs: ${where}`);
  for (const i of [0, 1]) {
    if (w.active[i] == null) continue;
    const t = w.current(i);
    assert.ok(t, `active[${i}] = ${w.active[i]} is not a visible tab: ${where}`);
    assert.equal(t.group, i, `active[${i}] is in the other group: ${where}`);
  }
  assert.ok(w.focused === 0 || w.focused === 1, `focused ${w.focused}`);
  if (w.active[w.focused] == null) assert.ok(w.active[1 - w.focused] == null, `focus on an empty group while the other shows something: ${where}`);
  if (w.zoom != null) {
    assert.ok(w.zoom === 0 || w.zoom === 1, `zoom ${w.zoom}`);
    assert.ok(w.active.every(Boolean), `zoomed with an empty group: ${where}`);
  }
  assert.ok(w.closed.length <= 20 && w.replaced.length <= 8, 'remembered tabs are bounded');
  // The chat being shown, when it has a tab, is the one in front in its group unless a peer chat is.
  const chatTab = w.tab(chatKey(w.chat));
  if (chatTab && w.current(chatTab.group)?.chat && w.current(chatTab.group) !== chatTab) {
    // Another chat is in front in the same group: then the current chat must be in front in the other group.
    assert.ok(w.current(1 - chatTab.group) === chatTab, `chat ${w.chat} is shown nowhere though another chat is in front: ${where}`);
  }
  // The document selections of a chat point at its own tabs.
  for (const [owner, view] of Object.entries(w.views)) {
    for (const i of [0, 1]) {
      const key = view.selected[i];
      if (!key) continue;
      const t = w.tabs.find(x => x.key === key && (!x.owner || x.owner === owner));
      if (t) assert.equal(t.group, i, `view of ${owner} selects ${key} in group ${i}, but it is in ${t.group}: ${where}`);
    }
  }
  JSON.parse(JSON.stringify({ tabs: w.tabs, active: w.active, views: w.views }));   // saved to localStorage
}

test('random tab sequences keep a consistent workspace', async () => {
  const { Workspace, chatKey, fileKey } = await import('../src/renderer/workspace-state.mjs');
  const docs = ['a.md', 'b.pdf', 'c.html', 'd.csv', '__inline/x.svg'].map(rel => ({ rel, cwd: '/p', scope: 'project-1', kind: 'file' }));
  let failures = 0;
  for (let run = 0; run < RUNS; run++) {
    const seed = 1000 + run;
    const r = rng(seed);
    const pick = a => a[Math.floor(r() * a.length)];
    const w = new Workspace({});
    const previewMode = r() < 0.5 ? 'beside' : 'tab';
    let chats = ['new'];
    let next = 1;
    const log = [];
    try {
      for (let step = 0; step < STEPS; step++) {
        const op = pick(['openChat', 'openChat', 'start', 'openFile', 'openFile', 'openFile', 'pin', 'close', 'close', 'move', 'activate', 'note', 'term']);
        // Only what is on screen can be clicked, dragged or closed: the two tab bars.
        const shown = [...w.bar(0), ...w.bar(1)];
        const tab = shown.length ? pick(shown) : null;
        switch (op) {
          case 'openChat': {
            const id = pick(chats);
            const group = r() < 0.3 ? (r() < 0.5 ? 0 : 1) : undefined;
            log.push(`openChat(${id}, ${group})`); w.openChat(id, group); break;
          }
          case 'start': {
            const id = 's' + next++;
            log.push(`started(${id})`);
            if (w.started(id)) chats.push(id);
            if (!chats.includes('new')) chats.push('new');
            break;
          }
          case 'openFile': {
            const d = pick(docs);
            // As workspace.js asks: a file the agent wrote opens on its own (auto) beside the chat, or as a tab.
            const auto = r() < 0.25;
            const opts = { group: r() < 0.5 ? 0 : 1, temporary: r() < 0.4, auto, background: auto };
            log.push(`openFile(${d.rel}, ${JSON.stringify(opts)}, ${previewMode})`);
            const t = w.openFile({ ...d, key: fileKey(d.cwd, d.rel, 'chat-' + w.chat) }, opts);
            if (auto && t && previewMode !== 'tab') w.activate(t, false);
            break;
          }
          case 'note': { const id = 'n' + Math.floor(r() * 3); if (!w.tab('note:' + id)) { log.push(`note(${id})`); w.tabs.push({ key: 'note:' + id, note: id, group: r() < 0.5 ? 0 : 1 }); w.activate(w.tabs.at(-1)); } break; }
          case 'term': { const id = 't' + Math.floor(r() * 2); if (!w.tab('term:' + id)) { log.push(`term(${id})`); w.tabs.push({ key: 'term:' + id, term: id, group: r() < 0.5 ? 0 : 1 }); w.activate(w.tabs.at(-1)); } break; }
          case 'pin': if (tab && !tab.chat && !tab.term && !tab.note) { log.push(`pin(${tab.key}@${tab.owner})`); w.pin(tab); } break;
          case 'close': if (tab) { log.push(`close(${tab.key}@${tab.owner || ''})`); w.close(tab); } break;
          case 'move': if (tab) { const before = r() < 0.5 && shown.length ? pick(shown) : undefined; const g = r() < 0.5 ? 0 : 1; log.push(`move(${tab.key}@${tab.owner || ''}, ${g}, ${before?.key})`); w.move(tab, g, before); } break;
          case 'activate': if (tab) { log.push(`activate(${tab.key}@${tab.owner || ''})`); w.activate(tab); } break;
        }
        check(w, chatKey);
      }
    } catch (err) {
      failures++;
      if (failures <= 3) console.log(`seed ${seed}\n  ${log.join('\n  ')}\n  -> ${err.message}`);
    }
  }
  assert.equal(failures, 0, `${failures} of ${RUNS} sequences broke the layout`);
});
