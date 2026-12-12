// Existing conversations only. Keep each composer independent, including in split view.
import { hasDraft } from './draft.js';

export function createDraftStorage({ api, state, toast, library }) {
  const timers = new Map();
  const stored = new WeakSet();
  const cancel = id => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };

  // Only the ids are needed for the sidebar. Load the content with the conversation.
  async function restore(id) {
    if (!state.draftIds.has(id)) return;
    const value = await api.drafts.read(id);
    if (!state.tasks.has(id)) return;
    if (!value) { forget(id); return; }
    const { parts, tail, attachments, memory } = value;
    state.drafts.set(id, { parts, tail });
    if (memory) state.memoryPicks.set(id, memory);
    for (const file of attachments) {
      if (file.blob) stored.add(file);
      if (file.data && file.type?.startsWith('image/')) {
        file.thumb = URL.createObjectURL(new Blob([Uint8Array.fromBase64(file.data)], { type: file.type }));
      }
    }
    if (attachments.length) state.attach.set(id, attachments);
  }

  function save(id, closing = false) {
    cancel(id);
    if (!state.tasks.has(id)) return;
    const draft = state.drafts.get(id);
    const files = [...(state.attach.get(id) || [])];
    let value = null;
    if (hasDraft(draft, files)) {
      const attachments = files.map(file => {
        const { thumb, data, ...item } = file;
        if (item.blob && !stored.has(file)) item.data = data;
        return item;
      });
      value = { parts: draft?.parts || [], tail: draft?.tail || '', attachments, memory: state.memoryPicks.get(id) };
      state.draftIds.add(id);
    } else if (!state.draftIds.delete(id)) return;
    if (closing) return api.drafts.flush(id, value);
    api.drafts.write(id, value).then(stamps => {
      files.forEach((file, i) => {
        if (file.blob) stored.add(file);
        if (file.path && file.stamp === undefined) file.stamp = stamps?.[i];
      });
    }).catch(() => {
      toast('Could not save the draft on this device.', true);
    });
  }

  function flush(id) {
    if (timers.has(id)) save(id);
  }

  function changed(id, immediate = false) {
    if (!state.tasks.has(id)) return;
    if (immediate || !hasDraft(state.drafts.get(id), state.attach.get(id))) {
      save(id);
    } else {
      cancel(id);
      timers.set(id, setTimeout(() => save(id), 1000));
    }
    library.draftChanged(id);
  }

  // Removal and successful submission are committed in the main process.
  function forget(id) {
    cancel(id);
    state.draftIds.delete(id);
  }

  window.addEventListener('pagehide', () => {
    for (const id of timers.keys()) save(id, true);
  });
  return { changed, flush, restore, forget };
}
