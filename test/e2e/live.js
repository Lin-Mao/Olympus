// The Live view: an Agora conversation waiting for approval and a CLI session started elsewhere.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function testLive({ js, waitFor, shot, projCwd }) {
  const row = (text) => `[...document.querySelectorAll('#view-live .live-row')].find(r => r.textContent.includes(${JSON.stringify(text)}))`;
  const home = process.env.CLAUDE_CONFIG_DIR;
  const sid = '99999999-2222-3333-4444-555555555555';
  const log = path.join(home, 'projects', 'p', `${sid}.jsonl`);
  const at = (s) => new Date(Date.now() - s * 1000).toISOString();
  const base = { sessionId: sid, cwd: projCwd };
  const rows = [{ ...base, type: 'user', timestamp: at(400), message: { content: 'Run the <b>benchmarks</b>' } }];
  for (let s = 380, i = 0; s > 60; s -= 55, i++) {
    rows.push({ ...base, type: 'assistant', timestamp: at(s), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `bench --run ${i}` } }] } });
    rows.push({ ...base, type: 'user', timestamp: at(s - 30), message: { content: [{ type: 'tool_result', tool_use_id: `t${i}` }] } });
  }
  rows.push({ ...base, type: 'assistant', timestamp: at(12), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'z', name: 'Bash', input: { command: 'bench --final' } }] } });
  fs.writeFileSync(log, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  // Any live process that is not part of Agora will do.
  const status = (s) => fs.writeFileSync(path.join(home, 'sessions', `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, ...base, name: 'Outside <i>bench</i>', startedAt: Date.now() - 500000, status: s, statusUpdatedAt: Date.now() }));
  status('busy');

  await js(`document.querySelector('[data-view=live]').click()`);
  await waitFor(`${row('Tell me slowly')} && ${row('Outside <i>bench</i>')}`);
  assert.match(await js(`${row('Tell me slowly')}.closest('section').querySelector('h2').textContent`), /^Needs you 1$/);
  assert.match(await js(`${row('Tell me slowly')}.querySelector('.doing').textContent`), /^Approve Bash/);
  assert.equal(await js(`${row('Outside')}.dataset.state`), 'tool');
  assert.equal(await js(`${row('Outside')}.querySelector('.doing').textContent`), 'Bash: bench --final');
  assert.ok(await js(`${row('Outside')}.querySelectorAll('.live-cell.tool').length > 10`));
  assert.equal(await js(`document.querySelector('[data-view=live] .rail-badge').textContent`), '1');
  assert.equal(await js(`getComputedStyle(document.querySelector('[data-view=live] .rail-badge')).position`), 'absolute');
  await js(`(() => { const s = ${row('Outside')}.querySelector('.live-strip'); const b = s.getBoundingClientRect(); s.dispatchEvent(new MouseEvent('mousemove', { clientX: b.right - 2, clientY: b.top + 5 })); })()`);
  assert.match(await js(`document.querySelector('.live-tip').textContent`), /Running a tool.*bench --final/);
  assert.ok(await js(`(() => { const [a, b] = document.querySelectorAll('.live-scale span'); const s = document.querySelector('.live-strip').getBoundingClientRect(); return Math.abs(a.getBoundingClientRect().left - s.left) < 3 && Math.abs(b.getBoundingClientRect().right - s.right) < 3; })()`));
  await shot('l-live');
  await js(`${row('Outside')}.querySelector('.live-strip').dispatchEvent(new MouseEvent('mouseleave'))`);

  status('idle');
  await waitFor(`${row('Outside')}.dataset.state === 'idle' && !${row('Outside')}.querySelector('.new').hidden`);
  await js(`${row('Outside')}.click()`);
  await waitFor(`document.querySelector('#view-history.active #h-tr')?.textContent.includes('benchmarks')`);
  // Back to the conversation that needs an answer.
  await js(`document.querySelector('[data-view=live]').click()`);
  await js(`${row('Tell me slowly')}.click()`);
  await waitFor(`document.querySelector('#view-chat.active #chat-timeline .ev.req.open')`);
  fs.rmSync(path.join(home, 'sessions', `${process.ppid}.json`));
  fs.rmSync(log);
};
