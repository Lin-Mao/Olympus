// The Live view: an Olympus conversation waiting for approval and a CLI session started elsewhere.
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
  rows.push({ ...base, type: 'assistant', timestamp: at(40), message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 120000, output_tokens: 50 }, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'z', name: 'Bash', input: { command: 'bench --final' } }] } });
  fs.writeFileSync(log, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  // Any live process that is not part of Olympus will do.
  const status = (s) => fs.writeFileSync(path.join(home, 'sessions', `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, ...base, name: 'Outside <i>bench</i>', startedAt: Date.now() - 500000, status: s, statusUpdatedAt: Date.now() }));
  status('busy');
  // A Claude Code session that has been idle for 70 minutes (a process outside Olympus's tree).
  // Started through a shell that exits at once, so its parent is not Olympus. Single quotes keep $! for the inner shell.
  const sleeper = Number(require('node:child_process').execSync(`sh -c 'sleep 300 >/dev/null 2>&1 & echo $!'`).toString().trim());
  // Never 0 or 1: process.kill(0) would signal this whole process group.
  assert.ok(Number.isInteger(sleeper) && sleeper > 1, `bad helper pid ${sleeper}`);
  const oldIdle = { pid: sleeper, sessionId: '88888888-2222-3333-4444-555555555555', cwd: projCwd, name: 'Forgotten session', startedAt: Date.now() - 70 * 60000, status: 'idle', statusUpdatedAt: Date.now() - 70 * 60000 };
  fs.writeFileSync(path.join(home, 'sessions', `${sleeper}.json`), JSON.stringify(oldIdle));

  await js(`document.querySelector('[data-view=live]').click()`);
  await waitFor(`${row('Mixture of experts')} && ${row('Outside <i>bench</i>')}`);
  assert.match(await js(`${row('Mixture of experts')}.closest('section').querySelector('h2').textContent`), /^Needs you 1$/);
  assert.match(await js(`${row('Mixture of experts')}.querySelector('.doing').textContent`), /^Approve Bash/);
  assert.equal(await js(`${row('Outside')}.dataset.state`), 'tool');
  assert.equal(await js(`${row('Outside')}.querySelector('.doing').textContent`), 'Bash: bench --final');
  assert.ok(await js(`${row('Outside')}.querySelectorAll('.live-cell.tool').length > 5`));
  // The state column holds only the state icon, its name and how long (nothing leaks into the icon).
  assert.equal(await js(`[...document.querySelectorAll('#view-live .live-state .live-cell')].map((e) => e.textContent).join('')`), '');
  // Only the folder's name, with the full path in the tooltip.
  assert.equal(await js(`${row('Outside')}.querySelector('.where').textContent`), `${path.basename(projCwd)} · outside Olympus`);
  assert.ok((await js(`${row('Outside')}.querySelector('.live-what').title`)).endsWith(`/${path.basename(projCwd)}`));
  // The last hour in 30-second blocks, and two lines per session.
  assert.equal(await js(`${row('Outside')}.querySelectorAll('.live-strip .live-cell').length`), 120);
  assert.ok(await js(`[...document.querySelectorAll('.live-row')].every((r) => r.offsetHeight < 64)`));
  assert.match(await js(`${row('Mixture of experts')}.querySelector('.live-what').title`), /You asked: Learn how/);
  // Long-idle sessions fold away until opened.
  await waitFor(`${row('Forgotten session')}`);
  assert.match(await js(`${row('Forgotten session')}.closest('section').querySelector('h2').textContent`), /Idle for over an hour 1/);
  assert.equal(await js(`${row('Forgotten session')}.closest('.live-rows').hidden`), true);
  await js(`${row('Forgotten session')}.closest('section').querySelector('h2').click()`);
  assert.equal(await js(`${row('Forgotten session')}.closest('.live-rows').hidden`), false);
  // Filter by provider, and group by project or folder.
  await js(`document.querySelector('[data-agent-filter] [data-v=codex]').click()`);
  await waitFor(`!${row('Outside')}`);
  await js(`document.querySelector('[data-agent-filter] [data-v=all]').click()`);
  await js(`document.querySelector('[data-group-by] [data-v=project]').click()`);
  await waitFor(`${row('Outside')}?.closest('section').querySelector('h2').textContent.startsWith(${JSON.stringify(path.basename(projCwd))})`);
  await shot('l-live-projects');
  await js(`document.querySelector('[data-group-by] [data-v=state]').click()`);
  assert.equal(await js(`document.querySelector('[data-view=live] .rail-badge').textContent`), '1');
  assert.equal(await js(`getComputedStyle(document.querySelector('[data-view=live] .rail-badge')).position`), 'absolute');
  await js(`(() => { const s = ${row('Outside')}.querySelector('.live-strip'); const b = s.getBoundingClientRect(); s.dispatchEvent(new MouseEvent('mousemove', { clientX: b.right - 2, clientY: b.top + 5 })); })()`);
  assert.match(await js(`document.querySelector('.live-tip').textContent`), /Running a tool.*bench --final/);
  assert.ok(await js(`(() => { const [a, b] = document.querySelectorAll('.live-scale span'); const s = document.querySelector('.live-strip').getBoundingClientRect(); return Math.abs(a.getBoundingClientRect().left - s.left) < 3 && Math.abs(b.getBoundingClientRect().right - s.right) < 3; })()`));
  await shot('l-live');
  await js(`${row('Outside')}.querySelector('.live-strip').dispatchEvent(new MouseEvent('mouseleave'))`);

  status('idle');
  await waitFor(`${row('Outside')}.dataset.state === 'idle' && !${row('Outside')}.querySelector('.new').hidden`);
  // Hiding a row by hand lasts until the session gets busy again.
  await js(`${row('Outside')}.querySelector('.hide').click()`);
  await waitFor(`!${row('Outside')} && document.querySelector('.live-hidden-note').textContent.startsWith('1 hidden')`);
  // Busy right after idle is ignored for 3 s (the log can lead the status file), so wait first.
  await new Promise((r) => setTimeout(r, 3500));
  status('busy');
  await waitFor(`${row('Outside')} && ${row('Outside')}.dataset.state !== 'idle'`);
  status('idle');
  await waitFor(`${row('Outside')}?.dataset.state === 'idle'`);
  await js(`${row('Outside')}.click()`);
  await waitFor(`document.querySelector('#view-outside.active .outside-talk')?.textContent.includes('benchmarks')`);
  // Back to the conversation that needs an answer.
  await js(`document.querySelector('[data-view=live]').click()`);
  await js(`${row('Mixture of experts')}.click()`);
  await waitFor(`document.querySelector('#view-chat.active #chat-timeline .ev.req.open')`);
  fs.rmSync(path.join(home, 'sessions', `${process.ppid}.json`));
  fs.rmSync(path.join(home, 'sessions', `${sleeper}.json`));
  if (sleeper > 1) try { process.kill(sleeper); } catch { /* already gone */ }
  fs.rmSync(log);
};
