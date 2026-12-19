// Pasted web content with a table, as Markdown. A table copied from a reply, a web page, Excel or Numbers
// arrives as HTML, and its plain text has no pipes: the note would show loose lines. ⇧⌘V pastes plain text.
const BLOCKS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'FIGURE', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK', 'BUTTON', 'svg', 'SVG', 'NOSCRIPT']);

// Tables only: other pasted HTML goes in as the plain text it comes with.
export function hasTable(html) { return /<table[\s>]/i.test(html || ''); }

const squash = s => s.replace(/[ \t\r\n ]+/g, ' ');

function inline(node, ctx = {}) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { out += squash(n.nodeValue); continue; }
    if (n.nodeType !== 1 || SKIP.has(n.nodeName)) continue;
    const inner = () => inline(n, ctx);
    switch (n.nodeName) {
      case 'BR': out += ctx.cell ? ' ' : '\n'; break;
      case 'STRONG': case 'B': out += wrap(inner(), '**'); break;
      case 'EM': case 'I': out += wrap(inner(), '*'); break;
      case 'S': case 'DEL': case 'STRIKE': out += wrap(inner(), '~~'); break;
      case 'CODE': case 'KBD': case 'SAMP': { const t = n.textContent.replace(/\s+/g, ' ').trim(); out += t ? (t.includes('`') ? '`` ' + t + ' ``' : '`' + t + '`') : ''; break; }
      case 'A': {
        const text = inner().trim();
        const href = n.getAttribute('href') || '';
        out += /^(https?:|mailto:|olympus:)/i.test(href) && text ? `[${text}](${href.replace(/[()\s]/g, encodeURIComponent)})` : text;
        break;
      }
      case 'IMG': out += n.getAttribute('alt') || ''; break;
      default: out += BLOCKS.has(n.nodeName) || /^(H\d|LI|UL|OL|PRE|BLOCKQUOTE|TABLE|TR)$/.test(n.nodeName) ? ' ' + inner() + ' ' : inner();
    }
  }
  return out;
}
const wrap = (text, sign) => {
  const t = text.trim();
  if (!t) return text;
  const [lead] = text.match(/^\s*/), [trail] = text.match(/\s*$/);
  return lead + sign + t + sign + trail;
};

function table(node) {
  const rows = [...node.querySelectorAll('tr')].filter(tr => tr.closest('table') === node);
  const grid = rows.map(tr => {
    const cells = [];
    for (const c of tr.children) {
      if (!/^T[DH]$/.test(c.nodeName)) continue;
      const text = inline(c, { cell: true }).trim().replace(/\|/g, '\\|') || ' ';
      cells.push(text);
      for (let i = 1; i < Math.min(Number(c.getAttribute('colspan')) || 1, 50); i++) cells.push(' ');
    }
    return cells;
  }).filter(r => r.length);
  if (!grid.length) return '';
  const width = Math.max(...grid.map(r => r.length));
  const line = r => `| ${[...r, ...Array(width - r.length).fill(' ')].join(' | ')} |`;
  return [line(grid[0]), `|${' --- |'.repeat(width)}`, ...grid.slice(1).map(line)].join('\n');
}

function blocks(node, depth = 0) {
  const out = [];
  let text = '';
  const flush = () => { const t = text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').trim(); if (t) out.push(t); text = ''; };
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { text += squash(n.nodeValue); continue; }
    if (n.nodeType !== 1 || SKIP.has(n.nodeName)) continue;
    const name = n.nodeName;
    if (/^H[1-6]$/.test(name)) { flush(); out.push('#'.repeat(Number(name[1])) + ' ' + inline(n).trim()); }
    else if (name === 'TABLE') { flush(); const t = table(n); if (t) out.push(t); }
    else if (name === 'PRE') { flush(); out.push('```\n' + n.textContent.replace(/\n$/, '') + '\n```'); }
    else if (name === 'UL' || name === 'OL') { flush(); out.push(list(n, depth)); }
    else if (name === 'BLOCKQUOTE') { flush(); out.push(blocks(n, depth).split('\n').map(l => '> ' + l).join('\n')); }
    else if (name === 'HR') { flush(); out.push('---'); }
    else if (BLOCKS.has(name)) { flush(); const b = blocks(n, depth); if (b) out.push(b); }
    else if (name === 'BR') text += '\n';
    else text += inline({ childNodes: [n] });
  }
  flush();
  return out.join('\n\n');
}

function list(node, depth) {
  let i = Number(node.getAttribute('start')) || 1;
  const pad = '  '.repeat(depth);
  return [...node.children].filter(li => li.nodeName === 'LI').map(li => {
    const box = li.querySelector(':scope > input[type=checkbox]');
    const mark = node.nodeName === 'OL' ? `${i++}.` : '-';
    const own = li.ownerDocument.createElement('div');
    const nested = [];
    for (const c of li.childNodes) {
      if (c.nodeName === 'UL' || c.nodeName === 'OL') nested.push(c);
      else if (c !== box) own.append(c.cloneNode(true));
    }
    const body = blocks(own, depth).replace(/\n+/g, ' ');
    const task = box ? (box.checked ? '[x] ' : '[ ] ') : '';
    return [`${pad}${mark} ${task}${body}`, ...nested.map(l => list(l, depth + 1))].join('\n');
  }).join('\n');
}

// root: the parsed body of the pasted HTML.
export function htmlToMarkdown(root) {
  return blocks(root).replace(/\n{3,}/g, '\n\n').trim();
}
