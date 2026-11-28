// Runs inside preview frames. Tells Agora about text selections ("Ask about this") and asks it to
// open links to other files in the same folder in the preview pane instead of inside the frame.
(function () {
  if (window.parent === window) return;
  const post = (m) => window.parent.postMessage(m, '*');
  let shown = false;

  function report() {
    const sel = window.getSelection();
    const text = sel && sel.rangeCount ? sel.toString().trim() : '';
    if (!text) { if (shown) { shown = false; post({ agora: 'selection', text: '' }); } return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    shown = true;
    post({ agora: 'selection', text: text.slice(0, 4000), rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
  }

  document.addEventListener('mouseup', () => setTimeout(report, 0));
  document.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') report(); });
  document.addEventListener('scroll', () => { if (shown) { shown = false; post({ agora: 'selection', text: '' }); } }, true);

  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a || a.target === '_blank') return;
    let url;
    try { url = new URL(a.href, location.href); } catch { return; }
    if (url.origin !== location.origin) return;
    const here = new URL(location.href);
    if (url.pathname === here.pathname || url.pathname.replace(/^\/__view/, '') === here.pathname.replace(/^\/__view/, '')) return;
    e.preventDefault();
    post({ agora: 'open', url: url.href });
  }, true);
})();
