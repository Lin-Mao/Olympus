// The short card on a session: what you last asked and what came out of it (src/main/session-cards.js).

// One line for lists: where the work stands.
export function cardLine(card) { return card?.progress || card?.goal || ''; }

export function cardText(card) { return [card?.goal, card?.progress].filter(Boolean).join('\n'); }
