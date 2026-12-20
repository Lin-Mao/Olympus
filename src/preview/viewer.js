// Renders one file inside a preview frame: Markdown (with KaTeX math and Mermaid), code, CSV,
// images and Mermaid diagrams. The file arrives as JSON in #olympus-src; libraries are local.
(function () {
  // Loaded by a test, where there is no page: only what works without one (the functions named here).
  if (typeof document === 'undefined') { module.exports = { parseCsv, csvColumns, tableBudget, blockMathStart }; return; }
  const src = JSON.parse(document.getElementById('olympus-src').textContent);
  const root = document.getElementById('root');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const LANG = {
    py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript', jsx: 'javascript',
    sh: 'bash', bash: 'bash', zsh: 'bash', yml: 'yaml', yaml: 'yaml', json: 'json', jsonl: 'json', toml: 'ini', ini: 'ini', cfg: 'ini',
    c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cu: 'cpp', cuh: 'cpp', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust',
    rb: 'ruby', php: 'php', swift: 'swift', r: 'r', jl: 'julia', lua: 'lua', pl: 'perl', scala: 'scala', m: 'objectivec',
    css: 'css', scss: 'scss', sql: 'sql', xml: 'xml', html: 'xml', htm: 'xml', svg: 'xml', md: 'markdown', markdown: 'markdown',
    mmd: 'plaintext', mermaid: 'plaintext', csv: 'plaintext', tsv: 'plaintext', txt: 'plaintext', log: 'plaintext', tex: 'latex', sty: 'latex', cls: 'latex', bib: 'latex', ipynb: 'json',
  };
  const ext = (src.name.split('.').pop() || '').toLowerCase();

  function banner(msg) {
    const b = document.createElement('div');
    b.className = 'banner';
    b.textContent = msg;
    document.body.prepend(b);
  }

  function highlight(code, lang) {
    if (!window.hljs || code.length > 400000) return esc(code);
    try {
      if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
      if (code.length < 100000) return hljs.highlightAuto(code).value;
    } catch { /* fall through */ }
    return esc(code);
  }

  function info(text) {
    const el = document.createElement('div');
    el.className = 'info';
    el.textContent = text;
    document.body.append(el);
  }

  let mermaidLoading = null;
  function renderMermaid(nodes) {
    if (!nodes.length) return;
    if (!mermaidLoading) {
      mermaidLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'olympus-preview://lib/mermaid.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('Could not load Mermaid.'));
        document.head.appendChild(s);
      }).then(() => mermaid.initialize(olympusMermaidConfig(document.documentElement.classList.contains('dark'))));
    }
    mermaidLoading.then(() => mermaid.run({ nodes })).catch((err) => {
      for (const n of nodes) n.outerHTML = `<pre class="error">${esc(err.message || err)}</pre>`;
    });
  }

  // ---------- code blocks: a button to copy one ----------
  const ICON = {
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6A2.5 2.5 0 0 0 13 3.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  };
  const COPY_BUTTON = `<button class="copy-code" type="button" title="Copy code" aria-label="Copy code">${ICON.copy}</button>`;

  // This frame may not use the clipboard on its own. A copy that follows a click in it is allowed, as on
  // any web page, so the text goes through a field that is selected for a moment. The click must reach
  // the frame as it is: one that is kept from taking the keyboard may not copy.
  function copyText(text) {
    const sel = getSelection();
    const ranges = Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i));
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
    document.body.append(field);
    field.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* not allowed here */ }
    field.remove();
    sel.removeAllRanges();   // what was selected in the document is selected again
    for (const r of ranges) sel.addRange(r);
    return ok;
  }

  function copyButtons() {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('.copy-code');
      if (!b) return;
      const ok = copyText(b.previousElementSibling.textContent.replace(/\n$/, ''));
      b.innerHTML = ok ? ICON.check : ICON.copy;
      b.title = ok ? 'Copied' : 'Could not copy. Select the code and copy it.';
      b.setAttribute('aria-label', b.title);
      b.classList.toggle('done', ok);
      b.classList.toggle('failed', !ok);
      clearTimeout(b.timer);
      b.timer = setTimeout(() => {
        b.innerHTML = ICON.copy;
        b.title = 'Copy code';
        b.setAttribute('aria-label', b.title);
        b.classList.remove('done', 'failed');
      }, ok ? 1200 : 4000);
    });
  }

  // ---------- Markdown ----------
  function math(tex, display) {
    try { return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml' }); }
    catch { return esc(tex); }
  }

  // Where a formula on lines of its own may begin in the text that is left, so that marked ends the
  // paragraph there. marked asks at every paragraph, with all the rest of the file: looked through to its
  // end each time, a 5 MB document with no formula took 18 to 53 seconds. A paragraph ends at an empty
  // line, a heading or a code block, which is as far as this needs to look. Never further than 100,000
  // characters: a formula beyond that in one paragraph is still drawn, as part of the paragraph.
  function blockMathStart(s) {
    const near = s.slice(0, 100000);
    const stop = near.search(/\n(?: *\n| {0,3}(?:#{1,6}[ \t\n]|```|~~~))/);
    const i = (stop < 0 ? near : near.slice(0, stop)).search(/\$\$|\\\[/);
    return i < 0 ? undefined : i;
  }

  // How many rows of each table of a document are drawn: tables is [{ cols, rows, head }] (columns, rows
  // of the body, rows of the heading), the answer one number of rows for each. A document has `most`
  // cells in all, headings included, and a table `widest` columns. When that is not enough the small
  // tables stay whole and the long ones are cut to the same size, so that a long table does not leave
  // the ones after it with nothing but their headings.
  function tableBudget(tables, most = 60000, widest = 100) {
    const cols = tables.map((t) => Math.max(1, Math.min(widest, t.cols)));
    const want = tables.map((t, i) => t.rows * cols[i]);
    let left = Math.max(0, most - tables.reduce((n, t, i) => n + (t.head || 0) * cols[i], 0));
    const keep = tables.map((t) => t.rows);
    if (want.reduce((n, w) => n + w, 0) <= left) return keep;
    const order = want.map((_, i) => i).sort((a, b) => want[a] - want[b]);
    let k = 0;
    for (; k < order.length && want[order[k]] * (order.length - k) <= left; k++) left -= want[order[k]];
    const level = Math.floor(left / (order.length - k));
    for (; k < order.length; k++) keep[order[k]] = Math.floor(level / cols[order[k]]);
    return keep;
  }

  function renderMarkdownDoc() {
    marked.use({
      gfm: true,
      extensions: [
        {
          name: 'blockMath', level: 'block',
          start: blockMathStart,
          tokenizer(s) {
            const m = s.match(/^\$\$([\s\S]+?)\$\$[^\S\n]*(?:\n|$)/) || s.match(/^\\\[([\s\S]+?)\\\][^\S\n]*(?:\n|$)/);
            if (m) return { type: 'blockMath', raw: m[0], text: m[1].trim() };
          },
          renderer: (t) => `<div class="math-block">${math(t.text, true)}</div>`,
        },
        {
          name: 'inlineMath', level: 'inline',
          start: (s) => { const i = s.search(/\$|\\\(/); return i < 0 ? undefined : i; },
          tokenizer(s) {
            const m = s.match(/^\$\$([^$]+?)\$\$/) || s.match(/^\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/) || s.match(/^\\\(([\s\S]+?)\\\)/);
            if (m) return { type: 'inlineMath', raw: m[0], text: m[1], display: m[0].startsWith('$$') };
          },
          renderer: (t) => math(t.text, t.display),
        },
      ],
      renderer: {
        code({ text, lang }) {
          const l = (lang || '').split(/\s/)[0].toLowerCase();
          if (l === 'mermaid') return `<div class="mermaid">${esc(text)}</div>`;
          return `<div class="code-wrap"><pre><code class="hljs">${highlight(text, LANG[l] || l)}</code></pre>${COPY_BUTTON}</div>`;
        },
      },
    });
    root.className = 'doc';
    // Long tables are cut before they are laid out, as in CSV: a table of 100,000 cells took 700 MB.
    const page = document.createElement('template');
    // A file marked cannot read (quotes nested thousands deep) says so; the pane was left empty.
    try { page.innerHTML = marked.parse(src.text); } catch (err) {
      root.innerHTML = `<p class="muted">This file could not be shown as a document. Choose Code to read its text.</p><pre class="error">${esc(String(err.message || err).split('\n')[0])}</pre>`;
      return;
    }
    const WIDEST = 100;
    const tables = [...page.content.querySelectorAll('table')].map((table) => {
      const body = [...table.tBodies].flatMap((b) => [...b.rows]);
      const all = [...table.rows];
      return { table, body, rows: body.length, head: all.length - body.length, cols: all.reduce((n, r) => Math.max(n, r.cells.length), 0) };
    });
    const keeps = tableBudget(tables, 60000, WIDEST);
    const many = (n) => n.toLocaleString();
    tables.forEach(({ table, body, rows, cols }, i) => {
      const keep = keeps[i];
      if (keep >= rows && cols <= WIDEST) return;
      for (const r of body.slice(keep)) r.remove();
      if (cols > WIDEST) for (const r of [...table.rows]) for (const c of [...r.cells].slice(WIDEST)) c.remove();
      const cut = [
        keep < rows && (keep ? `the first ${many(keep)} of ${many(rows)} rows` : `none of the ${many(rows)} rows`),
        cols > WIDEST && `the first ${many(WIDEST)} of ${many(cols)} columns`,
      ].filter(Boolean);
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = `Showing ${cut.join(' and ')} of this table.`;
      table.after(note);
    });
    root.replaceChildren(page.content);
    copyButtons();
    renderMermaid([...root.querySelectorAll('.mermaid')]);
  }

  // ---------- CSV ----------
  function parseCsv(text, sep) {
    const rows = [];
    let row = []; let cell = ''; let q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
        if (rows.length > 5001) break;
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // The columns of a table: as many as its widest row has, not as its first line. Under a title, an
  // empty line or Excel's "sep=," the other columns were left out, and nothing said so. Empty cells at
  // the end of a row (a separator after the last value) do not make a column. At most `most` are shown.
  function csvColumns(rows, most = 100) {
    const first = rows[0] || [];
    const width = rows.reduce((w, r) => {
      let n = r.length;
      while (n > w && !String(r[n - 1]).trim()) n -= 1;
      return Math.max(w, n);
    }, first.length);
    return { width, head: Array.from({ length: Math.min(most, width) }, (_, j) => first[j] ?? '') };
  }

  function renderCsv() {
    const sep = ext === 'tsv' ? '\t' : (src.text.split('\n')[0].split(';').length > src.text.split('\n')[0].split(',').length ? ';' : ',');
    const rows = parseCsv(src.text, sep);
    if (!rows.length) { root.innerHTML = '<p class="muted">Empty file.</p>'; return; }
    const body = rows.slice(1);
    const num = (s) => /^-?[\d,.]+%?$/.test(s.trim());
    root.className = 'table-wrap';
    // At most 100 columns and 60,000 cells: a 5 MB file of 500 columns made a table of 2.5 million
    // cells that took this page to 8.7 GB. 5,000 rows still show up to 12 columns.
    const { width, head } = csvColumns(rows, 100);
    const rowLimit = Math.max(100, Math.min(5000, Math.floor(60000 / Math.max(1, head.length))));
    const rowsShown = body.slice(0, rowLimit).map((cells, i) => ({ cells, n: i + 1 }));
    // A column is numeric when every value in it is; its header lines up with the numbers.
    const numeric = head.map((_, j) => rowsShown.some((r) => r.cells[j]?.trim()) && rowsShown.every((r) => !r.cells[j]?.trim() || num(r.cells[j])));
    const cls = (j) => (numeric[j] ? ' class="num"' : '');
    const fill = (list) => list.map((r) => `<tr><td class="rn">${r.n}</td>${head.map((_, j) => `<td${cls(j)}>${esc(r.cells[j] ?? '')}</td>`).join('')}</tr>`).join('');
    root.innerHTML = `<table class="grid"><thead><tr><th class="rn"></th>${head.map((h, j) => `<th${cls(j)} data-j="${j}" tabindex="0" title="Sort by ${esc(h)}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${fill(rowsShown)}</tbody></table>`;
    // Click a header to sort: ascending, descending, then the file's own order.
    const ths = [...root.querySelectorAll('th[data-j]')];
    const value = (r, j) => { const s = (r.cells[j] ?? '').trim(); return numeric[j] && s ? parseFloat(s.replace(/[,%]/g, '')) : s; };
    const sort = (th) => {
      const j = Number(th.dataset.j);
      const dir = { ascending: 'descending', descending: null }[th.getAttribute('aria-sort')];
      const next = dir === undefined ? 'ascending' : dir;
      for (const x of ths) x.removeAttribute('aria-sort');
      let list = rowsShown;
      if (next) {
        th.setAttribute('aria-sort', next);
        const sign = next === 'ascending' ? 1 : -1;
        list = [...rowsShown].sort((a, b) => {
          const x = value(a, j); const y = value(b, j);
          if (x === '' || y === '') return (x === '') - (y === '');   // empty cells last
          return sign * (numeric[j] ? x - y : x.localeCompare(y, undefined, { numeric: true }));
        });
      }
      root.querySelector('tbody').innerHTML = fill(list);
    };
    for (const th of ths) {
      th.onclick = () => sort(th);
      th.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sort(th); } };
    }
    const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
    const cut = [body.length > rowsShown.length && `the first ${count(rowsShown.length, 'row')}`, width > head.length && `the first ${count(head.length, 'column')}`].filter(Boolean);
    if (cut.length) banner(`Showing ${cut.join(' and ')}${body.length > 5000 ? '' : ` of ${count(body.length, 'row')} · ${count(width, 'column')}`}.`);
    else info(`${count(body.length, 'row')} · ${count(head.length, 'column')}`);
  }

  // ---------- dispatch ----------
  switch (src.kind) {
    case 'markdown': renderMarkdownDoc(); break;
    case 'csv': renderCsv(); break;
    case 'image': case 'svg':
      root.className = 'image-wrap';
      root.innerHTML = `<img src="${esc(src.url)}" alt="${esc(src.name)}">`;
      root.querySelector('img').onclick = (e) => e.currentTarget.classList.toggle('actual');
      root.querySelector('img').onload = (e) => info(`${e.target.naturalWidth} × ${e.target.naturalHeight}`);
      break;
    case 'mermaid':
      root.className = 'diagram';
      root.innerHTML = `<div class="mermaid">${esc(src.text)}</div>`;
      renderMermaid([...root.querySelectorAll('.mermaid')]);
      break;
    default: {
      root.className = 'code-file';
      const lines = src.text.replace(/\n$/, '').split('\n').length;
      // Line numbers live in an attribute, so copying the code leaves them out.
      root.innerHTML = `<pre class="ln" aria-hidden="true" data-n="${Array.from({ length: lines }, (_, i) => i + 1).join('&#10;')}"></pre><pre><code class="hljs">${highlight(src.text, LANG[ext])}</code></pre>`;
    }
  }
  if (src.truncated) banner('This file is large; only the first 5 MB are shown.');
})();
