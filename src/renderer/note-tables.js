// The Markdown parser already distinguishes GFM tables from pipes in prose or code.
// Keep source positions for editing, including empty cells, which have no TableCell node.
//
// A table stays a table while it is edited: the cell clicked becomes a text box over its own Markdown,
// and what is typed there goes back into that cell of the source, one editor transaction each, so undo,
// saving and changes from elsewhere work as for any other text. The source of the whole table is one
// command away (the cell's menu), and Escape there returns to the table.
import { Annotation, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { undo, redo } from '@codemirror/commands';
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

// What a cell's box shows is its Markdown without the backslashes that keep pipes in the cell.
// A backslash typed just before a pipe is kept as one, so the pipe cannot end the cell.
export const unescapeCell = text => text.replace(/\\\|/g, '|');
export const escapeCell = text => text.replace(/\r\n?|\n/g, '<br>')
  .replace(/(\\*)\|/g, (_, slashes) => slashes + (slashes.length % 2 ? '\\' : '') + '\\|');

// Rows in order, the header first: row 0 is the header, row 1 the first one below the delimiter line.
export const rowsOf = table => [table.getChild('TableHeader'), ...table.getChildren('TableRow')];

// The pipes of one line, and whether it begins and ends with one. The delimiter line has no nodes for them.
function fences(doc, node, delimiter) {
  const line = doc.lineAt(node.from);
  let pipes = node.getChildren('TableDelimiter');
  if (delimiter) {
    pipes = [];
    const text = doc.sliceString(line.from, line.to);
    for (let i = text.indexOf('|'); i >= 0; i = text.indexOf('|', i + 1)) pipes.push({ from: line.from + i, to: line.from + i + 1 });
  }
  const lead = pipes.length > 0 && !doc.sliceString(line.from, pipes[0].from).trim();
  const trail = pipes.length > 0 && !doc.sliceString(pipes.at(-1).to, line.to).trim();
  const bounds = [...lead ? [] : [{ from: line.from, to: line.from }], ...pipes, ...trail ? [] : [{ from: line.to, to: line.to }]];
  const segments = bounds.slice(1).map((b, i) => doc.sliceString(bounds[i].to, b.from).trim());
  return { line, pipes, lead, trail, segments };
}
// A line without its outer pipes is written again with them, which is how a column is added or removed safely.
const rebuild = (f, edit) => { const s = [...f.segments]; edit(s); return { from: f.line.from, to: f.line.to, insert: `| ${s.join(' | ')} |` }; };
const linesOf = table => {
  const [header, ...rows] = rowsOf(table);
  return [[header, false], [table.getChild('TableDelimiter'), true], ...rows.map(r => [r, false])];
};

// Only the characters that differ, so the rest of the cell, and of the note, is left exactly as it was.
function cellChange(doc, cell, insert) {
  // Text in an empty cell stands a space apart from its pipes.
  if (cell.from === cell.to && insert) {
    if (doc.sliceString(cell.from - 1, cell.from) === '|') insert = ' ' + insert;
    if (doc.sliceString(cell.to, cell.to + 1) === '|') insert += ' ';
  }
  const old = doc.sliceString(cell.from, cell.to);
  let a = 0, b = 0;
  while (a < old.length && a < insert.length && old[a] === insert[a]) a++;
  while (b < old.length - a && b < insert.length - a && old[old.length - 1 - b] === insert[insert.length - 1 - b]) b++;
  return { from: cell.from + a, to: cell.to - b, insert: insert.slice(a, insert.length - b) };
}

// Writes a block of values from row r0, column c0, adding the columns and rows it needs.
// One cell is a block of one; a short row gets the cells it lacks. Positions are those before the change.
export function fill(doc, table, r0, c0, grid) {
  const rows = rowsOf(table), n = alignment(doc, table).length;
  const total = Math.max(n, c0 + Math.max(...grid.map(values => values.length)));
  const value = (r, c) => grid[r - r0]?.[c - c0];
  const changes = [];
  const append = (f, values) => changes.push({
    from: f.trail ? f.pipes.at(-1).to : f.line.to,
    insert: values.map(x => f.trail ? ` ${x} |` : ` | ${x}`).join(''),
  });
  rows.forEach((row, r) => {
    const contents = cells(row), m = contents.length;
    for (let c = 0; c < Math.min(m, total); c++) {
      const v = value(r, c);
      if (v !== undefined) changes.push(cellChange(doc, contents[c], escapeCell(v)));
    }
    // Up to the last value given, or to the last column when columns are added.
    let end = total > n ? total : m;
    for (let c = m; c < total; c++) if (value(r, c) !== undefined) end = Math.max(end, c + 1);
    const rest = [];
    for (let c = m; c < end; c++) rest.push(escapeCell(value(r, c) ?? ''));
    if (rest.length) append(fences(doc, row, false), rest);
  });
  if (total > n) append(fences(doc, table.getChild('TableDelimiter'), true), Array(total - n).fill('---'));
  const added = [];
  for (let r = rows.length; r < r0 + grid.length; r++)
    added.push('|' + Array.from({ length: total }, (_, c) => ` ${escapeCell(value(r, c) ?? '')} |`).join(''));
  if (added.length) changes.push({ from: doc.lineAt(table.to).to, insert: '\n' + added.join('\n') });
  return changes;
}

export function insertColumn(doc, table, i) {
  const changes = [];
  for (const [node, delimiter] of linesOf(table)) {
    const f = fences(doc, node, delimiter), x = delimiter ? '---' : '';
    if (i > f.segments.length) continue;
    changes.push(f.lead && f.trail ? { from: f.pipes[i].to, insert: ` ${x} |` } : rebuild(f, s => s.splice(i, 0, x)));
  }
  return changes;
}

export function deleteColumn(doc, table, i) {
  const changes = [];
  for (const [node, delimiter] of linesOf(table)) {
    const f = fences(doc, node, delimiter);
    if (i >= f.segments.length) continue;
    changes.push(f.lead && f.trail ? { from: f.pipes[i].to, to: f.pipes[i + 1].to } : rebuild(f, s => s.splice(i, 1)));
  }
  return changes;
}

// A new empty row that becomes row r (r >= 1); `at` is where its first cell is once it is there.
export function insertRow(doc, table, r) {
  const rows = rowsOf(table), n = alignment(doc, table).length, text = '|' + '  |'.repeat(n);
  if (r < rows.length) {
    const line = doc.lineAt(rows[r].from);
    return { changes: { from: line.from, insert: text + '\n' }, at: line.from + 2 };
  }
  const end = doc.lineAt(table.to).to;
  return { changes: { from: end, insert: '\n' + text }, at: end + 3 };
}

export function deleteRow(doc, table, r) {
  const line = doc.lineAt(rowsOf(table)[r].from);
  return { from: line.from - 1, to: line.to };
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

const cellInput = Annotation.define();   // written from a cell's box, which already shows it
const preview = StateEffect.define();    // the table again in place of its source
const source = StateEffect.define();     // the source of the table at the selection
const editCell = StateEffect.define();   // { at: where the table begins, row, col }
const carets = new WeakMap();            // where the caret goes in the next box to take focus
let writing = false;
let showMenu = null;
// The app's own menu, given by the notes page; tests without a page have none.
export function tableMenu(menu) { showMenu = menu; }

const cellPos = (doc, table, row, col) => {
  const rows = rowsOf(table), line = rows[Math.min(row, rows.length - 1)], contents = cells(line);
  return contents[col]?.from ?? contents.at(-1)?.to ?? line.from;
};

class TablePreview extends WidgetType {
  constructor(table, doc, active = null) {
    super();
    this.table = table;
    this.source = doc.sliceString(table.from, table.to);
    this.active = active;
  }
  eq(other) {
    return this.table.from === other.table.from && this.source === other.source
      && this.active?.row === other.active?.row && this.active?.col === other.active?.col;
  }
  toDOM(view) {
    const wrap = document.createElement('div');
    wrap.className = 'note-table';
    this.draw(wrap, view);
    return wrap;
  }
  // Typing changes the table with every key: the cells are updated where they stand, so the box being
  // typed in, its caret and an input method's composition stay as they are.
  updateDOM(dom, view) {
    if (!dom.classList.contains('note-table')) return false;
    this.draw(dom, view);
    return true;
  }
  draw(wrap, view) {
    const { doc } = view.state, align = alignment(doc, this.table), n = align.length, active = this.active;
    const focused = document.activeElement;
    const hadFocus = focused?.classList.contains('note-cell') && wrap.contains(focused) ? focused : null;
    const plan = [], rows = rowsOf(this.table);
    let more = null;
    for (const [r, row] of rows.entries()) {
      // A long table shows its first rows: one of 10,000 rows was 100,000 cells, a gigabyte, and drawn
      // again with every key typed above it. The rest are there to edit, one click away.
      if (r > PREVIEW_ROWS) { more = { rest: rows.length - r, at: row.from }; break; }
      const contents = cells(row), editing = active?.row === r ? active.col : -1, line = [];
      for (let c = 0; c < n; c++) {
        // A short row has no positions for its missing columns: they share one cell, even in a very wide,
        // sparse table, except up to the one being written in.
        if (!contents[c] && c > editing) { line.push({ c, cell: null, span: n - c }); break; }
        line.push({ c, cell: contents[c] || null, span: 1, edit: c === editing });
      }
      plan.push(line);
    }
    const shape = plan.map(line => line.map(t => t.span).join()).join(';') + (more ? '+' + more.rest : '');
    if (wrap.shape !== shape) {
      const table = document.createElement('table'), head = table.createTHead(), body = table.createTBody();
      wrap.tds = plan.map((line, r) => {
        const tr = (r ? body : head).insertRow();
        return line.map(t => {
          const td = document.createElement(r ? 'td' : 'th');
          if (!r) td.scope = 'col';
          td.colSpan = t.span;
          td.row = r;
          td.col = t.c;
          td.addEventListener('mousedown', e => pick(view, wrap, td, e));
          td.addEventListener('contextmenu', e => tableActions(view, wrap, td.row, td.col, e));
          tr.append(td);
          return td;
        });
      });
      if (more) {
        const td = body.insertRow().insertCell();
        td.colSpan = n;
        td.className = 'note-table-more';
        td.textContent = `${more.rest.toLocaleString()} more ${more.rest === 1 ? 'row' : 'rows'}. Click to edit them.`;
        td.onmousedown = e => {
          if (e.button) return;
          e.preventDefault();
          view.focus();
          const from = view.posAtDOM(wrap), block = view.state.field(tables).blocks.find(b => b.range.from === from);
          const at = block && rowsOf(block.table)[PREVIEW_ROWS + 1]?.from;
          if (at != null) view.dispatch({ effects: source.of(null), selection: { anchor: at }, scrollIntoView: true });
        };
      }
      wrap.replaceChildren(table);
      wrap.shape = shape;
    }
    plan.forEach((line, r) => line.forEach((t, i) => {
      const td = wrap.tds[r][i], src = t.cell ? doc.sliceString(t.cell.from, t.cell.to) : '';
      const key = `${src}\0${align[t.c]}\0${t.edit ? 1 : 0}`;
      if (td.key === key) return;
      td.key = key;
      td.style.textAlign = align[t.c];
      td.classList.toggle('editing', !!t.edit);
      if (!t.edit) { td.replaceChildren(); if (t.cell) inline(td, view, t.cell); return; }
      let box = td.querySelector('textarea.note-cell');
      if (!box) {
        box = cellBox(view);
        box.value = unescapeCell(src);
        td.replaceChildren(box);
        if (hadFocus && hadFocus.cell === `${r},${t.c}`) carets.set(view, hadFocus.selectionStart);
      } else if (!writing) box.value = unescapeCell(src);   // undone, or changed elsewhere
      box.cell = `${r},${t.c}`;
    }));
    const box = wrap.querySelector('textarea.note-cell');
    if (hadFocus && box !== hadFocus) queueMicrotask(() => focusCell(view));
  }
  // Let the note editor handle command-clicks on links. The rest is the table's.
  ignoreEvent(e) { return !(e.type === 'mousedown' && (e.metaKey || e.ctrlKey)); }
}

function cellBox(view) {
  const box = document.createElement('textarea');
  box.className = 'note-cell';
  box.rows = 1;
  box.setAttribute('aria-label', 'Table cell');
  // An input method's letters go in once they are characters.
  box.addEventListener('input', e => { if (!e.isComposing) write(view, box); });
  box.addEventListener('compositionend', () => write(view, box));
  box.addEventListener('keydown', e => cellKey(view, box, e));
  box.addEventListener('paste', e => cellPaste(view, box, e));
  return box;
}

function focusCell(view, caret) {
  caret ??= carets.get(view);
  carets.delete(view);
  const box = view.contentDOM.querySelector('textarea.note-cell');
  if (!box) { if (!view.hasFocus) view.focus(); return; }
  if (document.activeElement !== box) { box.focus(); caret ??= 'end'; }
  if (caret == null) return;
  const length = box.value.length;
  if (caret === 'all') box.select();
  else {
    const at = caret === 'start' ? 0 : caret === 'end' ? length : Math.min(caret, length);
    box.setSelectionRange(at, at);
  }
}

// The block of the table being edited, and where in it.
function locate(state) {
  const { active, blocks } = state.field(tables);
  const block = active && blocks.find(b => b.table.from === active.at);
  if (!block) return null;
  const rows = rowsOf(block.table);
  return { ...active, block, table: block.table, rows, n: alignment(state.doc, block.table).length };
}
const blockOf = (view, wrap) => {
  const from = view.posAtDOM(wrap);
  return view.state.field(tables).blocks.find(b => b.range.from === from);
};

// Moves to a cell of the table, after a change to the table if there is one. `at` is a position in it
// once changed, for the selection the editor keeps meanwhile and gives back on undo.
function go(view, block, row, col, caret, change) {
  const { state } = view;
  const changes = change && state.changes(change.changes);
  const at = changes ? changes.mapPos(block.table.from, -1) : block.table.from;
  carets.set(view, caret);
  view.dispatch({
    changes: changes || undefined,
    effects: editCell.of({ at, row, col }),
    selection: { anchor: change ? change.at ?? at : cellPos(state.doc, block.table, row, col) },
    annotations: cellInput.of(true),
    userEvent: changes ? change.event || 'input.table' : 'select',
  });
  focusCell(view);
}

// Leaves the table for the line before or after it, making one where there is none.
function leave(view, block, after) {
  const { doc } = view.state;
  if (after) {
    const end = doc.lineAt(block.table.to).to;
    view.dispatch(end < doc.length ? { selection: { anchor: end + 1 } }
      : { changes: { from: end, insert: '\n' }, selection: { anchor: end + 1 }, userEvent: 'input' });
  } else {
    const start = block.range.from;
    view.dispatch(start > 0 ? { selection: { anchor: start - 1 } }
      : { changes: { from: 0, insert: '\n' }, selection: { anchor: 0 }, userEvent: 'input' });
  }
  view.focus();
}

function write(view, box) {
  const loc = locate(view.state);
  if (!loc) return;
  const changes = fill(view.state.doc, loc.table, loc.row, loc.col, [[box.value]]);
  if (changes.every(c => c.from === c.to && !c.insert)) return;
  writing = true;
  try {
    view.dispatch({ changes, annotations: cellInput.of(true), userEvent: 'input.type' });
  } finally { writing = false; }
}

function next(loc, direction) {
  const index = loc.row * loc.n + loc.col + direction;
  return index < 0 ? null : { row: Math.floor(index / loc.n), col: index % loc.n };
}

function cellKey(view, box, e) {
  if (e.isComposing || e.keyCode === 229) return;
  const loc = locate(view.state);
  if (!loc) return;
  const mod = e.metaKey || e.ctrlKey, last = loc.rows.length - 1;
  const handled = () => { e.preventDefault(); e.stopPropagation(); };
  if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
    handled();
    (e.shiftKey ? redo : undo)(view);
    if (!view.state.field(tables).active) view.focus();
    return;
  }
  if (mod || e.altKey) return;
  const empty = box.selectionStart === box.selectionEnd, start = empty && box.selectionStart === 0;
  const end = empty && box.selectionEnd === box.value.length;
  // A box of one line moves to the next cell up or down; a longer one moves in its lines first.
  const oneLine = box.scrollHeight < parseFloat(getComputedStyle(box).lineHeight) * 1.6;
  const addRow = () => insertRow(view.state.doc, loc.table, loc.rows.length);
  switch (e.key) {
    case 'Tab': {
      handled();
      const to = next(loc, e.shiftKey ? -1 : 1);
      if (!to) return;
      if (to.row > last) return go(view, loc.block, to.row, 0, 'all', addRow());
      return go(view, loc.block, to.row, to.col, 'all');
    }
    case 'Enter':
      handled();
      if (e.shiftKey) { box.setRangeText('<br>', box.selectionStart, box.selectionEnd, 'end'); return write(view, box); }
      if (loc.row === last) return go(view, loc.block, last + 1, loc.col, 'end', addRow());
      return go(view, loc.block, loc.row + 1, loc.col, 'end');
    case 'Escape':
      handled();
      return leave(view, loc.block, true);
    case 'ArrowUp': case 'ArrowDown': {
      const down = e.key === 'ArrowDown';
      if (e.shiftKey || !(oneLine || (down ? end : start))) return;
      handled();
      const row = loc.row + (down ? 1 : -1);
      if (row < 0 || row > last) return leave(view, loc.block, down);
      return go(view, loc.block, row, loc.col, 'end');
    }
    case 'ArrowLeft': case 'ArrowRight': {
      const right = e.key === 'ArrowRight';
      if (e.shiftKey || !(right ? end : start)) return;
      handled();
      const to = next(loc, right ? 1 : -1);
      if (!to || to.row > last) return leave(view, loc.block, right);
      return go(view, loc.block, to.row, to.col, right ? 'start' : 'end');
    }
  }
}

// Lines in one cell are kept apart with <br>; columns copied from a spreadsheet fill the cells to the right
// and the rows below, adding what the table lacks.
function cellPaste(view, box, e) {
  const text = e.clipboardData?.getData('text/plain');
  if (!text) return;
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (!text.includes('\t')) {
    if (lines.length < 2) return;
    e.preventDefault();
    box.setRangeText(lines.join('<br>'), box.selectionStart, box.selectionEnd, 'end');
    return write(view, box);
  }
  e.preventDefault();
  const loc = locate(view.state);
  if (!loc) return;
  // As in a spreadsheet, the values take the place of what the cells had.
  const grid = lines.map(line => line.split('\t'));
  const changes = fill(view.state.doc, loc.table, loc.row, loc.col, grid);
  const row = loc.row + grid.length - 1, col = loc.col + grid.at(-1).length - 1;
  go(view, loc.block, row, col, 'end', { changes, event: 'input.paste' });
}

function pick(view, wrap, td, e) {
  if (e.button || e.metaKey || e.ctrlKey || e.target.closest('.note-ref')) return;
  const box = td.querySelector('textarea.note-cell');
  if (box) {
    if (e.target !== box) { e.preventDefault(); box.focus(); }
    return;
  }
  e.preventDefault();
  const block = blockOf(view, wrap);
  if (!block) return;
  // The caret goes where the click was when the cell shows its Markdown as it is; else at its end.
  let caret = 'end';
  const cell = cells(rowsOf(block.table)[td.row])[td.col];
  const text = cell ? unescapeCell(view.state.doc.sliceString(cell.from, cell.to)) : '';
  const point = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  if (point && td.contains(point.offsetNode) && td.textContent === text) {
    const range = document.createRange();
    range.setStart(td, 0);
    range.setEnd(point.offsetNode, point.offset);
    caret = range.toString().length;
  }
  go(view, block, td.row, td.col, caret);
}

function tableActions(view, wrap, row, col, e) {
  e.preventDefault();
  e.stopPropagation();
  const block = blockOf(view, wrap);
  if (!block || !showMenu) return;
  const doc = () => view.state.doc;
  const n = alignment(doc(), block.table).length, last = rowsOf(block.table).length - 1;
  const rowAt = r => () => { const change = insertRow(doc(), block.table, r); go(view, block, r, col, 'end', change); };
  showMenu(e, [
    ...row ? [['Insert row above', rowAt(row)]] : [],
    ['Insert row below', rowAt(row + 1)],
    ['Insert column left', () => go(view, block, row, col, 'end', { changes: insertColumn(doc(), block.table, col) })],
    ['Insert column right', () => go(view, block, row, col + 1, 'end', { changes: insertColumn(doc(), block.table, col + 1) })],
    ...row ? [['Delete row', () => go(view, block, Math.min(row, last - 1), col, 'end', { changes: deleteRow(doc(), block.table, row) })]] : [],
    ...n > 1 ? [['Delete column', () => go(view, block, row, Math.min(col, n - 2), 'end', { changes: deleteColumn(doc(), block.table, col) })]] : [],
    ['Edit Markdown source', () => {
      const cell = cells(rowsOf(block.table)[row])[col];
      const at = cell ?? { from: doc().lineAt(rowsOf(block.table)[row].from).to };
      view.dispatch({ effects: source.of(null), selection: { anchor: at.from, head: at.to ?? at.from }, scrollIntoView: true });
      view.focus();
    }],
  ]);
}

// Multi-line replacements must come directly from editor state, before layout.
// Reuse the widgets when the cursor moves.
function indexTables(state) {
  return syntaxTree(state).topNode.getChildren('Table').map(table => {
    const widget = new TablePreview(table, state.doc);
    const range = Decoration.replace({ block: true, widget }).range(state.doc.lineAt(table.from).from, table.to);
    return { table, range };
  });
}
const inside = (block, range) => block.range.from <= range.from && range.to <= block.table.to;

// The cell at a position in a table: the nearest one before it in its line.
function cellAt(state, block, pos) {
  const rows = rowsOf(block.table);
  let row = 0;
  rows.forEach((r, i) => { if (state.doc.lineAt(r.from).from <= pos) row = i; });
  const col = Math.max(0, cells(rows[row]).findLastIndex(c => c.from <= pos));
  return { at: block.table.from, row, col };
}
// A selection within one table, as an undo leaves it, is a cell to edit there.
function derive(state, blocks) {
  const { ranges, main } = state.selection;
  const block = ranges.length === 1 && blocks.find(b => inside(b, main));
  return block ? cellAt(state, block, main.head) : null;
}

// The source of a table shows while the selection is in it after the cell's menu asked for it, or after
// the table was typed or pasted where its source was showing. Tables are otherwise always tables.
function layout(state, blocks, raw, active) {
  let block = active && blocks.find(b => b.table.from <= active.at && active.at <= b.table.to);
  if (block) {
    const row = Math.min(active.row, rowsOf(block.table).length - 1);
    active = { at: block.table.from, row, col: Math.min(active.col, alignment(state.doc, block.table).length - 1) };
    // Rows past those drawn are edited in the source.
    if (row > PREVIEW_ROWS) { raw = true; active = block = null; }
  } else active = null;
  const selection = raw ? state.selection : null;
  const shown = blocks.filter(({ table }) => !selection?.ranges.some(r => r.from <= table.to && r.to >= table.from));
  const ranges = shown.map(b => b !== block ? b.range
    : Decoration.replace({ block: true, widget: new TablePreview(b.table, state.doc, active) }).range(b.range.from, b.range.to));
  return { blocks, raw: shown.length < blocks.length, active, decorations: Decoration.set(ranges) };
}

const tables = StateField.define({
  create: state => layout(state, indexTables(state), false, null),
  update(value, tr) {
    const parsed = tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state);
    const effects = tr.effects.filter(e => e.is(preview) || e.is(source) || e.is(editCell));
    if (!parsed && !tr.selection && !effects.length) return value;
    const blocks = parsed ? indexTables(tr.state) : value.blocks;
    let { raw, active } = value;
    if (active && tr.docChanged) active = { ...active, at: tr.changes.mapPos(active.at, -1) };
    for (const e of effects) {
      raw = e.is(source);
      active = e.is(editCell) ? e.value : e.is(preview) ? derive(tr.state, blocks) : null;
    }
    if (!effects.length && !tr.annotation(cellInput)) {
      // Typing a table, or into its source, keeps that source in sight; a paste elsewhere shows the table.
      const typed = tr.docChanged && (tr.isUserEvent('input') || tr.isUserEvent('delete')) && (raw || !tr.isUserEvent('input.paste'));
      if (typed && blocks.some(b => tr.state.selection.ranges.some(r => r.from <= b.table.to && r.to >= b.range.from))) {
        raw = true;
        active = null;
      } else if (tr.selection && !raw) active = derive(tr.state, blocks);
    }
    return layout(tr.state, blocks, raw, active);
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    // The caret steps over a table, onto its edges, where it goes into the first or last cell.
    EditorView.atomicRanges.of(view => view.state.field(field).decorations),
  ],
});

