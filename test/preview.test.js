// The preview and the drawing of replies, without a window: what a page in a preview may open or save,
// what a file is served as, how wide a table is, how many rows of long tables are drawn, and how long a
// document or a reply with one very long line takes. With a window: test/e2e/preview.js and
// test/e2e/preview-navigation.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

// Electron is not there in a unit test. Of it, the preview needs only the place where it leaves the
// function that answers olympus-preview:// addresses.
let answer;
require.cache[require.resolve('electron')] = {
  id: 'electron', filename: require.resolve('electron'), loaded: true, children: [],
  exports: { protocol: { handle: (_scheme, fn) => { answer = fn; }, registerSchemesAsPrivileged() {} }, BrowserWindow: class {}, dialog: {} },
};
const preview = require('../src/main/preview');
const viewer = require('../src/preview/viewer.js');

// A conversation whose folder is `dir`, and what its preview serves for a path in it.
const ID = '11111111-2222-4333-8444-555555555555';
function serve(dir) {
  preview.register({
    tasks: { get: (id) => (id === ID ? { id, cwd: dir } : undefined), chatDir: path.join(dir, 'no-chat'), projects: { items: [] }, shelf: { get: () => undefined } },
    artifacts: { inlinePath: () => null, versionPath: () => null },
  });
  return async (rel) => {
    const res = await answer({ url: `olympus-preview://${ID}/${rel}` });
    return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
  };
}
const folder = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-preview-test-')));
// What a viewer page was given to draw.
const given = (page) => JSON.parse(/<script type="application\/json" id="olympus-src">([\s\S]*?)<\/script>/.exec(page)[1]);

// bridge.js as a page in a preview frame runs it, with just enough of a page around it.
function bridge({ active = false, selection = '', href = 'olympus-preview://abc/dir/page.html' } = {}) {
  // An address as Chromium reads it: a preview, and a file it made, have the preview's origin.
  class Url extends URL {
    get origin() {
      if (this.protocol === 'olympus-preview:') return `olympus-preview://${this.host}`;
      if (this.protocol === 'blob:') return new Url(this.pathname).origin;
      return super.origin;
    }
  }
  const posts = [];
  const own = [];   // what the frame's own window.open was called with
  const on = { doc: {}, win: {}, nav: {} };
  const listen = (map) => (type, fn) => { (map[type] ||= []).push(fn); };
  const state = { active };
  const window = {
    parent: { postMessage: (m) => posts.push(m) },
    open: (...args) => { own.push(args); return 'the frame itself'; },
    addEventListener: listen(on.win),
    getSelection: () => ({ rangeCount: 1, toString: () => selection, getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 1, top: 2, width: 3, height: 4 }) }) }),
    navigation: { addEventListener: listen(on.nav) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/preview/bridge.js'), 'utf8'), {
    window, URL: Url, setTimeout, clearTimeout, navigation: window.navigation,
    navigator: { userActivation: { get isActive() { return state.active; } }, platform: 'MacIntel' },
    location: { href, origin: new Url(href).origin },
    document: { addEventListener: listen(on.doc), body: null, baseURI: href, querySelector: () => null, documentElement: {} },
  });
  return {
    posts, own, state, window,
    asked: () => posts.filter((p) => p.olympus === 'external').map((p) => p.url),
    // The page goes to an address: whether that was stopped.
    go(url, { userInitiated = false, formData = null, downloadRequest = null, cancelable = true } = {}) {
      let stopped = false;
      for (const fn of on.nav.navigate) fn({ destination: { url }, userInitiated, formData, downloadRequest, cancelable, preventDefault: () => { stopped = true; } });
      return stopped;
    },
    // A click on a link (`path`: what is around it, innermost first): whether the page was kept from following it.
    click(a, { type = 'click', button = 0, path: around = [a] } = {}) {
      let stopped = false;
      const e = { type, button, target: around[0], composedPath: () => around, preventDefault: () => { stopped = true; } };
      for (const fn of on.doc[type] || []) fn(e);
      return stopped;
    },
    key(e) { for (const fn of on.doc.keyup) fn(e); },
  };
}
const link = (href, target = '') => ({ nodeType: 1, localName: 'a', href, target });

