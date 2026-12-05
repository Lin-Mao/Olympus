// Profile uses only Olympus events. No native transcripts, prompts, paths or
// account queries are needed. An annual file holds closed days. The current
// day's counters and replay positions are committed together in today.json.
const fs = require('node:fs');
const path = require('node:path');

function localDay(time) {
  const d = new Date(time);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

function counter() {
  return { runs: 0, durationMs: 0, missingDuration: 0 };
}

function provider() {
  return {
    ...counter(), newSessions: 0, longestRunMs: 0,
    uncachedInputTokens: 0, cachedInputTokens: 0, unclassifiedInputTokens: 0, outputTokens: 0,
    partial: false, models: {}, effort: {}, speed: {},
  };
}

const valid = n => Number.isSafeInteger(n) && n >= 0;
const number = n => valid(n) ? n : 0;

// Keep the thread counters independent of daily totals. In particular, never
// add a "last request" to a cumulative value from the same notification.
function usageDelta(state, ev, codex) {
  const input = number(ev.inputTokens);
  const output = number(ev.outputTokens);
  const cached = ev.cachedInputTokens;
  if (!codex) return { input, output, cached };

  const last = { input, output, cached, partial: true };
  if (!valid(ev.totalInputTokens) || !valid(ev.totalOutputTokens) || !ev.totalInputTokens) {
    // Some earlier releases only saved the last request in a turn.
    if (input || output) {
      state.previous.input += input;
      state.previous.output += output;
      state.previous.cached = undefined;
    }
    return last;
  }
  const current = { input: ev.totalInputTokens, output: ev.totalOutputTokens, cached: ev.totalCachedInputTokens };
  let prior = state.previous;
  state.previous = current;
  // A newly attached thread can include unrelated CLI activity. When there is
  // no trusted starting point use only what the current request reported.
  if (ev.resumeBase !== undefined) {
    if (!ev.resumeBase) return last;
    const { inputTokens, outputTokens, cachedInputTokens } = ev.resumeBase;
    prior = { input: inputTokens, output: outputTokens, cached: cachedInputTokens };
  } else if (state.external) return last;
  if (!valid(current.input - prior.input) || !valid(current.output - prior.output)) return last;
  return {
    input: current.input - prior.input, output: current.output - prior.output,
    cached: valid(current.cached) && valid(prior.cached) ? current.cached - prior.cached : undefined,
  };
}

function addUsage(bucket, delta, round, ev) {
  const { input, cached, output, partial } = delta;
  if (valid(cached) && cached <= input) {
    bucket.uncachedInputTokens += input - cached;
    bucket.cachedInputTokens += cached;
  } else {
    bucket.unclassifiedInputTokens += input;
  }
  bucket.outputTokens += output;
  if (partial) bucket.partial = true;

  if (round.firstSession) bucket.newSessions++;
  const counts = [bucket];
  for (const key of ['models', 'effort', 'speed']) {
    const name = round.options?.[key] || 'Unknown';
    const map = bucket[key];
    if (!Object.hasOwn(map, name)) Object.defineProperty(map, name, { value: counter(), enumerable: true });
    counts.push(map[name]);
  }
  for (const item of counts) {
    if (round.first) item.runs++;
    if (valid(ev.durationMs)) item.durationMs += ev.durationMs;
    else item.missingDuration++;
  }
  bucket.longestRunMs = Math.max(bucket.longestRunMs, round.durationMs);
}

async function replaceFile(file, text) {
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, text, { mode: 0o600, flush: true });
  await fs.promises.rename(tmp, file);
}

class ActivityStore {
  constructor(root, { now = Date.now, write = replaceFile, delay = 2000 } = {}) {
    this.dir = path.join(root, 'activity');
    this.now = now;
    this.write = write;
    this.delay = delay;
    this.days = {};
    this.revisions = new Map();
    this.progress = {};
    this.openDay = localDay(now());
    this.sessions = new Map();
    this.archived = new Set();
    this.version = this.saved = 0;
    this.pendingYears = new Set();
    this.error = false;
    try {
      const files = fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : [];
      for (const file of files.filter(f => /^\d{4}\.json$/.test(f))) {
        const days = this.read(file);
        for (const [day, data] of Object.entries(days)) {
          this.days[day] = data;
          this.archived.add(day);
        }
      }
      if (files.includes('today.json')) {
        const { day, data, progress } = this.read('today.json');
        // A crash after committing the archive can leave a stale today file.
        if (!this.archived.has(day) && Object.keys(data).length) {
          this.days[day] = data;
          this.progress[day] = progress;
          if (day !== localDay(now())) this.changed(day);
        }
      }
    } catch {
      // Never overwrite an unreadable archive with a partial reconstruction.
      this.readOnly = this.error = true;
    }
  }

