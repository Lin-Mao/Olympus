// Renders one file inside a preview frame: Markdown (with KaTeX math and Mermaid), code, CSV,
// images and Mermaid diagrams. The file arrives as JSON in #olympus-src; libraries are local.
(function () {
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

  function mermaidColors() {
    const font = { fontFamily: getComputedStyle(document.body).fontFamily, fontSize: '14px' };
    return document.documentElement.classList.contains('dark')
      ? { ...font, darkMode: true, background: '#15171c', primaryColor: '#232a38', primaryBorderColor: '#53658a', primaryTextColor: '#e2e5ea', secondaryColor: '#2b2833', tertiaryColor: '#1b1e24', lineColor: '#8a93a3' }
      : { ...font, background: '#ffffff', primaryColor: '#eef3fc', primaryBorderColor: '#9ab4de', primaryTextColor: '#1f2328', secondaryColor: '#f6f1ea', tertiaryColor: '#f7f8fa', lineColor: '#7d8491' };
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
      }).then(() => mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', themeVariables: mermaidColors() }));
    }
    mermaidLoading.then(() => mermaid.run({ nodes })).catch((err) => {
      for (const n of nodes) n.outerHTML = `<pre class="error">${esc(err.message || err)}</pre>`;
    });
  }

  // ---------- Markdown ----------
  function math(tex, display) {
    try { return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml' }); }
    catch { return esc(tex); }
  }

  function renderMarkdownDoc() {
    marked.use({
      gfm: true,
      extensions: [
        {
          name: 'blockMath', level: 'block',
          start: (s) => { const i = s.search(/\$\$|\\\[/); return i < 0 ? undefined : i; },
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
          return `<pre><code class="hljs">${highlight(text, LANG[l] || l)}</code></pre>`;
        },
      },
    });
    root.className = 'doc';
    root.innerHTML = marked.parse(src.text);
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

  function renderCsv() {
    const sep = ext === 'tsv' ? '\t' : (src.text.split('\n')[0].split(';').length > src.text.split('\n')[0].split(',').length ? ';' : ',');
    const rows = parseCsv(src.text, sep);
    if (!rows.length) { root.innerHTML = '<p class="muted">Empty file.</p>'; return; }
    const [head, ...body] = rows;
    const num = (s) => /^-?[\d,.]+%?$/.test(s.trim());
    root.className = 'table-wrap';
    const rowsShown = body.slice(0, 5000).map((cells, i) => ({ cells, n: i + 1 }));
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
    if (body.length > 5000) banner('Showing the first 5,000 rows.');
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