test('a button that goes to a site by script opens it, for a click; a page that goes by itself stays and opens nothing', () => {
  // To Chromium only a link or a form is "yours". A button with location.href = … did nothing at all.
  let b = bridge({ active: true });
  assert.equal(b.go('https://example.com/docs'), true, 'the page stays');
  assert.deepEqual(b.asked(), ['https://example.com/docs']);
  b = bridge({ active: false });
  assert.equal(b.go('https://example.com/late'), true);
  assert.deepEqual(b.asked(), [], 'a timer, a refresh: nothing opens');
  // A link or a form that was clicked, as before.
  assert.equal(b.go('https://example.com/form?q=1', { userInitiated: true }), true);
  assert.deepEqual(b.asked(), ['https://example.com/form?q=1']);
  assert.equal(b.go('https://example.com/post', { userInitiated: true, formData: {} }), true);
  assert.equal(b.asked().length, 1, 'what a form sends is not put in an address');
  // Its own files load in the frame; another application is never asked for.
  assert.equal(b.go('olympus-preview://abc/dir/other.html'), false);
  b = bridge({ active: true });
  assert.equal(b.go('mailto:someone@example.com', { userInitiated: true }), true);
  assert.equal(b.go('olympus-preview://another/secret.html'), true, 'not another conversation');
  assert.equal(b.go('data:text/html,<p>gone'), true, 'nor an empty page');
  assert.deepEqual(b.asked(), []);
  assert.equal(b.go('https://example.com/x', { cancelable: false }), false);
});

test('a file a page made and offers to save is saved, not cancelled as if the page were leaving', () => {
  const b = bridge({ active: true });
  // <a download href="data:…"> and the "Export" button that makes one: cancelled, nothing was ever saved.
  assert.equal(b.go('data:text/csv,a%2Cb', { downloadRequest: 't.csv', userInitiated: true }), false);
  assert.equal(b.go('data:image/png;base64,AAAA', { downloadRequest: '' }), false, 'a download with no name is one too');
  assert.equal(b.go('blob:olympus-preview://abc/0d3f', { downloadRequest: 'chart.png' }), false);
  assert.deepEqual(b.asked(), []);
  // A file on a site is for the browser, as a link to it is.
  assert.equal(b.go('https://example.com/big.zip', { downloadRequest: 'big.zip', userInitiated: true }), true);
  assert.deepEqual(b.asked(), ['https://example.com/big.zip']);
});

