// The Markdown parser already distinguishes GFM tables from pipes in prose or code.
// Keep source positions for editing, including empty cells, which have no TableCell node.
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { artifactWidget } from './note-artifacts.js';

export function cells(row) {
  const result = [];
  let start = row.from, cell;
  for (let n = row.firstChild; n; n = n.nextSibling) {
    if (n.name === 'TableCell') cell = n;
    if (n.name !== 'TableDelimiter') continue;
    if (n.from !== row.from) {
      const at = Math.floor((start + n.from) / 2);
      result.push(cell || { from: at, to: at });
    }
    start = n.to;
    cell = null;
  }
  if (cell) result.push(cell);
  return result;
}

export function alignment(doc, table) {
  const line = table.getChild('TableDelimiter');
  return doc.sliceString(line.from, line.to).trim().replace(/^\||\|$/g, '').split('|').map(column => {
    const spec = column.trim();
    return spec.endsWith(':') ? spec.startsWith(':') ? 'center' : 'right' : 'left';
  });
}

const marks = { StrongEmphasis: 'strong', Emphasis: 'em', Strikethrough: 's' };

// Use text nodes for everything else, including HTML and external images.
function inline(parent, view, cell) {
  const doc = view.state.doc;
  let pos = cell.from;
  for (let n = cell.firstChild; n; n = n.nextSibling) {
    parent.append(doc.sliceString(pos, n.from));
    pos = n.to;
    const text = doc.sliceString(n.from, n.to);
    if (n.name === 'EmphasisMark' || n.name === 'StrikethroughMark') continue;
    if (marks[n.name]) {
      const span = document.createElement(marks[n.name]);
      inline(span, view, n);
      parent.append(span);
    } else if (n.name === 'Escape') parent.append(text.slice(1));
    else if (n.name === 'InlineCode') {
      const code = document.createElement('code');
      code.className = 'note-code';
      code.textContent = doc.sliceString(n.firstChild.to, n.lastChild.from).replaceAll('\\|', '|');
      parent.append(code);
    } else if (n.name === 'URL' || (n.name === 'Link' && n.getChild('URL'))) {
      const dest = n.getChild('URL') || n;
      const link = document.createElement('span');
      link.className = 'note-link';
      link.dataset.url = doc.sliceString(dest.from, dest.to).replace(/^<|>$/g, '');
      const ref = artifactWidget(view, n.from, n.to, link.dataset.url);
      if (ref) { parent.append(ref.toDOM(view)); continue; }
      link.title = link.dataset.url + '\n⌘ click to open';
      link.textContent = n === dest ? text : text.slice(1, text.lastIndexOf(']('));
      parent.append(link);
    } else if (n.name === 'HTMLTag' && /^<br\s*\/?>$/i.test(text)) parent.append(document.createElement('br'));
    else parent.append(text);
  }
  parent.append(doc.sliceString(pos, cell.to));
}

const PREVIEW_ROWS = 300;

class TablePreview extends WidgetType {
  constructor(table, doc) {
    super();
    this.table = table;
    this.source = doc.sliceString(table.from, table.to);
  }
  eq(other) { return this.table.from === other.table.from && this.source === other.source; }
  toDOM(view) {
    const { doc } = view.state;
    const wrap = document.createElement('div');
    wrap.className = 'note-table';
    const table = document.createElement('table');
    const head = table.createTHead(), body = table.createTBody();
    const align = alignment(doc, this.table);
    let shown = 0;
    for (let row = this.table.firstChild; row; row = row.nextSibling) {
      const header = row.name === 'TableHeader';
      if (!header && row.name !== 'TableRow') continue;
      // A long table shows its first rows: one of 10,000 rows was 100,000 cells, a gigabyte, and drawn
      // again with every key typed above it. The rest are there to edit, one click away.
      if (!header && ++shown > PREVIEW_ROWS) {
        let rest = 0;
        for (let r = row; r; r = r.nextSibling) if (r.name === 'TableRow') rest++;
        const td = body.insertRow().insertCell();
        td.colSpan = align.length;
        td.className = 'note-table-more';
        td.textContent = `${rest.toLocaleString()} more ${rest === 1 ? 'row' : 'rows'}. Click to edit them.`;
        const at = row.from;
        td.onmousedown = e => {
          if (e.button) return;
          e.preventDefault();
          view.focus();
          view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
        };
        break;
      }
      const tr = (header ? head : body).insertRow();
      const contents = cells(row);
      for (const [i, side] of align.entries()) {
        const cell = contents[i] || { from: row.to, to: row.to };
        const td = document.createElement(header ? 'th' : 'td');
        if (header) td.scope = 'col';
        // A short row has no editable positions for its missing columns.
        // Cover the remainder once, even in a very wide, sparse table.
        if (!contents[i]) td.colSpan = align.length - i;
        td.style.textAlign = side;
        inline(td, view, cell);
        td.onmousedown = e => {
          if (e.button || e.metaKey || e.ctrlKey || e.target.closest('.note-ref')) return;
          e.preventDefault();
          view.focus();
          view.dispatch({ selection: { anchor: cell.from, head: cell.to }, scrollIntoView: true });
        };
        tr.append(td);
        if (!contents[i]) break;
      }
    }
    wrap.append(table);
    return wrap;
  }
  // Let the note editor handle command-clicks on links.
  ignoreEvent(e) { return !(e.type === 'mousedown' && (e.metaKey || e.ctrlKey)); }
}

