// An agent's work in a conversation, folded to what is worth reading. Neighbouring steps (commands,
// file reads, edits, thinking) share one line, and once a turn ends well everything before its answer
// becomes one line. Only the display changes: each line opens to the steps, each step to its output.
import { esc } from './md.js';

const base = (p) => String(p || '').split('/').filter(Boolean).pop() || '';
const firstLine = (s) => String(s || '').trim().split('\n')[0];
const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Codex reports a command as its shell runs it: /bin/zsh -lc "…". This is the command itself.
export function shellCommand(s) {
  const m = /^\S*\/?(?:zsh|bash|sh) -l?c ([\s\S]*)$/.exec(s || '');
  if (!m) return s || '';
  const inner = m[1].trim();
  const q = inner[0];
  if (inner.length < 2 || inner.at(-1) !== q) return inner;
  if (q === '"') return inner.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  if (q === "'") return inner.slice(1, -1).replace(/'(?:\\'|"'")'/g, "'");
  return inner;
}

// What a step did: { type, label, code: the label is a command, files, input: shown when opened }.
export function describe(ev) {
  if (ev.kind === 'thinking') {
    return { type: 'thinking', label: `Thought · ${firstLine(ev.text).replace(/\*\*/g, '')}`, input: ev.text, prose: true };
  }
  if (ev.kind === 'raw') return { type: 'other', label: firstLine(ev.text), input: ev.text };
  if (ev.kind === 'file_change') {
    const files = ev.changes.map((c) => c.path);
    const all = (kind) => ev.changes.every((c) => c.change === kind);
    const verb = all('add') ? 'Created' : all('delete') ? 'Deleted' : 'Edited';
    const sign = { add: '+', delete: '−' };
    return {
      type: 'edit', files, label: `${verb} ${files.length > 2 ? `${files.length} files` : files.map(base).join(', ')}`,
      input: ev.changes.map((c) => `${sign[c.change] || '~'} ${c.path}`).join('\n'),
    };
  }
  const { name = '', summary = '' } = ev;
  const detail = ev.detail && typeof ev.detail === 'object' ? ev.detail : null;
  const input = detail ? JSON.stringify(detail, null, 2) : summary;
  const file = { files: [summary], input };
  switch (name) {
    case 'Bash': case 'Shell': {
      const command = shellCommand(summary);
      const known = ev.actions?.length && ev.actions.every((a) => a.type !== 'unknown') ? ev.actions : null;
      if (known) {
        const said = known.map((a) => (a.type === 'read' ? `read ${a.name || base(a.path)}`
          : a.type === 'search' ? `searched for “${a.query || '…'}”` : `listed ${base(a.path) || 'files'}`));
        const reads = known.every((a) => a.type === 'read');
        return {
          type: reads ? 'read' : 'search', files: reads ? known.map((a) => a.path || a.name) : undefined,
          label: upper([...new Set(said)].slice(0, 2).join(', ')) + (new Set(said).size > 2 ? '…' : ''), input: command,
        };
      }
      const said = firstLine(detail?.description);
      // Without a description, skip the leading `cd folder &&`: the command after it says more.
      const brief = firstLine(command.replace(/^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;|\n)\s*/, ''));
      return { type: 'run', label: said || brief || 'Ran a command', code: !said, input: command };
    }
    case 'Read': return { type: 'read', label: `Read ${base(summary)}`, ...file };
    case 'Note': return { type: 'note', label: `Read your note “${summary}”`, input: summary };
    case 'Write': return { type: 'edit', label: `Wrote ${base(summary)}`, ...file };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { type: 'edit', label: `Edited ${base(summary)}`, ...file };
    case 'Grep': case 'Glob': return { type: 'search', label: `Searched for “${detail?.pattern || summary}”`, input };
    case 'WebSearch': return { type: 'web', label: `Searched the web for “${summary}”`, input };
    case 'WebFetch': return { type: 'web', label: `Read ${summary}`, input };
    case 'Agent': case 'Task': return { type: 'agent', label: `Asked an agent: ${firstLine(summary)}`, input };
    default: {
      const tool = name.replace(/^mcp__/, '').replace(/__|\./g, ' · ');
      return { type: 'other', label: `Used ${tool}${summary ? `: ${firstLine(summary)}` : ''}`, input };
    }
  }
}

// "Edited 3 files, ran 7 commands": one line for neighbouring steps.
export function summarize(steps) {
  const did = steps.filter((s) => s.type !== 'thinking');
  if (!did.length) return 'Thought';
  if (did.length === 1 && !did[0].code) return did[0].label;   // a bare command says little once it has run
  const of = (type) => did.filter((s) => s.type === type);
  const files = (type) => new Set(of(type).flatMap((s) => s.files || [])).size;
  const say = {
    edit: () => `edited ${plural(files('edit'), 'file')}`,
    run: (n) => `ran ${plural(n, 'command')}`,
    read: () => `read ${plural(files('read'), 'file')}`,
    note: (n) => `read ${plural(n, 'note')}`,
    search: (n) => `searched ${n === 1 ? 'files' : `files ${n} times`}`,
    web: (n) => `looked up ${plural(n, 'web page')}`,
    agent: (n) => `asked ${plural(n, 'agent')}`,
    other: (n) => `used ${plural(n, 'other tool')}`,
  };
  return upper(Object.entries(say).filter(([type]) => of(type).length).map(([type, text]) => text(of(type).length)).join(', '));
}