test('a preview opens no window of its own: it asks Olympus, and only for a click', () => {
  // By itself: nothing is asked, whatever the page calls, and the frame's own window.open is not used:
  // Chromium would open a window for it with no click at all.
  let b = bridge({ active: false });
  assert.equal(b.window.open('https://example.com/a', '_blank'), null);
  assert.equal(b.window.open('other.html', '_self'), null);
  assert.equal(b.click(link('https://example.com/b', '_blank')), true, 'a link the page clicks itself is not left to Chromium');
  assert.equal(b.click(link('https://example.com/c')), true);
  assert.deepEqual([b.asked(), b.own], [[], []]);
  // Clicked: a link, with or without a target; a script; the middle button; a link in a drawing, whose
  // address and target are objects; a link inside a component of the page.
  b = bridge({ active: true });
  assert.equal(b.window.open('https://example.com/a'), null);
  assert.equal(b.click(link('https://example.com/b', '_blank')), true);
  assert.equal(b.click(link('https://example.com/c')), true);
  assert.equal(b.click(link('https://example.com/d', '_blank'), { type: 'auxclick', button: 1 }), true);
  assert.equal(b.click(link('https://example.com/no'), { type: 'auxclick', button: 2 }), false, 'the right button is the menu');
  assert.equal(b.click(link({ baseVal: 'https://example.com/e' }, { baseVal: '_blank' })), true);
  const inside = link('https://example.com/f', '_blank');
  assert.equal(b.click(inside, { path: [{ nodeType: 3 }, { nodeType: 1, localName: 'span' }, inside, { nodeType: 11 }, { nodeType: 1, localName: 'my-card' }] }), true);
  assert.equal(b.click({ nodeType: 1, localName: 'area', href: 'https://example.com/g', target: '' }), true);
  assert.deepEqual(b.asked(), ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => `https://example.com/${x}`));
  // Not a site: nothing is asked, and no window is tried. A page of the folder in the frame itself is no
  // window, and goes on as before; a site never does, whatever frame is named.
  for (const url of ['other.html', 'javascript:alert(1)', 'file:///etc/passwd', undefined]) {
    assert.equal(b.window.open(url), null);
    assert.equal(b.window.open(url, '_blank'), null);
  }
  assert.deepEqual([b.asked().length, b.own], [7, []]);
  assert.equal(b.window.open('other.html', '_self'), 'the frame itself');
  assert.equal(b.window.open('https://example.com/h', '_self'), null);
  assert.deepEqual([b.asked().at(-1), b.own], ['https://example.com/h', [['other.html', '_self']]]);
  // Another file of the folder opens in the pane, as before.
  assert.equal(b.click(link('olympus-preview://abc/dir/data.csv')), true);
  assert.deepEqual({ ...b.posts.at(-1) }, { olympus: 'open', url: 'olympus-preview://abc/dir/data.csv' });
  assert.equal(b.click(link('olympus-preview://abc/dir/page.html#part')), false, 'a place in the same page');
  assert.equal(b.click(link('olympus-preview://abc/dir/data.csv', '_blank')), false);
  assert.equal(b.click(link('')), false);
  assert.equal(b.click({ nodeType: 1, localName: 'p' }), false);
});

test('links of a preview open at a person’s pace: the same one once in ten seconds, three in that time', async () => {
  globalThis.navigator ??= { platform: 'MacIntel' };
  const { mayOpen } = await import('../src/renderer/preview.js');
  const t = 1e9;
  assert.equal(mayOpen('https://example.com/a', t), true);
  assert.equal(mayOpen('https://example.com/a', t + 500), false, 'the same again');
  assert.equal(mayOpen('https://example.com/b', t + 600), true);
  assert.equal(mayOpen('HTTP://example.com/c', t + 700), true);
  assert.equal(mayOpen('https://example.com/d', t + 800), false, 'a fourth');
  assert.equal(mayOpen('https://example.com/a', t + 10001), true, 'ten seconds later');
  for (const not of ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@example.com', 'olympus-preview://x/y.html', '', null, undefined, {}, 5]) {
    assert.equal(mayOpen(not, t + 60000), false, String(not));
  }
});

test('a quote of a document is not cut in the middle of a character', async () => {
  // 49,999 letters and a face, which is two units: the 50,000th would be half of it.
  const text = 'a'.repeat(49999) + '\u{1F600}' + ' and more';
  const b = bridge({ selection: text });
  b.key({ shiftKey: true, key: 'Shift' });
  const sent = b.posts.find((p) => p.olympus === 'selection');
  assert.equal(sent.cut, true);
  assert.equal(sent.text, 'a'.repeat(49999));
  assert.equal(sent.text.isWellFormed(), true);
  // The app holds what a page sends to the same length, and to whole characters.
  globalThis.navigator ??= { platform: 'MacIntel' };
  const { quoteMost } = await import('../src/renderer/preview.js');
  assert.equal(quoteMost(text), 'a'.repeat(49999));
  assert.equal(quoteMost('a'.repeat(49998) + '\u{1F600}' + 'b'), 'a'.repeat(49998) + '\u{1F600}', 'a whole one stays');
  assert.equal(quoteMost('short \u{1F600}'), 'short \u{1F600}');
  assert.equal(quoteMost('x'.repeat(60000)).length, 50000);
});

