// Thin marks beside a conversation, one for each message you sent: hover to read how it starts,
// click to go there. The one you are reading is darker.
const TOP = 14;   // space left above a message after a jump

// list: the scrolling timeline. nav: the empty column beside it. Returns refresh(), to call when
// messages are added.
export function turnMarks(list, nav) {
  const tip = document.createElement('div');
  tip.className = 'mark-tip';
  tip.hidden = true;
  nav.after(tip);
  let messages = [];
  let jump = null;      // { i, top }: stays current until you scroll on
  let frame = 0;

  // What you wrote, rather than the part you quoted.
  const startOf = (node) => {
    const bubble = node.querySelector('.bubble');
    const own = [...bubble.childNodes].filter((n) => n.nodeName !== 'BLOCKQUOTE').map((n) => n.textContent).join(' ').trim();
    return (own || bubble.innerText).replace(/\s+/g, ' ').trim().slice(0, 160);
  };

  function current() {
    if (jump && Math.abs(list.scrollTop - jump.top) < 2) return jump.i;
    if (list.scrollHeight - list.scrollTop - list.clientHeight < 4) return messages.length - 1;
    const line = list.getBoundingClientRect().top + TOP + 30;
    const after = messages.findIndex((m) => m.getBoundingClientRect().top > line);
    return after < 0 ? messages.length - 1 : Math.max(0, after - 1);
  }

  function paint() {
    frame = 0;
    if (nav.hidden) return;
    const on = current();
    [...nav.children].forEach((b, i) => {
      b.classList.toggle('on', i === on);
      if (i === on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    // With more marks than fit, keep the current one in view.
    const b = nav.children[on];
    if (b.offsetTop < nav.scrollTop) nav.scrollTop = b.offsetTop;
    else if (b.offsetTop + b.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = b.offsetTop + b.offsetHeight - nav.clientHeight;
  }

  function refresh() {
    messages = [...list.querySelectorAll('.ev.user')];
    nav.hidden = messages.length < 2;
    while (nav.children.length > messages.length) nav.lastChild.remove();
    for (let i = nav.children.length; i < messages.length; i++) {
      const b = document.createElement('button');
      b.setAttribute('aria-label', `Your message ${i + 1}: ${startOf(messages[i])}`);
      nav.appendChild(b);
    }
    paint();
  }

  const indexOf = (e) => [...nav.children].indexOf(e.target.closest('button'));
  nav.onclick = (e) => {
    const i = indexOf(e);
    if (i < 0) return;
    list.scrollTop += messages[i].getBoundingClientRect().top - list.getBoundingClientRect().top - TOP;
    jump = { i, top: list.scrollTop };
    messages[i].querySelector('.bubble').animate([{ outline: '3px solid var(--bubble-line)', outlineOffset: '2px' }, { outline: '3px solid transparent', outlineOffset: '2px' }], 900);
    paint();
  };
  nav.onmouseover = (e) => {
    const i = indexOf(e);
    tip.hidden = i < 0;
    if (i < 0) return;
    tip.textContent = startOf(messages[i]);
    const box = nav.parentElement.getBoundingClientRect();
    const mark = nav.children[i].getBoundingClientRect();
    const top = mark.top + mark.height / 2 - tip.offsetHeight / 2 - box.top;
    tip.style.top = `${Math.max(4, Math.min(top, box.height - tip.offsetHeight - 4))}px`;
  };
  nav.onmouseleave = () => { tip.hidden = true; };
  list.addEventListener('scroll', () => { frame ||= requestAnimationFrame(paint); }, { passive: true });
  return refresh;
}
