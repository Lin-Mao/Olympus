// Small JSON files that hold things the user would miss. A crash or a full disk while writing must
// leave the previous copy whole, so new contents go next to the file and then take its place.
const fs = require('fs');
const path = require('path');

function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// The contents of a JSON file, or `missing` when there is none. A damaged file is named in the error.
function readJson(file, missing) {
  if (!fs.existsSync(file)) return missing;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { throw new Error(`Could not read ${path.basename(file)}. ${err.message}`); }
}

module.exports = { writeFileAtomic, readJson };