test('what is shown as a PDF is served as one, whatever its name leads to', async (t) => {
  // PDFs are drawn in a frame without the limits of other previews. A link named report.pdf that leads
  // to a page was served as a page, and so ran there.
  const dir = folder();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'inside.html'), '<!doctype html><script>document.title = "ran"</script>');
  fs.writeFileSync(path.join(dir, 'real.pdf'), '%PDF-1.4\n');
  fs.symlinkSync('inside.html', path.join(dir, 'report.pdf'));
  fs.symlinkSync('inside.html', path.join(dir, 'notes.txt'));
  fs.symlinkSync('real.pdf', path.join(dir, 'paper.html'));
  const get = serve(dir);
  assert.equal((await get('report.pdf')).type, 'application/pdf');
  assert.equal((await get('notes.txt')).type, 'text/plain; charset=utf-8');
  assert.equal((await get('real.pdf')).type, 'application/pdf');
  // A page is a page by its name too, and then it has the bridge first.
  const page = await get('inside.html');
  assert.equal(page.type, 'text/html; charset=utf-8');
  assert.match(page.text, /^<!doctype html><script src="olympus-preview:\/\/lib\/bridge\.js"><\/script>/);
  assert.match((await get('paper.html')).text, /bridge\.js/);
  assert.equal((await get('../outside.pdf')).status, 404);
});

test('a byte order mark is not part of a document', async (t) => {
  const dir = folder();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'notes.md'), '\uFEFF# Title\n\ntext\n');
  fs.writeFileSync(path.join(dir, 'table.csv'), '\uFEFF"last, first","qty"\r\n"Mao, Lin",1\r\n');
  fs.writeFileSync(path.join(dir, 'plain.md'), '# Title\n');
  const get = serve(dir);
  // The first heading was no heading: shown as "# Title".
  const md = given((await get('__view/notes.md')).text);
  assert.equal(md.text, '# Title\n\ntext\n');
  const { Marked } = await import('marked');
  assert.equal(new Marked().parse(md.text), '<h1>Title</h1>\n<p>text</p>\n');
  // The first name of a table kept its quotes, and was split at the comma inside them.
  const csv = given((await get('__view/table.csv')).text);
  assert.deepEqual(viewer.parseCsv(csv.text, ','), [['last, first', 'qty'], ['Mao, Lin', '1']]);
  assert.equal(given((await get('__view/plain.md')).text).text, '# Title\n');
  // In a page with no doctype the mark stays first, before the bridge: after it, it would be text of the
  // page, a line at its top. (With a doctype it was first already.)
  const mark = (html) => preview.withBridge(html).replace(/<script src="[^"]*bridge\.js"><\/script>/, '[B]');
  assert.equal(mark('\uFEFF<html><p>x'), '\uFEFF[B]<html><p>x');
  assert.equal(mark('\uFEFF<!DOCTYPE html>\n<p>'), '\uFEFF<!DOCTYPE html>[B]\n<p>');
  assert.equal(mark('<p>none'), '[B]<p>none');
  assert.equal(mark(''), '[B]');
});

