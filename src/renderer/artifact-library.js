import { esc, fileName } from './md.js';
import { createViewer, kindIcon, kindLabel, uiIcon } from './preview.js';
import { artifactMime, artifactURL, matchingArtifacts } from './artifact-ref.mjs';

const nameOf = a => fileName(a.rel);
const version = a => a.versions.at(-1);
const iconButton = (action, icon, label) =>
  `<button class="icon-btn" data-${action} title="${esc(label)}" aria-label="${esc(label)}">${uiIcon(icon)}</button>`;

// One catalog, with independent selections for the global library and the note picker.
export function createArtifactLibrary({ api, state, el, ago, menu, attempt, toast, workspace, openSession, setShelf }) {
  const project = a => state.projects.find(p => p.id === a.projectId);
  const metadata = a => {
    const p = project(a);
    return `<span class="note-source" data-project-color="${esc(p?.color || '')}"><span>${esc(p?.name || 'No project')}</span></span>
      <span>${kindLabel(a.kind)}</span>${version(a) ? `<span>v${version(a)}</span>` : ''}
      ${a.missing ? '<span class="missing">File missing</span>' : ''}`;
  };
  async function reload() {
    const rows = await attempt(() => api.artifacts.list());
    if (rows) setShelf(rows);
  }
  async function copyLink(id) {
    if (!state.shelf.has(id)) return;
    await attempt(async () => {
      await navigator.clipboard.writeText(artifactURL(id));
      toast('Artifact link copied');
    });
  }
  function actions(e, a) {
    const owner = state.tasks.get(a.sessionId);
    menu(e, [
      ['Copy Link', () => copyLink(a.id)],
      ...(owner ? [['Open source session', () => openSession(owner.id)]] : []),
      [owner ? 'Move to another session…' : 'Choose a session…', () => workspace().moveArtifact(a)],
      ...(a.missing ? [] : [['Show in Finder', () => api.reveal(a.path)]]),
      ['Remove from Artifacts', () => workspace().unkeep(a)],
    ]);
  }

  function catalog(picking) {
    const box = document.createElement('aside');
    box.className = 'art-index' + (picking ? ' art-picker' : '');
    box.innerHTML = `<header><strong>${picking ? 'Insert Artifact' : 'Artifacts'}</strong><span class="art-count"></span><span class="spacer"></span>
      ${picking ? iconButton('close','close','Close picker') : iconButton('refresh','reload','Refresh')}</header>
      <div class="art-filters"><label class="library-search">${uiIcon('search')}<input type="search" placeholder="Search artifacts" aria-label="Search artifacts"></label>
      <select class="input" aria-label="Filter artifacts by project"></select></div>
      <div class="art-rows"></div>`;
    const search = box.querySelector('input'), filter = box.querySelector('select'), list = box.querySelector('.art-rows');
    const byEvent = e => state.shelf.get(e.target.closest('[data-art-id]')?.dataset.artId);
    function draw() {
      const rows = matchingArtifacts([...state.shelf.values()], filter.value, search.value);
      box.querySelector('.art-count').textContent = rows.length;
      const html = rows.map(a => {
        const name = nameOf(a);
        return `<div class="art-row" data-art-id="${esc(a.id)}">
          <button class="art-select" title="${esc(a.path)}" draggable="true" aria-current="${!picking && selected === a.id}">
            <span class="tile">${kindIcon(a.kind)}</span>
            <span class="art-info"><span class="art-name">${esc(name)}</span><span class="art-meta">${metadata(a)}</span></span>
          </button>
          ${picking ? '' : iconButton('options', 'more', 'Options for ' + name)}
        </div>`;
      }).join('') || `<p class="art-message">${state.shelf.size ? 'No matching artifacts.' : 'Bookmark a file in a session to keep it here.'}</p>`;
      if (html !== list.snapshot) { list.innerHTML = html; list.snapshot = html; }
    }
    function refresh(scope = filter.value) {
      const html = '<option value="">All projects</option><option value="none">No project</option>' +
        state.projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
      if (filter.snapshot !== html) { filter.innerHTML = html; filter.snapshot = html; }
      filter.value = scope || '';
      if (filter.selectedIndex < 0) filter.value = '';
      draw();
    }
    search.oninput = filter.onchange = () => {
      draw();
      if (!picking && selected && !list.querySelector('[aria-current=true]')) close();
    };
    search.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') list.querySelector('.art-select')?.click();
      if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; draw(); }
    };
    list.onclick = e => {
      const a = byEvent(e);
      if (!a) return;
      if (e.target.closest('[data-options]')) {
        const rect = e.target.closest('button').getBoundingClientRect();
        actions({ preventDefault() {}, clientX: rect.left, clientY: rect.bottom }, a);
      } else if (picking) {
        const use = insert;
        close();
        use?.(a.id);
      } else { display(a, el); reload(); }
    };
    list.oncontextmenu = e => {
      const a = byEvent(e);
      if (a && !picking) actions(e, a);
    };
    list.ondragstart = e => {
      const a = byEvent(e);
      if (!a) return;
      e.dataTransfer.setData(artifactMime, a.id);
      e.dataTransfer.effectAllowed = 'copy';
    };
    if (picking) box.querySelector('[data-close]').onclick = () => close();
    else box.querySelector('[data-refresh]').onclick = reload;
    return { box, search, refresh, draw };
  }

  // The reader is moved next to the note, never into the current project's workspace.
  const index = catalog(false), picker = catalog(true);
  const reader = document.createElement('aside');
  reader.className = 'art-reader';
  reader.innerHTML = '<header></header><div class="side art-preview"></div><div class="art-message" hidden></div>';
  const header = reader.querySelector('header'), preview = reader.querySelector('.art-preview'), message = reader.querySelector('.art-message');
  const placeholder = document.createElement('div');
  placeholder.className = 'art-placeholder';
  placeholder.innerHTML = uiIcon('keep') + '<span>Select an artifact to preview it</span>';
  el.append(index.box, placeholder);
  let selected = null, item = null, insert = null, host = null, noteTop = 0;
  const viewer = createViewer({
    api, el: preview, prefix: 'artifact-', getTask: id => state.shelf.get(id),
    toast, attempt, menu, save() {}, copy: source => workspace().copy(source),
    open: file => {
      const a = state.shelf.get(selected);
      const other = a && [...state.shelf.values()].find(b => b.projectId === a.projectId && b.cwd === a.cwd && b.rel === file.rel);
      if (other) display(other, host);
      else toast('Open the source session to view other files.');
    },
  });
  function close(parent) {
    if (!host || (parent && parent !== host)) return false;
    const paper = host.querySelector('.note-paper');
    viewer.show(null, []);
    reader.remove();
    picker.box.remove();
    if (paper) paper.scrollTop = noteTop;
    placeholder.hidden = false;
    selected = item = insert = host = null;
    if (state.view === 'artifacts') index.draw();
    return true;
  }
  function display(a, parent) {
    if (!a || !parent) return;
    const owner = state.tasks.get(a.sessionId);
    const available = a.kind && (!a.missing || version(a));
    const refresh = selected !== a.id || item?.cwd !== a.cwd || item?.rel !== a.rel ||
      item?.missing !== a.missing || item?.updatedAt !== a.updatedAt;
    selected = a.id;
    host = parent;
    placeholder.hidden = true;
    if (reader.parentNode !== parent) parent.append(reader);
    if (parent === el) index.draw();
    const title = nameOf(a);
    header.innerHTML = `<div class="art-info"><div class="art-name" title="${esc(a.path)}">${esc(title)}</div>
      <div class="art-meta">${metadata(a)}<span>${esc(ago(a.updatedAt))}</span></div></div>
      ${owner ? iconButton('source','chat','Open source session · ' + owner.title) : ''}
      ${iconButton('copy-link','copy','Copy Link')}${iconButton('close','close','Close preview')}`;
    header.querySelector('[data-close]').onclick = () => close();
    header.querySelector('[data-copy-link]').onclick = () => copyLink(a.id);
    if (owner) header.querySelector('[data-source]').onclick = () => openSession(owner.id);
    preview.hidden = !available;
    message.hidden = !!available;
    if (available) {
      if (refresh) {
        item = { scope: a.id, cwd: a.cwd, missing: a.missing, rel: a.rel, title, kind: a.kind,
          updatedAt: a.updatedAt, v: a.missing ? version(a) : null };
        viewer.show(item, [item]);
      }
    } else {
      viewer.show(null, []);
      item = null;
      message.textContent = a.missing ? 'File missing. No preview is available.' : 'Preview is not available for this file type.';
      if (!a.missing) {
        const button = document.createElement('button');
        button.className = 'btn small';
        button.textContent = 'Open in default app';
        button.onclick = () => { if (confirm('Open “' + title + '” in its default app?')) api.openPath(a.path); };
        message.append(button);
      }
    }
    if (a.notice) attempt(() => api.artifacts.opened(a.id));
  }

  function choose(parent, projectId, use) {
    close();
    noteTop = parent.querySelector('.note-paper').scrollTop;
    host = parent;
    insert = use;
    host.append(picker.box);
    picker.search.value = '';
    picker.refresh(projectId);
    picker.search.focus();
    reload();
  }
  function open(id, parent) {
    const a = state.shelf.get(id);
    if (!a) return toast('This document is no longer in Artifacts.');
    close();
    noteTop = parent.querySelector('.note-paper').scrollTop;
    display(a, parent);
    reload();
  }
  function paintLink(box) {
    const a = state.shelf.get(box.dataset.ref);
    const button = box.querySelector('.ref-open');
    const card = box.classList.contains('ref-card');
    const name = a ? nameOf(a) : 'Artifact unavailable';
    const html = card
      ? `<span class="tile">${kindIcon(a?.kind)}</span><span class="art-info"><span class="art-name">${esc(name)}</span>
          <span class="art-meta"><span class="ref-type">Artifact</span>${a ? metadata(a) : 'Removed from Artifacts'}</span></span>${a ? uiIcon('external') : ''}`
      : `${uiIcon('keep')}${esc(name)}`;
    button.title = name;
    button.disabled = !a;
    if (button.snapshot !== html) { button.innerHTML = html; button.snapshot = html; }
  }
  function linkMenu(e, id, remove) {
    menu(e, [
      ...(state.shelf.has(id) ? [['Copy Link', () => copyLink(id)]] : []),
      ['Remove link from note', remove],
    ]);
  }
  function refresh() {
    document.querySelectorAll('.note-ref.ref-artifact').forEach(paintLink);
    if (state.view === 'artifacts') index.refresh();
    if (insert) picker.refresh();
    if (selected) {
      const a = state.shelf.get(selected);
      if (a) display(a, host);
      else close();
    }
  }
  return {
    enter() { index.refresh(); reload(); },
    find() { index.search.focus(); index.search.select(); },
    close, choose, open, refresh, copyLink, paintLink, linkMenu,
  };
}
