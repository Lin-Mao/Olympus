// Diagrams in a reply are shown where the agent wrote them: Mermaid and SVG blocks become pictures
// that open in the preview pane, with their code one click away. Mermaid is drawn by a sandboxed
// frame (src/preview/diagram.js). Both end up as <img>, where scripts and web requests do not run.
import { blockKind, blockTitle } from './preview.js';

const MAX_HEIGHT = 360;    // .figure-pic in styles.css
const READABLE = 0.64;     // 14px text at this scale is 9px, as small as it should get
const CUT_SCALE = 0.75;    // how large a diagram is drawn when only its top fits
const TIMEOUT = 10000;   // a diagram that never finishes must not hold up the others
const KEEP = 200;
const dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)');

const drawn = new Map();      // theme + code -> picture, or null when it cannot be drawn
const redraws = new WeakMap(); // figure -> draw it in the other colors. Weak: a conversation that is drawn again is gone
let frame = null;             // resolves to the window that draws
let line = Promise.resolve(); // one diagram at a time
let count = 0;

// SVG text -> { src, width, height }; null when it is not a drawing an <img> can show.
export function picture(svg) {
  // The drawing is only ever shown as an image, where nothing in it runs. Parsing it here would still
  // try its event attributes against this page's policy, so they are renamed first.
  const inert = (s) => s.replace(/<[^>]+>/g, (tag) => tag.replace(/(\s)on([a-z]+\s*=)/gi, '$1data-on$2'));
  const parse = (s) => new DOMParser().parseFromString(inert(s), 'image/svg+xml');
  let doc = parse(svg.trim());
  // Agents leave out namespaces that a browser does not miss in a web page.
  if (doc.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg' || doc.querySelector('parsererror')) {
    const add = (name, uri) => (new RegExp(`\\s${name}\\s*=`).test(svg) ? '' : ` ${name}="${uri}"`);
    doc = parse(svg.trim().replace(/<svg\b/i, (m) => m + add('xmlns', 'http://www.w3.org/2000/svg') + add('xmlns:xlink', 'http://www.w3.org/1999/xlink')));
  }
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.querySelector('parsererror')) return null;
  const box = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const boxed = box.length === 4 && box[2] > 0 && box[3] > 0;
  const px = (name) => { const m = /^\s*([\d.]+)(px)?\s*$/.exec(root.getAttribute(name) || ''); return m ? Number(m[1]) : 0; };
  let width = px('width');
  let height = px('height');
  if (boxed) {
    if (!width) width = height ? height * box[2] / box[3] : box[2];
    if (!height) height = width * box[3] / box[2];
  } else {
    width ||= 300;
    height ||= 150;
    root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  }
  root.setAttribute('width', width);
  root.setAttribute('height', height);
  return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(doc))}`, width, height };
}

function drawer() {
  frame ||= new Promise((resolve, reject) => {
    const el = document.createElement('iframe');
    el.className = 'diagram-drawer';
    el.setAttribute('sandbox', 'allow-scripts');
    el.setAttribute('aria-hidden', 'true');
    el.tabIndex = -1;
    const ready = (e) => {
      if (e.source !== el.contentWindow || !e.data?.ready) return;
      window.removeEventListener('message', ready);
      clearTimeout(timer);
      resolve(el);
    };
    const timer = setTimeout(() => { window.removeEventListener('message', ready); el.remove(); reject(new Error('Mermaid did not load.')); }, TIMEOUT);
    window.addEventListener('message', ready);
    el.src = 'olympus-preview://lib/diagram.html';
    document.body.append(el);
  });
  return frame;
}

async function ask(code, isDark) {
  const el = await drawer().catch((err) => { frame = null; throw err; });
  const id = ++count;
  return new Promise((resolve, reject) => {
    const done = (fn, value) => { window.removeEventListener('message', answer); clearTimeout(timer); fn(value); };
    const answer = (e) => {
      if (e.source !== el.contentWindow || e.data?.olympus !== 'diagram' || e.data.id !== id) return;
      done(resolve, e.data.svg || null);   // null: Mermaid cannot read it
    };
    // Start over with a fresh frame: this one is stuck.
    const timer = setTimeout(() => { el.remove(); frame = null; done(resolve, null); }, TIMEOUT);
    window.addEventListener('message', answer);
    el.contentWindow.postMessage({ olympus: 'diagram', id, code, dark: isDark }, '*');
  });
}

// The picture if it is known already (or null if it cannot be drawn), otherwise a promise of it.
// Conversations are drawn again often, and must not flicker.
function draw(kind, code) {
  const isDark = !!dark?.matches;
  const key = `${kind === 'svg' ? 'svg' : isDark}\n${code}`;
  if (drawn.has(key)) return drawn.get(key);
  const keep = (value) => {
    drawn.delete(key);
    drawn.set(key, value);
    if (drawn.size > KEEP) drawn.delete(drawn.keys().next().value);
    return value;
  };
  if (kind === 'svg') return keep(picture(code));
  const job = line.then(() => ask(code, isDark)).then((svg) => {
    const pic = svg && picture(svg);
    if (!pic) drawn.set(`${!isDark}\n${code}`, null);   // other colors will not help
    return keep(pic);
  }, (err) => { console.warn('diagram:', err.message); drawn.delete(key); return null; });   // may work next time
  line = job;
  return keep(job);
}

// What a diagram is about, for its tab and for screen readers: its own title or the heading above it.
function titleOf(pre, kind, code) {
  const own = blockTitle(kind, code, '') || /^---\n[\s\S]*?^title:\s*(.+)$[\s\S]*?^---$/m.exec(code)?.[1];
  if (own) return own.trim();
  for (let el = pre.previousElementSibling; el; el = el.previousElementSibling) {
    if (/^H[3-6]$/.test(el.nodeName)) return el.textContent.trim().slice(0, 80);
  }
  return blockTitle(kind, code);
}

// Put pictures in place of the diagrams in `md`, a rendered reply.
//   open({ kind, code, title }): show it large. resize(figure, change): change the figure's height
//   without moving what you are reading.
export function showDiagrams(md, { open, resize }) {
  for (const pre of md.querySelectorAll('pre.code')) {
    const code = pre.textContent;
    const kind = blockKind(pre.dataset.lang, code);
    if (kind !== 'mermaid' && kind !== 'svg') continue;
    const first = draw(kind, code);
    if (first === null) continue;
    const title = titleOf(pre, kind, code);
    const figure = document.createElement('div');
    figure.className = `figure ${kind}`;
    figure.innerHTML = '<button class="figure-open"><span class="figure-pic"><img alt="" draggable="false"><span class="figure-more">Show all</span></span></button><div class="figure-tools"><button data-code aria-pressed="false">Code</button><button data-open>Open</button></div>';
    const [big, tools] = figure.children;
    const img = big.querySelector('img');
    big.title = 'Open in the preview';
    big.setAttribute('aria-label', `${title}: open in the preview`);
    pre.replaceWith(figure);
    pre.hidden = true;
    figure.insertBefore(pre, tools);
    big.onclick = tools.querySelector('[data-open]').onclick = () => open({ kind, code, title });
    tools.querySelector('[data-code]').onclick = (e) => {
      pre.hidden = !pre.hidden;
      big.hidden = !pre.hidden;
      e.currentTarget.setAttribute('aria-pressed', String(!pre.hidden));
    };

    let size;
    const fill = (pic) => {
      figure.classList.remove('waiting');
      if (!pic) { pre.hidden = false; figure.replaceWith(pre); return; }   // its code says more than a blank
      size = { width: pic.width, height: pic.height };
      img.src = pic.src;
      // The final size is known before the image has loaded, so nothing moves when it does.
      img.style.aspectRatio = `${pic.width} / ${pic.height}`;
      // A tall flowchart squeezed into the height is too small to read: show its top, readable.
      // (A picture that is no diagram with text, like most SVG, is better seen whole.)
      const whole = Math.min(1, MAX_HEIGHT / pic.height);
      const cut = kind === 'mermaid' && whole < READABLE;
      figure.classList.toggle('cut', cut);
      img.style.width = `${pic.width * (cut ? CUT_SCALE : whole)}px`;
    };
    const show = (pic) => {
      if (!pic?.then) { fill(pic); return; }
      if (!img.src) figure.classList.add('waiting');
      pic.then((p) => {
        // Recoloring a diagram of the same size must not scroll a reader near the end.
        if (figure.isConnected && (!p || size?.width !== p.width || size?.height !== p.height)) resize(figure, () => fill(p));
        else if (p) fill(p);
      });
    };
    if (kind === 'mermaid') redraws.set(figure, () => show(draw(kind, code)));
    show(first);
  }
}

dark?.addEventListener('change', () => { for (const figure of document.querySelectorAll('.figure.mermaid')) redraws.get(figure)?.(); });
