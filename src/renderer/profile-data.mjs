// Day keys are local calendar dates captured by the main process. Work in UTC
// on these labels so DST neither duplicates nor skips a day in the grid.
const DAY = 86400000;
const iso = d => new Date(d).toISOString().slice(0, 10);
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const label = day => dateFmt.format(Date.parse(day));

export function tokens(item) {
  return (item?.uncachedInputTokens || 0) + (item?.cachedInputTokens || 0) +
    (item?.unclassifiedInputTokens || 0) + (item?.outputTokens || 0);
}

export function overview(days, today) {
  let peak = 0, longest = 0, current = 0, maxRun = 0, sum = 0, previous;
  const dates = Object.keys(days).filter(d => days[d].codex || days[d].claude).sort();
  for (const d of dates) {
    const { codex, claude } = days[d];
    const n = tokens(codex) + tokens(claude);
    sum += n;
    peak = Math.max(peak, n);
    maxRun = Math.max(maxRun, codex?.longestRunMs || 0, claude?.longestRunMs || 0);
    const time = Date.parse(d);
    current = time - previous === DAY ? current + 1 : 1;
    longest = Math.max(current, longest);
    previous = time;
  }
  if (Date.parse(today) - previous > DAY) current = 0;
  return { first: dates[0], sum, peak, longest, current, maxRun };
}

// One calendar year, or without a year the 53 weeks up to today: full columns, and today comes last.
export function calendar(days, year, today, first) {
  const now = Date.parse(today);
  const start = year ? Date.UTC(year, 0, 1) : now - ((new Date(now).getUTCDay() + 6) % 7 + 52 * 7) * DAY;
  const end = year ? Date.UTC(year + 1, 0, 1) : now + DAY;
  const padding = (new Date(start).getUTCDay() + 6) % 7;
  const weeks = [], dates = [], months = [];
  let cumulative = 0, active = 0;
  for (let time = start; time < end; time += DAY) {
    const d = iso(time);
    const column = Math.floor((padding + dates.length) / 7);
    if (d.endsWith('-01')) months.push({ column, name: label(d).split(' ')[0] });
    const entry = days[d];
    const n = tokens(entry?.claude) + tokens(entry?.codex);
    const live = d <= today && !!first && d >= first;
    if (entry?.claude || entry?.codex) active++;
    dates.push({ start: d, end: d, n, live, ahead: d > today, column });
    const week = weeks[column] ||= { n: 0, live: false, ahead: d > today, column };
    if (live) {
      week.start ||= d;
      week.end = d;
      week.live = true;
      week.n += n;
      cumulative += n;
      week.cumulative = cumulative;
    }
  }
  return { start: iso(start), end: iso(end - DAY), dates, weeks, months, active, padding };
}

function empty() {
  return {
    uncachedInputTokens: 0, cachedInputTokens: 0, unclassifiedInputTokens: 0, outputTokens: 0,
    newSessions: 0, runs: 0, durationMs: 0, missingDuration: 0,
  };
}

function merge(acc, part) {
  for (const key of Object.keys(acc)) acc[key] += part[key] || 0;
}

export function summarize(days, start, end) {
  const agents = { codex: empty(), claude: empty() }, total = empty();
  const groups = { provider: new Map(), models: new Map(), effort: new Map(), speed: new Map() };
  let partial = false;
  function count(group, name, values) {
    if (!group.has(name)) group.set(name, { runs: 0, durationMs: 0, missingDuration: 0 });
    merge(group.get(name), values);
  }
  for (const [day, record] of Object.entries(days)) {
    if (day < start || day > end) continue;
    for (const agent of ['codex', 'claude']) {
      const data = record[agent];
      if (!data) continue;
      merge(agents[agent], data);
      merge(total, data);
      if (data.partial) partial = true;
      count(groups.provider, agent === 'codex' ? 'Codex' : 'Claude', data);
      for (const key of ['models', 'effort', 'speed']) {
        for (const [name, stats] of Object.entries(data[key])) count(groups[key], name, stats);
      }
    }
  }
  const known = total.uncachedInputTokens + total.cachedInputTokens;
  const hitRate = known && !total.unclassifiedInputTokens ? total.cachedInputTokens / known : null;
  return { agents, total, groups, partial, hitRate };
}
