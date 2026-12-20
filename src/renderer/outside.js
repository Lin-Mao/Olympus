// A session run outside Olympus, to read: what was said, without a message box. Work on it goes on in
// a new session of its project, one click away.
import { esc, renderMarkdown, renderMessage } from './md.js';
import { showMath } from './math.js';
import { agentMark } from './icons.js';
import { uiIcon } from './preview.js';
import { createFind } from './find.js';

export function createOutside({ api, el, attempt, toast, tilde, projectOf, openProject, show }) {
  const main = document.createElement('div');
  main.className = 'outside-main';
  el.append(main);
  let list = null;
  let file = null;
  // ⌘F as in Olympus's own conversations. Nothing is folded here, so there is only the scrolling.
  const follow = { show(range, above) {
    const box = list.getBoundingClientRect(), at = range.getBoundingClientRect();
    if (at.top < box.top + above || at.bottom > box.bottom - 14) list.scrollTop += at.top - box.top - Math.max(above, list.clientHeight / 3);
  } };
  const find = createFind({ main, name: 'find-outside', thread: () => list && { el: list, steps: { reveal() {} }, follow }, leave: () => list.focus() });

  // s: { file, agent, and after a search query and at }
  let asked = 0;
  async function open(s) {
    const turn = ++asked;
    const view = document.querySelector('.view.active')?.id;
    const data = await attempt(() => api.search.open(s.file, s.agent, s.query ? s.at : null));
    // A long one takes a moment to read. Opening another meanwhile, or going elsewhere, wins.
    if (!data || turn !== asked || document.querySelector('.view.active')?.id !== view) return;
    if (!data.messages.length) { toast('This session has no messages yet.'); return; }
    file = s.file;
    find.close(false);
    const p = projectOf(data);
    const more = (n, where) => (n ? `<p class="outside-more">${n} ${where} message${n === 1 ? ' is' : 's are'} not shown</p>` : '');
    main.innerHTML = `<header class="outside-head">${agentMark(data.agent)}<h1 title="${esc(data.title)}">${esc(data.title)}</h1>
        ${p ? `<button class="btn small" data-go title="Go to this project">${uiIcon('folder')}${esc(p.name)}</button>` : ''}
        <span class="outside-about" title="${esc(tilde(data.cwd || ''))}">Outside Olympus · read only</span></header>
      <div class="outside-talk" tabindex="-1">${more(data.start, 'earlier')}${data.messages.map((m, i) => `<div class="ev ${m.role === 'user' ? 'user' : 'text'}" data-key="m${data.start + i}">${
        m.role === 'user' ? `<div class="bubble">${renderMessage(m.text)}</div>` : `<div class="md">${renderMarkdown(m.text)}</div>`}</div>`).join('')}${more(data.total - data.start - data.messages.length, 'later')}</div>`;
    list = main.querySelector('.outside-talk');
    if (p) main.querySelector('[data-go]').onclick = () => openProject(p.id);
    showMath(list);
    show();
    if (s.query) find.show(s.query, `m${s.at}`);
    if (!find.isOpen()) list.scrollTop = list.scrollHeight;
  }

  // Something else was opened meanwhile, also in the view this was asked from: a session still being
  // read must not take the window when it arrives.
  return { open, find, current: () => file, cancel: () => { asked++; } };
}
