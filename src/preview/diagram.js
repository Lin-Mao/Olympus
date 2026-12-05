// Draws Mermaid for the conversation (src/renderer/diagrams.js). Diagram text comes from an agent, so
// it is drawn in this sandboxed page, and only the finished picture goes back.
(function () {
  let n = 0;
  window.addEventListener('message', async (e) => {
    if (e.source !== window.parent || e.data?.olympus !== 'diagram') return;
    const { id, code, dark } = e.data;
    const answer = { olympus: 'diagram', id };
    try {
      // Closer together than in the preview pane: less to shrink.
      mermaid.initialize({ ...olympusMermaidConfig(dark), flowchart: { nodeSpacing: 28, rankSpacing: 28, diagramPadding: 4, padding: 10 }, sequence: { actorMargin: 30, messageMargin: 24, boxMargin: 6, height: 44, mirrorActors: false } });
      const { svg } = await mermaid.render(`d${++n}`, code);
      const box = document.createElement('div');
      box.innerHTML = svg;
      // As XML, because that is how an image is read.
      answer.svg = new XMLSerializer().serializeToString(box.querySelector('svg'));
    } catch (err) {
      answer.error = String(err?.message || err);
    }
    // Whatever Mermaid left behind on the page.
    for (const el of [...document.body.children]) if (el.localName !== 'script') el.remove();
    window.parent.postMessage(answer, '*');
  });
  window.parent.postMessage({ olympus: 'diagram', ready: true }, '*');
})();
