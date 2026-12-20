// A copy button for the code blocks of replies: in a conversation, in Quick Ask and in a session read
// from outside Olympus. One button for the whole window, shown at the corner of the block the pointer
// is on. The blocks stay exactly as md.js draws them: diagrams.js and thumbs.js move them into
// figures and read their text, and a block can be replaced at any moment while a reply arrives.
import { uiIcon } from './preview.js';

const BLOCK = 'pre.code';
const PAD = 5;
const DONE_MS = 1200;

export function mountCodeCopy({ toast } = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'code-copy';
  btn.hidden = true;
  let pre = null, scroller = null, timer = null, frame = 0;

  function label(done) {
    btn.innerHTML = uiIcon(done ? 'check' : 'copy');
    btn.title = done ? 'Copied' : 'Copy code';
    btn.setAttribute('aria-label', btn.title);
    btn.classList.toggle('done', done);
  }
  label(false);

  function hide() {
    pre = scroller = null;
    btn.hidden = true;
    clearTimeout(timer);
    label(false);
  }

  // At the top right of the part of the block that is in view, so that a long block has it at hand
  // wherever you are in it.
  function place() {
    frame = 0;
    if (!pre) return;
    if (!pre.isConnected || pre.hidden || !pre.offsetParent) { hide(); return; }
    const r = pre.getBoundingClientRect();
    const box = scroller?.isConnected ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    const size = 24;
    // The code of a diagram has the figure's own buttons in that corner: beside them, in their row.
    const tools = pre.closest('.figure')?.querySelector('.figure-tools')?.getBoundingClientRect();
    const top = tools?.width ? Math.max(tools.top + (tools.height - size) / 2, box.top + PAD) : Math.max(r.top, box.top) + PAD;
    // Too little of it in view to put a button on.
    if (top + size > Math.min(r.bottom, box.bottom) - 2) { btn.hidden = true; return; }
    btn.hidden = false;
    btn.style.top = `${top}px`;
    btn.style.left = `${(tools?.width ? tools.left - 4 : r.left + pre.clientLeft + pre.clientWidth - PAD) - size}px`;
  }
  const later = () => { if (pre && !frame) frame = requestAnimationFrame(place); };

  function over(target) {
    if (btn.contains(target)) return;
    const next = target?.closest?.(BLOCK) || null;
    if (next === pre) return;
    if (!next) { hide(); return; }
    clearTimeout(timer);
    label(false);
    pre = next;
    scroller = null;
    for (let up = next.parentElement; up && up !== document.body; up = up.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(up).overflowY)) { scroller = up; break; }
    }
    // A dialog is drawn above everything outside it.
    const home = next.closest('dialog') || document.body;
    if (btn.parentElement !== home) home.append(btn);
    place();
  }

  // Not while text is being selected: the pointer passes over many blocks then.
  document.addEventListener('mouseover', (e) => { if (!e.buttons) over(e.target); });
  document.addEventListener('mouseup', (e) => over(document.elementFromPoint(e.clientX, e.clientY)));
  document.documentElement.addEventListener('mouseleave', hide);
  document.addEventListener('scroll', later, { capture: true, passive: true });
  window.addEventListener('resize', later);

  btn.onmousedown = (e) => e.preventDefault();   // what is selected, and where you type, stay as they are
  btn.onclick = async () => {
    const block = pre;
    if (!block) return;
    const text = (block.querySelector('code') || block).textContent.replace(/\n$/, '');
    try { await navigator.clipboard.writeText(text); }
    catch { toast?.('Could not copy the code.', true); return; }
    if (pre !== block) return;
    label(true);
    clearTimeout(timer);
    timer = setTimeout(() => label(false), DONE_MS);
  };
  return { hide };
}
