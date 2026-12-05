// What a session's worktree needs from you, as a button label, a sidebar mark and a file list.
import { esc } from './md.js';
import { uiIcon } from './preview.js';

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// s: { state, files } from src/main/worktrees.js, or nothing while it is being read.
export function treeLabel(s) {
  switch (s?.state) {
    case 'changed': return `${plural(s.files, 'file')} changed`;
    case 'ready': return 'Ready to merge';
    case 'conflict': return 'Conflicts';
    case 'merged': return 'Merged ✓';
    default: return '';
  }
}
const NOTES = { none: 'No changes', changed: 'Not committed yet', ready: 'Committed, not merged yet', conflict: 'Cannot be merged as it is', merged: 'Everything is merged' };

// Only what still needs you is colored; the branch name is in the tooltip.
export function treeButton(t, s) {
  const label = treeLabel(s);
  const title = [NOTES[s?.state], t.worktreeBranch].filter(Boolean).join(' · ');
  return `<button class="tree ${s?.state || ''}" id="review-worktree" data-tree="${t.id}" title="${esc(title)}" aria-label="${esc(`Worktree · ${label || title}`)}">${uiIcon('branch')}${label ? `<span>${esc(label)}</span>` : ''}</button>`;
}

// Sessions with work that is not merged yet, so you can find them without opening each one.
export function treeMark(s) {
  if (!['changed', 'ready', 'conflict'].includes(s?.state)) return '';
  const label = `${treeLabel(s)} · not merged`;
  return `<span class="session-tree ${s.state}" role="img" title="${esc(label)}" aria-label="${esc(label)}">${uiIcon('branch')}</span>`;
}

// The changed files of a review. Each opens to its part of the diff, which lists edits in the same order.
export function fileList({ files, diff, conflicts }) {
  const parts = diff ? diff.split(/^(?=diff --git )/m) : [];
  const color = (text) => esc(text).replace(/^([+-]).*$/gm, (line, sign) => `<span class="${sign === '+' ? 'added' : 'deleted'}">${line}</span>`);
  return files.map((f, i) => {
    const cut = f.path.lastIndexOf('/') + 1;
    const name = `<span class="file-name" title="${esc(f.path)}">${esc(f.path.slice(cut))}<small>${esc(f.path.slice(0, cut))}</small></span>`;
    const clash = conflicts.includes(f.path) ? '<em>conflict</em>' : '';
    if (f.untracked) return `<div class="file-row">${name}${clash}<span class="file-new">new</span></div>`;
    const size = f.added === null ? '<span class="muted">binary</span>' : `${f.added ? `<b class="added">+${f.added}</b>` : ''}${f.removed ? `<b class="deleted">−${f.removed}</b>` : ''}`;
    // Skip Git's own header: the row already names the file.
    const body = (parts[i] || '').replace(/^diff --git [\s\S]*?(?=^(?:@@|Binary ))/m, '').trimEnd();
    return `<details class="file-row" ${files.length === 1 ? 'open' : ''}><summary>${name}${clash}${size}<span class="chevron" aria-hidden="true">›</span></summary>
      <pre>${parts[i] ? color(body) : 'Too long to show here.'}</pre></details>`;
  }).join('');
}
