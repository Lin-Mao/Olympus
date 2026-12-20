// Small previews of delivered files where a reply first mentions them. Intermediate
// files stay in Changes. The pictures come from src/main/thumbs.js
// and are only asked for once a card is on screen.
import { esc, fileName } from './md.js';
import { blockKind, blockTitle, kindIcon, kindLabel, kindOf } from './preview.js';

const MAX = 6;        // in one turn; the rest are in the cards at the end
const KEEP = 300;
const dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
const pictures = new Map();   // theme + file -> data: URL, so that drawing a conversation again does not flicker
const loads = new WeakMap();  // card -> load it now
const seen = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { seen.unobserve(e.target); loads.get(e.target)?.(); }
});

// kind, title: what it is. file(): { id, rel, v }, or a promise of it. get(id, rel, v): its picture.
function thumb({ kind, title, rel, file, get, open }) {
  const card = document.createElement('button');
  card.className = 'file-thumb';
  if (rel) card.dataset.rel = rel;
  card.title = 'Open in the preview';
  card.innerHTML = `<span class="thumb-pic">${kindIcon(kind)}</span><span class="art-text"><span class="art-name">${esc(title)}</span><span class="art-meta">${kindLabel(kind)}</span></span>`;
  card.onclick = open;
  if (!file) return card;   // No file reads for external links before the user's click.
  const pic = card.firstElementChild;
  const show = (src) => {
    let img = pic.querySelector('img');
    if (!img) { img = document.createElement('img'); img.alt = ''; img.draggable = false; pic.append(img); }
    img.src = src;
  };
  const load = async () => {
    const f = await file();
    if (!f) return;
    const key = JSON.stringify([!!dark?.matches, f.id, f.rel, f.v ?? null]);
    const src = pictures.get(key) || await get(f.id, f.rel, f.v).catch(() => null);
    if (!src) return;   // the icon stays
    if (f.v || f.rel.startsWith('__inline/')) {   // anything else can change on disk
      pictures.set(key, src);
      if (pictures.size > KEEP) pictures.delete(pictures.keys().next().value);
    }
    show(src);
  };
  loads.set(card, load);
  // Seen before: there at once.
  const now = file();
  const known = now && !now.then && pictures.get(JSON.stringify([!!dark?.matches, now.id, now.rel, now.v ?? null]));
  if (known) show(known); else seen.observe(card);
  return card;
}

dark?.addEventListener('change', () => {
  for (const card of document.querySelectorAll('.file-thumb')) if (card.querySelector('img')) loads.get(card)?.();
});

// Which of `files` (paths in the session folder) each text mentions first:
// [{ at: index of the text, rel }], in reading order.
export function mentions(texts, files) {
  const base = (p) => p.split('/').pop();
  const names = files.map(base);
  const found = [];
  files.forEach((rel, i) => {
    // Two files called index.html: only the full path says which one is meant.
    const name = names.filter((n) => n === names[i]).length > 1 ? rel : names[i];
    const re = new RegExp(`(?<![\\w.-])${name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?![\\w-]|\\.\\w)`);
    const at = texts.findIndex((t) => re.test(t));
    if (at >= 0) found.push({ at, rel, pos: texts[at].search(re) });
  });
  return found.sort((a, b) => a.at - b.at || a.pos - b.pos).map(({ at, rel }) => ({ at, rel }));
}

