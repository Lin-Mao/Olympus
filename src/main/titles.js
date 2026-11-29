// Short session titles. The first message gives one right away (shortTitle); the small model that
// writes session cards replaces it a few seconds later (session-cards.js). task.autoTitle says
// where a title came from: 'message', 'model', or null when the user wrote it.
const MAX_COLUMNS = 40;   // about what the sidebar shows; Chinese and Japanese characters take two

const OPENERS = [
  /^(?:\[Image[^\]]*\]|[>#*•\-\s])+/i,
  /^(?:你好|您好|哈喽|hi|hello|hey)(?=[\s,，。.!！~])[\s,，。.!！~]*/i,
  /^(?:另外|还有|对了)[\s,，、：:]+/,
  /^(?:我(?:还)?(?:想|要)(?:请)?问(?:的是|一下|问)?|请问(?:一下)?|问一下)[\s,，、：:]*/,
  /^(?:请|麻烦)?(?:你|您)?(?:能不能|可不可以|可否|能否|可以|能)?(?:请)?(?:你|您)?(?:帮我|帮忙|替我)(?:一下)?[\s,，]*/,
  /^(?:请|麻烦)?(?:你|您)?(?:能不能|可不可以|可否|能否)/,
  /^(?:请你|请您|麻烦你|麻烦您)/,
  /^(?:please|(?:can|could|would|will) you|i(?: want|'d like| would like)(?: you)? to|help me(?: to)?)\b[\s,]*/i,
];

const wide = (ch) => /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/.test(ch);
const columns = (s) => [...s].reduce((n, ch) => n + (wide(ch) ? 2 : 1), 0);

function fit(text, max = MAX_COLUMNS) {
  if (columns(text) <= max) return text;
  let out = '';
  let n = 0;
  for (const ch of text) {
    n += wide(ch) ? 2 : 1;
    if (n > max - 1) break;
    out += ch;
  }
  // Do not stop in the middle of an English word.
  const word = out.replace(/\s+\S*$/, '');
  if (/\w$/.test(out) && /^\w/.test(text.slice(out.length)) && columns(word) > max / 2) out = word;
  return `${out.trimEnd()}…`;
}

function shortTitle(message) {
  // People quote first and ask below, so quoted lines only count when there is nothing else.
  const lines = String(message || '').split('\n');
  const quoted = (l) => /^\s*>/.test(l);
  for (const raw of [...lines.filter((l) => !quoted(l)), ...lines.filter(quoted)]) {
    const start = raw.replace(/\s+/g, ' ').trim();
    let text = start;
    for (let before = null; before !== text;) {
      before = text;
      for (const re of OPENERS) text = text.replace(re, '');
    }
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    // The first sentence, or just its first clause when that is still long.
    text = text.split(/[。！？!?；;]|\.(?=\s|$)/)[0].trim() || text;
    if (columns(text) > MAX_COLUMNS) {
      const clause = text.split(/[，,：:]/)[0].trim();
      if (columns(clause) >= 8) text = clause;
    }
    return fit(start.startsWith(text) ? text : text[0].toUpperCase() + text.slice(1));
  }
  return '';
}

// A title from the model, or '' when it is not usable as one.
function cleanTitle(value) {
  const text = (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim()
    .replace(/^["'“”‘’「《]+|["'“”‘’」》。.!！,，;；:：]+$/g, '').trim();
  return /[\p{L}\p{N}]/u.test(text) ? fit(text, 60) : '';
}

// Was this title simply cut from the first message, as older versions did?
function fromMessage(title, message) {
  const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const head = flat(title).replace(/…$/, '');
  return !!head && flat(message).startsWith(head);
}

module.exports = { shortTitle, cleanTitle, fromMessage, columns };
