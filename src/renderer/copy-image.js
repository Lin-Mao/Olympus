// Puts a picture on the clipboard as a picture, whatever format its file has.

// source: the URL of an attachment that is not sent yet, or { id, rel, v } for a file of a session.
export async function copyImage(api, source) {
  let url = source, own = null;
  if (typeof source !== 'string') {
    own = URL.createObjectURL(new Blob([await api.preview.bytes(source.id, source.rel, source.v)]));
    url = own;
  }
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error('This image could not be read.'); });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    const png = await new Promise((done) => canvas.toBlob(done));
    if (!png) throw new Error('This image is too large to copy.');
    await api.copyImage(new Uint8Array(await png.arrayBuffer()));
  } finally {
    if (own) URL.revokeObjectURL(own);
  }
}

// ⌘C, or Ctrl+C elsewhere.
export const isCopy = (e) => (navigator.platform.startsWith('Mac') ? e.metaKey && !e.ctrlKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c';
