// Each chat keeps its own ordered draft in memory. The existing message format
// is used at the send boundary, including queue, steer and CLI history.
export function hasDraft({ parts = [], tail = '' } = {}, attachments) {
  return !!attachments?.length || !!tail.trim() || parts.some(p => p.text.trim());
}

export function draftText({ parts = [], tail = '' } = {}) {
  const blocks = [];
  for (const part of parts) {
    const text = part.text.trimEnd();
    if (!text) continue;
    if (!part.quote) { blocks.push(text); continue; }
    const prefix = part.source ? 'In ' + part.source + ':\n' : '';
    blocks.push(prefix + text.split('\n').map(line => ('> ' + line).trimEnd()).join('\n'));
  }
  return [...blocks, tail].join('\n\n').trim();
}

// Joining replies on either side of a removed quote must keep both replies.
export function unwrapQuote(draft, index, keepText) {
  const items = [...draft.parts, { text: draft.tail }];
  const target = items[index];
  if (!target?.quote) return draft;
  let from = index, to = index;
  if (items[index - 1] && !items[index - 1].quote) from--;
  if (!items[index + 1].quote) to++;
  const text = items.slice(from, to + 1).filter(p => !p.quote || keepText).map(p => p.text).filter(Boolean).join('\n\n');
  items.splice(from, to - from + 1, ...(text || to === items.length - 1 ? [{ text }] : []));
  const tail = items.pop().text;
  return { parts: items, tail };
}

export function mountDraft(root, saved, onChange) {
  const editor = root.querySelector('.draft-editor');
  const parts = editor.querySelector('.draft-parts');
  const input = editor.querySelector('[data-input]');
  let draft = saved || { parts: [], tail: '' };
  const changed = () => {
    draft.tail = input.value;
    onChange(draft.parts.length || draft.tail ? draft : null);
  };
  input.oninput = changed;

  function render() {
    input.value = draft.tail;
    parts.replaceChildren();
    draft.parts.forEach((part, index) => {
      const field = document.createElement('textarea');
      field.rows = 1;
      field.value = part.text;
      field.setAttribute('aria-label', part.quote ? 'Edit quoted text' : 'Edit reply');
      field.oninput = () => { part.text = field.value; changed(); };
      if (!part.quote) {
        field.className = 'draft-reply';
        parts.append(field);
        return;
      }
      const block = document.createElement('div');
      block.className = 'draft-quote';
      const body = document.createElement('div');
      body.className = 'quote-body';
      if (part.source) {
        const source = document.createElement('div');
        source.className = 'quote-source';
        source.textContent = part.source;
        source.title = part.source;
        body.append(source);
      }
      field.placeholder = 'Quoted text';
      body.append(field);
      block.append(body);
      for (const [keep, label, symbol] of [[true, 'Convert quote to plain text', 'T'], [false, 'Remove quote', '×']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', label);
        button.className = keep ? 'quote-plain' : 'quote-remove';
        button.textContent = symbol;
        button.onclick = () => {
          draft = unwrapQuote(draft, index, keep);
          render();
          changed();
          input.focus();
        };
        block.append(button);
      }
      parts.append(block);
    });
  }

  render();
  if (draft.parts.length) requestAnimationFrame(() => { editor.scrollTop = editor.scrollHeight; });
  return {
    hasText: () => hasDraft({ parts: draft.parts, tail: input.value }),
    text: () => draftText({ parts: draft.parts, tail: input.value }),
    append(text, source) {
      if (input.disabled || !text.trim()) return;
      if (input.value.trim()) draft.parts.push({ text: input.value.trimEnd() });
      draft.parts.push({ quote: true, text, source });
      draft.tail = '';
      render();
      changed();
      input.focus({ preventScroll: true });
      editor.scrollTop = editor.scrollHeight;
    },
    // Back from the queue: before what you have written since.
    restore(text) {
      if (draft.parts.length) draft.parts.unshift({ text });
      else draft.tail = [text, input.value].filter(s => s.trim()).join('\n\n');
      render();
      changed();
      input.focus({ preventScroll: true });
    },
    clear() {
      draft = { parts: [], tail: '' };
      render();
      changed();
    },
  };
}
