// Small, safe Markdown renderer for agent output. Everything is HTML-escaped
// first, so agent text can never inject markup into the app.

// The name of a file as it is shown: the last part of its path, without the marks that are not seen
// but turn letters around (so that "report[U+202E]gnp.exe" does not read "reportexe.png"), and on one line.
// Only for showing: the file is still opened, linked and saved under its own name.
export const fileName = (p) => String(p ?? '').split('/').pop().replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(/[\x00-\x1f\x7f]+/g, ' ');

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
    else if (part.some((l) => l.trim())) out.push(`<div>${esc(part.join('\n').replace(/^(?:[^\S\n]*\n)+/, '').trimEnd())}</div>`);
  }
  return out.join('');
}

// $$…$$, \[…\], \(…\) and $…$ on one line. A dollar before a space or a digit after it is money.
const MATH = /\$\$([^$\n]+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|(?<![\w$\\])\$(?![\s$\d])((?:[^$\n\\]|\\.)+?)(?<!\s)\$(?![\w$])/g;

// Local destinations are data for a button, never an href. Decode Markdown
// escapes and URL escapes exactly once, keeping literal # and ? when encoded.
export function localPath(destination) {
  let path = destination.trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, '');
  if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1);
  path = path.replace(/\\([()])/g, '$1').split(/[?#]/, 1)[0];
  if (/^file:/i.test(path)) {
    if (!/^file:(?:\/\/(?:localhost)?)?\/(?!\/)/i.test(path)) return null;
    path = path.replace(/^file:(?:\/\/(?:localhost)?)?/i, '');
  }
  try { path = decodeURIComponent(path); } catch { return null; }
  if (!path || /^(?:[a-z][\w+.-]*:|\/\/)|[\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/i.test(path)) return null;
  return path.includes('/') || /\.[^./\s]+$/.test(path) ? path : null;
}

function documentLinks(s, keep) {
  const button = (whole, image, label, dest) => {
    const path = localPath(dest.replace(/&(?:lt|gt|amp|quot|#39);/g, entity =>
      ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" })[entity]));
    if (!path) return whole;
    const text = label || esc(fileName(path) || path);
    return keep('<button type="button" class="doc-link" data-local-path="' + esc(path) + '"' +
      (image ? ' data-image-link' : '') + '>' + text + '</button>');
  };
  // Accept spaces and balanced parentheses, including Finder's "name (2)".
  s = s.replace(/(!?)\[([^\]\n]*)\]\(((?:[^()\n\\]|\\[()]|\((?:[^()\n]|\([^()\n]*\))*\))*)\)/g, button);
  return s.replace(/^[ \t]*(?:&lt;)?(file:\/[^\n]*?)(?:&gt;)?[ \t]*$/gim,
    (whole, path) => button(whole, '', '', path));
}

// A line longer than this is not prose (a page of data on one line) and is shown as written. The patterns
// below look on to the end of the line for what closes a formula, a link or a heading, from every place
// one could begin: on one line of 50,000 characters that took 2 to 5 seconds, each time the reply was
// drawn, and the window waited. Shorter lines are drawn exactly as before.
const LONG_LINE = 10000;

function renderInline(s, local) {
  if (s.length > LONG_LINE) {
    const lines = s.split('\n');
    // Nothing below reaches over the end of a line, so the other lines are done one by one.
    if (lines.some((l) => l.length > LONG_LINE)) return lines.map((l) => (l.length > LONG_LINE ? l.replace(/\u0000/g, '\ufffd') : renderInline(l, local))).join('\n');
  }
  // s is already escaped. NUL is reserved for placeholders.
  s = s.replace(/\u0000/g, '\ufffd');
  const codes = [];
  const keep = (html) => { codes.push(html); return `\u0000${codes.length - 1}\u0000`; };
  s = s.replace(/(?<!`)(`{1,8})(?!`)([^\n]*?[^`\n])\1(?!`)/g, (_, ticks, c) => keep(`<code>${ticks.length > 1 ? c.replace(/^ (.*) $/, '$1') : c}</code>`));
  // Formulas: shown as written until math.js has drawn them.
  s = s.replace(MATH, (whole, a, b, c, d) => keep(`<span class="math" data-display="${a !== undefined || b !== undefined}" data-tex="${a ?? b ?? c ?? d}">${whole}</span>`));
  if (local) s = documentLinks(s, keep);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  const link = (url, text) => keep(`<a href="${url}" target="_blank" rel="noreferrer">${text}</a>`);
  // An address can hold a pair of brackets, as many on Wikipedia do.
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/(?:[^()\s\u0000]|\([^()\s\u0000]*\))+)\)/g, (_, text, url) => link(url, text));
  // A bare address ends before Chinese text and before the punctuation of the sentence it is in.
  s = s.replace(/(^|&quot;|&#39;|[\s(>*\u3000-\u303f\uff00-\uffef\u3400-\u9fff])(https?:\/\/(?:[^\s<>()\u0000\u3000-\u303f\uff00-\uffef\u3400-\u9fff]|\([^\s<>()]*\))+)/g, (_, before, url) => {
    const end = /(?:[.,;:!?'"*]|&quot;|&#39;|&gt;|&lt;)+$/.exec(url.replace(/&amp;/g, '\u0001\u0001\u0001\u0001\u0001'))?.[0].length || 0;
    const clean = end ? url.slice(0, -end) : url;
    return before + link(clean, clean) + url.slice(clean.length);
  });
  for (let i = 0; i < 3 && s.includes('\u0000'); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => codes[+n]);   // code inside a link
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
  return `<div class="file-slot" data-path="${esc(file)}">${esc(fileName(file))}</div>`;
}

// The code block that starts at line i: [html, the line after it]. It ends at as many signs as it
// began with, so a block can show one that has fewer. The language says which blocks are diagrams
// (diagrams.js).
function readFence(lines, i) {
  const [, indent, mark, lang] = FENCE.exec(lines[i]);
  const end = new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`);
  const buf = [];
  for (i += 1; i < lines.length && !end.test(lines[i]); i++) buf.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i].trimStart());
  return [`<pre class="code" data-lang="${lang.toLowerCase()}"><code>${buf.join('\n')}</code></pre>`, i + 1];
}

// The list that starts at line i, with the lists indented under its items: [html, the line after it].
// A blank line or a code block ends a list, so the next part goes on from its own number.
const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const FENCE = /^(\s*)(`{3,}|~{3,})([^\s`]*)[^`]*$/;
function readList(lines, i, inline) {
  const [, { length: indent }, first] = ITEM.exec(lines[i]);
  const items = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || (items.length && m[1].length < indent)) break;
    if (items.length && m[1].length > indent + 1) {
      const [html, next] = readList(lines, i, inline);
      items.at(-1).under += html;
      i = next;
      continue;
    }
    if (!m[2] !== !first) break;   // from numbers to bullets, or back
    const item = { text: m[3], under: '' };
    i += 1;
    while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !ITEM.test(lines[i]) && !VISUAL.test(lines[i])) {
      if (FENCE.test(lines[i])) {
        const [html, next] = readFence(lines, i);
        item.under += html;
        i = next;
      } else if (item.under) break;   // text after the code starts a paragraph
      else { item.text += ' ' + lines[i].trim(); i += 1; }
    }
    items.push(item);
  }
  const html = items.map(({ text, under }) => {
    const box = text.match(/^\[( |x|X)\]\s+(.*)$/);
    return box ? `<li class="check ${box[1] === ' ' ? '' : 'done'}">${inline(box[2])}${under}</li>` : `<li>${inline(text)}${under}</li>`;
  }).join('');
  return [first ? `<ol${Number(first) === 1 ? '' : ` start="${Number(first)}"`}>${html}</ol>` : `<ul>${html}</ul>`, i];
}

// A formula on lines of its own: [html, the line after it], or null when it has no end.
function displayMath(raw, i) {
  const open = /^\s*(\$\$|\\\[)/.exec(raw[i])[1];
  const close = open === '$$' ? '$$' : '\\]';
  let text = raw[i].trim().slice(2);
  for (let n = i; n < raw.length && n < i + 60; n++) {
    if (n > i) { if (!raw[n].trim()) return null; text += `\n${raw[n]}`; }
    const at = text.indexOf(close);
    if (at < 0) continue;
    if (text.slice(at + 2).trim()) return null;
    const tex = text.slice(0, at).trim();
    return tex ? [`<div class="math" data-display="true" data-tex="${esc(tex)}">${esc(raw.slice(i, n + 1).join('\n'))}</div>`, n + 1] : null;
  }
  return null;
}

export function renderMarkdown(src, canPreview, depth = 0) {
  const inline = s => renderInline(s, canPreview);
  // A tab is as deep as four spaces, or nested lists would be flat.
  const raw = String(src || '').split('\n').map((l) => l.replace(/^[ \t]+/, (w) => w.replaceAll('\t', '    ')));
  const lines = raw.map(esc);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE.test(line)) {
      const [html, next] = readFence(lines, i);
      out.push(html);
      i = next;
      continue;
    }
    const formula = /^\s*(?:\$\$|\\\[)/.test(raw[i]) && displayMath(raw, i);
    if (formula) { out.push(formula[0]); i = formula[1]; continue; }
    const slot = fileSlot(raw[i], canPreview);
    if (slot) { out.push(slot); i += 1; continue; }
    const h = line.length <= LONG_LINE && line.match(/^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/);
    if (h) { const n = Math.min(6, h[1].length + 2); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i += 1; continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push('<hr>'); i += 1; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      // \| and a | inside code are part of a cell.
      const row = (l) => l.trim().replace(/`[^`]*`/g, (c) => c.replace(/\\?\|/g, '\u0001')).replace(/\\\|/g, '\u0001').replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim().replaceAll('\u0001', '|')));
      const head = row(line);
      i += 2;
      const body = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { body.push(row(lines[i])); i += 1; }
      out.push(`<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (ITEM.test(line)) {
      const [html, next] = readList(lines, i, inline);
      out.push(html);
      i = next;
      continue;
    }
    if (/^&gt;\s?/.test(line) && depth < 8) {
      const buf = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) { buf.push(raw[i].replace(/^>\s?/, '')); i += 1; }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'), canPreview, depth + 1)}</blockquote>`);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const buf = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|&gt;|\||\$\$|\\\[)/.test(lines[i]) && !FENCE.test(lines[i]) && !VISUAL.test(lines[i])) { buf.push(lines[i]); i += 1; }
    out.push(`<p>${inline(buf.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }
  return out.join('\n');
}
