// Small, safe Markdown renderer for agent output. Everything is HTML-escaped
// first, so agent text can never inject markup into the app.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A message the user typed: shown as written, except that lines quoted with > look like a quote.
export function renderMessage(text) {
  const lines = String(text ?? '').split('\n');
  const quoted = (l) => /^>( |$)/.test(l);
  if (!lines.some(quoted)) return esc(text);
  const out = [];
  for (let i = 0; i < lines.length;) {
    const start = i;
    const q = quoted(lines[i]);
    while (i < lines.length && quoted(lines[i]) === q) i += 1;
    const part = lines.slice(start, i);
    if (q) out.push(`<blockquote>${esc(part.map((l) => l.replace(/^> ?/, '')).join('\n'))}</blockquote>`);
    // The quote's own margins stand in for the blank lines around it.
    else if (part.some((l) => l.trim())) out.push(`<div>${esc(part.join('\n').replace(/^(\s*\n)+|(\n\s*)+$/g, ''))}</div>`);
  }
  return out.join('');
}

function inline(s) {
  // s is already escaped
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
  return s;
}

// Some replies omit the private-use delimiters. Only recognize a complete
// standalone marker, never an inline mention or a line inside a code fence.
const VISUAL = /^\s*(?:\ue200visualize\ue202(.*)\ue201|visualize[ \t]*(\{.*\}))\s*$/;
function fileSlot(line, canPreview) {
  const m = VISUAL.exec(line);
  if (!m) return null;
  let file;
  try { file = JSON.parse(m[1] ?? m[2]).path; } catch { return null; }
  if (typeof file !== 'string' || !file.trim() || /[\x00-\x1f\x7f]/.test(file)) return null;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(file) || /^(?:[a-z][\w+.-]*:|\/\/|\\|~\/)/i.test(file)) return null;
  // Plain text must not turn into a button that launches an external application.
  if (m[2] && canPreview && !canPreview(file)) return null;
  return `<div class="file-slot" data-path="${esc(file)}">${esc(file.split('/').pop())}</div>`;
}

// The list that starts at line i, with the lists indented under its items: [html, the line after it].
// A blank line or a code block ends a list, so the next part goes on from its own number.
const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
function readList(lines, i) {
  const [, { length: indent }, first] = ITEM.exec(lines[i]);
  const items = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || (items.length && m[1].length < indent)) break;
    if (items.length && m[1].length > indent + 1) {
      const [html, next] = readList(lines, i);
      items.at(-1).under += html;
      i = next;
      continue;
    }
    if (!m[2] !== !first) break;   // from numbers to bullets, or back
    const item = { text: m[3], under: '' };
    i += 1;
    while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !ITEM.test(lines[i]) && !VISUAL.test(lines[i])) { item.text += ' ' + lines[i].trim(); i += 1; }
    items.push(item);
  }
  const html = items.map(({ text, under }) => {
    const box = text.match(/^\[( |x|X)\]\s+(.*)$/);
    return box ? `<li class="check ${box[1] === ' ' ? '' : 'done'}">${inline(box[2])}${under}</li>` : `<li>${inline(text)}${under}</li>`;
  }).join('');
  return [first ? `<ol${Number(first) === 1 ? '' : ` start="${Number(first)}"`}>${html}</ol>` : `<ul>${html}</ul>`, i];
}

export function renderMarkdown(src, canPreview) {
  const raw = String(src || '').split('\n');
  const lines = raw.map(esc);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```(\S*)/);
    if (fence) {
      const buf = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i += 1; }
      i += 1;
      // The language says which blocks are diagrams (diagrams.js).
      out.push(`<pre class="code" data-lang="${fence[1].toLowerCase()}"><code>${buf.join('\n')}</code></pre>`);
      continue;
    }
    const slot = fileSlot(raw[i], canPreview);
    if (slot) { out.push(slot); i += 1; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`); i += 1; continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push('<hr>'); i += 1; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const head = row(line);
      i += 2;
      const body = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { body.push(row(lines[i])); i += 1; }
      out.push(`<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (ITEM.test(line)) {
      const [html, next] = readList(lines, i);
      out.push(html);
      i = next;
      continue;
    }
    if (/^&gt;\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) { buf.push(lines[i].replace(/^&gt;\s?/, '')); i += 1; }
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const buf = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,4}\s|[-*+]\s|\d+[.)]\s|&gt;|\|)/.test(lines[i]) && !VISUAL.test(lines[i])) { buf.push(lines[i]); i += 1; }
    out.push(`<p>${inline(buf.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }
  return out.join('\n');
}
