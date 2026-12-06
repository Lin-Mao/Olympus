// Local, pre-send inspection only. The attachment list owns the object URLs.
import { uiIcon } from './preview.js';
import { copyImage, isCopy } from './copy-image.js';

export function showImagePreview({ api, menu }, attachments, selected, restoreFocus) {
  const images = attachments.filter(a => a.thumb);
  let index = images.indexOf(selected);
  if (index < 0 || document.querySelector('.image-preview')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'image-preview';
  dialog.setAttribute('aria-label', 'Preview attached image');
  dialog.innerHTML = '<section class="image-sheet">' +
    '<header><strong></strong><span class="image-size"></span><span class="spacer"></span>' +
    '<button data-minus aria-label="Zoom out" title="Zoom out">−</button>' +
    '<button data-fit title="Fit image to window">Fit</button>' +
    '<button data-plus aria-label="Zoom in" title="Zoom in">+</button>' +
    '<button data-copy aria-label="Copy image" title="Copy image">' + uiIcon('copy') + '</button>' +
    '<button data-close autofocus aria-label="Close preview" title="Close preview (Esc)">' + uiIcon('close') + '</button></header>' +
    '<div class="image-stage"><img draggable="false" alt=""><span role="alert" hidden>Unable to preview this image.</span></div>' +
    '<footer><span class="image-zoom" role="status"></span><span class="spacer"></span>' +
    '<span class="image-nav"><button data-prev aria-label="Previous image">‹</button><span></span><button data-next aria-label="Next image">›</button></span>' +
    '<button class="btn primary" data-done>Done</button></footer></section>';
  const $ = sel => dialog.querySelector(sel);
  const stage = $('.image-stage'), image = $('img');
  let scale = 1;
  let pan = null;
  const close = () => dialog.close();
  // Toasts are behind this dialog, so the button itself says that it worked.
  let told;
  async function copy() {
    const button = $('[data-copy]');
    let error;
    await copyImage(api, images[index].thumb).catch(err => { error = err.message; });
    button.innerHTML = uiIcon(error ? 'close' : 'check');
    button.title = button.ariaLabel = error || 'Copied';
    clearTimeout(told);
    told = setTimeout(() => { button.innerHTML = uiIcon('copy'); button.title = button.ariaLabel = 'Copy image'; }, error ? 4000 : 1400);
  }
  function zoom(factor, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
    if (!dialog.open || !image.naturalWidth || !image.naturalHeight || !stage.clientWidth || !stage.clientHeight) return;
    const fit = Math.min(stage.clientWidth / image.naturalWidth, stage.clientHeight / image.naturalHeight, 1);
    const old = image.getBoundingClientRect();
    const rect = stage.getBoundingClientRect();
    const u = (rect.left + x - old.left) / old.width, v = (rect.top + y - old.top) / old.height;
    scale = Math.min(8, Math.max(1, factor));
    const ratio = scale * fit;
    image.style.width = image.naturalWidth * ratio + 'px';
    image.style.height = image.naturalHeight * ratio + 'px';
    const next = image.getBoundingClientRect();
    stage.scrollLeft += next.left + u * next.width - rect.left - x;
    stage.scrollTop += next.top + v * next.height - rect.top - y;
    image.classList.toggle('zoomed', scale > 1);
    $('[data-minus]').disabled = scale === 1;
    $('[data-plus]').disabled = scale === 8;
    $('.image-zoom').textContent = Math.round(100 * ratio) + '%';
  }
  function show(n) {
    index = (n + images.length) % images.length;
    const item = images[index];
    $('strong').textContent = item.name;
    $('strong').title = item.name;
    $('.image-size').textContent = '';
    $('.image-zoom').textContent = '';
    $('.image-nav').hidden = images.length < 2;
    $('.image-nav span').textContent = (index + 1) + ' / ' + images.length;
    $('[role=alert]').hidden = true;
    image.hidden = false;
    image.alt = item.name;
    image.onload = () => {
      $('.image-size').textContent = image.naturalWidth + ' × ' + image.naturalHeight;
      dialog.style.setProperty('--picture-w', image.naturalWidth + 24 + 'px');
      dialog.style.setProperty('--picture-h', image.naturalHeight + 24 + 'px');
      zoom(1);
    };
    image.onerror = () => { image.hidden = true; $('[role=alert]').hidden = false; };
    image.src = item.thumb;
  }
  $('[data-close]').onclick = $('[data-done]').onclick = close;
  $('[data-copy]').onclick = copy;
  image.oncontextmenu = e => menu(e, [['Copy image', copy]]);
  $('[data-prev]').onclick = () => show(index - 1);
  $('[data-next]').onclick = () => show(index + 1);
  $('[data-minus]').onclick = () => zoom(scale / 1.4);
  $('[data-plus]').onclick = () => zoom(scale * 1.4);
  $('[data-fit]').onclick = () => zoom(1);
  image.ondblclick = () => zoom(scale === 1 ? 2 : 1);
  stage.onwheel = e => {
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    zoom(scale * Math.exp(-Math.max(-150, Math.min(150, e.deltaY)) * .003), e.clientX - rect.left, e.clientY - rect.top);
  };
  stage.onpointerdown = e => {
    if (scale === 1 || e.button !== 0) return;
    stage.setPointerCapture(e.pointerId);
    pan = { x: e.clientX + stage.scrollLeft, y: e.clientY + stage.scrollTop };
  };
  stage.onpointermove = e => {
    if (!pan) return;
    stage.scrollTo(pan.x - e.clientX, pan.y - e.clientY);
  };
  stage.onlostpointercapture = () => { pan = null; };
  dialog.onclick = e => { if (e.target === dialog) close(); };
  dialog.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (isCopy(e)) { e.preventDefault(); copy(); }
    else if (e.key === 'ArrowLeft' && images.length > 1) show(index - 1);
    else if (e.key === 'ArrowRight' && images.length > 1) show(index + 1);
    else if (e.key === '+' || e.key === '=') zoom(scale * 1.4);
    else if (e.key === '-') zoom(scale / 1.4);
    else if (e.key === '0') zoom(1);
  };
  // The stage depends only on the loaded image and the viewport. Observing
  // the stage itself would also fire as zoom adds and removes scrollbars.
  const resize = () => zoom(scale);
  dialog.onclose = () => {
    window.removeEventListener('resize', resize);
    dialog.remove();
    restoreFocus();
  };
  document.body.append(dialog);
  dialog.showModal();
  show(index);
  window.addEventListener('resize', resize);
}
