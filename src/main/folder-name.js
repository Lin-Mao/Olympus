const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Validate the entire label before using it as part of a path. Never turn
// arbitrary output (a sentence, URL or path) into a filename by stripping bytes.
function slugify(label) {
  const text = typeof label === 'string' ? label.trim() : '';
  if (!/^[A-Za-z]{1,24}(?:[ -][A-Za-z]{1,24}){1,4}$/.test(text) || text.length > 48) return 'session';
  return text.toLowerCase().replaceAll(' ', '-');
}

const filler = new Set(('a about an and are as at be by can could do for from give help how i in is it me my of on or our please ' +
  'should some tell that the these this to us we what when where which why will with would you your').split(' '));

function subject(title) {
  const text = title.trim().split(/[\r\n]/, 1)[0].slice(0, 160);
  if (!/\p{L}/u.test(text) || /[@/\\]|\b(password|secret|api[ _-]?key|token\s*[:=])|密码|密钥/i.test(text)) return '';
  return text;
}

// A short English topic needs no inference. Do not copy opaque identifiers,
// attachment names, paths, addresses or fragments of mixed-language titles.
function englishKeywords(title) {
  const text = subject(title);
  if (!/^[A-Za-z ,?!'-]+$/.test(text)) return 'session';
  const words = text.toLowerCase().match(/[a-z]+/g) || [];
  return slugify([...new Set(words.filter((w) => !filler.has(w)))].join('-'));
}

function localTitle(text) {
  // Avoid triggering the developer tools installer on machines without Swift.
  if (process.platform !== 'darwin' || !fs.existsSync('/System/Library/Frameworks/FoundationModels.framework')) return '';
  return new Promise((resolve) => {
    execFile('/usr/bin/xcode-select', ['-p'], { timeout: 500 }, (err) => {
      if (err) return resolve('');
      const child = execFile('/usr/bin/swift', [path.join(__dirname, 'folder-name.swift')],
        { timeout: 2500, maxBuffer: 8192 }, (error, stdout) => resolve(error ? '' : stdout));
      child.stdin.on('error', () => resolve(''));
      child.stdin.end(text);
    });
  });
}

async function folderKeywords(title, generate = localTitle) {
  const simple = englishKeywords(title);
  if (simple !== 'session') return simple;
  const text = subject(title);
  if (!text) return 'session';
  try {
    return slugify(await generate(text));
  } catch {
    return 'session';
  }
}

module.exports = { folderKeywords, englishKeywords, slugify };
