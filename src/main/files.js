// Small JSON files that hold things the user would miss. A crash or a full disk while writing must
// leave the previous copy whole, so new contents go next to the file and then take its place.
const fs = require('fs');
const path = require('path');

// flush: wait until it is on the disk, so that not even a power cut can leave an empty file.
// backup: keep the contents before this, as <file>.bak, in case something else damages the file.
function writeFileAtomic(file, text, { flush = false, backup = false } = {}) {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flush });
    if (backup && fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

const problems = [];   // what had to be repaired at the start, in words

// The contents of a JSON file, or `missing` when there is none. A damaged file is set aside, and its
// backup is used. Without one the app cannot start, unless it can do without the file (`optional`).
function readJson(file, missing, { optional = false } = {}) {
  // The same shape as what stands in for it: a list stays a list.
  const valid = (v) => !!v && typeof v === 'object' && (missing === undefined || Array.isArray(v) === Array.isArray(missing));
  if (!fs.existsSync(file)) return missing;
  const name = path.basename(file);
  const parse = (f) => {
    let text;
    // Not allowed to read it is not damaged: leave it alone.
    try { text = fs.readFileSync(f, 'utf8'); } catch (err) { throw Object.assign(new Error(`Could not read ${path.basename(f)}. ${err.message}`), { unread: true }); }
    const value = JSON.parse(text);
    if (!valid(value)) throw new Error('Unexpected contents.');
    return value;
  };
  let error;
  try { return parse(file); } catch (err) { if (err.unread) throw err; error = err; }
  let value;
  try { value = parse(`${file}.bak`); } catch { /* none, or damaged too */ }
  if (value === undefined && !optional) throw new Error(`Could not read ${name}. ${error.message}`);
  fs.renameSync(file, `${file}.damaged-${Date.now()}`);
  if (value !== undefined) fs.copyFileSync(`${file}.bak`, file);
  problems.push(value !== undefined ? `${name} was damaged and was restored from its last good copy.` : `${name} was damaged. Olympus started without it and kept the damaged file.`);
  console.error(problems.at(-1), error.message);
  return value === undefined ? missing : value;
}

// Entries that cannot be read are left out of what Olympus works with, and the next save writes the
// file without them. So the file as it was is kept beside it first: once for each state it was in,
// not once for each start. Returns the words to say so.
function keepAsItWas(file) {
  try {
    const data = fs.readFileSync(file);
    const copy = `${file}.damaged-${require('crypto').createHash('sha256').update(data).digest('hex').slice(0, 12)}`;
    if (!fs.existsSync(copy)) fs.writeFileSync(copy, data);
    return ` The file as it was is kept as ${path.basename(copy)}.`;
  } catch { return ''; }
}

module.exports = { writeFileAtomic, readJson, keepAsItWas, problems };