test('a table file is as wide as its widest row, not as its first line', () => {
  const { parseCsv, csvColumns } = viewer;
  const of = (text) => csvColumns(parseCsv(text, ','));
  // Under a title, an empty line or Excel's "sep=," only the first column was shown, and nothing said so.
  assert.deepEqual(of('Report for December\na,b,c,d,e\n1,2,3,4,5\n'), { width: 5, head: ['Report for December', '', '', '', ''] });
  assert.deepEqual(of('\na,b,c\n1,2,3\n'), { width: 3, head: ['', '', ''] });
  assert.deepEqual(of('sep=,\na,b,c\n1,2,3\n'), { width: 3, head: ['sep=', '', ''] });
  // The usual file is as before: the names of the first line, also when rows are shorter.
  assert.deepEqual(of('a,b,c\n1,2\n3\n'), { width: 3, head: ['a', 'b', 'c'] });
  assert.deepEqual(of('a,b,\n1,2,\n'), { width: 3, head: ['a', 'b', ''] });
  // A separator after the last value does not make a column; a value there does.
  assert.deepEqual(of('a,b\n1,2,,\n3,4, \n'), { width: 2, head: ['a', 'b'] });
  assert.deepEqual(of('a,b\n1,2,,x\n'), { width: 4, head: ['a', 'b', '', ''] });
  // At most 100 are shown; the notice has the real number.
  const wide = csvColumns([Array.from({ length: 3 }, (_, i) => `h${i}`), Array.from({ length: 500 }, (_, i) => `v${i}`)]);
  assert.equal(wide.width, 500);
  assert.equal(wide.head.length, 100);
  assert.deepEqual(wide.head.slice(0, 4), ['h0', 'h1', 'h2', '']);
  assert.deepEqual(csvColumns([]), { width: 0, head: [] });
});

test('the tables of a document share 60,000 cells: small ones whole, long ones cut alike, headings and width counted', () => {
  const { tableBudget } = viewer;
  const drawn = (tables, keep) => tables.reduce((n, t, i) => n + (keep[i] + t.head) * Math.min(100, t.cols), 0);
  const table = (cols, rows) => ({ cols, rows, head: 1 });
  // Enough for all: nothing is cut.
  assert.deepEqual(tableBudget([table(5, 100), table(12, 4000), table(3, 0)]), [100, 4000, 0]);
  // One long table, as before, less its heading.
  assert.deepEqual(tableBudget([table(10, 10000)]), [5999]);
  // Thirty tables of 200 rows: the last five were left with their headings and "the first 0 of 200 rows".
  const thirty = Array.from({ length: 30 }, () => table(12, 200));
  assert.deepEqual(tableBudget(thirty), Array(30).fill(165));
  assert.ok(drawn(thirty, tableBudget(thirty)) <= 60000);
  // A long table does not take what the small ones after it need.
  const mixed = [table(10, 100000), table(4, 12), table(3, 5)];
  const keep = tableBudget(mixed);
  assert.deepEqual(keep.slice(1), [12, 5]);
  assert.ok(keep[0] > 5900 && drawn(mixed, keep) <= 60000, String(keep));
  // Columns past the hundredth are not drawn, so they are not counted: twelve tables of 50,000 columns
  // kept 600,000 cells of heading.
  const wide = Array.from({ length: 12 }, () => table(50000, 1));
  assert.deepEqual(tableBudget(wide), Array(12).fill(1));
  assert.equal(drawn(wide, tableBudget(wide)), 2400);
  // More headings than there are cells: no rows, and no number that is not one.
  assert.deepEqual(tableBudget(Array.from({ length: 700 }, () => table(100, 3))), Array(700).fill(0));
  assert.deepEqual(tableBudget([]), []);
  // Whatever the document: never more rows than a table has, never more cells than the document may
  // have, and no table cut shorter than another is left.
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const tables = Array.from({ length: 1 + rnd(40) }, () => ({ cols: 1 + rnd(rnd(3) ? 20 : 300), rows: rnd(rnd(4) ? 300 : 30000), head: rnd(3) ? 1 : rnd(3) }));
    const kept = tableBudget(tables);
    const cols = tables.map((t) => Math.min(100, t.cols));
    const heads = tables.reduce((n, t, i) => n + t.head * cols[i], 0);
    assert.ok(kept.every((k, i) => Number.isInteger(k) && k >= 0 && k <= tables[i].rows), JSON.stringify([tables, kept]));
    assert.ok(drawn(tables, kept) <= Math.max(60000, heads), JSON.stringify([tables, kept]));
    if (tables.reduce((n, t, i) => n + (t.rows + t.head) * cols[i], 0) <= 60000) assert.deepEqual(kept, tables.map((t) => t.rows));
    kept.forEach((k, i) => {
      if (k === tables[i].rows) return;
      for (let j = 0; j < kept.length; j++) assert.ok(kept[j] * cols[j] < (k + 1) * cols[i] + cols[j], JSON.stringify([tables, kept, i, j]));
    });
  }
});

