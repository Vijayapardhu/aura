const http = require('http');
const https = require('https');
const crypto = require('crypto');

const UPSTREAM = 'https://api.aura.adityauniversity.in/api/chat';
const TOKEN = '__AURA_TOKEN__';
const PORT = 8787;
const MODEL_ID = 'nemotron-super';

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
}

// ---------- robust tool_call parser ----------
// Aura emits tool calls as: {"tool_call":{"name":"X","arguments":{...}}}
// We parse by brace-counting to handle nested objects in arguments.
function parseToolCalls(content) {
  const results = [];
  let i = 0;
  const marker = '"tool_call"';
  while (true) {
    const m = content.indexOf(marker, i);
    if (m === -1) break;
    // find the opening '{' of the object that contains "tool_call"
    let braceStart = content.lastIndexOf('{', m);
    if (braceStart === -1) { i = m + marker.length; continue; }
    // walk forward counting braces to find the matching close
    let depth = 0;
    let end = -1;
    for (let j = braceStart; j < content.length; j++) {
      const ch = content[j];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = j; break; }
      }
    }
    if (end === -1) { i = m + marker.length; continue; }
    const snippet = content.slice(braceStart, end + 1);
    try {
      const j = JSON.parse(snippet);
      const tc = j.tool_call || j;
      if (tc && tc.name) {
        results.push({ name: tc.name, arguments: tc.arguments || {} });
      }
    } catch (e) {}
    i = end + 1;
  }
  // fallback for flat pattern
  if (results.length === 0) {
    const m2 = content.match(/\{[^{}]*"tool_call"[\s\S]*?\}/g);
    if (m2) {
      for (const s of m2) {
        try {
          const j = JSON.parse(s);
          const tc = j.tool_call || j;
          if (tc && tc.name) results.push({ name: tc.name, arguments: tc.arguments || {} });
        } catch (e) {}
      }
    }
  }
  return results;
}

function describeTools(tools) {
  const lines = [];
  for (const t of tools) {
    const fn = t.function || t;
    const name = fn.name || t.name;
    const desc = fn.description || '';
    const params = fn.parameters || fn.input_schema || {};
    lines.push('- ' + name + '(' + JSON.stringify(params) + ')' + (desc ? ': ' + desc : ''));
  }
  return lines.join('\n');
}

function buildToolPrompt(tools) {
  return 'You are a coding agent with access to tools.\n' +
    'Available tools:\n' + describeTools(tools) + '\n\n' +
    'To call a tool, output EXACTLY this JSON on its own line (no extra text around it):\n' +
    '{"tool_call":{"name":"TOOL_NAME","arguments":{...}}}\n' +
    'You may include reasoning before it, but the JSON line must be exact and valid.\n' +
    'If no tool is needed, answer normally in prose.\n' +
    'When you receive a tool result, continue based on it.';
}

