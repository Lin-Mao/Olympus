// Turn Claude Code's stream-json / Agent SDK messages into the common event shape used by the UI.
// (Codex app-server notifications are mapped in sessions/codex-session.js.)
//
// Common events (all also get `t`, a timestamp, added by the caller):
//   { kind: 'session', sessionId, model? }
//   { kind: 'text', text }                 assistant prose
//   { kind: 'thinking', text }
//   { kind: 'tool', id, name, summary, detail? }
//   { kind: 'tool_result', id, text, isError }
//   { kind: 'file_change', changes: [{ path, change }] }
//   { kind: 'todo', items: [{ text, done }] }
//   { kind: 'usage', costUsd?, inputTokens?, cachedInputTokens?, outputTokens?, turns?, durationMs? }
//     Cached reads are a subset of input. Codex also reports cumulative counts with a total prefix.
//   { kind: 'result', text, isError }
//   { kind: 'error', text }
//   { kind: 'rate_limit', info }           plan usage reported by Claude Code (not stored)
//   { kind: 'raw', text }                  anything we do not recognise
// The conversation log also holds: user, note, request, request_resolved (see tasks.js).

const MAX_RESULT_CHARS = 4000;

function clip(s, n = MAX_RESULT_CHARS) {
  if (typeof s !== 'string') s = s == null ? '' : JSON.stringify(s);
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s;
}

// What a tool was given, for its step in the conversation. A file written or edited comes whole, and
// can be megabytes: kept short, like what tools return. The log is read again at every start.
function clipInput(input, depth = 0) {
  if (!input || typeof input !== 'object' || depth > 4) return input;
  const entries = Array.isArray(input) ? input.slice(0, 50).map((v, i) => [i, v]) : Object.entries(input);
  const out = Array.isArray(input) ? [] : {};
  for (const [k, v] of entries) out[k] = typeof v === 'string' ? clip(v, 2000) : clipInput(v, depth + 1);
  if (Array.isArray(input) && input.length > 50) out.push(`… (${input.length - 50} more)`);
  return out;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c && c.type === 'text' ? c.text : c && c.type === 'image' ? '[image]' : '')).join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

function claudeToolSummary(name, given = {}) {
  // Another version of the CLI may send fields of another kind: only text counts.
  const input = Object.fromEntries(Object.entries(given && typeof given === 'object' ? given : {}).filter(([, v]) => typeof v === 'string'));
  switch (name) {
    case 'Bash': return input.command || '';
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return input.file_path || input.notebook_path || '';
    case 'Grep': return `${input.pattern || ''}${input.path ? '  in ' + input.path : ''}`;
    case 'Glob': return input.pattern || '';
    case 'WebFetch': return input.url || '';
    case 'WebSearch': return input.query || '';
    case 'Task': case 'Agent': return input.description || input.prompt || '';
    default: {
      const first = Object.values(input).find((v) => typeof v === 'string');
      return first || '';
    }
  }
}

// A turn that ended without a reply and without saying why in words: only the kind of ending is given,
// in the program's own terms. The one Stop gives reads as Codex's does.
function stoppedBecause(subtype) {
  const kind = typeof subtype === 'string' ? subtype : '';
  if (!kind || kind === 'error_during_execution') return 'Stopped.';
  if (kind === 'error_max_turns') return 'Stopped: it reached the most steps a turn may take.';
  if (kind === 'error_max_budget_usd') return 'Stopped: it reached the spending limit.';
  return `Stopped: ${kind.replace(/^error_/, '').replace(/_/g, ' ')}.`;
}

class ClaudeParser {
  parseLine(line) {
    let ev;
    try { ev = JSON.parse(line); } catch { return line.trim() ? [{ kind: 'raw', text: line }] : []; }
    return this.parseEvent(ev);
  }

