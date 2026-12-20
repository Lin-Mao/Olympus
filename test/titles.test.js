const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { shortTitle, cleanTitle, columns } = require('../src/main/titles');
const { TaskManager } = require('../src/main/tasks');
const fake = require('./fixtures/fake-session');

test('the first message is shortened to its subject', () => {
  for (const [message, title] of [
    ['能不能帮我过一遍tmp里面所有的历史会话记录，然后我们继续开发。', '过一遍tmp里面所有的历史会话记录'],
    ['过一遍其他的session，看看有什么要改？', '过一遍其他的session，看看有什么要改'],
    ['[Image #1] 为什么claude没有办法识别了？', '为什么claude没有办法识别了'],
    ['> 4. 降低后台开销\n\n现在的开销很大吗？', '现在的开销很大吗'],
    ['> only a quote', 'Only a quote'],
    ['请假申请怎么写', '请假申请怎么写'],
    ['Can you please help me fix the sidebar search? It is slow.', 'Fix the sidebar search'],
    ['npm test fails', 'npm test fails'],
    ['Understand v1.2 of the API. Then more', 'Understand v1.2 of the API'],
    ['？', ''], ['', ''],
  ]) assert.equal(shortTitle(message), title);
  const long = shortTitle('Fix the sidebar search so that it finds sessions by folder name too');
  assert.ok(columns(long) <= 40 && /\w…$/.test(long), long);
  assert.ok(columns(shortTitle('字'.repeat(300))) <= 40);
});

test('titles from the model are tidied, and unusable ones are dropped', () => {
  assert.equal(cleanTitle(' “会话标题优化”。 '), '会话标题优化');
  assert.ok(columns(cleanTitle('word '.repeat(80))) <= 60);
  for (const bad of [null, '', '…', 42]) assert.equal(cleanTitle(bad), '');
});

test('older and imported sessions lose whole-sentence titles but keep real ones', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-titles-'));
  const settings = { get: () => ({ taskRoot: path.join(dir, 'Olympus'), maxParallel: 3, defaultAutonomy: 'read', idleMinutes: 30 }) };
  const tm = new TaskManager(dir, settings, { sessionFactory: fake.createSession });
  t.after(() => tm.stopAll());
  const message = '能不能帮我分析这篇论文，然后写总结';
  const importedEvents = [{ kind: 'user', text: message }];
  const raw = tm.create({ prompt: 'go on', title: message, importedEvents });
  assert.deepEqual([raw.title, raw.autoTitle], ['分析这篇论文，然后写总结', 'message']);
  const named = tm.create({ prompt: 'go on', title: 'Paper notes', importedEvents });
  assert.deepEqual([named.title, named.autoTitle], ['Paper notes', null]);
  // A CLI title with an invisible mark in it is still seen as cut from the message.
  const marked = '能不能帮我\u200B分析这篇论文，然后写总结';
  const cut = tm.create({ prompt: 'go on', title: marked, importedEvents: [{ kind: 'user', text: marked }] });
  assert.deepEqual([cut.title, cut.autoTitle], ['分析这篇论文，然后写总结', 'message']);
  // As saved by a version without autoTitle.
  for (const [task, title] of [[raw, message], [named, 'Paper notes']]) {
    const file = path.join(tm.dir, task.id, 'task.json');
    const { autoTitle, ...old } = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...old, title }));
  }
  const again = new TaskManager(dir, settings, { sessionFactory: fake.createSession });
  assert.equal(again.get(raw.id).title, '分析这篇论文，然后写总结');
  assert.equal(again.get(named.id).title, 'Paper notes');
});

test('candidate resets on return, replacement and ambiguous results never rename immediately', () => {
  const { applyTitle } = require('../src/main/titles');
  const task = { autoTitle: 'model', title: '分屏设计', turns: 1 };
  const decide = (topic, title) => applyTitle(task, { topic, title, turn: ++task.turns });
  decide('candidate', '模型额度');
  decide('same', '工作区布局');
  assert.equal(task.pendingTitle, undefined);
  decide('confirm', '聊天标题');
  assert.equal(task.title, '分屏设计');
  decide('candidate', '文件预览');
  assert.equal(task.pendingTitle.title, '文件预览');
  decide('unclear', '测试');
  decide(undefined, 'unexpected');
  assert.equal(task.title, '分屏设计');
  decide('confirm', 'PDF 阅读');
  assert.equal(task.title, '文件预览');
  for (const title of ['A', 'B', 'C', 'D', 'A']) decide('switch', title);
  assert.deepEqual(task.titleAliases, ['D', 'C', 'B']);
  assert.equal(task.title, 'A');
});

test('quoted and procedural requests do not vote on a topic', () => {
  const { routineMessage } = require('../src/main/titles');
  for (const input of ['> 新主题\n可以。', '继续', '好的，请你实现', '为什么？', '测试一下', 'merge/commit', 'OK!', 'go ahead', '']) {
    assert.ok(routineMessage(input), input);
  }
  for (const input of ['为什么自动命名会变', '实现 GPU profiling', 'Review the new title rule']) {
    assert.equal(routineMessage(input), false, input);
  }
});
