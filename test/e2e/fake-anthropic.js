// A tiny stand-in for the Anthropic Messages API, so the real Claude Code binary can be driven
// end to end without an account. Behaviour depends on the latest user text:
//   contains "run ls"   -> asks to use the Bash tool, then summarises its output
//   contains "run in background" -> starts `sleep 120` with the Bash tool in the background
//   contains "ask me"   -> calls AskUserQuestion, then repeats the answer
//   otherwise           -> replies "Echo: <text>"
const http = require('http');

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const c = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    return { blocks: c, text: c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') };
  }
  return { blocks: [], text: '' };
}

function plan(body) {
  const { blocks, text } = lastUser(body.messages || []);
  const result = blocks.find((b) => b.type === 'tool_result');
  const hasTool = (n) => (body.tools || []).some((t) => t.name === n);
  if (result) {
    const out = typeof result.content === 'string' ? result.content : (result.content || []).map((x) => x.text || '').join('');
    return { text: `Tool said: ${out.slice(0, 200)}` };
  }
  // Olympus's session card request (src/main/session-cards.js).
  if (text.startsWith('<conversation>')) return { text: JSON.stringify({ title: /slowly/.test(text) ? 'Mixture of experts' : '', goal: 'Learn how <b>mixture of experts</b> works', progress: 'Explained routing and active experts' }) };
  const userText = text.replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, '').trim();
  if (/run in background/i.test(userText) && hasTool('Bash')) return { tool: { name: 'Bash', input: { command: 'sleep 120', description: 'Wait in the background', run_in_background: true } } };
  if (/run ls/i.test(userText) && hasTool('Bash')) return { tool: { name: 'Bash', input: { command: 'touch made-by-claude.txt && ls', description: 'Create a file and list files' } } };
  if (/ask me/i.test(userText) && hasTool('AskUserQuestion')) {
    return { tool: { name: 'AskUserQuestion', input: { questions: [{ question: 'Which format do you want?', header: 'Format', multiSelect: false, options: [{ label: 'Markdown', description: 'Plain text' }, { label: 'LaTeX', description: 'For the paper' }] }] } } };
  }
  return { text: `Echo: ${userText.split('\n').pop().slice(0, 120)}` };
}

function sse(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.end();
}

let n = 0;
function start(port = 0, respondTo = plan) {
  const log = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* not json */ }
      log.push({ method: req.method, url: req.url, messages: (body.messages || []).length, stream: !!body.stream, tools: (body.tools || []).map((tool) => tool.name), effort: body.output_config?.effort || null, model: body.model || null, speed: body.speed || null, thinking: body.thinking?.type || null, system: (JSON.stringify(body.system || []).match(/Olympus test context [A-Z]/g) || []).join() });
      if (req.url.startsWith('/api/oauth/usage')) {
        const iso = (h) => new Date(Date.now() + h * 3600e3).toISOString();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ five_hour: { utilization: 42, resets_at: iso(2.2) }, seven_day: { utilization: 81, resets_at: iso(70) }, limits: [{ kind: 'weekly_scoped', percent: 12, resets_at: iso(70), scope: { model: { display_name: 'Fable' } } }] }));
        return;
      }
      if (!req.url.startsWith('/v1/messages')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":100}'); return; }
      const p = respondTo(body);
      if (body.stream && /slowly/i.test(lastUser(body.messages || []).text)) { setTimeout(() => respond(p, body), 1800); return; }
      respond(p, body);
    });
    const respond = (p, body) => {
      const id = `msg_${++n}`;
      const usage = { input_tokens: 120, output_tokens: 12 };
      const content = p.tool ? [{ type: 'tool_use', id: `toolu_${n}`, name: p.tool.name, input: p.tool.input }] : [{ type: 'text', text: p.text }];
      const stop = p.tool ? 'tool_use' : 'end_turn';
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage }));
        return;
      }
      const events = [['message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1 } } }]];
      if (p.tool) {
        events.push(['content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${n}`, name: p.tool.name, input: {} } }]);
        events.push(['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(p.tool.input) } }]);
      } else {
        events.push(['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }]);
        events.push(['content_block_delta', { index: 0, delta: { type: 'text_delta', text: p.text } }]);
      }
      events.push(['content_block_stop', { index: 0 }]);
      events.push(['message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } }]);
      events.push(['message_stop', {}]);
      sse(res, events);
    };
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, log })));
}

module.exports = { start };
if (require.main === module) start(Number(process.argv[2]) || 8787).then(({ port }) => console.log(`fake anthropic on ${port}`));
