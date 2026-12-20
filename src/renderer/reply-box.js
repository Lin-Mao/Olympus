// The box beside a quoted passage: reply to it at once, or add it to the message box as a chip and
// go on reading. One at a time. What was written is never lost: closing it some other way keeps the
// reply, as a chip or in the chip it came from.
import { esc } from './md.js';
import { uiIcon } from './preview.js';

const GAP = 10;
let current = null;

// quote, source: what is replied to. reply: written so far. anchor(): where it is on screen now, or null.
// range: the quoted text in this page, marked while the box is open. agent: Claude or Codex.
// chip: editing a chip in the message box, which has Remove instead of Add.
// add(reply), keep(reply), remove(), send(reply) -> true when it went out.
// canSend: false before the session exists. busy: it will be queued. owner: the pane it belongs to, see closeReplyBox.
export function openReplyBox({ quote, source = '', reply = '', anchor, range, agent = 'Claude', chip = null, canSend = true, busy = false, owner = null, add, keep, remove, send, toast }) {
  current?.close();
  const box = document.createElement('div');
  box.className = 'reply-box';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', `Reply to ${agent}`);
  const mac = navigator.platform.startsWith('Mac');
  const sendLabel = `${busy ? 'Queue reply' : 'Send reply'} · ${mac ? '⌘' : 'Ctrl+'}↵`;
  box.innerHTML = `${source ? `<div class="rb-from">${uiIcon('note')}<span>${esc(source)}</span></div>` : ''}
    <blockquote class="rb-quote" title="Show all">${esc(quote.trim())}</blockquote>
    <div class="rb-row"><textarea rows="1" placeholder="Reply to ${esc(agent)}" aria-label="Reply to ${esc(agent)}"></textarea>
      ${chip ? `<button class="rb-btn" data-remove title="Remove" aria-label="Remove">${uiIcon('trash')}</button>`
        : `<button class="rb-btn" data-add title="Add to message · ↵" aria-label="Add to message">${uiIcon('plus')}</button>`}
      ${canSend ? `<button class="rb-btn" data-send title="${sendLabel}" aria-label="${busy ? 'Queue reply' : 'Send reply'}">${uiIcon('send')}</button>` : ''}
    </div>`;
  document.body.append(box);
  const field = box.querySelector('textarea');
  const sendBtn = box.querySelector('[data-send]');
  const quoteEl = box.querySelector('.rb-quote');
  field.value = reply;
  const sync = () => { if (sendBtn) sendBtn.disabled = !field.value.trim(); };
  sync();
  quoteEl.onclick = () => { quoteEl.classList.toggle('all'); place(); };
  if (range && CSS.highlights) CSS.highlights.set('reply-quote', new Highlight(range));
  chip?.classList.add('editing');

  function place() {
    const a = anchor?.();
    if (!a) return;
    const { width, height } = box.getBoundingClientRect();
    const left = Math.max(8, Math.min(a.left - 12, innerWidth - width - 8));
    // Above what it replies to, or below when there is no room; a chip is near the bottom: always above.
    const above = a.top - height - GAP;
    const top = chip || above >= 8 ? above : a.bottom + GAP;
    box.style.left = left + 'px';
    // Always whole on screen, also when what it replies to was scrolled away.
    box.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
  }
  place();

  let done = false, listening = false;
  const close = () => {
    if (current !== self) return;
    current = null;
    listening = null;   // closed before it began to listen: do not begin
    const text = field.value.trim();
    if (!done) {
      if (chip) keep?.(text);
      else if (text) { add?.(text); toast?.('Kept in the message box'); }
    }
    chip?.classList.remove('editing');
    CSS.highlights?.delete('reply-quote');
    box.remove();
    document.removeEventListener('pointerdown', outside, true);
    removeEventListener('resize', place);
    document.removeEventListener('scroll', place, true);
  };
  const finish = (fn) => { done = true; close(); fn?.(); };
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  box.querySelector('[data-add]')?.addEventListener('click', () => finish(() => add?.(field.value.trim())));
  box.querySelector('[data-remove]')?.addEventListener('click', () => finish(() => remove?.()));
  const go = async () => {
    const text = field.value.trim();
    if (!text || sendBtn.disabled) return;
    sendBtn.disabled = true;
    const ok = await send?.(text);
    if (ok) finish();
    else sendBtn.disabled = false;
  };
  sendBtn?.addEventListener('click', go);
  field.oninput = () => { sync(); place(); };
  field.onkeydown = (e) => {
    // Enter or Escape while choosing characters belongs to the input method.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); if (sendBtn) go(); }
    else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (chip) finish(() => keep?.(field.value.trim()));
      else finish(() => add?.(field.value.trim()));
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  // Not the click that opened it.
  setTimeout(() => { if (listening === false) { listening = true; document.addEventListener('pointerdown', outside, true); } });
  addEventListener('resize', place);
  document.addEventListener('scroll', place, true);
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  const self = { close, box, owner };
  current = self;
  return self;
}

// What was written is kept (see close). owner: only if it belongs to this pane.
// Returns whether one was open.
export function closeReplyBox(owner) {
  if (!current || (owner && current.owner !== owner)) return false;
  current.close();
  return true;
}