  // The Agent SDK yields the same message objects that `claude -p --output-format stream-json` prints.
  // A message or block of a shape this does not know (another version of the CLI) is passed over: an
  // error here would end the conversation, and a lost result would leave its turn running for good.
  parseEvent(ev) {
    const out = [];
    if (!ev || typeof ev !== 'object') return out;
    const blocks = (content) => (Array.isArray(content) ? content.filter((b) => b && typeof b === 'object') : []);
    const str = (x) => (typeof x === 'string' ? x : '');
    switch (ev.type) {
      case 'rate_limit_event':
        if (ev.rate_limit_info) out.push({ kind: 'rate_limit', info: ev.rate_limit_info });
        break;
      case 'system':
        if (ev.subtype === 'init') out.push({ kind: 'session', sessionId: ev.session_id, model: ev.model });
        // The API did not answer, or refused, and Claude Code tries again: up to ten times, minutes in all.
        // Shown while it lasts (tasks.js), so that "working" does not stand for "nothing is coming".
        if (ev.subtype === 'api_retry') {
          const whole = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : 0);
          out.push({ kind: 'retry', attempt: whole(ev.attempt), max: whole(ev.max_retries), status: whole(ev.error_status), delayMs: whole(ev.retry_delay_ms) });
        }
        break;
      case 'assistant': {
        if (ev.parent_tool_use_id) break; // subagent chatter; the parent tool call already shows it
        for (const block of blocks(ev.message?.content)) {
          try {
            if (block.type === 'text' && str(block.text).trim()) out.push({ kind: 'text', text: block.text });
            else if (block.type === 'thinking' && str(block.thinking)) out.push({ kind: 'thinking', text: block.thinking });
            else if (block.type === 'tool_use') {
              if (block.name === 'TodoWrite' && Array.isArray(block.input && block.input.todos)) {
                out.push({
                  kind: 'todo',
                  items: blocks(block.input.todos).map((t) => ({ text: str(t.content) || str(t.activeForm), done: t.status === 'completed', active: t.status === 'in_progress' })),
                });
              } else {
                out.push({ kind: 'tool', id: block.id, name: str(block.name), summary: claudeToolSummary(block.name, block.input), detail: clipInput(block.input) });
              }
            }
          } catch { /* this block only */ }
        }
        break;
      }
      case 'user': {
        if (ev.parent_tool_use_id) break;
        for (const block of blocks(ev.message?.content)) {
          try {
            if (block.type === 'tool_result') {
              out.push({ kind: 'tool_result', id: block.tool_use_id, text: clip(toolResultText(block.content)), isError: !!block.is_error });
            }
          } catch { /* this block only */ }
        }
        break;
      }
      case 'result': {
        const usage = ev.usage && typeof ev.usage === 'object' ? ev.usage : {};
        out.push({
          kind: 'usage',
          costUsd: ev.total_cost_usd,
          // Writing a cache entry processes new input. Only reads count as hits.
          inputTokens: (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
          cachedInputTokens: usage.cache_read_input_tokens,
          outputTokens: usage.output_tokens,
          turns: ev.num_turns,
          durationMs: ev.duration_ms,
        });
        const isError = !!ev.is_error || (ev.subtype && ev.subtype !== 'success');
        const errors = Array.isArray(ev.errors) ? ev.errors.filter((e) => typeof e === 'string' && !e.startsWith('[ede_diagnostic]')) : [];
        out.push({ kind: 'result', text: str(ev.result) || (isError ? errors.join('\n') || stoppedBecause(ev.subtype) : ''), isError });
        if (ev.session_id) out.push({ kind: 'session', sessionId: ev.session_id });
        break;
      }
      case 'stream_event':
        break;
      default:
        break;
    }
    return out;
  }
}

// Split a growing stdout buffer into complete lines.
class LineBuffer {
  constructor(onLine) { this.buf = ''; this.onLine = onLine; }
  push(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }
  flush() { if (this.buf.trim()) this.onLine(this.buf); this.buf = ''; }
}

module.exports = { ClaudeParser, LineBuffer, claudeToolSummary, clip, clipInput };
