// Renders one file inside a preview frame: Markdown (with KaTeX math and Mermaid), code, CSV,
// images and Mermaid diagrams. The file arrives as JSON in #agora-src; libraries are local.
(function () {
  const src = JSON.parse(document.getElementById('agora-src').textContent);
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

  let mermaidLoading = null;
  function renderMermaid(nodes) {
    if (!nodes.length) return;
    if (!mermaidLoading) {
      mermaidLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'agora-preview://lib/mermaid.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('Could not load Mermaid.'));
        document.head.appendChild(s);
      }).then(() => mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' }));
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
    root.innerHTML = `<table class="grid"><thead><tr><th class="rn"></th>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
      body.slice(0, 5000).map((r, i) => `<tr><td class="rn">${i + 1}</td>${head.map((_, j) => `<td class="${num(r[j] || '') ? 'num' : ''}">${esc(r[j] ?? '')}</td>`).join('')}</tr>`).join('')
    }</tbody></table>`;
    if (body.length > 5000) banner('Showing the first 5,000 rows.');
  }

  // ---------- dispatch ----------
  switch (src.kind) {
    case 'markdown': renderMarkdownDoc(); break;
    case 'csv': renderCsv(); break;
    case 'image': case 'svg':
      root.className = 'image-wrap';
      root.innerHTML = `<img src="${esc(src.url)}" alt="${esc(src.name)}">`;
      root.querySelector('img').onclick = (e) => e.currentTarget.classList.toggle('actual');
      break;
    case 'mermaid':
      root.className = 'diagram';
      root.innerHTML = `<div class="mermaid">${esc(src.text)}</div>`;
      renderMermaid([...root.querySelectorAll('.mermaid')]);
      break;
    default: {
      root.className = 'code-file';
      const lines = src.text.split('\n').length;
      root.innerHTML = `<pre><code class="hljs" style="--gutter:${String(lines).length}ch">${highlight(src.text, LANG[ext])}</code></pre>`;
    }
  }
  if (src.truncated) banner('This file is large; only the first 5 MB are shown.');
})();
