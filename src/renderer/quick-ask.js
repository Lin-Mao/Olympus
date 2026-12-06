import { agentIcon } from './icons.js';
import { uiIcon } from './preview.js';
import { renderMarkdown } from './md.js';

const bolt = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.3 20.3 3 21l.9-4.7A9.3 9.3 0 1 1 8.5 21"/><path d="m13.5 5.8-5.1 6.8h4.1l-1.8 5.3 5.5-7.1H12z" fill="currentColor" stroke-width=".7"/></svg>';
const bookmark = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h14v18l-7-4.6L5 21zM9 9h6m-3-3v6"/></svg>';

export function mountQuickAsk({ api, state, toast }) {
  const open = document.querySelector('#quick-open');
  open.innerHTML = bolt;
  open.title = 'Quick Ask (' + (navigator.platform.startsWith('Mac') ? '⇧⌘N' : 'Ctrl+Shift+N') + ')';
  const resume = document.createElement('button');
  resume.id = 'quick-resume';
  resume.hidden = true;
  resume.innerHTML = bolt + 'Quick Ask<span></span>';
  document.body.append(resume);
  let panel;
  let restoreSelection;

  function hide() {
    panel.close();
    restoreSelection?.();
    restoreSelection = null;
    open.setAttribute('aria-expanded', 'false');
  }

  function toggle() {
    if (document.querySelector('.modal-back, .image-preview[open]')) return;
    if (!panel) panel = createPanel();
    if (panel.open) {
      hide();
      resume.hidden = false;
    } else {
      const editor = document.activeElement;
      if (editor instanceof HTMLTextAreaElement || (editor instanceof HTMLInputElement && editor.selectionStart != null)) {
        const { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = editor;
        restoreSelection = () => {
          if (document.activeElement !== editor) return;
          editor.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
          editor.scrollTop = scrollTop;
          editor.scrollLeft = scrollLeft;
        };
      }
      resume.hidden = true;
      open.setAttribute('aria-expanded', 'true');
      panel.showModal();
      const field = panel.querySelector('textarea');
      field.focus({ preventScroll: true });
      field.oninput();
      const last = panel.querySelector('.quick-thread .md:last-child');
      if (last && resume.classList.contains('ready')) last.scrollIntoView({ block: 'nearest' });
      resume.classList.remove('ready', 'error');
    }
  }
  // Retain the original editor as the dialog's focus return target.
  open.onmousedown = resume.onmousedown = e => e.preventDefault();
  open.onclick = resume.onclick = toggle;
  api.workspace.onShortcut(input => { if (input.key === 'n' && input.shiftKey) toggle(); });

  function createPanel() {
    const dialog = document.createElement('dialog');
    dialog.id = 'quick-ask';
    dialog.setAttribute('aria-labelledby', 'quick-title');
    dialog.innerHTML = `
      <header>${bolt}<h2 id="quick-title">Quick Ask</h2>
        <label class="quick-provider"><span></span>${uiIcon('chevron')}
          <select aria-label="Provider"><option value="claude">Claude</option><option value="codex">Codex</option></select>
        </label>
        <button data-minimize title="Minimize" aria-label="Minimize"><svg class="ui-ico" viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
        <button data-close title="Close and discard (Esc)" aria-label="Close and discard">${uiIcon('close')}</button>
      </header>
      <div class="quick-thread" role="log" aria-label="Temporary conversation"></div>
      <div class="quick-error" role="alert"></div>
      <div class="quick-compose">
        <textarea autofocus rows="1" placeholder="Ask anything…" aria-label="Question" spellcheck="false" autocomplete="off"></textarea>
        <button class="send-btn" disabled></button>
      </div>
      <button data-save hidden>${bookmark}Save as chat</button>`;
    const get = selector => dialog.querySelector(selector);
    const thread = get('.quick-thread');
    const field = get('textarea');
    const select = get('select');
    const error = get('.quick-error');
    const send = get('.send-btn');
    const save = get('[data-save]');
    let busy = false, saving = false, answered = false;
    select.value = state.settings?.defaultAgent === 'codex' ? 'codex' : 'claude';
    select.onchange = () => {
      get('.quick-provider span').innerHTML = agentIcon(select.value) + select.selectedOptions[0].text;
    };
    select.onchange();
    function sync() {
      send.disabled = saving || (!busy && !field.value.trim());
      send.dataset.icon = busy ? 'stop' : 'send';
      send.innerHTML = busy ? '' : uiIcon('send');
      send.title = busy ? 'Stop' : 'Send';
      send.setAttribute('aria-label', send.title);
      field.placeholder = busy ? 'Waiting for reply…' : answered ? 'Ask a follow-up…' : 'Ask anything…';
      field.readOnly = busy || saving;
      select.disabled = answered || busy;
      select.parentElement.title = answered ? 'Start a new Quick Ask to change provider' : 'Choose provider';
      save.hidden = !answered || busy;
      save.disabled = saving;
      get('[data-close]').disabled = saving;
      resume.classList.toggle('working', busy);
      if (dialog.open) {
        field.style.height = 'auto';
        field.style.height = Math.min(field.scrollHeight, 120) + 'px';
      }
    }
    function dismiss() {
      if (dialog.open) hide();
      dialog.remove();
      panel = null;
      resume.hidden = true;
      resume.classList.remove('working', 'ready', 'error');
      open.setAttribute('aria-expanded', 'false');
    }
    function discard() {
      if (saving) return;
      dismiss();
      api.quickAsk.discard().catch(err => toast(err.message, true));
    }
    dialog.oncancel = e => { e.preventDefault(); discard(); };
    dialog.onclick = e => {
      if (e.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) toggle();
    };
    get('[data-close]').onclick = discard;
    get('[data-minimize]').onclick = toggle;
    dialog.onkeydown = e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); discard(); }
      if (e.target === field && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat && !busy && !send.disabled) send.click();
      }
    };
    field.oninput = sync;
    send.onclick = async () => {
      if (busy) {
        await api.quickAsk.stop().catch(err => { error.textContent = err.message; });
        return;
      }
      const question = field.value;
      const user = document.createElement('div');
      user.className = 'quick-question';
      user.textContent = question.trim();
      const reply = document.createElement('div');
      reply.className = 'quick-thinking';
      reply.textContent = select.selectedOptions[0].text + ' is thinking…';
      thread.append(user, reply);
      field.value = '';
      error.textContent = '';
      busy = true;
      sync();
      thread.scrollTop = thread.scrollHeight;
      try {
        const answer = await api.quickAsk.ask(select.value, question);
        if (panel !== dialog) return;
        answered = true;
        reply.className = 'md';
        reply.innerHTML = renderMarkdown(answer);
      } catch (err) {
        if (panel !== dialog) return;
        user.remove();
        reply.remove();
        field.value = question;
        error.textContent = err.message;
      } finally {
        if (panel === dialog) {
          busy = false;
          sync();
          if (dialog.open) {
            if (document.activeElement === send) field.focus();
            reply.scrollIntoView({ block: 'nearest' });
          } else {
            resume.classList.add('ready');
            resume.classList.toggle('error', !!error.textContent);
          }
        }
      }
    };
    save.onclick = async () => {
      saving = true;
      sync();
      try {
        const id = await api.quickAsk.save();
        if (field.value) state.drafts.set(id, { parts: [], tail: field.value });
        dismiss();
        toast('Saved to Recents');
      } catch (err) {
        saving = false;
        error.textContent = err.message;
        sync();
      }
    };
    document.body.append(dialog);
    sync();
    return dialog;
  }
}