// "45s", "8m", "1h 5m"; nothing under a second.
export function spent(ms) {
  const s = Math.round(ms / 1000);
  if (!(s >= 1)) return '';
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
}

// Text written along the way is usually a progress note. A long one, or one with a table or code,
// is an answer: it stays. Counts words, and each Chinese, Japanese or Korean character as one.
const ANSWER_WORDS = 300;
export function isAnswer(text) {
  if (/^\s*```/m.test(text) || /^\s*\|.*\|\s*\n\s*\|[\s:|-]+\|\s*$/m.test(text)) return true;
  return (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[\p{L}\p{N}_]+/gu) || [])
    .reduce((n, w) => n + (/^[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(w) ? w.length : 1), 0) > ANSWER_WORDS;
}

// What to fold when a turn ends well. items: { role, text? } in order, where role is 'steps', 'text',
// 'aside' (an answered approval, a retry) or 'keep' ('steer' for a message sent to the running turn).
// Returns runs of neighbouring indexes. Text after the last step is the final answer.
export function foldRuns(items) {
  let last = items.findLastIndex((i) => i.role === 'steps');
  while (items[last + 1]?.role === 'aside') last += 1;   // the last step's own approval comes after it
  const runs = [];
  let run = [];
  let asked = false;
  const flush = () => { if (run.some((i) => items[i].role === 'steps')) runs.push(run); run = []; };
  for (let i = 0; i <= last; i++) {
    const { role, text } = items[i];
    const reply = role === 'text' && asked;   // the first words after your message answer it
    if (role === 'steer') asked = true;
    else if (reply) asked = false;
    if (role === 'steps' || role === 'aside' || (role === 'text' && !reply && !isAnswer(text))) run.push(i);
    else flush();
  }
  flush();
  return runs;
}

// The line saying the agent is at work: at the end of a timeline, at most followed by the cards of a turn
// that just ended. Looking only there, and not through the whole timeline, keeps drawing a conversation of
// tens of thousands of events from taking quadratic time.
export function workingLine(list) {
  for (let n = list.lastElementChild, i = 0; n && i < 24; n = n.previousElementSibling, i++) if (n.classList.contains('working')) return n;
  return null;
}

// The folding lines of one conversation.
//   list: the timeline. opened: Map of line -> open or not, kept while the app runs because the
//   conversation is drawn again whenever its state changes. rel: shortens paths.
export function createSteps({ list, opened, rel }) {
  const meta = new WeakMap();   // node in the list -> { role, text?, t, until?, waited? }
  const byId = new Map();       // tool call -> step
  let turn = { start: null, nodes: [] };
  let running = [];             // tool calls without a result yet
  let count = 0;

  const isOpen = (key) => opened.get(key) === true;

  function setOpen(box, open) {
    box.classList.toggle('open', open);
    box.firstElementChild.setAttribute('aria-expanded', String(open));
    if (open) box.fill?.();
  }

  // A line that opens what is under it.
  function fold(cls, key) {
    const box = document.createElement('div');
    box.className = cls;
    box.dataset.key = key;
    box.innerHTML = '<button class="fold-line" aria-expanded="false"><span class="fold-text"></span><span class="fold-failed"></span><span class="chevron" aria-hidden="true">›</span></button><div class="fold-body"></div>';
    box.firstElementChild.onclick = () => {
      const open = !box.classList.contains('open');
      opened.set(key, open);
      setOpen(box, open);
    };
    return box;
  }

  function place(node) {
    list.insertBefore(node, workingLine(list));
  }

  // Everything that is not a step goes in as it is.
  function add(node, role, ev) {
    node.dataset.key = `e${ev.seq}`;
    meta.set(node, { role, text: ev.text, t: ev.t });
    place(node);
    turn.nodes.push(node);
  }

  function startTurn(t) { stop(); turn.start = t; count = 0; }

  // The turn failed or you stopped it: leave its steps as they are, to show how far it got.
  function stop() { settle(true); turn = { start: null, nodes: [] }; }

  function relabel(group) {
    const done = group.steps.filter((s) => !s.running);
    const failed = done.filter((s) => s.failed).length;
    group.classList.toggle('empty', !done.length);
    group.classList.toggle('one', done.length === 1 && !done[0].code);
    group.querySelector('.fold-text').textContent = summarize(done);
    group.querySelector('.fold-failed').textContent = done.some((s) => s.stopped) ? 'stopped' : !failed ? '' : done.length === 1 ? 'failed' : `${failed} failed`;
  }

  function relabelStep(step) {
    step.node.classList.toggle('running', step.running);
    step.node.querySelector('.fold-failed').textContent = step.running ? '' : step.stopped ? 'stopped' : step.failed ? 'failed' : '';
    if (step.node.classList.contains('open')) step.node.fill();
    relabel(step.group);
  }

  function addStep(ev) {
    let group = turn.nodes.at(-1);
    if (!group?.steps) {
      group = fold('ev steps', `g${ev.seq}`);
      group.steps = [];
      meta.set(group, { role: 'steps', t: ev.t });
      place(group);
      turn.nodes.push(group);
      setOpen(group, isOpen(group.dataset.key));
    }
    if (ev.imported) group.classList.add('imported');
    const step = { ...describe(ev), group, running: ev.kind === 'tool', failed: false, output: null };
    step.label = rel(step.label);
    const node = step.node = fold(`step ${step.code ? 'code' : ''}`, `s${ev.seq}`);
    node.querySelector('.fold-text').textContent = step.label;
    node.firstElementChild.title = step.code ? rel(step.input).slice(0, 600) : '';
    node.fill = () => {
      const out = step.output == null ? '' : step.output || '(no output)';
      node.lastElementChild.innerHTML = step.prose ? `<div class="step-prose">${esc(step.input)}</div>`
        : (step.input ? `<pre>${esc(rel(step.input))}</pre>` : '') + (out ? `<pre class="step-out">${esc(out)}</pre>` : '');
    };
    group.steps.push(step);
    group.lastElementChild.append(node);
    setOpen(node, isOpen(node.dataset.key));
    if (step.running) { running.push(step); byId.set(ev.id, step); }
    if (step.type !== 'thinking') count += 1;
    relabelStep(step);
  }

  function result(ev) {
    const step = byId.get(ev.id);
    if (!step) return;
    running = running.filter((s) => s !== step);
    Object.assign(step, { running: false, stopped: false, failed: ev.isError, output: ev.text || '' });
    relabelStep(step);
  }

  // Steps still open when the turn is over never report back.
  function settle(stopped) {
    for (const step of running) { Object.assign(step, { running: false, stopped }); relabelStep(step); }
    running = [];
  }

  // An answered approval or question: the time it waited for you is not time worked.
  function answered(node, t) {
    const m = meta.get(node);
    if (m && t) m.until = t;
  }

  // The turn ended well: fold the way to its answer.
  function finish(t) {
    settle(false);
    const { start, nodes } = turn;
    turn = { start: null, nodes: [] };
    for (const run of foldRuns(nodes.map((n) => meta.get(n)))) {
      const part = run.map((i) => nodes[i]);
      if (part.length === 1) continue;   // already one line
      const before = nodes[run[0] - 1];
      const from = before ? meta.get(before).until ?? meta.get(before).t : start ?? meta.get(part[0]).t;
      const to = nodes[run.at(-1) + 1] ? meta.get(nodes[run.at(-1) + 1]).t : t;
      const waited = part.reduce((ms, n) => ms + (meta.get(n).until ? meta.get(n).until - meta.get(n).t : 0), 0);
      const time = spent(to - from - waited);
      const steps = part.flatMap((n) => n.steps || []);
      const n = steps.filter((s) => s.type !== 'thinking').length;
      const box = fold('ev work', `w${part[0].dataset.key}`);
      box.querySelector('.fold-text').textContent = !n ? `Thought${time && ` for ${time}`}` : time ? `Worked for ${time} · ${plural(n, 'step')}` : plural(n, 'step');
      part[0].before(box);
      box.lastElementChild.append(...part);
      // Lines you opened while it worked stay open.
      const key = box.dataset.key;
      setOpen(box, opened.get(key) ?? [...box.querySelectorAll('[data-key]')].some((b) => isOpen(b.dataset.key)));
    }
  }

  // Keep the line you are reading in place while the conversation is folded or drawn again.
  function anchor() {
    const top = list.getBoundingClientRect().top;
    for (const node of list.querySelectorAll('[data-key]')) {
      const box = (node.matches('.steps:not(.one), .work') ? node.firstElementChild : node).getBoundingClientRect();
      if (box.height && box.bottom > top + 1) return { key: node.dataset.key, top: box.top - top };
    }
    return null;
  }
  // Open the lines something is folded into.
  function reveal(node) {
    for (let up = node.parentElement.closest('.work, .steps:not(.one)'); up; up = up.parentElement.closest('.work, .steps:not(.one)')) {
      opened.set(up.dataset.key, true);
      setOpen(up, true);
    }
  }
  function restore(a) {
    const node = a && list.querySelector(`[data-key="${a.key}"]`);
    if (!node || !list.clientHeight) return false;
    reveal(node);
    const box = (node.matches('.steps:not(.one), .work') ? node.firstElementChild : node).getBoundingClientRect();
    list.scrollTop += box.top - list.getBoundingClientRect().top - a.top;
    return true;
  }

  return {
    add, addStep, result, startTurn, finish, stop, settle, answered, anchor, restore, reveal,
    // For the line at the end while it works.
    now: () => ({ label: running.at(-1)?.label, code: running.at(-1)?.code, count, start: turn.start }),
  };
}
