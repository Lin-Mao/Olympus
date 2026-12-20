// Read session history that Claude Code and Codex write to disk.
//   Claude Code: $CLAUDE_CONFIG_DIR or ~/.claude, then projects/<encoded-cwd>/<session-id>.jsonl
//   Codex:       $CODEX_HOME or ~/.codex, then sessions/YYYY/MM/DD/rollout-*.jsonl
const fs = require('fs');
const path = require('path');
const { claudeHome, codexHome } = require('./env');
const { claudeToolSummary } = require('./parsers');

const HEAD_BYTES = 256 * 1024;
const cache = new Map(); // file -> { mtimeMs, meta }

function readHead(file, bytes = HEAD_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    const text = buf.subarray(0, n).toString('utf8');
    // Drop a partial last line if we did not read the whole file.
    return n === bytes ? text.slice(0, text.lastIndexOf('\n')) : text;
  } finally { fs.closeSync(fd); }
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    // A line of another shape than expected, from another version of the CLI, is skipped like a broken one.
    try { const o = JSON.parse(line); if (o && typeof o === 'object' && !Array.isArray(o)) out.push(o); } catch { /* skip */ }
  }
  return out;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => {
      if (!c) return '';
      if (typeof c === 'string') return c;
      if (c.type === 'text' || c.type === 'input_text' || c.type === 'output_text') return typeof c.text === 'string' ? c.text : '';
      return '';
    }).filter(Boolean).join('\n');
  }
  return '';
}

// Messages that are machine-generated scaffolding rather than something the person typed.
function isScaffold(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  return !t || t.startsWith('<') || t.startsWith('# AGENTS.md') || t.startsWith('Caveat:') || t.startsWith('[Request interrupted');
}

