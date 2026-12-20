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
    const start = plainTitle(raw);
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

// A title as it is shown: on one line, without the invisible marks that would make it look empty or show
// its letters in another order (zero-width spaces, direction overrides). Joiners stay, for emoji and scripts.
const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
function plainTitle(value) {
  return (typeof value === 'string' ? value : '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
}

// A title from the model, or '' when it is not usable as one.
function cleanTitle(value) {
  const text = plainTitle(value)
    .replace(/^["'“”‘’「《]+|["'“”‘’」》。.!！,，;；:：]+$/g, '').trim();
  return /[\p{L}\p{N}]/u.test(text) ? fit(text, 60) : '';
}

// Was this title simply cut from the first message, as older versions did?
function fromMessage(title, message) {
  const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const head = flat(title).replace(/…$/, '');
  return !!head && flat(message).startsWith(head);
}

// The model classifies the goal. The app owns the decision to change a visible title.
const TOPICS = ['same', 'candidate', 'confirm', 'switch', 'unclear'];
const comparable = s => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');

// A routine acknowledgement should not confirm (or cancel) a pending subject,
// even if the card writer infers a detailed request from earlier messages.
function routineMessage(text) {
  const own = String(text || '').split('\n').filter(l => !/^\s*>/.test(l)).join(' ');
  const key = comparable(own);
  if (!key) return true;
  if (key.length > 64) return false;
  return /^(?:你好|好的?|可以|行|嗯|对|收到|同意|谢谢|请|帮我|你|先|再|就|按这个|继续|做吧|执行|实现|测试|验证|跑测试|合并|提交|推送|一下|吧|了|么|吗|为什么|弄完|做完|进度如何|怎么样)+$/u.test(key)
    || /^(?:hello|hi|ok(?:ay)?|yes|thanks|please|continue|goahead|doit|why|test|runtests|merge|commit|push)+$/.test(key);
}

function applyTitle(task, { title, topic, turn }) {
  if (!task.autoTitle || turn !== task.turns || turn <= (task.titleTurn ?? -1)) return;
  task.titleTurn = Math.max(1, turn); // queued first requests may be named before turn 1 starts
  if (topic === 'unclear') return;
  if (task.autoTitle === 'message') {
    // Leave a vague opening provisional until the first identifiable goal.
    if (title) Object.assign(task, { title, autoTitle: 'model' });
    return;
  }
  // Older or malformed responses may still update the summary but cannot rename.
  if (!TOPICS.includes(topic)) return;
  if (topic === 'same' || (title && comparable(title) === comparable(task.title))) {
    delete task.pendingTitle;
    return;
  }
  if (!title) return;
  const pending = task.pendingTitle;
  if (topic !== 'switch') {
    if (!pending || (topic !== 'confirm' && comparable(title) !== comparable(pending.title))) {
      task.pendingTitle = { title, turn };
      return;
    }
    // Keep the broad label proposed on the first turn, even if the confirming
    // question is about a narrower detail of that topic.
    title = pending.title;
  }
  task.titleAliases = [task.title, ...(task.titleAliases || [])]
    .filter((s, i, all) => comparable(s) !== comparable(title) && all.indexOf(s) === i).slice(0, 3);
  task.title = title;
  delete task.pendingTitle;
}

module.exports = { INVISIBLE, shortTitle, cleanTitle, plainTitle, fromMessage, columns, TOPICS, routineMessage, applyTitle };
