// The short card on a session: what you last asked and what came out of it (src/main/session-cards.js).
import { esc } from './md.js';

// One line for lists: where the work stands.
export function cardLine(card) { return card?.progress || card?.goal || ''; }

export function cardText(card) { return [card?.goal, card?.progress].filter(Boolean).join('\n'); }

// Shown under the session header. Without a card, offers to write one for sessions that have history.
export function cardHtml(t, { busy, loading, ago }) {
  const card = t.card;
  const refresh = (label) => `<button class="card-refresh" data-card-refresh ${loading ? 'disabled' : ''} title="Update this card now">${loading ? 'Updating…' : label}</button>`;
  if (!card) return busy || !t.turns ? '' : `<div class="session-card no-card">${refresh('Summarize this session')}</div>`;
  const behind = (t.turns || 0) - (card.turn || 0);
  const when = busy ? 'Before this turn' : behind > 0 ? `${behind} turn${behind === 1 ? '' : 's'} behind` : ago(card.at);
  const line = (cls, title, value) => (value ? `<p class="${cls}" title="${title}">${esc(value)}</p>` : '');
  return `<div class="session-card ${busy || behind > 0 ? 'old' : ''}">
    <div class="card-text">${line('card-ask', 'What you asked', card.goal)}${line('card-reply', 'The reply', card.progress)}</div>
    <div class="card-side"><span>${when}</span>${busy ? '' : refresh('Update')}</div>
  </div>`;
}
