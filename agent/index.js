#!/usr/bin/env node
// Aura Code - branded OpenCode coding agent using the Aura model.
// On first run it shows an Aura login screen; after login it starts a local
// OpenAI-compatible proxy to https://api.aura.adityauniversity.in/api/chat
// and runs an interactive coding-agent loop with tools (read/write/edit/bash/glob/grep/list_dir).
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const PROXY = process.env.AURA_PROXY || 'http://127.0.0.1:8787/v1';
const MODEL = process.env.AURA_MODEL || 'nemotron-super';
const AUTO = process.argv.includes('--auto');
const LOGIN_CONFIG = path.join(require('os').homedir(), '.aura-config', 'token.json');

// SEA asset support (embedded server-template.js)
let getAsset = null;
try { getAsset = require('node:sea').getAsset; } catch (e) { getAsset = null; }

function readStoredToken() {
  try {
    const j = JSON.parse(fs.readFileSync(LOGIN_CONFIG, 'utf8'));
    return j.token || null;
  } catch (e) { return null; }
}

function writeStoredToken(token, user) {
  const dir = path.dirname(LOGIN_CONFIG);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(LOGIN_CONFIG, JSON.stringify({ token, user, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
}

async function loginUser() {
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

  const rollNo = process.env.AURA_ROLL_NO || (await ask('Aura roll number (username): ')).trim();
  if (!rollNo) { rl.close(); throw new Error('Roll number is required'); }
  const password = process.env.AURA_PASSWORD || (await ask('Aura password: ')).trim();
  rl.close();
  if (!password) throw new Error('Password is required');

  console.log('\nLogging in to Aura...');
  const res = await fetch('https://api.aura.adityauniversity.in/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roll_no: rollNo, password }),
  });
  let data = null;
  try { data = await res.json(); } catch (e) { throw new Error(`Login failed (HTTP ${res.status})`); }
  if (!res.ok || !data.token) {
    throw new Error(`Login failed (HTTP ${res.status}): ${data.error || 'invalid credentials'}`);
  }
  console.log(`Logged in as ${data.user.name} (${data.user.roll_no})\n`);
  writeStoredToken(data.token, { roll_no: data.user.roll_no, name: data.user.name, role: data.user.role });
  return data.token;
}

async function getToken() {
  let token = readStoredToken();
  if (token) return token;
  // no stored token: prompt for login
  token = await loginUser();
  return token;
}

function loadServerTemplate() {
  if (getAsset) {
    try { return getAsset('server-template.js', 'utf8'); } catch (e) {}
  }
  const candidates = [
    path.join(path.dirname(process.execPath), 'server-template.js'),
    path.join(__dirname, 'server-template.js'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8'); } catch (e) {}
  }
  return null;
}

async function ensureProxy() {
  // check if already up
  try {
    const r = await fetch(PROXY + '/models');
    if (r.ok) return true;
  } catch (e) {}

  const token = await getToken();
  const os = require('os');
  const proxyDir = path.join(os.homedir(), 'aura-proxy');
  fs.mkdirSync(proxyDir, { recursive: true });
  const serverPath = path.join(proxyDir, 'server.js');

  const template = loadServerTemplate();
  if (!template) { console.error('Could not find server template.'); return false; }
  const serverCode = template.replace('__AURA_TOKEN__', token);
  fs.writeFileSync(serverPath, serverCode, 'utf8');

  // Start proxy in-process (eval) so single exe is self-contained
  try { eval(serverCode); } catch (e) { console.error('Proxy eval error:', e.message); return false; }

  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 250));
    try {
      const rr = await fetch(PROXY + '/models');
      if (rr.ok) return true;
    } catch (e) {}
  }
  console.error('Proxy did not start. Run: aura-code.exe --start-proxy');
  return false;
}

