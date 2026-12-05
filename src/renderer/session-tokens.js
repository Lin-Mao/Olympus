// The session counter includes cached input. The context ring and subscription
// meters have different sources and time windows.
export function tokensText(n) {
  if (n == null) return '?';
  if (n < 1000) return String(n);
  // Promote rounded 1000k / 1000M, always rounding from the original count.
  const rounded = unit => Math.round(n / (unit / 10)) / 10;
  const thousands = rounded(1e3);
  if (thousands < 1000) return `${thousands.toFixed(1)}k`;
  const millions = rounded(1e6);
  if (millions < 1000) return `${millions}M`;
  return `${rounded(1e9)}B`;
}

const count = new Intl.NumberFormat('en-US');

export function sessionTokens({ inputTokens = 0, cachedInputTokens, outputTokens = 0 }) {
  const total = inputTokens + outputTokens;
  if (!total) return null;
  const split = Number.isSafeInteger(cachedInputTokens) && cachedInputTokens >= 0 && cachedInputTokens <= inputTokens;
  return {
    short: tokensText(total),
    input: count.format(split ? inputTokens - cachedInputTokens : inputTokens),
    cached: split ? count.format(cachedInputTokens) : null,
    output: count.format(outputTokens),
    total: count.format(total),
  };
}

export function mountSessionTokens(root) {
  root.innerHTML = `
    <button type="button" class="token-total" aria-expanded="false">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 1.5 6.5 3.3L8 8 1.5 4.8 8 1.5ZM1.5 8 8 11.2 14.5 8M1.5 11.3 8 14.5l6.5-3.2"/></svg>
      <span></span>
    </button>
    <div class="token-details" popover="auto" role="tooltip">
      <div class="token-sum"><span>Session tokens</span><b data-sum></b></div>
      <div><span data-input-label></span><b data-in></b></div>
      <div data-cache-row><span>Cached input</span><b data-cache></b></div>
      <div><span>Output</span><b data-out></b></div>
      <small hidden>Cache breakdown unavailable</small>
    </div>`;
  const button = root.querySelector('button');
  const pop = root.querySelector('.token-details');
  pop.id = root.id + '-details';
  button.popoverTargetElement = pop;
  button.setAttribute('aria-describedby', pop.id);
  let pinned = false;
  let timer;
  function show() {
    clearTimeout(timer);
    if (!pop.matches(':popover-open')) pop.showPopover({ source: button });
  }
  pop.onbeforetoggle = e => {
    const open = e.newState === 'open';
    button.setAttribute('aria-expanded', String(open));
    if (!open) { clearTimeout(timer); pinned = false; }
  };
  button.onpointerenter = e => { if (e.pointerType !== 'touch') show(); };
  pop.onpointerenter = () => clearTimeout(timer);
  root.onpointerleave = () => {
    if (!pinned && pop.matches(':popover-open')) timer = setTimeout(() => pop.hidePopover(), 120);
  };
  button.onfocus = () => { if (button.matches(':focus-visible')) show(); };
  button.onblur = () => { if (!pop.matches(':hover')) pop.hidePopover(); };
  button.onclick = e => {
    // The first click keeps a hover preview open. A second click closes it.
    e.preventDefault();
    if (pinned) pop.hidePopover();
    else { show(); pinned = true; }
  };

  let previousInput, previousCached, previousOutput;
  return task => {
    if (previousInput === task.inputTokens && previousOutput === task.outputTokens && previousCached === task.cachedInputTokens) return;
    previousInput = task.inputTokens;
    previousCached = task.cachedInputTokens;
    previousOutput = task.outputTokens;
    const values = sessionTokens(task);
    root.hidden = !values;
    if (!values) { pop.hidePopover(); return; }
    button.querySelector('span').textContent = values.short;
    button.setAttribute('aria-label', `Session tokens: ${values.total}`);
    const split = values.cached !== null;
    pop.querySelector('[data-input-label]').textContent = split ? 'Uncached input' : 'Input (total)';
    pop.querySelector('[data-in]').textContent = values.input;
    pop.querySelector('[data-cache-row]').hidden = !split;
    pop.querySelector('[data-cache]').textContent = values.cached ?? '';
    pop.querySelector('small').hidden = split;
    pop.querySelector('[data-out]').textContent = values.output;
    pop.querySelector('[data-sum]').textContent = values.total;
  };
}
