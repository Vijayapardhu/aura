# Setup Aura proxy for a user with their own Aura account.
$ErrorActionPreference = "Stop"
$proxyDir = Join-Path $env:USERPROFILE "aura-proxy"
New-Item -ItemType Directory -Force -Path $proxyDir | Out-Null

# 1. Login with the user's own Aura account to get a fresh token
Write-Host "Aura proxy setup - please enter your Aura account credentials:"
$rollNo = Read-Host "Aura roll number (username)"
$password = Read-Host "Aura password" -AsSecureString
$password = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($password))
$loginBody = @{ roll_no = $rollNo; password = $password } | ConvertTo-Json
try {
  $resp = Invoke-RestMethod -Uri "https://api.aura.adityauniversity.in/api/login" -Method Post -ContentType "application/json" -Body $loginBody -ErrorAction Stop
} catch {
  throw "Aura login failed. Check your roll number and password."
}
$token = $resp.token
if (-not $token) { throw "Login failed - no token returned." }
Write-Host "Logged in successfully as $($resp.user.roll_no) ($($resp.user.name))"

# 2. Write proxy server.js (token injected via placeholder)
$serverJs = @'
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

function parseToolCalls(content) {
  const results = [];
  const matches = content.match(/\{[\s\S]*?"tool_call"[\s\S]*?\}/g);
  if (matches) {
    for (const m of matches) {
      try {
        const j = JSON.parse(m);
        const tc = j.tool_call || j;
        if (tc && tc.name) {
          results.push({ name: tc.name, arguments: tc.arguments || {} });
        }
      } catch (e) {}
    }
  }
  if (results.length === 0) {
    const m2 = content.match(/\{[\s\S]*?"name"\s*:\s*"([^"]+)"[\s\S]*?"arguments"\s*:\s*(\{[\s\S]*?\})[\s\S]*?\}/);
    if (m2) {
      try {
        results.push({ name: m2[1], arguments: JSON.parse(m2[2]) });
      } catch (e) {}
    }
  }
  return results;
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
            if (c.delta) {
              delete c.delta.reasoning;
              delete c.delta.reasoning_content;
            }
          }
        }
        res.write('data: ' + JSON.stringify(j) + '\n\n');
      } catch (e) {
        res.write(line + '\n');
      }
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
        } else {
          res.write('data: [DONE]\n\n');
        }
      } else {
        res.write(buf + '\n');
      }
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
      if (!useTools) {
        streamStrip(upRes, res);
        return;
      }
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
  const path = req.url.split('?')[0];
  if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL_ID, object: 'model', created: 0, owned_by: 'aura' }] }));
    return;
  }
  if (req.method === 'GET' && (path === '/v1' || path === '/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions' || path === '/api/chat')) {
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
'@
# Inject token
$serverJs = $serverJs -replace '__AURA_TOKEN__', $token
Set-Content -Path (Join-Path $proxyDir "server.js") -Value $serverJs -Encoding UTF8

# 3. OpenCode config
$ocDir = Join-Path $env:USERPROFILE ".config\opencode"
New-Item -ItemType Directory -Force -Path $ocDir | Out-Null
$configPath = Join-Path $ocDir "opencode.json"
if (Test-Path $configPath) {
  $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
} else {
  $cfg = [pscustomobject]@{ '$schema' = "https://opencode.ai/config.json" }
}
if (-not $cfg.provider) { $cfg | Add-Member -NotePropertyName provider -NotePropertyValue ([pscustomobject]@{}) }
$auraProvider = [pscustomobject]@{
  npm = "@ai-sdk/openai-compatible"
  options = [pscustomobject]@{ baseURL = "http://127.0.0.1:8787/v1"; apiKey = "aura-proxy" }
  models = [pscustomobject]@{ "nemotron-super" = [pscustomobject]@{ id = "nemotron-super"; name = "Aura Nemotron Super" } }
}
$cfg.provider | Add-Member -NotePropertyName aura -NotePropertyValue $auraProvider -Force
$cfg | ConvertTo-Json -Depth 20 | Set-Content -Path $configPath -Encoding UTF8

# 4. Locate node.exe
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw "Node.js not found in PATH. Install Node.js first." }
$node = $nodeCmd.Source

# 5. Startup VBS
$startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
New-Item -ItemType Directory -Force -Path $startup | Out-Null
$vbsPath = Join-Path $startup "aura-proxy.vbs"
$vbsLines = @(
  'Set WshShell = CreateObject("WScript.Shell")',
  ('WshShell.Run """' + $node + '"" """ + (Join-Path $proxyDir "server.js") + """", 0, False')
)
$vbsLines | Set-Content -Path $vbsPath -Encoding ASCII

# 6. Manual start helper
$startBat = Join-Path $proxyDir "start-proxy.bat"
"@echo off`r`n""$node"" ""$(Join-Path $proxyDir 'server.js')""" | Set-Content -Path $startBat -Encoding ASCII

# 7. Start proxy now
$existing = Get-NetTCPConnection -LocalPort 8787 -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess
if ($existing) { Stop-Process -Id $existing -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }
Start-Process -FilePath $node -ArgumentList (Join-Path $proxyDir "server.js") -WindowStyle Hidden

# 8. Verify
Start-Sleep -Seconds 3
try {
  $r = Invoke-WebRequest -Uri "http://127.0.0.1:8787/v1/models" -UseBasicParsing -TimeoutSec 5
  Write-Host "Proxy OK: $($r.Content)"
} catch {
  Write-Warning "Proxy did not respond yet. Run: $startBat"
}

Write-Host "Setup complete. Use in OpenCode: opencode run -m aura/nemotron-super ""hi"""