const toolSchemas = [
  { type: 'function', function: { name: 'read', description: 'Read a file. Returns numbered lines.', parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write', description: 'Write content to a file (creates dirs).', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'edit', description: 'Replace oldString with newString in a file (must match exactly once).', parameters: { type: 'object', properties: { path: { type: 'string' }, oldString: { type: 'string' }, newString: { type: 'string' } }, required: ['path', 'oldString', 'newString'] } } },
  { type: 'function', function: { name: 'bash', description: 'Run a shell command. Returns stdout/stderr.', parameters: { type: 'object', properties: { command: { type: 'string' }, workdir: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'glob', description: 'Find files by glob pattern.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'grep', description: 'Search file contents by regex.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, include: { type: 'string' } }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'list_dir', description: 'List directory entries.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
];

function toolRead({ path: p, offset, limit }) {
  const full = path.resolve(p);
  const lines = fs.readFileSync(full, 'utf8').split('\n');
  const start = (offset || 1) - 1;
  const end = limit ? start + limit : lines.length;
  return lines.slice(start, end).map((l, i) => `${start + i + 1}: ${l}`).join('\n');
}
function toolWrite({ path: p, content }) {
  const full = path.resolve(p);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return `Wrote ${full}`;
}
function toolEdit({ path: p, oldString, newString }) {
  const full = path.resolve(p);
  const src = fs.readFileSync(full, 'utf8');
  const count = src.split(oldString).length - 1;
  if (count !== 1) return `Error: oldString matches ${count} times (expected 1)`;
  fs.writeFileSync(full, src.replace(oldString, newString), 'utf8');
  return `Edited ${full}`;
}
function toolBash({ command, workdir }) {
  const cwd = workdir ? path.resolve(workdir) : process.cwd();
  try {
    const out = execSync(command, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000 });
    return out || '(no output)';
  } catch (e) { return `Exit ${e.status}\n${e.stdout || ''}\n${e.stderr || ''}`; }
}
function walkDir(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name === 'node_modules' || entry.name === '.git') continue; walkDir(full, out); }
    else { out.push(full); }
  }
}
function toolGlob({ pattern, path: p }) {
  const base = p ? path.resolve(p) : process.cwd();
  const all = []; walkDir(base, all);
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*').replace(/\*/g, '[^/\\\\]*') + '$');
  const rel = all.map(f => path.relative(base, f).replace(/\\/g, '/'));
  return rel.filter(f => re.test(f)).join('\n') || '(no matches)';
}
function toolGrep({ pattern, path: p, include }) {
  const base = p ? path.resolve(p) : process.cwd();
  const all = []; walkDir(base, all);
  const re = new RegExp(pattern);
  const results = [];
  for (const f of all) {
    if (include && !f.endsWith(include.replace('*', ''))) continue;
    try {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => { if (re.test(l)) results.push(`${f}:${i + 1}: ${l}`); });
    } catch (e) {}
  }
  return results.slice(0, 200).join('\n') || '(no matches)';
}
function toolListDir({ path: p }) {
  const full = path.resolve(p || '.');
  return fs.readdirSync(full, { withFileTypes: true }).map(e => (e.isDirectory() ? e.name + '/' : e.name)).join('\n');
}
const executors = { read: toolRead, write: toolWrite, edit: toolEdit, bash: toolBash, glob: toolGlob, grep: toolGrep, list_dir: toolListDir };

async function callModel(messages) {
  const res = await fetch(PROXY + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages, tools: toolSchemas, stream: true }),
  });
  const text = await res.text();
  let content = '';
  const toolCalls = []; const toolCallAcc = {};
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (payload === '[DONE]') continue;
    try {
      const j = JSON.parse(payload);
      const d = j.choices && j.choices[0] && j.choices[0].delta;
      if (!d) continue;
      if (typeof d.content === 'string') content += d.content;
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          const idx = tc.index != null ? tc.index : 0;
          if (!toolCallAcc[idx]) toolCallAcc[idx] = { id: tc.id, type: 'function', function: { name: '', arguments: '' } };
          if (tc.id) toolCallAcc[idx].id = tc.id;
          if (tc.function) { if (tc.function.name) toolCallAcc[idx].function.name += tc.function.name; if (tc.function.arguments) toolCallAcc[idx].function.arguments += tc.function.arguments; }
        }
      }
    } catch (e) {}
  }
  for (const k of Object.keys(toolCallAcc)) toolCalls.push(toolCallAcc[k]);
  return { content, toolCalls };
}

async function runAgent(userMessage) {
  const messages = [
    { role: 'system', content: 'You are a coding agent. Use tools to accomplish tasks. Work in the current directory.' },
    { role: 'user', content: userMessage },
  ];
  let turns = 0;
  while (turns < 50) {
    turns++;
    const { content, toolCalls } = await callModel(messages);
    if (toolCalls.length > 0) {
      messages.push({ role: 'assistant', content: content || null, tool_calls: toolCalls });
      for (const tc of toolCalls) {
        let args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) { args = {}; }
        const name = tc.function.name;
        console.log(`\x1b[36m→ ${name}\x1b[0m ${JSON.stringify(args).slice(0, 120)}`);
        let result;
        try {
          if (!executors[name]) throw new Error(`Unknown tool: ${name}`);
          result = executors[name](args);
        } catch (e) { result = `Error: ${e.message}`; }
        console.log(`\x1b[90m${String(result).slice(0, 300)}\x1b[0m`);
        messages.push({ role: 'tool', tool_call_id: tc.id, name, content: String(result) });
      }
    } else {
      console.log('\n' + content);
      break;
    }
  }
}

(async () => {
  const ok = await ensureProxy();
  if (!ok) { console.error('Proxy unavailable.'); process.exit(1); }
  const args = process.argv.slice(2).filter(a => a !== '--auto' && a !== '--start-proxy');
  const msg = args.join(' ');
  if (!msg) {
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ask = () => rl.question('\n> ', async (q) => {
      if (!q.trim()) { ask(); return; }
      if (q.trim() === 'exit' || q.trim() === 'quit') { rl.close(); return; }
      await runAgent(q);
      ask();
    });
    console.log('Aura Code agent. Type your request, or "exit" to quit.\n');
    ask();
  } else {
    await runAgent(msg).catch(e => { console.error(e); process.exit(1); });
  }
})();
