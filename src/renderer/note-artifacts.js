import { Facet } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { artifactId, artifactMarkdown } from './artifact-ref.mjs';

export const noteArtifacts = Facet.define({ combine: values => values[0] });

// Cards and inline links are views of the same Markdown. No file data is copied into a note.
export class ArtifactLink extends WidgetType {
  constructor(id, from, to, card) {
    super();
    Object.assign(this, { id, from, to, card });
  }
  eq(other) {
    return this.id === other.id && this.from === other.from && this.to === other.to && this.card === other.card;
  }
  toDOM(view) {
    const library = view.state.facet(noteArtifacts);
    const box = document.createElement('span');
    box.className = 'note-ref ' + (this.card ? 'ref-card' : 'ref-inline');
    box.dataset.ref = this.id;
    const button = document.createElement('button');
    button.className = 'ref-open';
    button.type = 'button';
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => library.open(this.id, view.dom.closest('.note-body'));
    box.append(button);
    library.paintLink(box);
    const remove = () => {
      const value = view.state.sliceDoc(this.from, this.to);
      if (!value.includes(this.id)) return;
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
    box.oncontextmenu = e => library.linkMenu(e, this.id, remove);
    return box;
  }
}

// Menu inserts a standalone card. A paste or drop within text stays inline.
export function insertArtifact(view, id, range) {
  const { doc, selection } = view.state;
  const from = range?.from ?? selection.main.to;
  const to = range?.to ?? from;
  const prefix = !range && doc.lineAt(from).from < from ? '\n' : '';
  const suffix = !range && (doc.lineAt(to).to > to || to === doc.length) ? '\n' : '';
  const insert = prefix + artifactMarkdown(id) + suffix;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
  view.focus();
}

export function artifactWidget(view, from, to, url) {
  const id = artifactId(url);
  if (!id) return null;
  const line = view.state.doc.lineAt(from);
  if (to > line.to) return null;
  const card = line.text.trim() === view.state.sliceDoc(from, to);
  return new ArtifactLink(id, from, to, card);
}
