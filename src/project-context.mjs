// A legacy instruction is one rule, even when it contains blank lines or a numbered list.
// Names organize the editor. Only the body of an enabled rule is an instruction.
export function projectItems(project) {
  if (project.context) return project.context;
  const { instructions, notes, sources = [] } = project;
  const rules = instructions ? [{ name: 'Project instructions', text: instructions, enabled: true }] : [];
  const knowledge = notes ? [{ kind: 'background', name: 'Background', text: notes, enabled: true }] : [];
  for (const { name, text } of sources) knowledge.push({ kind: 'file', name, text, enabled: true });
  return { rules, knowledge };
}

export function activeContext({ rules, knowledge }) {
  const instructions = rules.filter(r => r.enabled).map(r => r.text).join('\n\n');
  const notes = knowledge.find(k => k.kind === 'background' && k.enabled)?.text || '';
  const sources = knowledge.filter(k => k.enabled && k.kind !== 'background').map(({ name, text }) => ({ name, text }));
  return { instructions, notes, sources };
}

export const RULE_LIMIT = 8000;
export const KNOWLEDGE_LIMIT = 64 * 1024;
export function contextUsage(items) {
  const { instructions, notes, sources } = activeContext(items);
  const bytes = new TextEncoder().encode(notes + sources.map(s => s.name + s.text).join('')).length;
  return { rules: instructions.length, knowledge: bytes };
}

// Re-importing a file replaces the snapshot in place, preserving a deliberate opt-out.
export function mergeSources(knowledge, added) {
  const next = [...knowledge];
  for (const { name, text } of added) {
    const index = next.findIndex(k => k.kind === 'file' && k.name === name);
    if (index < 0) next.push({ kind: 'file', name, text, enabled: true });
    else next[index] = { ...next[index], text };
  }
  return next;
}