function oneLine(s, n = 140) {
  const t = (typeof s === 'string' ? s : '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function walkJsonl(root, maxDepth, out = [], depth = 0) {
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory() && depth < maxDepth) walkJsonl(full, maxDepth, out, depth + 1);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

// ---------- Claude Code ----------

function claudeMeta(file) {
  const lines = parseLines(readHead(file));
  let cwd = null; let sessionId = path.basename(file, '.jsonl'); let title = null; let first = null; let startedAt = null; let gitBranch = null;
  let count = 0; let subagent = false;
  for (const ev of lines) try {
    if (ev.type === 'summary' && ev.summary && !title) title = ev.summary;
    if ((ev.type === 'custom-title' || ev.type === 'ai-title') && (ev.customTitle || ev.title)) title = ev.customTitle || ev.title;
    if (ev.cwd && !cwd) cwd = ev.cwd;
    if (ev.gitBranch && !gitBranch) gitBranch = ev.gitBranch;
    if (ev.sessionId) sessionId = ev.sessionId;
    if (ev.timestamp && !startedAt) startedAt = Date.parse(ev.timestamp) || null;
    if (ev.isSidechain) { subagent ||= !first; continue; }
    if (ev.type === 'user' && !ev.isMeta && ev.message) {
      const t = textOf(ev.message.content);
      if (!isScaffold(t)) { count += 1; if (!first) first = t; }
    }
    if (ev.type === 'assistant') count += 1;
  } catch { /* one line of an unexpected shape */ }
  return { agent: 'claude', sessionId, cwd, title: oneLine(title || first || '(no messages)'), firstMessage: oneLine(first, 400), gitBranch, subagent: subagent && !first, startedAt, messagesInHead: count };
}

function claudeTranscript(file) {
  const items = [];
  const text = (x) => (typeof x === 'string' ? x : '');
  for (const ev of parseLines(fs.readFileSync(file, 'utf8'))) try {
    const t = Date.parse(ev.timestamp) || null;
    if (ev.isSidechain) continue;
    if (ev.type === 'user' && ev.message && !ev.isMeta) {
      const content = ev.message.content;
      if (typeof content === 'string') { if (!isScaffold(content)) items.push({ role: 'user', text: content, t }); continue; }
      for (const b of Array.isArray(content) ? content : []) {
        if (b?.type === 'text' && !isScaffold(b.text)) items.push({ role: 'user', text: text(b.text), t });
      }
    } else if (ev.type === 'assistant' && ev.message) {
      for (const b of Array.isArray(ev.message.content) ? ev.message.content : []) {
        if (b?.type === 'text' && text(b.text).trim()) items.push({ role: 'assistant', text: b.text, t });
        else if (b?.type === 'tool_use') items.push({ role: 'tool', text: `${text(b.name)}: ${oneLine(claudeToolSummary(b.name, b.input), 200)}`, t });
      }
    }
  } catch { /* one line of an unexpected shape */ }
  return items;
}

// ---------- Codex ----------

function codexMeta(file) {
  const lines = parseLines(readHead(file));
  let cwd = null; let sessionId = null; let first = null; let startedAt = null; let title = null; let count = 0; let model = null; let subagent = false;
  for (const ev of lines) try {
    const p = ev.payload || {};
    if (ev.type === 'session_meta') {
      sessionId = p.id || sessionId; cwd = p.cwd || cwd; startedAt = Date.parse(p.timestamp || ev.timestamp) || startedAt;
      if (p.source?.subagent) subagent = true;
      if (p.thread_name || p.name) title = p.thread_name || p.name;
    }
    if (ev.type === 'turn_context' && p.model && !model) model = p.model;
    if (ev.type === 'event_msg' && p.type === 'user_message') {
      const t = p.message || '';
      if (!isScaffold(t)) { count += 1; if (!first) first = t; }
    }
    if (ev.type === 'event_msg' && p.type === 'agent_message') count += 1;
    if (!first && ev.type === 'response_item' && p.type === 'message' && p.role === 'user') {
      const t = textOf(p.content);
      if (!isScaffold(t)) first = t;
    }
  } catch { /* one line of an unexpected shape */ }
  if (typeof first !== 'string') first = null;
  if (!sessionId) {
    const m = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    sessionId = m ? m[1] : path.basename(file, '.jsonl');
  }
  return { agent: 'codex', sessionId, cwd, title: oneLine(title || first || '(no messages)'), firstMessage: oneLine(first, 400), model, subagent, startedAt, messagesInHead: count };
}

function codexTranscript(file) {
  const items = [];
  let sawEventMessages = false;
  const lines = parseLines(fs.readFileSync(file, 'utf8'));
  for (const ev of lines) if (ev.type === 'event_msg' && (ev.payload || {}).type === 'user_message') { sawEventMessages = true; break; }
  for (const ev of lines) try {
    const p = ev.payload || {};
    const t = Date.parse(ev.timestamp) || null;
    if (sawEventMessages && ev.type === 'event_msg') {
      if (p.type === 'user_message' && !isScaffold(p.message)) items.push({ role: 'user', text: p.message, t });
      else if (p.type === 'agent_message' && typeof p.message === 'string' && p.message) items.push({ role: 'assistant', text: p.message, t });
    } else if (!sawEventMessages && ev.type === 'response_item' && p.type === 'message') {
      const text = textOf(p.content);
      if (p.role === 'user' && !isScaffold(text)) items.push({ role: 'user', text, t });
      if (p.role === 'assistant' && text) items.push({ role: 'assistant', text, t });
    }
    if (ev.type === 'response_item' && (p.type === 'function_call' || p.type === 'local_shell_call' || p.type === 'custom_tool_call')) {
      let summary = '';
      try {
        const a = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : (p.arguments || p.action || {});
        summary = Array.isArray(a.command) ? a.command.join(' ') : (a.command || a.cmd || p.input || '');
      } catch { summary = p.arguments || p.input || ''; }
      items.push({ role: 'tool', text: `${typeof p.name === 'string' ? p.name : 'shell'}: ${oneLine(String(summary), 200)}`, t });
    }
  } catch { /* one line of an unexpected shape */ }
  return items;
}

// ---------- public API ----------

function sources(env) {
  return {
    claude: path.join(claudeHome(env), 'projects'),
    codex: path.join(codexHome(env), 'sessions'),
  };
}

function listSessions(env, agents = ['claude', 'codex']) {
  const src = sources(env);
  const out = [];
  const seen = new Set();
  for (const agent of agents) {
    const files = agent === 'claude' ? walkJsonl(src.claude, 1) : walkJsonl(src.codex, 4);
    for (const file of files) {
      seen.add(file);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (st.size === 0) continue;
      let hit = cache.get(file);
      if (!hit || hit.mtimeMs !== st.mtimeMs) {
        try {
          const meta = agent === 'claude' ? claudeMeta(file) : codexMeta(file);
          hit = { mtimeMs: st.mtimeMs, meta };
          cache.set(file, hit);
        } catch { continue; }
      }
      if (hit.meta.messagesInHead === 0 && hit.meta.title === '(no messages)') continue;
      out.push({ ...hit.meta, file, size: st.size, updatedAt: st.mtimeMs });
    }
  }
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
  return { sessions: out.sort((a, b) => b.updatedAt - a.updatedAt), sources: src };
}

// Title, folder and so on of one session. Read once the session has a first message, then kept.
const metaCache = new Map();
function sessionMeta(file, agent) {
  if (!metaCache.has(file)) {
    const meta = agent === 'codex' ? codexMeta(file) : claudeMeta(file);
    if (!meta.firstMessage) return meta;
    metaCache.set(file, meta);
    if (metaCache.size > 400) metaCache.delete(metaCache.keys().next().value);   // the oldest: Olympus runs for weeks
  }
  return metaCache.get(file);
}

// What was said in a session: your messages and the replies, without the steps in between.
function messages(file, agent) {
  return (agent === 'codex' ? codexTranscript(file) : claudeTranscript(file)).filter((m) => m.role !== 'tool');
}

// One session to read, around message `at` (default: its end). start: how many messages come before.
const SHOWN = 400;
function open(file, agent, at = null) {
  const all = messages(file, agent);
  const last = Math.max(0, all.length - SHOWN);
  const start = at == null ? last : Math.min(last, Math.max(0, at - 40));
  const { title, cwd } = sessionMeta(file, agent);
  return { file, agent, title, cwd, updatedAt: fs.statSync(file).mtimeMs, start, total: all.length, messages: all.slice(start, start + SHOWN) };
}

module.exports = { listSessions, sessionMeta, messages, open, sources };
