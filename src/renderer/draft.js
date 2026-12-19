// Each chat keeps its own draft in memory: replies to quoted passages, shown as chips above the message
// box, then what is typed in it. The existing message format is used at the send boundary, including
// queue, steer and CLI history: each quote as `> ` lines, with "In <file>:" before a quote from a
// document, then its reply.
// A chip is { quote: true, text: the quoted passage, source?: the file it is from, reply? }.

const joined = (...texts) => texts.map(s => (s || '').trim()).filter(Boolean).join('\n\n');

// Drafts saved before the chips had quotes and replies as separate parts. A reply after a quote
// belongs to it; text before the first quote goes in front of what is typed.
export function normalize({ parts = [], tail = '' } = {}) {
  const chips = [], lead = [];
  for (const p of parts) {
    if (p.quote) chips.push({ quote: true, text: p.text, ...(p.source ? { source: p.source } : {}), reply: p.reply || '' });
    else if (chips.length) chips.at(-1).reply = joined(chips.at(-1).reply, p.text);
    else lead.push(p.text);
  }
  return { parts: chips, tail: lead.some(s => s.trim()) ? joined(...lead, tail) : tail };
}

export function hasDraft(draft, attachments) {
  const { parts = [], tail = '' } = draft || {};
  return !!attachments?.length || !!tail.trim() || parts.some(p => p.text.trim() || p.reply?.trim());
}

export function chipText({ text, source, reply }) {
  const quote = text.trimEnd().split('\n').map(line => ('> ' + line).trimEnd()).join('\n');
  return joined((source ? 'In ' + source + ':\n' : '') + quote, reply);
}

export function draftText(draft) {
  const { parts, tail } = normalize(draft);
  return joined(...parts.filter(c => c.text.trim() || c.reply.trim()).map(c => (c.text.trim() ? chipText(c) : c.reply)), tail);
}

// A message back from the queue: its quotes become chips again. { parts, rest }
export function fromText(text) {
  const lines = String(text || '').split('\n');
  const parts = [], lead = [];
  let replies = null;
  for (let i = 0; i < lines.length;) {
    const named = /^In (.+):$/.exec(lines[i]);
    const at = named && lines[i + 1]?.startsWith('>') ? i + 1 : i;
    if (!lines[at].startsWith('>')) { (replies || lead).push(lines[i]); i++; continue; }
    const quoted = [];
    for (i = at; i < lines.length && lines[i].startsWith('>'); i++) quoted.push(lines[i].replace(/^> ?/, ''));
    replies = [];
    parts.push({ quote: true, text: quoted.join('\n'), ...(named ? { source: named[1] } : {}), lines: replies });
  }
  for (const p of parts) { p.reply = p.lines.join('\n').trim(); delete p.lines; }
  return { parts, rest: lead.join('\n').trim() };
}

// onEdit(chip, element): a chip was clicked, to edit its reply (reply-box.js).
export function mountDraft(root, saved, onChange, onEdit) {
  const editor = root.querySelector('.draft-editor');
  const row = editor.querySelector('.draft-parts');
  const input = editor.querySelector('[data-input]');
  let draft = normalize(saved || undefined);
  const changed = () => {
    draft.tail = input.value;
    onChange(draft.parts.length || draft.tail ? draft : null);
  };
  input.oninput = changed;

  function render() {
    input.value = draft.tail;
    row.replaceChildren(...draft.parts.map(chip => {
      const box = document.createElement('span');
      box.className = 'q-chip' + (chip.source ? ' from-file' : '');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'q-open';
      const label = chip.reply.trim() ? chip.reply : chip.text;
      open.innerHTML = '<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true">' + (chip.source
        ? '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6"/>' : '<path d="M4 4h16v13H9l-5 4Z"/>') + '</svg>';
      if (chip.source) open.append(Object.assign(document.createElement('span'), { className: 'q-src', textContent: chip.source }));
      open.append(Object.assign(document.createElement('span'), { className: 'q-label' + (chip.reply.trim() ? '' : ' q-only'), textContent: label.replace(/\s+/g, ' ').trim() }));
      open.title = (chip.source ? chip.source + '\n' : '') + '“' + chip.text.trim() + '”' + (chip.reply.trim() ? '\n\n' + chip.reply.trim() : '') + '\n\nClick to edit';
      open.setAttribute('aria-label', 'Edit reply to quote: ' + label.slice(0, 80));
      open.onclick = () => onEdit?.(chip, box);
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'q-x';
      x.title = 'Remove';
      x.setAttribute('aria-label', 'Remove quote');
      x.textContent = '×';
      x.onclick = () => { remove(chip); input.focus({ preventScroll: true }); };
      box.append(open, x);
      return box;
    }));
  }
  function remove(chip) {
    if (!draft.parts.includes(chip)) return;
    draft.parts = draft.parts.filter(c => c !== chip);
    render();
    changed();
  }

  render();
  return {
    hasText: () => hasDraft({ parts: draft.parts, tail: input.value }),
    text: () => draftText({ parts: draft.parts, tail: input.value }),
    has: chip => draft.parts.includes(chip),
    // A reply to a quote, from the box beside it.
    add(text, source, reply = '') {
      if (input.disabled || !text.trim()) return null;
      const chip = { quote: true, text, ...(source ? { source } : {}), reply: reply.trim() };
      draft.parts.push(chip);
      render();
      changed();
      return chip;
    },
    update(chip, reply) {
      if (!draft.parts.includes(chip)) return;
      chip.reply = reply.trim();
      render();
      changed();
    },
    remove,
    chipAt: chip => [...row.children][draft.parts.indexOf(chip)] || null,
    // Back from the queue: before what you have written since.
    restore(text) {
      const { parts, rest } = fromText(text);
      draft.parts = [...parts, ...draft.parts];
      draft.tail = joined(rest, input.value);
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