// Put cards into the replies of a finished turn. mds: the replies, rendered. files: Map of path ->
// { kind, v }. placed: Set of paths that have one already. card(rel): the settings for thumb().
// Returns whether anything changed.
export function placeThumbs(mds, files, placed, card) {
  const blocks = mds.flatMap((md) => [...md.children].filter((el) => !el.matches('pre, .figure, .page-block, .file-slot, .file-thumbs')));
  const left = [...files.keys()].filter((rel) => !placed.has(rel));
  // After [notes](./notes.md) becomes a button its text no longer contains
  // the filename. Use the actual target at that position, without changing
  // what the user sees or matching a same-named file outside the workspace.
  const mentionText = node => {
    if (node.dataset?.localPath) return files.has(node.dataset.localRel) ? ' ' + node.dataset.localRel + ' ' : ' ';
    if (!node.querySelector?.('[data-local-path]')) return node.textContent;
    return [...node.childNodes].map(mentionText).join('');
  };
  let changed = false;
  for (const { at, rel } of mentions(blocks.map(mentionText), left)) {
    if (placed.size >= MAX) break;
    let row = blocks[at].nextElementSibling;
    if (!row?.matches('.file-thumbs')) {
      row = document.createElement('div');
      row.className = 'file-thumbs';
      blocks[at].after(row);
    }
    row.append(thumb(card(rel)));
    placed.add(rel);
    changed = true;
  }
  return changed;
}

// Only strip a leading workspace root. The main process still resolves symlinks
// and checks the real path before reading a thumbnail or opening a preview.
export function previewPath(cwd, path) {
  if (!cwd) return null;
  const root = cwd.endsWith('/') ? cwd : cwd + '/';
  const prefix = [root, '/private' + root].find(dir => path.startsWith(dir));
  const file = prefix ? path.slice(prefix.length) : path;
  const rel = file.replace(/^\.\//, '');
  return /^(?:\/|~\/)|(?:^|\/)\.\.(?:\/|$)/.test(rel) || !kindOf(rel) ? null : rel;
}

// Keep links in a sentence inline. A link alone on a line (or a Markdown
// image) gets a card, independent of the turn's verified delivery list.
export function showDocumentLinks(md, { localFile, preview, open }) {
  const boundary = node => !node || node.nodeName === 'BR' || (node.nodeType === 3 && !node.textContent.trim());
  for (const link of md.querySelectorAll('button[data-local-path]')) {
    const path = link.dataset.localPath;
    const name = fileName(path) || path;
    const kind = kindOf(name);
    let button = link;
    if (link.hasAttribute('data-image-link') || (boundary(link.previousSibling) && boundary(link.nextSibling))) {
      const options = kind && preview(path);
      const title = link.textContent.trim() || name;
      button = thumb({ ...options, kind, title });
      button.dataset.localPath = path;
      button.classList.add('doc-card');
      if (!options) button.classList.add('no-picture');
      const action = kind ? kindLabel(kind) : 'File';
      button.querySelector('.art-meta').textContent = title === name ? action : action + ' · ' + name;
      link.replaceWith(button);
    } else button.dataset.localRel = localFile(path) || '';
    button.title = path;
    button.onclick = () => open(path, button);
  }
}

// Explicit markers in a reply set their own positions, independent of the automatic limit.
export function fillSlots(md, card, chip) {
  for (const slot of md.querySelectorAll('.file-slot')) {
    const made = card(slot.dataset.path);
    slot.replaceChildren(made ? thumb(made) : chip(slot.dataset.path));
  }
}

const WHOLE_PAGE = /<!doctype html|<html[\s>]/i;
export const isPage = (code) => WHOLE_PAGE.test(code);

// A whole web page written into the reply: its picture, with the code one click away.
export function showPages(md, { file, get, open }) {
  for (const pre of md.querySelectorAll('pre.code')) {
    const code = pre.textContent;
    if (blockKind(pre.dataset.lang, code) !== 'html' || !isPage(code)) continue;
    const block = { kind: 'html', code, title: blockTitle('html', code) };
    const box = document.createElement('div');
    box.className = 'page-block';
    let made = null;
    const tool = document.createElement('button');
    tool.className = 'page-code';
    tool.textContent = 'Code';
    tool.setAttribute('aria-pressed', 'false');
    tool.onclick = () => { pre.hidden = !pre.hidden; tool.setAttribute('aria-pressed', String(!pre.hidden)); };
    pre.replaceWith(box);
    pre.hidden = true;
    box.append(thumb({ kind: 'html', title: block.title, file: () => (made ||= file(block)), get, open: () => open(block) }), tool, pre);
  }
}