  read(file) {
    return JSON.parse(fs.readFileSync(path.join(this.dir, file), 'utf8'));
  }

  forget(id) {
    this.sessions.delete(id);
    // Only needed while the source log is still replayable.
    if (this.progress[this.openDay]?.[id]) {
      delete this.progress[this.openDay][id];
      this.changed(this.openDay);
    }
  }

  // The first request includes history. Refreshes only send changed days;
  // renderer clients never receive per-task checkpoints.
  snapshot(since) {
    const changes = Number.isSafeInteger(since) && since >= 0 && since <= this.version;
    const days = changes ? {} : this.days;
    if (changes) {
      for (const [day, version] of this.revisions) if (version > since) days[day] = this.days[day];
    }
    return { days, version: this.version, error: this.error };
  }

  // Statistics must never interrupt a conversation or prevent a task loading.
  observe(task, ev) {
    try { this.record(task, ev); }
    catch { this.error = this.readOnly = true; }
  }

  // Called both during TaskManager.load and immediately after appending an
  // event. Rebuild baselines even for events already in the persisted totals.
  record(task, ev) {
    if (ev.kind !== 'usage' && ev.kind !== 'user') return;
    let state = this.sessions.get(task.id);
    if (!state) {
      state = { previous: { input: 0, cached: 0, output: 0 }, seq: 0, started: false };
      this.sessions.set(task.id, state);
    }
    if (ev.imported) { state.external = true; return; }
    if (ev.seq && ev.seq <= state.seq) return;
    state.seq = ev.seq || state.seq + 1;
    if (ev.kind === 'user') {
      if (!ev.steered) state.round = null;
      return;
    }
    if (!valid(ev.t) || !['claude', 'codex'].includes(task.agent)) return;
    const day = ev.activityDay || localDay(ev.t);
    const first = !state.round;
    const round = state.round ||= {
      options: ev.activity, durationMs: 0, keys: new Set(),
    };
    if (ev.usageId && round.keys.has(ev.usageId)) return;
    if (ev.usageId) round.keys.add(ev.usageId);
    round.first = first;
    round.firstSession = !state.started;
    round.durationMs += number(ev.durationMs);
    const delta = usageDelta(state, ev, task.agent === 'codex');
    state.started = true;
    state.external = false;
    if (this.archived.has(day)) return;
    const progress = this.progress[day] ||= {};
    if (state.seq <= (progress[task.id] || 0)) return;
    const daily = this.days[day] ||= {};
    addUsage(daily[task.agent] ||= provider(), delta, round, ev);
    progress[task.id] = state.seq;
    this.changed(day);
  }

  changed(day) {
    this.version++;
    this.revisions.set(day, this.version);
    const today = localDay(this.now());
    if (day !== today) this.pendingYears.add(day.slice(0, 4));
    // The first write after midnight archives yesterday, including Dec 31.
    if (this.openDay && this.openDay !== today) this.pendingYears.add(this.openDay.slice(0, 4));
    this.openDay = today;
    this.schedule(this.delay);
  }

  schedule(ms) {
    if (this.timer || this.writing || this.readOnly) return;
    this.timer = setTimeout(() => this.flush().catch(() => {}), ms);
    this.timer.unref();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) return this.writing;
    if (this.readOnly) return Promise.reject(Error('Activity records could not be read. Check the local activity folder.'));
    if (this.version === this.saved) return Promise.resolve();
    this.writing = this.drain().then(() => {
      this.writing = null;
      this.error = false;
      if (this.version > this.saved) return this.flush();
    }, err => {
      this.writing = null;
      this.error = true;
      this.schedule(10000);
      throw err;
    });
    return this.writing;
  }

  async drain() {
    await fs.promises.mkdir(this.dir, { recursive: true, mode: 0o700 });
    while (this.version !== this.saved) {
      const target = this.version;
      const today = localDay(this.now());
      if (this.openDay !== today) this.pendingYears.add(this.openDay.slice(0, 4));
      const years = [...this.pendingYears];
      this.pendingYears.clear();
      const snapshots = years.map(year => {
        const days = Object.fromEntries(Object.entries(this.days).filter(([d]) => d.startsWith(year) && d !== today));
        return [year, Object.keys(days), JSON.stringify(days)];
      });
      const current = JSON.stringify({ day: today, data: this.days[today] || {}, progress: this.progress[today] || {} });
      try {
        for (const [year, days, text] of snapshots) {
          await this.write(path.join(this.dir, year + '.json'), text);
          for (const day of days) {
            if (this.revisions.get(day) > target) continue;
            this.archived.add(day);
            delete this.progress[day];
          }
        }
        await this.write(path.join(this.dir, 'today.json'), current);
        this.saved = target;
      } catch (err) {
        for (const year of years) this.pendingYears.add(year);
        throw err;
      }
    }
  }
}

module.exports = { ActivityStore, localDay };