function convertMessages(messages, tools) {
  const out = [];
  if (tools && tools.length) {
    out.push({ role: 'system', content: buildToolPrompt(tools) });
  }
  for (const m of messages) {
    if (m.role === 'tool') {
      const name = m.name || 'tool';
      out.push({ role: 'user', content: 'Tool result for ' + name + ':\n' + m.content });
      continue;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      const calls = m.tool_calls.map(tc => (tc.function && tc.function.name) + '(' + (tc.function && tc.function.arguments) + ')').join(', ');
      out.push({ role: 'assistant', content: (m.content || '') + (calls ? '\n(Previously called tools: ' + calls + ')' : '') });
      continue;
    }
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

function extractContentAndReasoning(sseText) {
  let content = '';
  for (const line of sseText.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (payload === '[DONE]') continue;
    try {
      const j = JSON.parse(payload);
      const d = j.choices && j.choices[0] && j.choices[0].delta;
      if (d && typeof d.content === 'string') content += d.content;
    } catch (e) {}
  }
  return { content };
}

function streamStrip(upRes, res) {
  setCors(res);
  res.writeHead(upRes.statusCode, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
  let buf = '';
  upRes.on('data', (chunk) => {
    buf += chunk.toString();
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const t = line.trim();
      if (!t) { res.write('\n'); continue; }
      if (!t.startsWith('data:')) { res.write(line + '\n'); continue; }
      const payload = t.slice(5).trim();
      if (payload === '[DONE]') { res.write('data: [DONE]\n\n'); continue; }
      try {
        const j = JSON.parse(payload);
        if (j.choices) {
          for (const c of j.choices) {
            if (c.delta) { delete c.delta.reasoning; delete c.delta.reasoning_content; }
          }
        }
        res.write('data: ' + JSON.stringify(j) + '\n\n');
      } catch (e) { res.write(line + '\n'); }
    }
  });
  upRes.on('end', () => {
    if (buf.trim()) {
      const t = buf.trim();
      if (t.startsWith('data:')) {
        const payload = t.slice(5).trim();
        if (payload !== '[DONE]') {
          try {
            const j = JSON.parse(payload);
            if (j.choices) for (const c of j.choices) { if (c.delta) { delete c.delta.reasoning; delete c.delta.reasoning_content; } }
            res.write('data: ' + JSON.stringify(j) + '\n\n');
          } catch (e) { res.write(buf + '\n'); }
        } else { res.write('data: [DONE]\n\n'); }
      } else { res.write(buf + '\n'); }
    }
    res.end();
  });
}

function proxyChat(req, res) {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    try {
    let parsed = {};
    try { parsed = JSON.parse(body || '{}'); } catch (e) { parsed = {}; }
    const useTools = Array.isArray(parsed.tools) && parsed.tools.length > 0;
    const streamRequested = parsed.stream !== false;
    const messages = convertMessages(parsed.messages || [], useTools ? parsed.tools : null);
    const payload = { model: parsed.model || MODEL_ID, messages: messages, stream: true };
    const data = JSON.stringify(payload);
    const url = new URL(UPSTREAM);
    const options = {
      hostname: url.hostname, port: 443, path: url.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN, 'Accept': 'text/event-stream', 'Content-Length': Buffer.byteLength(data) },
    };
    const upstream = https.request(options, (upRes) => {
      if (!useTools) { streamStrip(upRes, res); return; }
      let buf = '';
      upRes.on('data', (chunk) => { buf += chunk.toString(); });
      upRes.on('end', () => {
        const { content } = extractContentAndReasoning(buf);
        const tcs = parseToolCalls(content);
        if (tcs.length > 0) {
          const callIds = tcs.map(() => 'call_' + crypto.randomBytes(8).toString('hex'));
          const argsStrs = tcs.map(tc => typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}));
          if (streamRequested) {
            setCors(res);
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
            const initialCalls = tcs.map((tc, i) => ({ index: i, id: callIds[i], type: 'function', function: { name: tc.name, arguments: '' } }));
            res.write('data: ' + JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: initialCalls }, finish_reason: null }] }) + '\n\n');
            for (let i = 0; i < tcs.length; i++) {
              res.write('data: ' + JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: argsStrs[i] } }] }, finish_reason: null }] }) + '\n\n');
            }
            res.write('data: ' + JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n');
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            setCors(res);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            const toolCalls = tcs.map((tc, i) => ({ id: callIds[i], type: 'function', function: { name: tc.name, arguments: argsStrs[i] } }));
            res.end(JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: toolCalls }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
          }
          return;
        }
        if (streamRequested) {
          setCors(res);
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
          res.write('data: ' + JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, delta: { role: 'assistant', content: content }, finish_reason: null }] }) + '\n\n');
          res.write('data: ' + JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          setCors(res);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'chatcmpl-proxy', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: MODEL_ID, choices: [{ index: 0, message: { role: 'assistant', content: content }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
        }
      });
    });
    upstream.on('error', (e) => { res.writeHead(502, { 'Content-Type': 'application/json' }); setCors(res); res.end(JSON.stringify({ error: { message: String(e) } })); });
    upstream.write(data);
    upstream.end();
    } catch (e) {
      console.error('PROXYCHAT ERR', e);
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); setCors(res); }
      try { res.end(JSON.stringify({ error: { message: String(e) } })); } catch (x) {}
    }
  });
}

const server = http.createServer((req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const p = req.url.split('?')[0];
  if (req.method === 'GET' && (p === '/v1/models' || p === '/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL_ID, object: 'model', created: 0, owned_by: 'aura' }] }));
    return;
  }
  if (req.method === 'GET' && (p === '/v1' || p === '/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (req.method === 'POST' && (p === '/v1/chat/completions' || p === '/chat/completions' || p === '/api/chat')) {
    proxyChat(req, res);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

process.on('uncaughtException', (e) => { console.error('UNCAUGHT', e); });
process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e); });

server.listen(PORT, '127.0.0.1', () => {
  console.log('Aura proxy listening on http://127.0.0.1:' + PORT + '/v1');
});
