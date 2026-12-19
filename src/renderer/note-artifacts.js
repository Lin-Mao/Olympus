import { Facet } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { parseRef, refMarkdown } from './artifact-ref.mjs';

// What a note's links need from the app: paint(box), open(ref, body), menu(e, ref, remove), pick(view, range).
export const noteArtifacts = Facet.define({ combine: values => values[0] });

// Cards and inline links to an artifact, a note or a session are views of the same Markdown. Nothing of
// what they point to is copied into the note.
export class ArtifactLink extends WidgetType {
  constructor(ref, from, to, card) {
    super();
    Object.assign(this, { ref, from, to, card });
  }
  eq(other) {
    return this.ref.kind === other.ref.kind && this.ref.id === other.ref.id && this.ref.at === other.ref.at
      && this.from === other.from && this.to === other.to && this.card === other.card;
  }
  toDOM(view) {
    const links = view.state.facet(noteArtifacts);
    const box = document.createElement('span');
    box.className = `note-ref ref-${this.ref.kind} ${this.card ? 'ref-card' : 'ref-inline'}`;
    box.dataset.ref = this.ref.id;
    box.dataset.kind = this.ref.kind;
    if (this.ref.at) box.dataset.at = this.ref.at;
    const button = document.createElement('button');
    button.className = 'ref-open';
    button.type = 'button';
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => links.open(this.ref, view.dom.closest('.note-body'));
    box.append(button);
    links.paint(box);
    const remove = () => {
      const value = view.state.sliceDoc(this.from, this.to);
      if (!value.includes(this.ref.id)) return;
      view.dispatch({ changes: { from: this.from, to: this.to }, selection: { anchor: this.from } });
      view.focus();
    };
    if (this.card) {
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'ref-unlink';
      x.title = x.ariaLabel = 'Remove link from note';
      x.textContent = '×';
      x.onmousedown = e => e.preventDefault();
      x.onclick = remove;
      box.append(x);
    }
    box.oncontextmenu = e => links.menu(e, this.ref, remove, view.dom.closest('.note-body'));
    return box;
  }
}

// From a menu or the picker: a card of its own. A paste or drop within text stays inline.
export function insertRef(view, ref, range) {
  const { doc, selection } = view.state;
  let from = range?.from ?? selection.main.to;
  let to = range?.to ?? from;
  let own = range?.card ?? !range;
  // Beside a card: a second link on that line would turn both into words. Put it on the next line.
  const line = doc.lineAt(from);
  if (!own && from === to && /^\[[^\]]*\]\(olympus:\/\/[^)\s]+\)$/.test(line.text.trim())) { own = true; from = to = line.to; }
  const prefix = own && doc.lineAt(from).from < from ? '\n' : '';
  const suffix = own && (doc.lineAt(to).to > to || to === doc.length) ? '\n' : '';
  const insert = prefix + refMarkdown(ref.kind, ref.id, ref.at) + suffix;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
  view.focus();
}
export const insertArtifact = (view, id, range) => insertRef(view, { kind: 'artifact', id }, range);

export function artifactWidget(view, from, to, url) {
  const ref = parseRef(url);
  if (!ref) return null;
  const line = view.state.doc.lineAt(from);
  if (to > line.to) return null;
  const card = line.text.trim() === view.state.sliceDoc(from, to);
  return new ArtifactLink(ref, from, to, card);
}