const preview = StateEffect.define();

// Multi-line replacements must come directly from editor state, before layout.
// Reuse the widgets when the cursor moves, and only reveal the table being edited.
function indexTables(state) {
  return syntaxTree(state).topNode.getChildren('Table').map(table => {
    const widget = new TablePreview(table, state.doc);
    const range = Decoration.replace({ block: true, widget }).range(state.doc.lineAt(table.from).from, table.to);
    return { table, range };
  });
}
function layout(blocks, selection) {
  const shown = blocks.filter(({ table }) => !selection?.ranges.some(r => r.from <= table.to && r.to >= table.from));
  return { blocks, editing: shown.length < blocks.length, decorations: Decoration.set(shown.map(b => b.range)) };
}
const tables = StateField.define({
  create: state => layout(indexTables(state)),
  update(value, tr) {
    const parsed = tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state);
    const blocks = parsed ? indexTables(tr.state) : value.blocks;
    const showPreview = tr.effects.some(e => e.is(preview)) || (!value.editing && tr.isUserEvent('input.paste'));
    if (!parsed && !tr.selection && !showPreview) return value;
    const editing = !showPreview && (value.editing || tr.selection || tr.isUserEvent('input'));
    return layout(blocks, editing ? tr.state.selection : null);
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations),
});

function current(state) {
  const { from, to } = state.selection.main;
  return state.field(tables).blocks.find(({ table }) => from >= table.from && to <= table.to)?.table;
}
function move(view, direction) {
  const { state } = view, table = current(state);
  if (!table || view.composing || state.selection.ranges.length !== 1) return false;
  const header = cells(table.getChild('TableHeader'));
  const entries = header.concat(table.getChildren('TableRow').flatMap(cells));
  const { from, to } = state.selection.main;
  const next = direction > 0 ? entries.find(c => c.from > to) : entries.findLast(c => c.to < from);
  if (next) view.dispatch({ selection: { anchor: next.from, head: next.to }, scrollIntoView: true });
  else if (direction > 0) {
    const insert = '\n|' + '  |'.repeat(header.length);
    view.dispatch({ changes: { from: table.to, insert }, selection: { anchor: table.to + 3 }, scrollIntoView: true });
  }
  return true;
}
function finish(view) {
  const { state } = view, table = current(state);
  if (!table || view.composing || !state.field(tables).editing) return false;
  view.dispatch({ effects: preview.of(null), selection: { anchor: Math.min(table.to + 1, state.doc.length) }, scrollIntoView: true });
  return true;
}

export const tableEditing = [
  tables, EditorView.focusChangeEffect.of((state, focus) => !focus && state.field(tables).editing ? preview.of(null) : null),
  keymap.of([{ key: 'Tab', run: view => move(view, 1), shift: view => move(view, -1) }, { key: 'Escape', run: finish }]),
];

export function insertTable(view) {
  const { state } = view, { doc } = state;
  const from = current(state)?.to ?? state.selection.main.to;
  const before = doc.sliceString(Math.max(0, from - 2), from);
  const after = doc.sliceString(from, from + 2);
  const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const suffix = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const insert = prefix + '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |' + suffix;
  const anchor = from + prefix.length + 2;
  view.focus();
  view.dispatch({ changes: { from, insert }, selection: { anchor, head: anchor + 'Column 1'.length }, scrollIntoView: true });
}