// The cell takes the keys when the editor itself has focus while a cell is open: after Escape in the
// source, or when the note's text gets focus back.
const handOver = ViewPlugin.fromClass(class {
  update(update) {
    const { view } = update;
    if (!view.hasFocus || !view.state.field(tables).active) return;
    queueMicrotask(() => { if (view.hasFocus && view.state.field(tables).active) focusCell(view); });
  }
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
// Escape in a table's source shows the table again, with the cell at the cursor open.
function finish(view) {
  const { state } = view;
  if (!current(state) || view.composing || !state.field(tables).raw) return false;
  view.dispatch({ effects: preview.of(null), scrollIntoView: true });
  return true;
}

// The keys that would cross a table's edge go into its nearest cell instead, and Backspace or Delete next
// to it do not join a line to it.
function enter(view, way) {
  const { state } = view, { main, ranges } = state.selection, { doc } = state;
  const { blocks, raw } = state.field(tables);
  if (raw || ranges.length > 1 || !main.empty || view.composing) return false;
  const line = doc.lineAt(main.head);
  const below = line.number < doc.lines && blocks.find(b => b.range.from === line.to + 1);
  const above = line.number > 1 && blocks.find(b => doc.lineAt(b.table.to).to === line.from - 1);
  const last = block => rowsOf(block.table).length - 1;
  const lastCol = block => alignment(doc, block.table).length - 1;
  switch (way) {
    case 'down':
      if (!below || view.moveVertically(main, true).head <= line.to) return false;
      go(view, below, 0, 0, 'end');
      return true;
    case 'up':
      if (!above || view.moveVertically(main, false).head >= line.from) return false;
      go(view, above, last(above), 0, 'end');
      return true;
    case 'right':
      if (!below || main.head !== line.to) return false;
      go(view, below, 0, 0, 'start');
      return true;
    case 'left': case 'back': {
      if (!above || main.head !== line.from) return false;
      // An empty line at the end, or between the table and another empty line, goes.
      const drop = way === 'back' && !line.length && (line.number === doc.lines || !doc.line(line.number + 1).length);
      go(view, above, last(above), lastCol(above), 'end', drop ? { changes: { from: line.from - 1, to: line.from }, event: 'delete.backward' } : null);
      return true;
    }
    case 'forward':
      if (!below || main.head !== line.to) return false;
      go(view, below, 0, 0, 'start');
      return true;
  }
  return false;
}

export const tableEditing = [
  tables, handOver,
  EditorView.focusChangeEffect.of((state, focus) => !focus && state.field(tables).raw ? preview.of(null) : null),
  keymap.of([
    { key: 'Tab', run: view => move(view, 1), shift: view => move(view, -1) }, { key: 'Escape', run: finish },
    { key: 'ArrowDown', run: view => enter(view, 'down') }, { key: 'ArrowUp', run: view => enter(view, 'up') },
    { key: 'ArrowRight', run: view => enter(view, 'right') }, { key: 'ArrowLeft', run: view => enter(view, 'left') },
    { key: 'Backspace', run: view => enter(view, 'back') }, { key: 'Delete', run: view => enter(view, 'forward') },
  ]),
];

// Whether a position is in a table, or at its edges, where text typed would go into the table.
export function inTable(state, pos) {
  return state.field(tables, false)?.blocks.some(b => b.range.from <= pos && pos <= b.table.to) ?? false;
}

export function insertTable(view) {
  const { state } = view, { doc } = state;
  const from = current(state)?.to ?? state.selection.main.to;
  const before = doc.sliceString(Math.max(0, from - 2), from);
  const after = doc.sliceString(from, from + 2);
  const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const suffix = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const insert = prefix + '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |' + suffix;
  const anchor = from + prefix.length + 2;
  carets.set(view, 'all');
  view.focus();
  view.dispatch({ changes: { from, insert }, selection: { anchor, head: anchor + 'Column 1'.length }, scrollIntoView: true });
}
