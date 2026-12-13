// Chat links, the file tree and the preview protocol must agree on the viewer.
const KINDS = {
  '.html': 'html', '.htm': 'html',
  '.md': 'markdown', '.markdown': 'markdown',
  '.svg': 'svg',
  '.mmd': 'mermaid', '.mermaid': 'mermaid',
  '.pdf': 'pdf',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.bmp': 'image', '.ico': 'image',
  '.csv': 'csv', '.tsv': 'csv',
  '.json': 'code', '.jsonl': 'code', '.yaml': 'code', '.yml': 'code', '.toml': 'code', '.xml': 'code',
  '.py': 'code', '.js': 'code', '.mjs': 'code', '.cjs': 'code', '.ts': 'code', '.tsx': 'code', '.jsx': 'code',
  '.css': 'code', '.scss': 'code', '.sh': 'code', '.bash': 'code', '.zsh': 'code', '.sql': 'code',
  '.c': 'code', '.h': 'code', '.cc': 'code', '.cpp': 'code', '.hpp': 'code', '.cu': 'code', '.cuh': 'code',
  '.java': 'code', '.kt': 'code', '.go': 'code', '.rs': 'code', '.rb': 'code', '.php': 'code', '.swift': 'code',
  '.r': 'code', '.jl': 'code', '.lua': 'code', '.pl': 'code', '.scala': 'code', '.m': 'code',
  '.tex': 'code', '.bib': 'code', '.sty': 'code', '.cls': 'code', '.ipynb': 'code', '.ini': 'code', '.cfg': 'code',
  '.txt': 'text', '.log': 'text', '.rst': 'text',
};

export function kindOf(name) {
  const base = (name || '').split('/').pop();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? KINDS[base.slice(dot).toLowerCase()] || null : null;
}
