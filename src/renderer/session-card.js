// The short card on a session: its goal, progress and what is next for you (src/main/session-cards.js).
import { esc } from './md.js';

// One line for lists: what you have to do, otherwise where the work stands.
export function cardLine(card) {
  if (!card) return '';
  return card.next ? `Next: ${card.next}` : card.progress || card.goal;
}

export function cardText(card) {
  if (!card) return '';
  return [['Goal', card.goal], ['Progress', card.progress], ['Next for you', card.next]]
    .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
}

// Shown under the session header. Without a card, offers to write one for sessions that have history.
export function cardHtml(t, { busy, loading, ago }) {
  const card = t.card;
  const refresh = (label) => `<button class="card-refresh" data-card-refresh ${loading ? 'disabled' : ''} title="Update this card now">${loading ? 'Updating…' : label}</button>`;
  if (!card) return busy || !t.turns ? '' : `<div class="session-card empty">${refresh('Summarize this session')}</div>`;
  const behind = (t.turns || 0) - (card.turn || 0);
  const when = busy ? 'Before this turn' : behind > 0 ? `${behind} turn${behind === 1 ? '' : 's'} behind` : ago(card.at);
  const row = (name, value, cls = '') => (value ? `<dt>${name}</dt><dd class="${cls}">${esc(value)}</dd>` : '');
  return `<div class="session-card ${busy || behind > 0 ? 'old' : ''}">
    <dl>${row('Goal', card.goal)}${row('Progress', card.progress)}${row('Next for you', card.next, 'next')}</dl>
    <div class="card-side"><span>${when}</span>${busy ? '' : refresh('Update')}</div>
  </div>`;
}
