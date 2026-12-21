// The editor of a note. Its Markdown is drawn as you write: a heading is large, a to-do has a box to
// tick, and the signs behind them only show where the cursor is. Drawing never changes the text, so
// what you did not touch is saved as it was. Built on CodeMirror, loaded with the first note.
import { EditorState, Annotation } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, WidgetType, keymap, drawSelection, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxTree, ensureSyntaxTree, forceParsing, syntaxTreeAvailable, syntaxHighlighting, HighlightStyle, LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { tags as t } from '@lezer/highlight';
import { tableEditing } from './note-tables.js';
import { parseRef } from './artifact-ref.mjs';
import { ArtifactLink, artifactWidget, insertArtifact, insertRef, noteArtifacts } from './note-artifacts.js';
import { hasTable, htmlToMarkdown } from './note-paste.mjs';
export { insertArtifact, insertRef };
export { insertTable, inTable, tableMenu } from './note-tables.js';

// Languages of code blocks, each loaded when a note uses it: [names, file, export].
const LANGUAGES = [
  ['python py', 'python', 'python'], ['javascript js jsx mjs', 'javascript', 'javascript'], ['typescript ts tsx', 'javascript', 'typescript'], ['json', 'javascript', 'json'],
  ['shell sh bash zsh console', 'shell', 'shell'], ['c h', 'clike', 'c'], ['cpp c++ cc hpp cuda cu', 'clike', 'cpp'], ['java', 'clike', 'java'],
  ['go', 'go', 'go'], ['rust rs', 'rust', 'rust'], ['swift', 'swift', 'swift'], ['ruby rb', 'ruby', 'ruby'], ['lua', 'lua', 'lua'], ['julia jl', 'julia', 'julia'], ['r', 'r', 'r'],
  ['css', 'css', 'css'], ['html xml svg', 'xml', 'html'], ['sql', 'sql', 'standardSQL'], ['yaml yml', 'yaml', 'yaml'], ['toml', 'toml', 'toml'], ['latex tex', 'stex', 'stex'], ['diff patch', 'diff', 'diff'],
].map(([names, file, name]) => {
  const [first, ...alias] = names.split(' ');
  return LanguageDescription.of({
    name: first, alias,
    load: async () => new LanguageSupport(StreamLanguage.define((await import(`@codemirror/legacy-modes/mode/${file}.js`))[name])),
  });
});

const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };

const checkbox = Annotation.define();
class Box extends WidgetType {
  constructor(on, at) { super(); Object.assign(this, { on, at }); }
  eq(o) { return o.on === this.on && o.at === this.at; }
  toDOM(view) {
    const box = node('input', 'note-box');
    box.type = 'checkbox';
    box.checked = this.on;
    box.tabIndex = -1;
    box.onmousedown = (e) => {
      e.preventDefault();   // the cursor stays where you are writing
      view.dispatch({ changes: { from: this.at + 1, to: this.at + 2, insert: this.on ? ' ' : 'x' }, annotations: checkbox.of(true) });
    };
    box.onclick = (e) => e.preventDefault();
    return box;
  }
  ignoreEvent() { return true; }
}
class Bullet extends WidgetType { eq() { return true; } toDOM() { return node('span', 'note-dot', '•'); } }
class Rule extends WidgetType { eq() { return true; } toDOM() { return node('span', 'note-rule'); } }
class Picture extends WidgetType {
  constructor(src, alt, load) { super(); Object.assign(this, { src, alt, load }); }
  eq(o) { return o.src === this.src && o.alt === this.alt; }
  toDOM(view) {
    const box = node('span', 'note-picture');
    this.load(this.src).then((url) => {
      if (!url) { box.classList.add('missing'); box.textContent = `Picture not found: ${this.src}`; return; }
      const img = node('img');
      img.alt = this.alt;
      img.draggable = false;
      img.onload = () => view.requestMeasure();
      img.src = url;
      box.append(img);
    });
    return box;
  }
}
class CodeHead extends WidgetType {
  constructor(name, code) { super(); Object.assign(this, { name, code }); }
  eq(o) { return o.name === this.name && o.code === this.code; }
  toDOM() {
    const head = node('span', 'note-lang');
    const copy = node('button', '', 'Copy');
    copy.tabIndex = -1;
    copy.onmousedown = (e) => {
      e.preventDefault();
      navigator.clipboard.writeText(this.code).then(() => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1200); }, () => {});
    };
    head.append(node('span', '', this.name), copy);
    return head;
  }
  ignoreEvent(e) { return !!e.target.closest?.('button'); }
}

