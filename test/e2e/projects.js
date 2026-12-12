// Exercise the real session navigator and project dialogs against the test CLIs.
const assert = require('node:assert/strict');
const { dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

module.exports = async function testProjects({ js, waitFor, shot, type, projCwd, win }) {
  const sel = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const click = (s) => js(`${sel(s)}.click()`);
  const pickAgent = (agent) => js(`(async () => {
    const wait = async (f) => { for (let i = 0; i < 200; i++) { const x = f(); if (x) return x; await new Promise((r) => setTimeout(r, 50)); } throw new Error('model picker did not show ${agent}'); };
    document.querySelector('#composer [data-model]').click();
    (await wait(() => document.querySelector('#model-pop [data-provider=${agent}]'))).click();
    // The list re-renders when a catalog finishes loading, so click whatever row is on screen until it takes.
    await wait(() => { if (document.querySelector('#composer [data-model] .agent-ico.${agent}')) return true; document.querySelector('#model-pop .mp-row[data-agent=${agent}]')?.click(); return false; });
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  })()`);
  const fill = (s, value, event = 'input') => js(`(() => {
    const field = ${sel(s)};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
  })()`);
  const ok = () => click('.modal-back:last-child [data-ok]');
  // Choose from the menu of a project: on its page, or beside its name in the sidebar.
  const menuOf = (s) => js(`(() => { const n = document.querySelector(${JSON.stringify(s)}); const { left, top } = n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 20, clientY: top + 10 })); })()`);
  const choose = async (button, label) => {
    await (button.endsWith('.project-row') ? menuOf(button) : click(button));
    await js(`[...document.querySelectorAll('.ws-menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  };
  const saved = () => waitFor(`!${sel('.modal')}`);
  const repo = path.join(projCwd, 'Local project');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'notes.md'), 'Draft 1\n');
  git('add', 'notes.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'Initial');
  assert.equal(await js(`${sel('[data-k=worktreeMode]')}.value`), 'auto');
  await click('#new-project');
  await fill('#project-name', 'Inference research');
  await fill('#project-folder', projCwd);
  await shot('projects-create');
  await ok();
  await waitFor(`${sel('.project-page')} && !${sel('.modal')}`);
  const projectId = await js(`${sel('.project-page')}.dataset.page`);
  await click('.project-page [data-do=instructions]');
  await fill('#project-instructions', 'Report timings in milliseconds.');
  await ok();
  await saved();
  await click('.project-page [data-do=knowledge]');
  await fill('#project-notes', 'Use decode batch size 32 for comparisons.');
  const file = path.join(projCwd, 'timings.md');
  fs.writeFileSync(file, 'Use <b>median</b> time per token.');
  const pdf = path.join(projCwd, 'notes.pdf');
  fs.writeFileSync(pdf, await win.webContents.printToPDF({ printBackground: true }));
  const picker = dialog.showOpenDialog;
  try {
    dialog.showOpenDialog = async () => ({ filePaths: [file, pdf], canceled: false });
    await click('#import-sources');
    await waitFor(`${sel('#project-sources summary')}?.textContent === 'timings.md'`);
    assert.equal(await js(`${sel('#project-sources textarea')}.value`), fs.readFileSync(file, 'utf8'));
    assert.ok(await js(`${sel('#project-sources .source:last-child textarea')}.value.length > 20`));
    await fill('#project-sources .source:last-child textarea', 'Edited PDF excerpt');
  } finally { dialog.showOpenDialog = picker; }
  await ok();
  await saved();
  await waitFor(`${sel('.page-about')}.textContent.includes('Background, 2 files')`);
  await click('.project-page [data-do=knowledge]');
  assert.equal(await js(`${sel('#project-sources summary')}.textContent`), 'timings.md');
  assert.equal(await js(`${sel('#project-sources .source:last-child textarea')}.value`), 'Edited PDF excerpt');
  await ok();
  await saved();
  await choose('.project-block .project-row', 'Rename…');
  await fill('#project-name', 'Inference research lab');
  await ok();
  await waitFor(`${sel('.project-name')}.textContent === 'Inference research lab' && !${sel('.modal')}`);
  assert.equal(await js(`${sel('#composer [data-level]')}.value`), 'ask');
  await pickAgent('codex');
  assert.equal(await js(`${sel('#composer [data-pick]')}.title`), projCwd);
  assert.ok(!await js(`!!${sel('#composer [data-clear]')}`));
  await choose('.project-page [data-do=more]', 'Session options…');
  await click('#c-separate');
  assert.ok(await js(`!${sel('#c-folder')}.offsetWidth && !${sel('#c-worktree')}.offsetWidth`));
  await ok();
  await saved();
  await fill('#composer [data-level]', 'read', 'change');
  assert.equal(await js(`${sel('#composer [data-level]')}.value`), 'read');
  assert.equal(await js(`${sel('#composer [data-pick]')}.textContent.trim()`), 'Separate folder');
  await type('#chat-main [data-input]', 'Compare decode performance');
  await waitFor(`${sel('.project-block .session-row.selected')} && !${sel('#chat-timeline .working')} && ${sel('#chat-timeline .ev.text')}`);
  const entry = await js("window.olympus.tasks.list().then(tasks => tasks.find(t => t.title === 'Compare decode performance'))");
  assert.equal(entry.autonomy, 'read');
  assert.equal(entry.ownFolder, true);
  assert.equal(await js(`${sel('#c-cwd')}.title`), entry.cwd);
  assert.match(await js(`${sel('#c-cwd')}.textContent`), /Separate folder/);
  assert.equal(entry.mode, undefined);
  try {
    dialog.showOpenDialog = async () => ({ filePaths: [projCwd], canceled: false });
    await click('#composer [data-pick]');
    await waitFor(`${sel('.extra-folders .chip')}?.title === ${JSON.stringify(projCwd)}`);
  } finally { dialog.showOpenDialog = picker; }
  await fill('#composer [data-level]', 'ask', 'change');
  await waitFor(`${sel('#composer [data-level]')}.value === 'ask' && !${sel('#composer [data-level]')}.disabled`);
  await type('#composer [data-input]', 'Compare another sample');
  await waitFor("document.querySelectorAll('#chat-timeline .ev.text').length === 2 && !document.querySelector('#chat-timeline .working')");
  const resumed = await js(`window.olympus.tasks.list().then(tasks => tasks.find(t => t.id === '${entry.id}'))`);
  assert.equal(resumed.sessionId, entry.sessionId);
  assert.equal(resumed.cwd, entry.cwd);
  assert.equal(resumed.autonomy, 'ask');
  assert.deepEqual(resumed.addDirs, [projCwd]);
  await click('.project-block [data-action=edit]');
  await fill('#session-title', 'Decode performance');
  await click('#session-pin');
  await ok();
  await waitFor(`${sel('#chat-main h1')}.textContent === 'Decode performance' && !${sel('.modal')}`);
  await choose('.project-block [data-action=menu]', 'Project page');
  assert.equal(await js(`${sel('#composer [data-level]')}.value`), 'ask');
  assert.equal(await js(`${sel('#composer [data-pick]')}.title`), projCwd);
  await choose('.project-page [data-do=more]', 'Session options…');
  assert.equal(await js(`${sel('#c-folder')}.value`), projCwd);
  await fill('#c-folder', repo);
  assert.equal(await js(`${sel('#c-worktree')}.selectedOptions[0].textContent`), 'Use setting · Auto');
  await fill('#c-worktree', 'always', 'change');
  await fill('#c-branch', 'feat/memory');
  await shot('projects-worktree');
  await ok();
  await waitFor(`!${sel('.modal')}`);
  assert.equal(await js(`${sel('.project-page')}.dataset.page`), projectId);
  await pickAgent('codex');
  await fill('#composer [data-input]', 'Profile memory use');
  await shot('projects-agent');
  await click('#composer [data-send]');
  await waitFor(`${sel('#chat-timeline .ev.text')}?.textContent.includes('Profile memory use') && document.querySelectorAll('.project-block .session-row').length === 2`);
  const worktree = await js(`window.olympus.tasks.list().then(tasks => tasks.find(t => t.title === 'Profile memory use').cwd)`);
  assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: worktree, encoding: 'utf8' }).trim(), 'feat/memory');
  await waitFor(`${sel('#composer [data-send][data-icon=send]')}`);
  fs.writeFileSync(path.join(worktree, 'notes.md'), 'Draft 2\n');
  fs.writeFileSync(path.join(worktree, 'results.csv'), 'example,123\n');
  // The button says what is in the worktree once it is read again, here by opening the dialog.
  assert.equal(await js(`${sel('#review-worktree')}.textContent.trim()`), '');
  await click('#review-worktree');
  await waitFor(`${sel('.worktree-review pre')}?.textContent.includes('+Draft 2')`);
  assert.equal(await js(`${sel('.tree-summary')}.textContent`), '2 files changed · not committed yet');
  assert.equal(await js(`${sel('.tree-note')}.textContent`), 'Can merge into main without conflicts.');
  assert.equal(await js(`${sel('.worktree-review [data-merge]')}.disabled`), false);
  await click('.file-row summary');
  await waitFor(`${sel('#review-worktree')}.textContent.trim() === '2 files changed' && ${sel('.session-row.selected .session-tree.changed')}`);
  // Even while hidden, the pin must occupy its own slot between the branch and timestamp.
  assert.ok(await js(`(() => {
    const row = document.querySelector('.session-row.selected');
    const bounds = selector => row.querySelector(selector).getBoundingClientRect();
    const pin = bounds('[data-action=pin]');
    return pin.width > 0 && bounds('.session-tree').right <= pin.left && pin.right <= bounds('.session-end').left;
  })()`));
  await shot('projects-review');
  await ok();
  await waitFor(`!${sel('.modal')}`);
  await choose('.project-block [data-action=menu]', 'Project page');
  await click('.ws-group.focused [data-ws=new]');
  await click('.add-menu [data-add=terminal]');
  await waitFor(`document.querySelectorAll('.project-block .session-row').length === 3`);
  // One pinned session, followed by two compact rows within the same project.
  assert.deepEqual(await js(`(() => {
    const [pin, first, second] = [...document.querySelectorAll('.project-children .session-row')].map(row => row.getBoundingClientRect());
    return [first.top - pin.bottom, second.top - first.top];
  })()`), [9, 27.5]);
  assert.ok(await js(`window.olympus.terms.list().then(terms => terms.some(t => t.cwd === ${JSON.stringify(projCwd)} && t.projectId === '${projectId}'))`));
  await click('.project-block .session-row.selected [data-action=edit]');
  await fill('#session-title', 'Performance shell');
  await ok();
  await waitFor(`${sel('.ws-tab.active .ws-pick')}.textContent === 'Performance shell'`);
  await click('.project-block .session-open');
  await waitFor(`${sel('#view-chat.active h1')}?.textContent === 'Decode performance'`);
  await shot('projects-library');
  await click('#composer [data-remove-dir]');
  await waitFor(`!${sel('.extra-folders .chip')}`);
  await fill('#session-search', 'DECODE PERFORMANCE');
  await waitFor(`document.querySelectorAll('.found-row').length === 1`);
  await fill('#session-search', '');
  await waitFor(`!document.querySelector('.found-row')`);
  await choose('.project-block [data-action=menu]', 'Project page');
  await fill('#composer [data-input]', 'Unsent research draft');
  await click('#new-session');
  assert.equal(await js(`${sel('#composer [data-input]')}.value`), '');
  await choose('.project-block [data-action=menu]', 'Project page');
  assert.equal(await js(`${sel('#composer [data-input]')}.value`), 'Unsent research draft');
  await click('.project-block .session-open');
  await waitFor(`${sel('#view-chat.active h1')}?.textContent === 'Decode performance'`);
  // It stays in its project until that is deleted.
  await click('#chat-main .session-project');
  assert.equal(await js(`${sel('#session-project')}.disabled`), true);
  await shot('projects-fixed');
  await ok();
  await waitFor(`!${sel('.modal')}`);
  await choose('.project-block .project-row', 'Delete project…');
  await ok();
  await waitFor(`!${sel('.project-block')} && !${sel('.modal')}`);
  const recent = sel(`#session-list > [data-session="${entry.id}"] .session-open`);
  assert.equal(await js(`getComputedStyle(${recent}).paddingTop`), '3px');
  await type('#chat-main [data-input]', 'Resume outside the project');
  await waitFor(`document.querySelectorAll('#chat-timeline .ev.text').length === 3`);
  assert.ok(await js(`window.olympus.tasks.list().then(tasks => tasks.some(t => !t.projectId && t.title === 'Profile memory use' && t.cwd === ${JSON.stringify(worktree)}))`));
  assert.equal(fs.readFileSync(file, 'utf8'), 'Use <b>median</b> time per token.');
  await click('#new-session');
  assert.equal(await js(`${sel('#ch-project')}.value`), '');
  // The terminal of the deleted project is still there, and closing its tab ends it.
  const shell = "[...document.querySelectorAll('.session-row')].find(r => r.textContent.includes('Performance shell'))";
  await js(`${shell}.querySelector('.session-open').click()`);
  await waitFor(`${sel('.ws-tab.active .ws-pick')}.textContent === 'Performance shell'`);
  await click('.ws-tab.active .ws-x');
  await waitFor(`!${shell}`);

  // Two new sessions choose the same folder. Cancelling must preserve the
  // second draft, and isolating it must use the committed version.
  const first = await js(`window.olympus.tasks.create({cwd: ${JSON.stringify(repo)}, prompt: 'hold for steer', agent: 'codex'})`);
  fs.writeFileSync(path.join(repo, 'notes.md'), 'Pending edits\n');
  await click('#new-session');
  await click('#session-options');
  await fill('#c-folder', repo);
  assert.equal(await js(`${sel('#branch-fields')}.offsetHeight`), 0);
  await ok();
  await waitFor(`!${sel('.modal')}`);
  await pickAgent('codex');
  const original = dialog.showMessageBox;
  const prompts = [];
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options);
    return { response: prompts.length === 1 ? options.cancelId : 0 };
  };
  try {
    await type('#composer [data-input]', 'Independent analysis');
    await waitFor(`${sel('#composer [data-input]:enabled')}`);
    assert.equal(await js(`${sel('#composer [data-input]')}.value`), 'Independent analysis');
    await click('#composer [data-send]');
    await waitFor(`${sel('#review-worktree')} && ${sel('#chat-timeline .ev.text')} && ${sel('#composer [data-send][data-icon=send]')}`);
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0].buttons[prompts[0].defaultId], 'Queue in original');
    const isolated = await js(`${sel('#c-cwd')}.title`);
    assert.ok(!await js(`${sel('#chat-timeline')}.textContent.includes('notes.md')`));
    assert.equal(fs.readFileSync(path.join(isolated, 'notes.md'), 'utf8'), 'Draft 1\n');
    assert.equal(fs.readFileSync(path.join(repo, 'notes.md'), 'utf8'), 'Pending edits\n');
    await shot('projects-auto');
  } finally {
    dialog.showMessageBox = original;
    await js(`window.olympus.tasks.stop(${JSON.stringify(first.id)})`);
  }
};