test('a long document with no formula is read in a moment, and a formula is still found', async () => {
  const { blockMathStart } = viewer;
  assert.equal(blockMathStart('text $$ x'), 5);
  assert.equal(blockMathStart('a \\[ b'), 2);
  assert.equal(blockMathStart('one\ntwo\n$$\nx\n$$'), 8, 'in the paragraph: it ends there');
  assert.equal(blockMathStart('one\n\n$$\nx\n$$'), undefined, 'after an empty line: no business of this paragraph');
  assert.equal(blockMathStart('plain'), undefined);
  // The document as the viewer reads it (viewer.js): marked asks where a formula may start at every paragraph.
  const { Marked } = await import('marked');
  const marked = new Marked({
    gfm: true,
    extensions: [{
      name: 'blockMath', level: 'block', start: blockMathStart,
      tokenizer(s) { const m = s.match(/^\$\$([\s\S]+?)\$\$[^\S\n]*(?:\n|$)/) || s.match(/^\\\[([\s\S]+?)\\\][^\S\n]*(?:\n|$)/); if (m) return { type: 'blockMath', raw: m[0], text: m[1].trim() }; },
      renderer: (token) => `<div class="math-block">${token.text}</div>`,
    }],
  });
  assert.equal(marked.parse('One.\n$$\nE = mc^2\n$$\nTwo.\n\n\\[ a \\]\n'), '<p>One.</p>\n<div class="math-block">E = mc^2</div><p>Two.</p>\n<div class="math-block">a</div>');
  // 1.8 MB of short paragraphs: every one of them looked to the end of the file, 7 seconds in all.
  const doc = '2026-12-20 10:00:00 step done\n\n'.repeat(60000);
  const started = performance.now();
  const html = marked.parse(doc);
  const ms = performance.now() - started;
  assert.equal(html.match(/<p>/g).length, 60000);
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
  // The same with no empty line in it at all.
  const dense = '# Step\n2026-12-20 10:00:00 step done\n'.repeat(20000);
  const again = performance.now();
  marked.parse(dense);
  assert.ok(performance.now() - again < 1500, `${Math.round(performance.now() - again)} ms`);
});

