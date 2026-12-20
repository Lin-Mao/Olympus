// A scripted agent session for tests. Behaviour is chosen by the message text:
//   "approve ..."  -> asks to run a shell command first
//   "ask ..."      -> asks a multiple-choice question first
//   "slow ..."     -> takes 600 ms to answer
//   "make ..."     -> writes report.html with the Write tool, then answers
//   "script ..."   -> makes chart.svg without a tool call (like a shell command would)
//   "docs ..."     -> makes notes.md (math, Mermaid, a table), data.csv and figure.svg
//   "draw ..."     -> replies with an HTML code block
//   "long ..."     -> answers with more than a screen of text
//   "chart ..."    -> a long answer with Mermaid diagrams, one of them broken, and an SVG drawing
//   "files ..."    -> makes five files and talks about some of them, with a page in the reply
//   "tall ..."     -> a flowchart much taller than the screen
//   "work ..."     -> several steps with notes between them, one stage per next()
//   "mark FILE ..." -> a reply that asks Olympus to put FILE in Artifacts
//   anything else  -> answers right away
const { EventEmitter } = require('events');
const crypto = require('crypto');

let counter = 0;
const created = [];

class FakeSession extends EventEmitter {
  constructor(task) {
    super();
    this.task = task;
    this.closed = false;
    this.pending = new Map();
    this.sent = [];
    this.cost = 0;   // like Claude, usage events carry the running total
    this.autonomy = task.autonomy;
    created.push(this);
  }
  async start() {
    this.sid = this.task.sessionId || `fake-${++counter}`;
    this.resumed = !!this.task.sessionId;
    setImmediate(() => this.emit('session', this.sid));
  }
  steer(text) { (this.steered ||= []).push(text); }
  async send(text) {
    this.sent.push(text);
    this.turn = { text, stopped: false };
    const turn = this.turn;
    const reply = async () => {
      if (turn.stopped) return;
      const message = [turn.replyText || `Reply to: ${text}`, ...(turn.deliver || []).map(file => `<!-- olympus-deliver: ${file} -->`)].join('\n');
      this.emit('event', { kind: 'text', text: message });
      this.emit('event', { kind: 'usage', inputTokens: 100, cachedInputTokens: 75, outputTokens: 10, costUsd: this.cost += 0.01 });
      this.emit('event', { kind: 'result', text: message, isError: false });
      this.emit('rateLimit', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1900000000 }, seven_day: { utilization: 0.18, resetsAt: 1900500000 } } });
      this.emit('turnEnd', { isError: false, text });
      this.readContext().then((c) => this.emit('context', c));
    };
    if (/^approve/i.test(text)) {
      const id = crypto.randomUUID();
      this.emit('event', { kind: 'tool', id: 'b1', name: 'Bash', summary: 'make test' });
      this.pending.set(id, async (r) => {
        this.emit('event', { kind: 'tool_result', id: 'b1', text: r.decision === 'deny' ? 'denied' : 'ok', isError: r.decision === 'deny' });
        await reply();
      });
      setTimeout(() => { if (this.pending.has(id)) this.emit('request', { id, kind: 'approval', tool: 'Bash', summary: 'make test', reason: 'Runs the test suite', detail: { command: 'make test' }, canAlways: true }); }, 20);
    } else if (/^ask/i.test(text)) {
      const id = crypto.randomUUID();
      this.pending.set(id, async (r) => {
        this.emit('event', { kind: 'text', text: `You picked ${JSON.stringify(r.answers)}` });
        await reply();
      });
      setTimeout(() => this.pending.has(id) && this.emit('request', { id, kind: 'question', questions: [{ id: 'Which format?', header: 'Format', question: 'Which format?', multiSelect: false, options: [{ label: 'Markdown', description: 'Plain text' }, { label: 'LaTeX', description: 'For the paper' }] }] }), 20);
    } else if (/^make /i.test(text)) {
      turn.deliver = ['report.html'];
      const file = require('path').join(this.task.cwd, 'report.html');
      setTimeout(() => {
        this.emit('event', { kind: 'tool', id: 'w1', name: 'Write', summary: file });
        require('fs').writeFileSync(file, `<h1>${text.split('\n')[0]}</h1>`);
        this.emit('event', { kind: 'tool_result', id: 'w1', text: 'File created', isError: false });
        reply();
      }, 20);
    } else if (/^docs/i.test(text)) {
      turn.deliver = ['notes.md'];
      const fs = require('fs'); const p = require('path');
      setTimeout(() => {
        fs.writeFileSync(p.join(this.task.cwd, 'data.csv'), 'model,experts,latency_ms\n"Mixtral, 8x7B",8,41.5\nDeepSeek-V3,256,38.2\n');
        fs.writeFileSync(p.join(this.task.cwd, 'figure.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#d97757"/></svg>');
        fs.writeFileSync(p.join(this.task.cwd, 'notes.md'), [
          '# MoE notes', '', 'Inline math $E = mc^2$ and a sum:', '', '$$\\sum_{i=1}^{n} x_i^2$$', '',
          '| Model | Experts |', '|---|---|', '| Mixtral | 8 |', '| DeepSeek-V3 | 256 |', '',
          '![figure](figure.svg)', '', 'See [the data](data.csv).', '',
          '```mermaid', 'graph LR', '  T[Token] --> R{Router}', '  R --> E1[Expert 1]', '  R --> E2[Expert 2]', '```', '',
          '```python', 'def route(x):', '    return topk(gate(x), k=2)', '```',
        ].join('\n'));
        reply();
      }, 20);
    } else if (/^draw/i.test(text)) {
      this.turn.replyText = 'Here is a small page:\n\n```html\n<!doctype html><html><head><title>Mini chart</title></head><body><h1>Mini chart</h1><p id="c"></p><script>document.getElementById("c").textContent = "scripts run: " + (1 + 1)</script></body></html>\n```';
      setTimeout(reply, 30);
    } else if (/^script /i.test(text)) {
      turn.deliver = ['chart.svg'];
      setTimeout(() => {
        require('fs').writeFileSync(require('path').join(this.task.cwd, 'chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
        reply();
      }, 20);
    } else if (/^long/i.test(text)) {
      this.turn.replyText = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of ${text}.`).join('\n\n');
      setTimeout(reply, 30);
    } else if (/^chart/i.test(text)) {
      const lines = (name) => Array.from({ length: 12 }, (_, i) => `${name} line ${i + 1}.`).join('\n\n');
      turn.replyText = ['### Writing memory', 'Sessions share it.', '```mermaid\ngraph LR\n  C[Claude 会话] -->|读写| M[(项目记忆)]\n  X[Codex] --> M\n```', lines('First'),
        '### Deleting', '```mermaid\nflowchart TD\n  A[Delete] --> B{Running?}\n  B -->|yes| C[Stop it<br>first]\n  B -->|no| D[Trash]\n```', lines('Second'),
        '### Broken', '```mermaid\ngraph LR\n  A[never closed --> (\n```',
        '### Drawing', '```svg\n<svg viewBox="0 0 200 80" onload="window.parent.hacked = 1"><title>Two boxes</title><script>window.hacked = 1</script><rect width="80" height="60"/><image href="https://example.com/x.png"/><use xlink:href="#a"/></svg>\n```',
        'That is ' + text].join('\n\n');
      setTimeout(reply, 30);
    } else if (/^office bundle/i.test(text)) {
      const fs = require('fs'), path = require('path');
      for (const file of ['draft.pdf', 'build.py', 'final report.docx', 'table.xlsx', 'talk.pptx']) {
        fs.writeFileSync(path.join(this.task.cwd, file), 'example output');
      }
      turn.replyText = 'Prepared the final files using build.py and draft.pdf.';
      turn.deliver = ['final report.docx', 'table.xlsx', 'talk.pptx', 'talk.pptx', 'missing.pdf', '../outside.pdf', 'old.md'];
      setTimeout(reply, 30);
    } else if (/^bundle for Artifacts/i.test(text)) {
      const fs = require('fs'), path = require('path');
      const dir = path.join(this.task.cwd, 'figures');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'chart-0.svg');
      this.emit('event', { kind: 'tool', id: 'fig', name: 'Write', summary: file });
      fs.writeFileSync(file, '<svg/>');
      this.emit('event', { kind: 'tool_result', id: 'fig', text: 'ok', isError: false });
      for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(dir, 'chart-' + i + '.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
      fs.writeFileSync(path.join(this.task.cwd, 'summary.html'), '<h1>Summary</h1>');
      turn.replyText = 'The report is ready.\n\n<!-- olympus-artifact: summary.html -->';
      setTimeout(reply, 30);
    } else if (/^files/i.test(text)) {
      turn.deliver = ['usage.html', 'notes.md', 'plot.png'];
      const fs = require('fs'); const p = require('path'); const at = (n) => p.join(this.task.cwd, n);
      const page = (color) => `<!doctype html><title>Page</title><body style="margin:0"><canvas id="c" width="1000" height="590"></canvas><script>const g = document.getElementById('c').getContext('2d'); g.fillStyle = '${color}'; g.fillRect(0, 0, 1000, 590); try { alert('hi'); window.open('https://example.com/'); top.location = 'https://example.com/'; } catch {} location.href = 'https://example.com/';</script></body>`;
      setTimeout(() => {
        for (const [id, name, body] of [['f1', 'usage.html', page('#00c000')], ['f2', 'notes.md', '# Notes\n\nSome words.'], ['f3', 'shown.html', page('#0000c0')], ['f4', 'extra.csv', 'a,b\n1,2\n']]) {
          this.emit('event', { kind: 'tool', id, name: 'Write', summary: at(name) });
          fs.writeFileSync(at(name), body);
          this.emit('event', { kind: 'tool_result', id, text: 'ok', isError: false });
        }
        // Made by a script: only noticed when the turn is over.
        fs.writeFileSync(at('plot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64'));
        turn.replyText = ['### Usage', 'Compare projects in `usage.html`, which is new.', 'More about usage.html later.', 'The details are in [notes](./notes.md)，and the plot is plot.png.',
          `Here it is:\nvisualize${JSON.stringify({ path: at('shown.html'), mode: 'wide' })}`,
          '```html\n' + page('#c00000') + '\n```', '```html\n<b>only a piece of a page, not a whole one</b>\n```', 'Nothing else in my-usage.html or usage.html.bak.'].join('\n\n');
        reply();
      }, 20);
    } else if (/^tall/i.test(text)) {
      turn.replyText = 'Steps:\n\n```mermaid\nflowchart TD\n' + Array.from({ length: 14 }, (_, i) => `  S${i}[Step ${i}] --> S${i + 1}[Step ${i + 1}]`).join('\n') + '\n```';
      setTimeout(reply, 30);
    } else if (/^mark /i.test(text)) {
      turn.replyText = `Here it is.\n\n<!-- olympus-artifact: ${/^mark ([^\s:]+)/i.exec(text)[1]} -->`;
      setTimeout(reply, 10);
    } else if (/^work/i.test(text)) {
      this.work(turn, reply, /fail/i.test(text));
    } else {
      setTimeout(reply, /^slow/i.test(text) ? 600 : 30);
    }
  }
  // Steps with progress notes between them; `next()` moves on, so a test can look at each stage.
  work(turn, reply, fail) {
    const ev = (e) => this.emit('event', e);
    const run = (id, name, summary, detail) => ev({ kind: 'tool', id, name, summary, detail });
    const done = (id, isError = false) => ev({ kind: 'tool_result', id, text: isError ? 'exit 1' : 'fine', isError });
    const note = (t) => ev({ kind: 'text', text: t });
    const file = (n) => require('path').join(this.task.cwd, n);
    const stages = [
      () => { note('I will look at the layout first.'); run('1', 'Read', file('app.js'), { file_path: file('app.js') }); },
      () => { done('1'); run('2', 'Bash', 'cd /w && npm test', { command: 'cd /w && npm test', description: 'Run the unit tests' }); },
      () => { done('2', true); run('3', 'Edit', file('app.js'), { file_path: file('app.js') }); done('3'); run('4', 'Shell', `/bin/zsh -lc 'npm test'`); },
      () => { done('4'); note('The tests pass. Next I will check that tabs come back after a restart.'); run('5', 'Bash', 'npm run e2e', { command: 'npm run e2e', description: 'Check tabs after a restart' }); },
      ...(fail ? [] : [() => { done('5'); turn.replyText = 'Split view works, and each side keeps its own tabs.'; reply(); }]),
    ];
    this.next = () => stages.shift()?.();
    this.next();
  }
  respond(id, r) {
    const fn = this.pending.get(id);
    if (!fn) return false;
    this.pending.delete(id);
    setTimeout(() => fn(r), 10);
    return true;
  }
  cancelPending() {
    for (const id of this.pending.keys()) this.emit('requestCancelled', id);
    this.pending.clear();
  }
  async interrupt() {
    for (const id of this.pending.keys()) this.emit('requestCancelled', id);
    this.pending.clear();
    if (this.turn) this.turn.stopped = true;
    setTimeout(() => this.emit('turnEnd', { isError: true, text: 'Stopped.', interrupted: true }), 10);
  }
  async setAutonomy(task) { this.autonomy = task.autonomy; }
  async setEffort(task) { this.effort = task.effort; this.efforts = [...(this.efforts || []), task.effort]; }
  async configure(task, changed) { this.configured = [...(this.configured || []), { changed, model: task.model, effort: task.effort, fast: task.fast }]; }
  async readContext() {
    const used = 1000 * this.sent.length + 40000;
    return { used, max: 1000000, percent: used / 10000, model: 'fake', at: Date.now(), categories: [
      { id: 'system_prompt', name: 'System prompt', tokens: 3000, kind: 'used' }, { id: 'system_tools', name: 'System tools', tokens: 9000, kind: 'used' },
      { id: 'messages', name: 'Messages', tokens: used - 12000, kind: 'used' }, { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
      { id: 'free_space', name: 'Free space', tokens: 1000000 - used - 33000, kind: 'free' }, { id: 'system_tools_deferred', name: 'System tools (deferred)', tokens: 17700, kind: 'deferred' }] };
  }
  async readRateLimits() { return { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 63, windowDurationMins: 10080, resetsAt: 1900500000 } } }; }
  close() { this.closed = true; this.emit('exit', {}); }
}

module.exports = { createSession: (task) => new FakeSession(task), FakeSession, created };
