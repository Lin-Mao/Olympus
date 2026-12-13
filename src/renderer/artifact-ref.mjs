// Store only the opaque shelf id. A note can be shared with a different project later.
export const artifactMime = 'application/x-olympus-artifact';
export const artifactURL = id => 'olympus://artifact/' + id;
export const artifactMarkdown = id => '[Artifact](' + artifactURL(id) + ')';

export function artifactId(url) {
  return /^olympus:\/\/artifact\/(artifact-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.exec(url)?.[1];
}

export function matchingArtifacts(items, project, query) {
  const term = query.trim().toLowerCase();
  return items.filter(a => (project === '' || (a.projectId ?? 'none') === project)
    && a.rel.toLowerCase().includes(term)).sort((a, b) => b.updatedAt - a.updatedAt);
}