test('a reply with one very long line does not hold up the window, and ordinary text is drawn as before', async () => {
  const { renderMarkdown } = await import('../src/renderer/md.js');
  const can = () => true;
  // Each of these took 1.5 to 5 seconds, every time the reply was drawn. Such a line is shown as written.
  const slow = {
    'formulas that never close': '\\['.repeat(50000),
    'brackets that never close': '\\('.repeat(50000),
    'links that never close': '['.repeat(50000),
    'a heading with a long gap': `# a${' '.repeat(50000)}b`,
    'an address followed by dots': `see http://a${'.'.repeat(50000)}x`,
    'a file address with a long gap': `file:/a${' '.repeat(50000)}b`,
  };
  for (const [what, text] of Object.entries(slow)) {
    for (const local of [can, null]) {
      const started = performance.now();
      const html = renderMarkdown(text, local);
      const ms = performance.now() - started;
      assert.ok(ms < 300, `${what}: ${Math.round(ms)} ms`);
      assert.equal(html, `<p>${text}</p>`, what);
    }
  }
  // Only that line: the lines around it keep their links and their emphasis.
  const long = 'x'.repeat(10001);
  assert.equal(renderMarkdown(`**bold** and https://example.com\n${long} <b> **not**\n*em* \`code\``, can),
    `<p><strong>bold</strong> and <a href="https://example.com" target="_blank" rel="noreferrer">https://example.com</a><br>${long} &lt;b&gt; **not**<br><em>em</em> <code>code</code></p>`);
  assert.equal(renderMarkdown(`# ${long}`, can), `<p># ${long}</p>`);
  // A line of 10,000 characters is still prose.
  assert.equal(renderMarkdown(`**b** ${'x'.repeat(9994)}`, can), `<p><strong>b</strong> ${'x'.repeat(9994)}</p>`);
  // Ordinary replies, to the letter as the renderer drew them before the limit was there.
  const before = [
    ['Use `List<T>` when x<y & **Q&A**: see https://example.com/a_(b)?x=1&y=2, or [the docs](https://example.com/docs "t").',
      '<p>Use <code>List&lt;T&gt;</code> when x&lt;y &amp; <strong>Q&amp;A</strong>: see <a href="https://example.com/a_(b)?x=1&amp;y=2" target="_blank" rel="noreferrer">https://example.com/a_(b)?x=1&amp;y=2</a>, or [the docs](<a href="https://example.com/docs" target="_blank" rel="noreferrer">https://example.com/docs</a> &quot;t&quot;).</p>'],
    ['# Title ##\n\nA *first* paragraph\nwith two lines and $x^2$.\n\n## Next\n',
      '<h3>Title</h3>\n<p>A <em>first</em> paragraph<br>with two lines and <span class="math" data-display="false" data-tex="x^2">$x^2$</span>.</p>\n<h4>Next</h4>'],
    ['- one\n  - two `code`\n    more\n- [x] done\n- [ ] not\n\n1. a\n2. b',
      '<ul><li>one<ul><li>two <code>code</code> more</li></ul></li><li class="check done">done</li><li class="check ">not</li></ul>\n<ol><li>a</li><li>b</li></ol>'],
    ['| a | b |\n|---|---|\n| <i>x</i> | `a|b` |\n| 1 | **2** |',
      '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>&lt;i&gt;x&lt;/i&gt;</td><td><code>a|b</code></td></tr><tr><td>1</td><td><strong>2</strong></td></tr></tbody></table>'],
    ['```js\nconst a = "<b>";\n```\n\n> quoted **text**\n> more\n\n---\n\n$$\nE = mc^2\n$$',
      '<pre class="code" data-lang="js"><code>const a = &quot;&lt;b&gt;&quot;;</code></pre>\n<blockquote><p>quoted <strong>text</strong><br>more</p></blockquote>\n<hr>\n<div class="math" data-display="true" data-tex="E = mc^2">$$\nE = mc^2\n$$</div>'],
    ['See [report](out/report.md) and ![chart](chart.png), also file:///tmp/a.txt\n\n\\[ a \\] and \\( b \\)',
      '<p>See <button type="button" class="doc-link" data-local-path="out/report.md">report</button> and <button type="button" class="doc-link" data-local-path="chart.png" data-image-link>chart</button>, also file:///tmp/a.txt</p>\n<p><span class="math" data-display="true" data-tex=" a ">\\[ a \\]</span> and <span class="math" data-display="false" data-tex=" b ">\\( b \\)</span></p>'],
    ['<script>alert(1)</script> [x](javascript:alert(1)) "quoted" \'single\'',
      '<p>&lt;script&gt;alert(1)&lt;/script&gt; [x](javascript:alert(1)) &quot;quoted&quot; &#39;single&#39;</p>'],
    ['#  spaced   heading  \n####### seven\n#nospace',
      '<h3>spaced   heading</h3>\n<p>####### seven<br>#nospace</p>'],
  ];
  for (const [text, html] of before) assert.equal(renderMarkdown(text, can), html, text);
});
