// Reply to a selection: the box beside it (reply-box.js), for the composer in the same pane.
import { quoteButton, uiIcon } from './preview.js';

const GAP = 8;

// A selection as plain text, without the blank lines between blocks piling up.
const tidy = (s) => s.replace(/ /g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

// The conversation the text is in gets an `olympus:quote` event with it, so with two side by side the
// quote goes to the right message box (createChatPane in app.js).
export function quoteSelection() {
  let btn = null, save = null;
  let dragging = false;

  function hide() { btn?.remove(); save?.remove(); btn = save = null; }

  // The selected part of the timeline. Dragging past its end still counts up to there.
  function selected() {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const from = range.startContainer;
    const list = (from.nodeType === Node.ELEMENT_NODE ? from : from.parentElement)?.closest('.chat-timeline');
    if (!list?.clientHeight) return null;   // elsewhere, or in a conversation that is not showing
    const text = tidy(sel.toString());
    if (!text) return null;
    const box = list.getBoundingClientRect();
    return { text, list, box, line: firstLine(range, box), seq: Number((from.nodeType === Node.ELEMENT_NODE ? from : from.parentElement)?.closest('[data-event-seq]')?.dataset.eventSeq) || null };
  }

  // Where the first visible line of selected text is. Asks the text itself: a selected paragraph
  // reports its whole width. Null when the selection is scrolled out of view.
  function firstLine(range, box) {
    const root = range.commonAncestorContainer;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let line = null;
    for (let n = root.nodeType === Node.TEXT_NODE ? root : walk.nextNode(); n; n = walk.nextNode()) {
      if (!range.intersectsNode(n) || !n.data.trim()) continue;
      const part = document.createRange();
      part.setStart(n, n === range.startContainer ? range.startOffset : 0);
      part.setEnd(n, n === range.endContainer ? range.endOffset : n.length);
      for (const r of part.getClientRects()) {
        if (!r.width || r.bottom <= box.top || r.top >= box.bottom) continue;
        if (!line) line = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        else if (r.top < line.bottom - 2) line = { left: Math.min(line.left, r.left), right: Math.max(line.right, r.right), top: Math.min(line.top, r.top), bottom: Math.max(line.bottom, r.bottom) };
        else return line;
      }
    }
    return line;
  }

  function place() {
    if (dragging) return;
    const s = selected();
    if (!s) { hide(); return; }
    if (!btn) {
      btn = quoteButton();
      btn.onclick = () => {
        const now = selected();
        hide();
        if (!now) return;
        const range = window.getSelection().rangeCount ? window.getSelection().getRangeAt(0).cloneRange() : null;
        window.getSelection().removeAllRanges();
        now.list.dispatchEvent(new CustomEvent('olympus:quote', { bubbles: true, detail: { text: now.text, range, rect: now.line } }));
      };
      save = document.createElement('button');
      save.className = 'ask-btn memory-save';
      save.innerHTML = uiIcon('memory');
      save.title = 'Save to memory';
      save.setAttribute('aria-label', save.title);
      save.onmousedown = ev => ev.preventDefault();
      save.onclick = () => {
        const now = selected();
        hide();
        window.getSelection().removeAllRanges();
        if (now) now.list.dispatchEvent(new CustomEvent('olympus:remember', {
          bubbles: true, detail: { text: now.text, seq: now.seq },
        }));
      };
      document.body.append(btn, save);
    }
    // Above the first visible line, or below it when there is no room. Scrolled away: wait out of sight.
    btn.hidden = save.hidden = !s.line;
    if (btn.hidden) return;
    const { width, height } = btn.getBoundingClientRect();
    const r = s.line;
    const above = r.top - height - GAP;
    const extra = save.offsetWidth + 4;
    btn.style.left = `${Math.max(s.box.left + GAP, Math.min(s.box.right - width - GAP, (r.left + r.right) / 2 - width / 2))}px`;
    const x = parseFloat(btn.style.left);
    save.style.left = (x + width + extra <= s.box.right ? x + width + 4 : x - extra) + 'px';
    save.style.top = btn.style.top = `${above >= s.box.top + 2 ? above : Math.min(r.bottom + GAP, s.box.bottom - height - GAP)}px`;
  }

  document.addEventListener('mousedown', (e) => {
    if (btn?.contains(e.target) || save?.contains(e.target)) return;
    dragging = e.button === 0;
    hide();
  });
  // After the click has had its effect on the selection.
  document.addEventListener('mouseup', () => { dragging = false; setTimeout(place); });
  document.addEventListener('selectionchange', place);
  document.addEventListener('scroll', () => { if (btn) place(); }, true);
  window.addEventListener('resize', () => { if (btn) place(); });
  // Escape drops the selection first; without one it stops the agent (app.js).
  document.addEventListener('keydown', (e) => {
    if (!btn || document.querySelector('.image-preview[open]')) return;
    if (e.key !== 'Escape') { setTimeout(() => { if (btn) place(); }); return; }   // a shortcut may have changed the view
    e.preventDefault();
    window.getSelection().removeAllRanges();
    hide();
  }, true);
}
