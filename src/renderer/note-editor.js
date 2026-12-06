// The editor of a note. Its Markdown is drawn as you write: a heading is large, a to-do has a box to
// tick, and the signs behind them only show where the cursor is. Drawing never changes the text, so
// what you did not touch is saved as it was. Built on CodeMirror, loaded with the first note.
import { EditorState, Annotation } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, WidgetType, keymap, drawSelection, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxTree, syntaxHighlighting, HighlightStyle, LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { tags as t } from '@lezer/highlight';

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
      view.dispatch({ changes: { from: this.at + 1, to: this.at + 2, insert: this.on ? ' ' : 'x' } });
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
    const parent = n.node.parent;
    if (/^ATXHeading\d$/.test(name)) line(from, `note-h note-h${name.at(-1)}`);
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
}, { decorations: (v) => v.decorations });

const colors = HighlightStyle.define([
  { tag: t.strong, class: 'note-strong' }, { tag: t.emphasis, class: 'note-em' }, { tag: t.strikethrough, class: 'note-strike' },
  { tag: t.processingInstruction, class: 'note-sign' },
  { tag: [t.keyword, t.modifier, t.operatorKeyword], class: 'hl-key' }, { tag: [t.string, t.special(t.string), t.regexp], class: 'hl-str' }, { tag: t.comment, class: 'hl-com' },
  { tag: [t.number, t.bool, t.null, t.atom], class: 'hl-num' }, { tag: [t.definition(t.variableName), t.function(t.variableName), t.standard(t.variableName), t.typeName, t.className], class: 'hl-def' },
]);

const outside = Annotation.define();   // a change that comes from the file, not from typing

// change(view, state, typed): after every step, so the caller can keep the state and save the text.
// image(path): a URL for a picture of the note. pasted(file): keeps a picture, returns its path.
export function noteState(text, { change, image, pasted }) {
  const pictures = EditorView.domEventHandlers({
    paste: (e, view) => keep(view, e, e.clipboardData, view.state.selection.main.from, view.state.selection.main.to),
    drop: (e, view) => { const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.doc.length; return keep(view, e, e.dataTransfer, at, at); },
    mousedown: (e) => {
      const url = (e.metaKey || e.ctrlKey) && e.target.closest?.('.note-link')?.dataset.url;
      if (!url || !/^(https?:|mailto:|www\.)/i.test(url)) return false;
      window.open(url.startsWith('www.') ? `https://${url}` : url, '_blank');
      return true;
    },
  });
  function keep(view, event, data, from, to) {
    const files = [...(data?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return false;
    event.preventDefault();
    (async () => {
      for (const file of files) {
        const path = await pasted(file);
        if (!path) return;
        const size = view.state.doc.length;
        [from, to] = [Math.min(from, size), Math.min(to, size)];
        const start = view.state.doc.lineAt(from);
        const insert = `${from > start.from ? '\n' : ''}![](${path})\n`;
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
        from = to = from + insert.length;
      }
    })();
    return true;
  }
  return EditorState.create({ doc: text, extensions: [
    history(), drawSelection(), EditorView.lineWrapping, placeholder('Write something…'), pictures, endFence, live(image), syntaxHighlighting(colors),
    keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage, codeLanguages: LANGUAGES }),
    EditorView.updateListener.of((u) => change(u.view, u.state, u.docChanged && !u.transactions.some((tr) => tr.annotation(outside)))),
  ] });
}

// Indented code leaves the cursor indented, where ``` would not end the block.
const endFence = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== '`') return false;
  const l = view.state.doc.lineAt(from);
  if (!/^\s+``$/.test(view.state.sliceDoc(l.from, from)) || from !== l.to) return false;
  for (let n = syntaxTree(view.state).resolveInner(from, -1); n; n = n.parent) if (n.name === 'FencedCode') {
    view.dispatch({ changes: { from: l.from, to, insert: '```' }, selection: { anchor: l.from + 3 } });
    return true;
  }
  return false;
});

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
