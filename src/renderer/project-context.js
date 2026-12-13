import { uiIcon, kindOf } from './preview.js';
import { projectItems, mergeSources, contextUsage, RULE_LIMIT, KNOWLEDGE_LIMIT } from '../project-context.mjs';

const usageLabel = (key, n) => key === 'rules'
  ? `${n.toLocaleString('en-US')} / 8,000 characters`
  : `${(n / 1024).toFixed(1)} / 64 KB`;

// Both tabs edit one local draft. Only Save may change a project's session context.
export function editProjectContext({ project, tab, added, api, modal, attempt, save }) {
  const draft = structuredClone(projectItems(project));
  const open = new Set(), fresh = new Set();
  let undo, importing = false;
  const back = modal(project.name, `
    <div class="context-tools">
      <div class="context-tabs" role="group" aria-label="Project context">
        <button data-context="rules">${uiIcon('text')}Instructions <span></span></button>
        <button data-context="knowledge">${uiIcon('markdown')}Knowledge <span></span></button>
      </div>
      <div class="context-actions">
        <button class="btn small" data-add></button>
        <button class="btn small" id="import-sources">Import PDF or text</button>
      </div>
    </div>
    <div class="context-list"></div>
    <div class="context-status" aria-live="polite">
      <span data-total></span><button data-undo hidden></button><span data-usage></span>
    </div>`, {
    focus: added.length || !draft[tab].length ? 'textarea' : '[data-context="' + tab + '"]',
    okLabel: 'Save',
    onOk: async () => {
      if (importing) return false;
      const context = collect();
      const used = contextUsage(context);
      const over = used.rules > RULE_LIMIT ? 'rules' : used.knowledge > KNOWLEDGE_LIMIT ? 'knowledge' : null;
      if (over) { tab = over; render(); return false; }
      for (const key of ['rules', 'knowledge']) {
        const invalid = draft[key].find(item => !item.text.trim() && !empty(item) && item.kind !== 'file');
        if (invalid) {
          tab = key;
          render(invalid);
          const field = $('[data-entry="' + draft[key].indexOf(invalid) + '"] textarea');
          field.setCustomValidity('Enter text or remove this item.');
          field.reportValidity();
          return false;
        }
      }
      return !!await save(project.id, { context });
    },
  });
  const $ = sel => back.querySelector(sel);
  const panel = $('.modal'), list = $('.context-list');
  panel.classList.add('context-editor');
  if (project.color) panel.dataset.projectColor = project.color;
  $('h3').insertAdjacentHTML('afterbegin', uiIcon('folder'));
  $('.foot').insertAdjacentHTML('afterbegin', '<span class="context-scope"></span>');
  const hasBackground = () => draft.knowledge.some(item => item.kind === 'background');
  const empty = item => fresh.has(item) && !item.text.trim() && (!item.name.trim() || item.kind === 'background');
  function collect() {
    return {
      rules: draft.rules.filter(r => !empty(r)).map((r, i) => ({
        ...r, name: r.name.trim() || `Rule ${i + 1}`, text: r.text.trim(),
      })),
      knowledge: draft.knowledge.filter(k => !empty(k)).map((k, i) => k.kind === 'file' ? k
        : { ...k, name: k.name.trim() || `Reference ${i + 1}`, text: k.text.trim() }),
    };
  }

  function update() {
    const context = collect(), rows = context[tab];
    const used = contextUsage(context)[tab];
    for (const b of back.querySelectorAll('[data-context]')) {
      b.setAttribute('aria-pressed', b.dataset.context === tab);
      b.querySelector('span').textContent = context[b.dataset.context].length;
    }
    $('[data-total]').textContent = `${rows.filter(r => r.enabled).length} of ${rows.length} active`;
    $('[data-usage]').textContent = usageLabel(tab, used);
    const over = used > (tab === 'rules' ? RULE_LIMIT : KNOWLEDGE_LIMIT);
    $('[data-usage]').classList.toggle('over', over);
    $('.context-scope').textContent = over ? 'Shorten or turn off items to stay within the limit.'
      : 'Active items apply to future messages in this project.';
    $('[data-undo]').hidden = !undo;
    $('[data-undo]').textContent = undo ? 'Undo removal' : '';
    $('[data-add]').textContent = tab === 'rules' ? '+ Add rule' : hasBackground() ? '+ Add text' : '+ Background';
    $('#import-sources').hidden = tab !== 'knowledge';
  }

  function entry(item, i) {
    const rule = tab === 'rules', file = item.kind === 'file', background = item.kind === 'background';
    const kind = rule ? 'text' : file ? kindOf(item.name) || 'file' : 'markdown';
    const field = rule ? 'Instruction' : file ? 'Extracted text' : background ? 'Background' : 'Reference text';
    const fallback = rule ? 'Rule ' + (i + 1) : 'Reference ' + (i + 1);
    const node = document.createElement('div');
    node.className = 'context-entry';
    node.dataset.entry = i;
    node.dataset.kind = rule ? 'rule' : item.kind;
    node.innerHTML = `
      <details>
        <summary><span class="context-icon">${uiIcon(kind)}</span>
          <span class="context-label"><b></b><small></small></span>${uiIcon('chevron')}</summary>
        <div class="context-fields">
          ${file || background ? '' : `<label>${rule ? 'Rule' : 'Source'} name<input class="input" placeholder="${fallback}" autocomplete="off"></label>`}
          <label>${field}<textarea rows="6" aria-label="${field}" ${rule && !i ? 'id="project-instructions"' : background ? 'id="project-notes"' : ''}></textarea></label>
          <button class="btn small ghost context-remove">${uiIcon('trash')}${rule ? 'Delete rule' : 'Remove source'}</button>
        </div>
      </details>
      <button role="switch" class="context-toggle"></button>`;
    const details = node.querySelector('details'), on = node.querySelector('.context-toggle');
    const title = node.querySelector('b'), subtitle = node.querySelector('small');
    const name = node.querySelector('input'), text = node.querySelector('textarea');
    const paint = () => {
      title.textContent = item.name.trim() || fallback;
      title.title = title.textContent;
      subtitle.textContent = file ? 'Text snapshot' : item.text.trim().split('\n', 1)[0] || field;
      on.setAttribute('aria-checked', item.enabled);
      on.setAttribute('aria-label', title.textContent);
      on.title = item.enabled ? 'Disable' : 'Enable';
      node.classList.toggle('inactive', !item.enabled);
    };
    if (name) {
      name.value = item.name;
      name.oninput = () => { item.name = name.value; paint(); update(); };
    }
    text.value = item.text;
    text.oninput = () => {
      text.setCustomValidity('');
      item.text = text.value;
      paint();
      update();
    };
    on.onclick = () => { item.enabled = !item.enabled; paint(); update(); };
    details.open = open.has(item);
    details.ontoggle = () => { if (details.open) open.add(item); else open.delete(item); };
    node.querySelector('.context-remove').onclick = () => {
      draft[tab].splice(i, 1);
      undo = { tab, i, item };
      render();
      $('[data-undo]').focus();
    };
    paint();
    return node;
  }

  function render(focus) {
    if (focus) open.add(focus);
    list.replaceChildren(...draft[tab].map(entry));
    if (!list.children.length) list.innerHTML = `<p class="context-empty">No ${tab === 'rules' ? 'rules' : 'sources'} yet.</p>`;
    update();
    if (focus) {
      const node = list.children[draft[tab].indexOf(focus)];
      node.querySelector('input, textarea').focus({ preventScroll: true });
      node.scrollIntoView({ block: 'nearest' });
    }
  }

  function addEntry() {
    const blank = draft[tab].find(item => item.kind !== 'background' && empty(item));
    if (blank) return render(blank);
    const item = { name: '', text: '', enabled: true };
    if (tab === 'knowledge') {
      item.kind = hasBackground() ? 'text' : 'background';
      if (item.kind === 'background') {
        item.name = 'Background';
        if (undo?.item.kind === 'background') undo = null;
      }
    }
    fresh.add(item);
    draft[tab].push(item);
    render(item);
  }
  function importFiles(files) {
    if (undo?.item.kind === 'file' && files.some(f => f.name === undo.item.name)) undo = null;
    draft.knowledge = mergeSources(draft.knowledge.filter(k => !empty(k)), files);
    const imported = draft.knowledge.filter(k => k.kind === 'file' && files.some(f => f.name === k.name));
    for (const item of imported) open.add(item);
    render(imported[0]);
  }
  for (const b of back.querySelectorAll('[data-context]')) b.onclick = () => {
    tab = b.dataset.context;
    render();
    list.scrollTop = 0;
  };
  $('[data-undo]').onclick = () => {
    const { item, i } = undo;
    tab = undo.tab;
    undo = null;
    draft[tab].splice(i, 0, item);
    render(item);
  };
  $('[data-add]').onclick = addEntry;
  $('#import-sources').onclick = async () => {
    importing = true;
    const button = $('#import-sources');
    button.disabled = $('[data-ok]').disabled = true;
    button.textContent = 'Reading…';
    const files = await attempt(() => api.projects.import());
    importing = false;
    button.disabled = $('[data-ok]').disabled = false;
    button.textContent = 'Import PDF or text';
    if (files?.length && back.isConnected) { tab = 'knowledge'; importFiles(files); }
  };
  if (added.length) importFiles(added);
  else if (!draft[tab].length) addEntry();
  else render();
}
