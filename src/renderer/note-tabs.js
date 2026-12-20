// Tabs belong to the Notes page, independent of the list's Pinned section
// and of notes opened beside a chat. Only kept ids survive a restart.
import { esc } from './md.js';
import { uiIcon } from './preview.js';
import { menu } from './workspace.js';

const STORAGE = 'olympus.notes.tabs';

export function createNoteTabs({ bar, state, project, select, close }) {
  let kept = [], preview = null, current = null, lastKept = null, drag = null;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE));
    if (Array.isArray(saved?.ids)) {
      kept = [...new Set(saved.ids.filter(id => typeof id === 'string'))];
      lastKept = current = kept.includes(saved.active) ? saved.active : kept[0] || null;
    }
  } catch { /* Start with the last note. */ }

  const order = () => preview ? [...kept, preview] : kept;
  const isKept = id => kept.includes(id);
  function save() {
    if (isKept(current)) lastKept = current;
    if (kept.length) localStorage.setItem(STORAGE, JSON.stringify({ ids: kept, active: lastKept }));
    else localStorage.removeItem(STORAGE);
  }
  function open(id, keep = false) {
    if (!state.notes.has(id)) return;
    current = id;
    if (keep && !isKept(id)) {
      kept.push(id);
      if (id === preview) preview = null;
    } else if (!isKept(id)) preview = id;
    save();
    draw();
  }
  function retain(id) {
    if (id && id === preview && id === current) open(id, true);
  }
  function remove(id) {
    const index = order().indexOf(id);
    if (index < 0) return;
    if (preview === id) preview = null;
    else kept.splice(index, 1);
    if (id === current) current = order()[index] || order()[index - 1] || null;
    if (id === lastKept) lastKept = kept[index] || kept[index - 1] || null;
    save();
  }
  function reconcile() {
    for (const id of order().slice()) if (!state.notes.has(id)) remove(id);
  }

  function reveal() {
    bar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function draw() {
    bar.hidden = !kept.length;
    const html = bar.hidden ? '' : order().map(id => {
      const note = state.notes.get(id);
      if (!note) return '';
      const p = project(note.projectId);
      const title = esc(note.title);
      const hint = [note.title, p?.name, id === preview && 'Preview · Double-click to keep open'].filter(Boolean).join(' — ');
      return `<div class="note-tab${id === preview ? ' temporary' : ''}" data-tab-note="${esc(id)}" draggable="true">
        <button role="tab" class="note-pick" title="${esc(hint)}" aria-controls="notes-paper">
          ${p ? `<i aria-hidden="true" class="note-source" data-project-color="${esc(p.color)}"></i>` : ''}
          <span>${title}</span>
        </button>
        <button class="note-close" title="Close tab" aria-label="Close ${title}">${uiIcon('close')}</button>
      </div>`;
    }).join('');
    // Selection must not replace the target between the two clicks of a double-click.
    const redraw = bar.snapshot !== html;
    if (redraw) { bar.innerHTML = html; bar.snapshot = html; }
    for (const tab of bar.children) {
      const active = tab.dataset.tabNote === current;
      tab.classList.toggle('active', active);
      tab.querySelector('.note-pick').setAttribute('aria-selected', active);
    }
    if (redraw || bar.selected !== current) reveal();
    bar.selected = current;
  }

  const idAt = e => e.target.closest('[data-tab-note]')?.dataset.tabNote;
  bar.onclick = e => {
    const id = idAt(e);
    if (!id) return;
    if (e.target.closest('.note-close')) close(id);
    else select(id);
  };
  bar.ondblclick = e => { if (!e.target.closest('.note-close')) retain(idAt(e)); };
  bar.onkeydown = e => {
    if (!e.target.matches('.note-pick') || e.altKey || e.metaKey || e.ctrlKey) return;
    const ids = order(), index = ids.indexOf(idAt(e));
    const dest = { ArrowLeft: (index + ids.length - 1) % ids.length, ArrowRight: (index + 1) % ids.length,
      Home: 0, End: ids.length - 1 }[e.key];
    if (dest == null) return;
    e.preventDefault();
    bar.children[dest].querySelector('.note-pick').focus();
  };
  bar.oncontextmenu = e => {
    const id = idAt(e);
    if (!id) return;
    menu(e, [
      ...(id === preview ? [['Keep Open', () => select(id, true)]] : []),
      ['Close Tab', () => close(id)],
    ]);
  };
  bar.onwheel = e => {
    if (bar.scrollWidth > bar.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      bar.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  };
  new ResizeObserver(reveal).observe(bar);

  function endDrag() {
    drag = null;
    for (const tab of bar.children) tab.classList.remove('before', 'after');
  }
  function insertBefore(e) {
    const tab = e.target.closest('[data-tab-note]');
    const i = tab ? kept.indexOf(tab.dataset.tabNote) : -1;
    if (i < 0) return kept.length;
    const r = tab.getBoundingClientRect();
    return i + Number(e.clientX > r.left + r.width / 2);
  }
  const tabMime = 'application/x-olympus-note-tab';
  // A drag given up after the bar was drawn again never said so (its dragend is not heard here): what
  // comes over the bar now says by its types whether it is one of these tabs.
  const dragging = e => {
    if (drag && !e.dataTransfer?.types?.includes(tabMime)) endDrag();
    return !!drag;
  };
  bar.ondragstart = e => {
    drag = idAt(e);
    if (!drag) return;
    e.dataTransfer.setData(tabMime, drag);
    e.dataTransfer.effectAllowed = 'move';
  };
  bar.ondragover = e => {
    if (!dragging(e)) return;
    e.preventDefault();
    const i = insertBefore(e);
    for (const [n, tab] of [...bar.children].entries()) {
      tab.classList.toggle('before', n === i);
      tab.classList.toggle('after', n === i - 1 && i === bar.children.length);
    }
  };
  bar.ondrop = e => {
    if (!dragging(e)) return;
    e.preventDefault();
    const id = drag, before = insertBefore(e), from = kept.indexOf(id);
    endDrag();
    if (from >= 0) kept.splice(from, 1);
    else if (preview === id) preview = null;
    else return;
    kept.splice(before - Number(from >= 0 && from < before), 0, id);
    save();
    draw();
  };
  bar.ondragend = endDrag;
  return { open, retain, remove, reconcile, draw, isKept,
    get current() { return current; },
    get openIds() { return new Set(order()); },
  };
}
