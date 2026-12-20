// Runs inside preview frames. Tells Olympus about text selections for Quote and the scroll
// position, and asks it to open links to other files in the same folder in the preview pane
// instead of inside the frame, and links to sites in the browser.
(function () {
  if (window.parent === window) return;
  const post = (m) => window.parent.postMessage(m, '*');
  let shown = false;
  // The most of a selection that is quoted, as in preview.js of the app. `cut` says there was more.
  const MOST = 50000;

  // Links open in your browser, and Olympus opens them: this frame is allowed no window of its own
  // (preview.js of the app). Chromium here opens one for any page that asks, click or not, so a page
  // could bring the browser up by itself, again and again: with a link it clicks itself, or from a frame
  // it made, where this script is not. Asked only for a click; Olympus checks in its turn.
  const external = (url) => post({ olympus: 'external', url });
  // A frame of the page (its own <iframe> of another file) has this script too, and its parent is the
  // page, not Olympus: what it asks to have opened is passed on. Only that, and only from a frame of this page.
  window.addEventListener('message', (e) => {
    if (!e.data || e.data.olympus !== 'external' || typeof e.data.url !== 'string' || e.source === window.parent) return;
    for (let i = 0; i < window.frames.length; i++) if (window.frames[i] === e.source) { external(e.data.url); return; }
  });
  const open = window.open;
  window.open = (url, target, ...rest) => {
    if (!navigator.userActivation.isActive) return null;
    let to = null;
    try { to = new URL(url, document.baseURI); } catch { /* not an address */ }
    if (to && /^https?:$/.test(to.protocol)) { external(to.href); return null; }
    // Another page of the folder in this frame, or in a frame of the page: that is no new window.
    return target && !/^_blank$/i.test(target) ? open.call(window, url, target, ...rest) : null;
  };

  // The window allows no other address in a preview, so a page that took its frame elsewhere (a script,
  // a refresh, a form) was left as an empty error page. It stays; what a click asked for opens in the
  // browser: a form that is sent, and a button that goes to a site by script. To Chromium only a link or
  // a form is yours (`userInitiated`), so such a button did nothing at all.
  if (window.navigation) navigation.addEventListener('navigate', (e) => {
    let url;
    try { url = new URL(e.destination.url); } catch { return; }
    // A file the page made and offers to save ("Export") leaves nothing: cancelled, it was never saved.
    if (e.downloadRequest != null && /^(data|blob):$/.test(url.protocol)) return;
    if (url.origin === location.origin || !e.cancelable) return;
    e.preventDefault();
    if ((e.userInitiated || navigator.userActivation.isActive) && !e.formData && /^https?:$/.test(url.protocol)) external(url.href);
  });

  function report() {
    const sel = window.getSelection();
    const text = sel && sel.rangeCount ? sel.toString().trim() : '';
    if (!text) { if (shown) { shown = false; post({ olympus: 'selection', text: '' }); } return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    shown = true;
    // Not half of a character: one of a pair alone is not text, and a message that holds it can be refused.
    const most = text.slice(0, MOST).replace(/[\uD800-\uDBFF]$/, '');
    post({ olympus: 'selection', text: most, cut: text.length > MOST, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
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

  // A link that was clicked, with the left button or the middle one. Also one in a drawing, where the
  // address and the target are objects, and one inside a component of the page.
  const said = (v) => (typeof v === 'string' ? v : (v && v.baseVal) || '');
  function follow(e) {
    const a = (e.composedPath ? e.composedPath() : [e.target]).find((n) => n && n.nodeType === 1 && (n.localName === 'a' || n.localName === 'area'));
    const href = a && said(a.href);
    if (!href) return;
    let url;
    try { url = new URL(href, document.baseURI); } catch { return; }
    // To a site: this frame may not leave the preview, and may open no window, whatever the link says.
    // A link the page clicks itself is stopped all the same, and nothing is asked.
    if (/^https?:$/.test(url.protocol)) { e.preventDefault(); if (navigator.userActivation.isActive) external(url.href); return; }
    if (e.type !== 'click' || said(a.target) === '_blank' || url.origin !== location.origin) return;
    const here = new URL(location.href);
    if (url.pathname === here.pathname || url.pathname.replace(/^\/__view/, '') === here.pathname.replace(/^\/__view/, '')) return;
    e.preventDefault();
    post({ olympus: 'open', url: url.href });
  }
  document.addEventListener('click', follow, true);
  document.addEventListener('auxclick', (e) => { if (e.button === 1) follow(e); }, true);
})();
