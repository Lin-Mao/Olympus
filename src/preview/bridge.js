// Runs inside preview frames. Tells Olympus about text selections for Quote and the scroll
// position, and asks it to open links to other files in the same folder in the preview pane
// instead of inside the frame.
(function () {
  if (window.parent === window) return;
  const post = (m) => window.parent.postMessage(m, '*');
  let shown = false;
  // The most of a selection that is quoted, as in preview.js of the app. `cut` says there was more.
  const MOST = 50000;

  // Links open in your browser. Only for a click: a page that does so by itself could go on forever.
  const open = window.open;
  window.open = (...args) => (navigator.userActivation.isActive ? open.apply(window, args) : null);

  // The window allows no other address in a preview, so a page that took its frame elsewhere (a script,
  // a refresh, a form) was left as an empty error page. It stays; a form sent by a click opens in the browser.
  if (window.navigation) navigation.addEventListener('navigate', (e) => {
    let url;
    try { url = new URL(e.destination.url); } catch { return; }
    if (url.origin === location.origin || !e.cancelable) return;
    e.preventDefault();
    if (e.userInitiated && !e.formData && /^https?:$/.test(url.protocol)) open.call(window, url.href, '_blank');
  });

  function report() {
    const sel = window.getSelection();
    const text = sel && sel.rangeCount ? sel.toString().trim() : '';
    if (!text) { if (shown) { shown = false; post({ olympus: 'selection', text: '' }); } return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    shown = true;
    post({ olympus: 'selection', text: text.slice(0, MOST), cut: text.length > MOST, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
  }

  // Keep the reading position when the pane reloads this file.
  const scroller = () => document.querySelector('.table-wrap') || document.scrollingElement || document.documentElement;
  let moved = false;
  let timer = null;
  document.addEventListener('scroll', () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; const s = scroller(); post({ olympus: 'scroll', x: s.scrollLeft, y: s.scrollTop }); }, 120);
  }, true);
  for (const type of ['wheel', 'mousedown', 'keydown']) window.addEventListener(type, () => { moved = true; }, { capture: true, passive: true });
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data || e.data.olympus !== 'restore') return;
    const go = () => { if (!moved) scroller().scrollTo({ left: e.data.x, top: e.data.y, behavior: 'instant' }); };
    go();
    for (const ms of [150, 600]) setTimeout(go, ms);   // math and diagrams may still be growing the page
  });

  // A picture is copied by Olympus: ⌘C, or the menu of the right button.
  if (document.body && document.body.classList.contains('kind-image')) {
    document.addEventListener('contextmenu', (e) => { e.preventDefault(); post({ olympus: 'image-menu', x: e.clientX, y: e.clientY }); });
    document.addEventListener('keydown', (e) => {
      if ((navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') { e.preventDefault(); post({ olympus: 'copy-image' }); }
    });
  }

  document.addEventListener('mouseup', () => setTimeout(report, 0));
  document.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') report(); });
  document.addEventListener('scroll', () => { if (shown) { shown = false; post({ olympus: 'selection', text: '' }); } }, true);

  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a || a.target === '_blank') return;
    let url;
    try { url = new URL(a.href, location.href); } catch { return; }
    if (/^https?:$/.test(url.protocol)) { e.preventDefault(); window.open(url.href, '_blank'); return; }   // this frame may not leave the preview
    if (url.origin !== location.origin) return;
    const here = new URL(location.href);
    if (url.pathname === here.pathname || url.pathname.replace(/^\/__view/, '') === here.pathname.replace(/^\/__view/, '')) return;
    e.preventDefault();
    post({ olympus: 'open', url: url.href });
  }, true);
})();