const hide = Decoration.replace({});

function draw(view, loadImage) {
  const { state } = view;
  const { doc } = state;
  const out = new Map();   // one entry per place and look: a block can be in two visible ranges
  const add = (from, to, deco, key) => out.set(`${from}/${to}/${key}`, deco.range(from, to));
  const line = (pos, cls) => { const { from } = doc.lineAt(pos); add(from, from, Decoration.line({ class: cls }), cls); };
  const put = (from, to, deco = hide) => { if (to > from) add(from, to, deco, 'put'); };
  const near = (from, to) => view.hasFocus && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  const enter = (n) => {
    const { name, from, to } = n;
    // The table widget renders inline marks. Leave them intact in the editable source.
    if (name === 'Table' && n.node.parent?.name === 'Document') return false;
    const parent = n.node.parent;
    if (/^ATXHeading\d$/.test(name)) line(from, `note-h note-h${name.at(-1)}`);
    else if (name === 'SetextHeading1' || name === 'SetextHeading2') {
      // Color the heading text but leave the underline and its original spacing alone.
      const underline = doc.lineAt(to).number;
      for (let i = doc.lineAt(from).number; i < underline; i++) line(doc.line(i).from, `note-h${name.at(-1)}`);
    }
    else if (name === 'Blockquote') for (let l = doc.lineAt(from); ; l = doc.line(l.number + 1)) { line(l.from, 'note-quote'); if (l.to >= to) break; }
    else if (name === 'HeaderMark' || name === 'QuoteMark') {
      if (parent.name.startsWith('Setext')) return;   // the line of dashes under a title
      const l = doc.lineAt(from);
      if (!near(l.from, l.to)) put(from, state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to);
    } else if (name === 'EmphasisMark' || name === 'StrikethroughMark') { if (!near(parent.from, parent.to)) put(from, to); }
    else if (name === 'InlineCode') add(from, to, Decoration.mark({ class: 'note-code' }), 'code');
    else if (name === 'CodeMark' && parent.name === 'InlineCode') { if (!near(parent.from, parent.to)) put(from, to); }
    else if (name === 'HorizontalRule') { if (!near(from, to)) put(from, to, Decoration.replace({ widget: new Rule() })); }
    else if (name === 'FencedCode') {
      const first = doc.lineAt(from), last = doc.lineAt(to);
      const closed = last.number > first.number && /^[\s>]*(```+|~~~+)\s*$/.test(last.text);
      for (let i = first.number; i <= last.number; i++) line(doc.line(i).from, `note-pre${i === first.number ? ' first' : ''}${i === last.number ? ' last' : ''}`);
      if (closed && !near(from, to)) {
        const info = n.node.getChild('CodeInfo');
        const code = n.node.getChildren('CodeText').map((c) => state.sliceDoc(c.from, c.to)).join('');
        put(from, first.to, Decoration.replace({ widget: new CodeHead(info ? state.sliceDoc(info.from, info.to) : 'text', code) }));
        put(last.from, last.to);
      }
    } else if (name === 'ListMark') {
      const marker = parent.getChild('Task')?.getChild('TaskMarker');
      if (marker) {
        const on = /x/i.test(state.sliceDoc(marker.from, marker.to));
        if (on) line(from, 'note-done');
        if (!near(from, marker.to)) put(from, marker.to, Decoration.replace({ widget: new Box(on, marker.from) }));
      } else if (parent.parent?.name === 'BulletList' && !near(from, to)) put(from, to, Decoration.replace({ widget: new Bullet() }));
    } else if (name === 'Image' || name === 'Link') {
      const m = /^!?\[([^\]]*)\]\(\s*<?([^)\s>]*)>?[^)]*\)$/.exec(state.sliceDoc(from, to));
      if (!m) return;
      const [, text, url] = m;
      if (name === 'Image') {
        // Pictures on the web stay as text: showing them would tell that site when you read the note.
        if (!/^[a-z][\w+.-]*:/i.test(url) && !near(from, to)) put(from, to, Decoration.replace({ widget: new Picture(decodeURI2(url), text, loadImage) }));
        return false;
      }
      const ref = artifactWidget(view, from, to, url);
      if (ref) { put(from, to, Decoration.replace({ widget: ref })); return false; }
      add(from, to, Decoration.mark({ class: 'note-link', attributes: { 'data-url': url, title: `${url}\n⌘ click to open` } }), 'link');
      if (text && !near(from, to)) { put(from, from + 1); put(from + 1 + text.length, to); }
    } else if (name === 'URL' && parent.name !== 'Link' && parent.name !== 'Image') {
      const url = state.sliceDoc(from, to);
      add(from, to, Decoration.mark({ class: 'note-link', attributes: { 'data-url': url, title: '⌘ click to open' } }), 'link');
    }
  };
  for (const { from, to } of view.visibleRanges) syntaxTree(state).iterate({ from, to, enter });
  return Decoration.set([...out.values()], true);
}
const decodeURI2 = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

const live = (loadImage) => ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = draw(view, loadImage); }
  update(u) {
    // Redrawing around half-typed Chinese or Japanese would break it off.
    if (u.view.composing) { this.decorations = this.decorations.map(u.changes); this.late = true; return; }
    if (this.late || u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
      this.late = false;
      this.decorations = draw(u.view, loadImage);
    }
  }
}, {
  decorations: v => v.decorations,
  provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin).decorations.update({
    filter: (_from, _to, value) => value.spec.widget instanceof ArtifactLink,
  })),
});

// CodeMirror parses a long note lazily, building on what it parsed before. Once the whole of it has been
// parsed (by going to its end), each edit above that left the next partial parse holding on to the one
// before: some 10 MB a keystroke in a 3.5 MB note, never given back. Finishing the parse in idle time, a
// slice at a time, lets the old ones go. Short notes are parsed whole anyway, and this does nothing.
const finishParse = ViewPlugin.fromClass(class {
  constructor(view) { this.view = view; this.job = 0; }
  update(u) { if (u.docChanged && !this.job) this.job = requestIdleCallback(() => this.run(), { timeout: 300 }); }
  run() {
    this.job = 0;
    const { view } = this, end = view.state.doc.length;
    if (syntaxTreeAvailable(view.state, end)) return;
    if (!forceParsing(view, end, 20)) this.job = requestIdleCallback(() => this.run(), { timeout: 500 });
  }
  destroy() { cancelIdleCallback(this.job); this.job = 0; }
});

const colors = HighlightStyle.define([
  { tag: t.strong, class: 'note-strong' }, { tag: t.emphasis, class: 'note-em' }, { tag: t.strikethrough, class: 'note-strike' },
  { tag: t.processingInstruction, class: 'note-sign' },
  { tag: [t.keyword, t.modifier, t.operatorKeyword], class: 'hl-key' }, { tag: [t.string, t.special(t.string), t.regexp], class: 'hl-str' }, { tag: t.comment, class: 'hl-com' },
  { tag: [t.number, t.bool, t.null, t.atom], class: 'hl-num' }, { tag: [t.definition(t.variableName), t.function(t.variableName), t.standard(t.variableName), t.typeName, t.className], class: 'hl-def' },
]);

const outside = Annotation.define();   // a change that comes from the file, not from typing

// Checkbox changes save normally but don't promote a preview tab.
// The note owns an image paste even if the editor switches tabs before it finishes.
// A note larger than this cannot be saved (notes.js of the main process). The limit is in bytes as the
// file has them: a Chinese character is one in the editor and three in the file.
const MOST = 4 * 1024 * 1024;
const bytes = (text) => new TextEncoder().encode(text).length;
// Would the note be too large to save with `more` bytes put in, in place of what is between from and to?
// Counted exactly only when it is close.
export function tooLarge(view, more, from = 0, to = 0) {
  if ((view.state.doc.length - (to - from)) * 3 + more <= MOST) return false;
  return bytes(view.state.doc.toString()) - (to > from ? bytes(view.state.sliceDoc(from, to)) : 0) + more > MOST;
}

export function noteState(text, { change, image, pasted, artifacts, refused }) {
  // [[ opens the picker of what to link to.
  const linking = EditorView.inputHandler.of((view, from, to, text) => {
    if (text !== '[' || view.state.sliceDoc(from - 1, from) !== '[' || view.composing) return false;
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + 1 }, userEvent: 'input.type' });
    artifacts?.pick?.(view, { from: from - 1, to: from + 1 });
    return true;
  });
  const pictures = EditorView.domEventHandlers({
    paste: (e, view) => {
      const data = e.clipboardData;
      const { from, to } = view.state.selection.main;
      const ref = parseRef(data?.getData('text/plain').trim());
      if (ref) {
        e.preventDefault();
        insertRef(view, ref, { from, to, card: false });
        return true;
      }
      if (keep(e, data, from, to)) return true;
      // As for a file dropped here: what would make the note too large to save does not go in.
      if (tooLarge(view, bytes(data?.getData('text/plain') || ''), from, to)) {
        e.preventDefault();
        refused?.('This is too large to paste into a note.');
        return true;
      }
      const html = data?.getData('text/html');
      if (!hasTable(html)) return false;
      const text = htmlToMarkdown(new DOMParser().parseFromString(html, 'text/html').body);
      if (!text) return false;
      e.preventDefault();
      // A table is a block of its own.
      const line = view.state.doc.lineAt(from);
      const before = from > line.from ? '\n\n' : '';
      const after = view.state.doc.lineAt(to).to > to ? '\n\n' : '\n';
      const insert = before + text + after;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: 'input.paste' });
      return true;
    },
    // ⇧⌘V pastes the plain text: no table, no formatting. macOS has no key of its own for that here.
    keydown: (e, view) => {
      if (e.key.toLowerCase() !== 'v' || !e.shiftKey || e.altKey || !(e.metaKey || e.ctrlKey) || e.isComposing) return false;
      e.preventDefault();
      navigator.clipboard.readText().then((text) => {
        if (!text || !view.dom.isConnected) return;
        const { from, to } = view.state.selection.main;
        if (tooLarge(view, bytes(text), from, to)) { refused?.('This is too large to paste into a note.'); return; }
        view.dispatch(view.state.replaceSelection(text.replace(/\r\n?/g, '\n')), { scrollIntoView: true, userEvent: 'input.paste' });
      }, () => { /* nothing to paste, or not allowed to read it */ });
      return true;
    },
    drop: (e, view) => {
      const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.doc.length;
      if (keep(e, e.dataTransfer, at, at)) return true;
      // The words of a file dropped here go into the note (the editor does that). Not those of a file that
      // would make the note too large to save: whatever was written after that would not be kept.
      const files = [...(e.dataTransfer?.files || [])];
      // Text dragged here from another program counts like a paste. Text moved inside the note adds nothing.
      // With the key that makes the drag a copy (⌥ on a Mac, Ctrl elsewhere) it does add.
      if (!files.length && view.inputState?.draggedContent && !(/Mac/.test(navigator.platform) ? e.altKey : e.ctrlKey)) return false;
      const more = files.length ? files.reduce((n, f) => n + f.size, 0) : bytes(e.dataTransfer?.getData('text/plain') || '');
      if (!more || !tooLarge(view, more)) return false;
      e.preventDefault();
      refused?.(files.length === 1 ? `“${files[0].name}” is too large to put in a note.` : files.length ? 'These files are too large to put in a note.' : 'This is too large to put in a note.');
      return true;
    },
    mousedown: (e) => {
      const url = (e.metaKey || e.ctrlKey) && e.target.closest?.('.note-link')?.dataset.url;
      if (!url || !/^(https?:|mailto:|www\.)/i.test(url)) return false;
      window.open(url.startsWith('www.') ? `https://${url}` : url, '_blank');
      return true;
    },
  });
  function keep(event, data, from, to) {
    const files = [...(data?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return false;
    event.preventDefault();
    pasted(files, from, to);
    return true;
  }
  return EditorState.create({ doc: text, extensions: [
    history(), drawSelection(), linking, EditorView.lineWrapping, placeholder('Write something…'), pictures, fences, live(image), syntaxHighlighting(colors), finishParse,
    noteArtifacts.of(artifacts), tableEditing, keymap.of([{ key: 'Backspace', run: unfence }, indentWithTab, ...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage, codeLanguages: LANGUAGES }),
    EditorView.updateListener.of(u => change(u.view, u.state,
      u.docChanged && !u.transactions.some(tr => tr.annotation(outside)),
      u.transactions.some(tr => tr.annotation(checkbox)))),
  ] });
}

// ---------- code fences ----------
// Markdown lets a ``` without an end run to the end of the note: while you were still typing the
// block, everything under it would turn into code. So its end is put in with it, as Typora and
// Obsidian do. Typing the end yourself, out of habit, goes over the one that is there.
const FENCE = '```';
// What a fence can stand behind on its line: quote marks, then a list marker, with spaces.
const LEAD = '((?:[ \\t]*>)*[ \\t]*(?:(?:[-*+]|\\d+[.)])[ \\t]+)?)';
const HALF = new RegExp(`^${LEAD}\`\`$`);      // two of the three typed
const WHOLE = new RegExp(`^${LEAD}\`\`\`$`);
// The end of a block in a list stands under the text of its item.
const endLead = (lead) => lead.replace(/[-*+]|\d+[.)]/, (m) => ' '.repeat(m.length));
const wholeTree = (state) => ensureSyntaxTree(state, state.doc.length, 250) || syntaxTree(state);
const ended = (block) => block.getChildren('CodeMark').length > 1;

// The code block that `pos` is in and that began on an earlier line.
function blockAround(state, pos) {
  const { from } = state.doc.lineAt(pos);
  for (let n = wholeTree(state).resolveInner(pos, -1); n; n = n.parent) if (n.name === 'FencedCode' && n.from < from) return n;
  return null;
}

// The code block whose beginning is on the line of `pos`.
function ownBlock(state, pos) {
  const { from } = state.doc.lineAt(pos);
  for (let n = wholeTree(state).resolveInner(pos, -1); n; n = n.parent) if (n.name === 'FencedCode') return n.from >= from ? n : null;
  return null;
}

// A fence further down that has no end, such as the one left when its beginning was deleted. A new
// beginning above it is what it lacks, and must not get an end of its own.
function strayBelow(state, pos) {
  let found = false;
  wholeTree(state).iterate({ from: pos, enter: (n) => {
    if (found || n.name !== 'FencedCode') return !found;
    if (n.from >= pos && !ended(n.node)) found = true;
    return false;
  } });
  return found;
}

const fences = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== '`' || from !== to || view.composing) return false;
  const { state } = view;
  const l = state.doc.lineAt(from);
  if (from !== l.to) return false;
  const before = state.sliceDoc(l.from, from);
  const block = blockAround(state, from);
  if (block) {
    if (!/^\s*``$/.test(before)) return false;
    // The end is there already, on the next line: go over it instead of adding a second one.
    const last = state.doc.lineAt(block.to);
    if (ended(block) && last.number === l.number + 1 && /^[\s>]*```$/.test(last.text)) {
      view.dispatch({ changes: { from: l.from, to: last.from }, selection: { anchor: l.from + last.length }, userEvent: 'input.type' });
      return true;
    }
    // Indented code leaves the cursor indented, where ``` would not end the block. The end goes where
    // the beginning is: at the margin, or in a list under the text of its item. At the margin there it
    // would end nothing, and begin a block that takes the rest of the note.
    if (/^\s+``$/.test(before)) {
      const first = state.doc.lineAt(block.from);
      const lead = endLead(first.text.slice(0, block.from - first.from));
      if (/^[ \t]*$/.test(lead) && lead !== before.slice(0, -2)) {
        view.dispatch({ changes: { from: l.from, to, insert: lead + FENCE }, selection: { anchor: l.from + lead.length + 3 } });
        return true;
      }
    }
    return false;
  }
  const m = HALF.exec(before);
  if (!m || strayBelow(state, l.to)) return false;
  // The cursor stays behind the beginning, for the name of a language. Enter goes inside.
  const tr = state.update({ changes: { from, insert: `\`\n${endLead(m[1])}${FENCE}` }, selection: { anchor: from + 1 }, userEvent: 'input.type' });
  // Only where that makes a block: three backticks in indented code or a table are just text.
  const made = ownBlock(tr.state, from + 1);
  if (!made || !ended(made) || tr.state.doc.lineAt(made.to).number !== l.number + 1) return false;
  view.dispatch(tr);
  return true;
});

// Taking back the fence of an empty block takes its end along: left alone, that would be the
// beginning of a block without an end.
function unfence(view) {
  const { state } = view;
  const { from, empty } = state.selection.main;
  const l = state.doc.lineAt(from);
  if (!empty || from !== l.to || l.number === state.doc.lines) return false;
  const m = WHOLE.exec(l.text);
  const next = state.doc.line(l.number + 1);
  if (!m || next.text !== endLead(m[1]) + FENCE) return false;
  // Really one block that begins here and ends on the next line, not the end of one and the beginning of another.
  const own = ownBlock(state, l.to);
  if (!own || !ended(own) || state.doc.lineAt(own.to).number !== next.number) return false;
  view.dispatch({ changes: { from: from - 1, to: next.to }, userEvent: 'delete.backward' });
  return true;
}

export function noteView(parent) { return new EditorView({ parent }); }

// The same note with other text, changing only the part that differs so the cursor stays put.
export function replaceText(state, text) {
  const old = state.doc.toString();
  if (old === text) return null;
  let a = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a += 1;
  let b = 0;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b += 1;
  return { changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) }, annotations: outside.of(true) };
}
