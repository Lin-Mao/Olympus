// How Mermaid draws, shared by preview pages (viewer.js) and the diagrams in replies (diagram.js).
function olympusMermaidConfig(dark) {
  const font = { fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif', fontSize: '14px' };
  return {
    startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'base',
    themeCSS: '.node rect, .node polygon, .node circle, .node path { filter: none !important; } .node rect { rx: 6px; }',
    themeVariables: dark
      ? { ...font, darkMode: true, background: '#15171c', edgeLabelBackground: '#15171c', primaryColor: '#232a38', primaryBorderColor: '#53658a', primaryTextColor: '#e2e5ea', secondaryColor: '#2b2833', tertiaryColor: '#1b1e24', lineColor: '#8a93a3' }
      : { ...font, background: '#ffffff', edgeLabelBackground: '#ffffff', primaryColor: '#eef3fc', primaryBorderColor: '#9ab4de', primaryTextColor: '#1f2328', secondaryColor: '#f6f1ea', tertiaryColor: '#f7f8fa', lineColor: '#7d8491' },
  };
}
