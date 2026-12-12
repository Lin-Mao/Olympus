// Formulas in replies, drawn by KaTeX. It is loaded with the first one; until then, and when a formula
// has a mistake in it, it is shown as it was written.
let katex = null, loading = null;

function load() {
  loading ||= import('../../node_modules/katex/dist/katex.mjs').then((m) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '../../node_modules/katex/dist/katex.min.css';
    document.head.append(css);
    katex = m.default;
  });
  return loading;
}

function draw(node) {
  try { node.innerHTML = katex.renderToString(node.dataset.tex, { displayMode: node.dataset.display === 'true', output: 'html' }); } catch { /* as written */ }
}

// changed(draw): draws them later, where that can move what you are reading.
export function showMath(md, changed = (run) => run()) {
  const nodes = md.querySelectorAll('.math');
  if (!nodes.length) return;
  if (katex) { nodes.forEach(draw); return; }
  load().then(() => { if (md.isConnected) changed(() => nodes.forEach(draw)); else nodes.forEach(draw); }, (err) => console.warn('math:', err.message));
}
