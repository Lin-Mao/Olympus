// Links in notes keep only an opaque id: a note can be shared with a different project later, and a
// session reading it sees no titles of what it links to. Titles are looked up here when it is shown.
export const artifactMime = 'application/x-olympus-artifact';
export const noteMime = 'application/x-olympus-note';
export const sessionMime = 'application/x-olympus-session';
const LABEL = { artifact: 'Artifact', note: 'Note', session: 'Session' };
const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const PATTERN = new RegExp(`^olympus://(?:(artifact)/(artifact-${UUID})|(note)/(${UUID})|(session)/(${UUID})(?:#(\\d{1,9}))?)$`);

// at: the seq of a message in a session.
export const refURL = (kind, id, at) => `olympus://${kind}/${id}${kind === 'session' && at ? '#' + at : ''}`;
export const refMarkdown = (kind, id, at) => `[${LABEL[kind]}](${refURL(kind, id, at)})`;
export const artifactURL = id => refURL('artifact', id);
export const artifactMarkdown = id => refMarkdown('artifact', id);

// { kind, id, at? } or undefined.
export function parseRef(url) {
  const m = PATTERN.exec(String(url || ''));
  if (!m) return undefined;
  const kind = m[1] || m[3] || m[5];
  const id = m[2] || m[4] || m[6];
  return m[7] ? { kind, id, at: Number(m[7]) } : { kind, id };
}

export function artifactId(url) {
  const ref = parseRef(url);
  return ref?.kind === 'artifact' ? ref.id : undefined;
}

export function matchingArtifacts(items, project, query) {
  const term = query.trim().toLowerCase();
  return items.filter(a => (project === '' || (a.projectId ?? 'none') === project)
    && a.rel.toLowerCase().includes(term)).sort((a, b) => b.updatedAt - a.updatedAt);
}
