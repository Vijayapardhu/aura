#!/usr/bin/env node
// Aura Code — coding agent CLI for the Aura model (nemotron-super).
// Install: npm install -g aura-code   Run: auracode
// Terminal UI styled like OpenCode's desktop app.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const readline = require('readline');

const PROXY_URL = process.env.AURA_PROXY || 'http://127.0.0.1:8787/v1';
const MODEL = process.env.AURA_MODEL || 'nemotron-super';
const CONFIG_DIR = path.join(os.homedir(), '.aura-config');
const TOKEN_FILE = path.join(CONFIG_DIR, 'token.json');
const TRANSCRIPT_FILE = path.join(CONFIG_DIR, 'transcript.json');
const VERSION = '1.0.0';

const C_RESET = '\x1b[0m';
const C_BOLD = '\x1b[1m';
const C_DIM = '\x1b[2m';
const C_CYAN = '\x1b[36m';
const C_MAGENTA = '\x1b[35m';
const C_GREEN = '\x1b[32m';
const C_YELLOW = '\x1b[33m';
const C_RED = '\x1b[31m';
const C_BLUE = '\x1b[34m';
const C_WHITE = '\x1b[37m';

const PROXY_TEMPLATE_PATH = path.join(__dirname, 'lib', 'proxy-template.js');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });

let screen = { rows: 24, cols: 80 };
try { screen = { rows: process.stdout.rows || 24, cols: process.stdout.columns || 80 }; } catch (e) {}
process.stdout.on('resize', () => { screen = { rows: process.stdout.rows || 24, cols: process.stdout.columns || 80 }; });

// ---------- helpers ----------
function ensureConfigDir() { fs.mkdirSync(CONFIG_DIR, { recursive: true }); }
function readStoredToken() { try { return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).token || null; } catch (e) { return null; } }
function writeStoredToken(token, user) { ensureConfigDir(); fs.writeFileSync(TOKEN_FILE, JSON.stringify({ token, user, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 }); }

// ---------- conversation persistence ----------
function loadTranscript() {
  try {
    const data = JSON.parse(fs.readFileSync(TRANSCRIPT_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (e) { return []; }
}

function saveTranscript() {
  try {
    ensureConfigDir();
    fs.writeFileSync(TRANSCRIPT_FILE, JSON.stringify(transcript, null, 2), { mode: 0o600 });
  } catch (e) { /* best effort */ }
}

async function ask(promptText) {
  return new Promise((resolve) => rl.question(promptText, resolve));
}

function clear() { process.stdout.write('\x1b[2J\x1b[H'); }
function cursor(r, c) { process.stdout.write(`\x1b[${r};${c}H`); }
function clearLine() { process.stdout.write('\x1b[2K'); }
function hideCursor() { process.stdout.write('\x1b[?25l'); }
function showCursor() { process.stdout.write('\x1b[?25h'); }

function wrap(text, width) {
  const words = text.split(/\s+/);
  const lines = []; let cur = '';
  for (const w of words) {
    if ((cur + (cur ? ' ' : '') + w).length > width) { if (cur) lines.push(cur); cur = w; }
    else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

// ---------- OpenCode-style ASCII logo ----------
const AURA_LOGO = [
  '   ███╗   ███╗ ██████╗ ███████╗███████╗██████╗  ██████╗████████╗██╗ ██████╗',
  '   ████╗ ████║██╔══██╗██╔════╝██╔════╝██╔══██╗██╔════╝╚══██╔══╝██║██╔═══██╗',
  '   ██╔████╔██║███████║█████╗  ███████╗██████╔╝██║        ██║   ██║██║   ██║',
  '   ██║╚██╔╝██║██╔══██║██╔══╝  ╚════██║██╔═══╝ ██║        ██║   ██║██║   ██║',
  '   ██║ ╚═╝ ██║██║  ██║███████╗███████║██║     ╚██████╗   ██║   ██║╚██████╔╝',
  '   ╚═╝     ╚═╝╚═╝  ╚═╝╚══════╝╚══════╝╚═╝     ╚═════╝   ╚═╝   ╚═╝ ╚═════╝ ',
];

// ---------- proxy template ----------
function loadProxyTemplate() {
  try { return fs.readFileSync(PROXY_TEMPLATE_PATH, 'utf8'); } catch (e) { return null; }
}

// ---------- login ----------
async function loginUser() {
  clear(); hideCursor();
  console.log(`${C_BOLD}${C_MAGENTA}Aura Code${C_RESET}`);
  console.log(`${C_DIM}Sign in to your Aura account${C_RESET}\n`);
  const rollNo = process.env.AURA_ROLL_NO || (await ask('Aura roll number (username): ')).trim();
  if (!rollNo) { showCursor(); throw new Error('Roll number is required'); }
  const password = process.env.AURA_PASSWORD || (await ask('Aura password: ')).trim();
  showCursor();
  if (!password) throw new Error('Password is required');

  console.log(`${C_DIM}Logging in to Aura...${C_RESET}`);
  const res = await fetch('https://api.aura.adityauniversity.in/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roll_no: rollNo, password }),
  });
  let data = null;
  try { data = await res.json(); } catch (e) { throw new Error(`Login failed (HTTP ${res.status})`); }
  if (!res.ok || !data.token) {
    throw new Error(`Login failed (HTTP ${res.status}): ${data.error || 'invalid credentials'}`);
  }
  console.log(`${C_GREEN}Logged in as ${data.user.name} (${data.user.roll_no})${C_RESET}\n`);
  writeStoredToken(data.token, { roll_no: data.user.roll_no, name: data.user.name, role: data.user.role });
  return data.token;
}

async function getToken() {
  let token = readStoredToken();
  if (token) return token;
  return await loginUser();
}

// ---------- proxy ----------
async function isProxyUp() {
  try { const r = await fetch(PROXY_URL + '/models'); return r.ok; } catch (e) { return false; }
}

async function ensureProxy() {
  if (await isProxyUp()) return true;
  const token = await getToken();
  const serverCode = loadProxyTemplate();
  if (!serverCode) { console.error('Could not load proxy template.'); return false; }
  try { eval(serverCode.replace('__AURA_TOKEN__', token)); } catch (e) { console.error('Proxy eval error:', e.message); return false; }
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await isProxyUp()) return true;
  }
  console.error('Proxy did not start.');
  return false;
}

// ---------- tools ----------
const toolSchemas = [
  { type: 'function', function: { name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write', description: 'Write content to a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'edit', description: 'Replace oldString with newString.', parameters: { type: 'object', properties: { path: { type: 'string' }, oldString: { type: 'string' }, newString: { type: 'string' } }, required: ['path', 'oldString', 'newString'] } } },
  { type: 'function', function: { name: 'bash', description: 'Run a shell command.', parameters: { type: 'object', properties: { command: { type: 'string' }, workdir: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'glob', description: 'Find files by glob.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'grep', description: 'Search file contents.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, include: { type: 'string' } }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'list_dir', description: 'List directory.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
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
  try { const out = execSync(command, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000 }); return out || '(no output)'; }
  catch (e) { return `Exit ${e.status}\n${e.stdout || ''}\n${e.stderr || ''}`; }
}
function walkDir(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name === 'node_modules' || entry.name === '.git') continue; walkDir(full, out); }
    else out.push(full);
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
    try { const lines = fs.readFileSync(f, 'utf8').split('\n'); lines.forEach((l, i) => { if (re.test(l)) results.push(`${f}:${i + 1}: ${l}`); }); } catch (e) {}
  }
  return results.slice(0, 200).join('\n') || '(no matches)';
}
function toolListDir({ path: p }) {
  const full = path.resolve(p || '.');
  return fs.readdirSync(full, { withFileTypes: true }).map(e => (e.isDirectory() ? e.name + '/' : e.name)).join('\n');
}
const executors = { read: toolRead, write: toolWrite, edit: toolEdit, bash: toolBash, glob: toolGlob, grep: toolGrep, list_dir: toolListDir };

// ---------- model ----------
async function callModel(messages) {
  const res = await fetch(PROXY_URL + '/chat/completions', {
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

// ---------- chat state ----------
const messages = [{ role: 'system', content: 'You are a coding agent. Use tools to accomplish tasks. Work in the current directory. ALWAYS remember and reference previous messages in this conversation - maintain full context across turns. Do not forget earlier parts of the conversation.' }];
const transcript = []; // {role, content, toolCalls?}

function addMessage(role, content, toolCalls) { transcript.push({ role, content, toolCalls }); }

// ---------- rendering ----------
function titlecase(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function renderModelLine() {
  // OpenCode format: "Build · Aura Nemotron Super aura · high"
  return `${C_BOLD}${C_CYAN}Build${C_RESET} ${C_DIM}·${C_RESET} ${C_MAGENTA}Aura Nemotron Super${C_RESET} ${C_DIM}aura · high${C_RESET}`;
}

function renderFooter() {
  return `${C_DIM}~ · master${C_RESET}   ${C_DIM}shift+tab agents   ctrl+p commands${C_RESET}`;
}

function renderHeader() {
  const lines = [];
  for (const logoLine of AURA_LOGO) {
    lines.push(`${C_MAGENTA}${logoLine}${C_RESET}`);
  }
  lines.push('');
  lines.push(renderModelLine());
  lines.push(renderFooter());
  return lines.join('\n');
}

function renderTranscript(viewFrom) {
  const out = [];
  const start = Math.max(0, viewFrom);
  const avail = screen.rows - 10; // header + gaps + input
  const shown = [];
  let used = 0;
  for (let i = transcript.length - 1; i >= 0; i--) {
    const m = transcript[i];
    let lines = 1;
    if (m.role === 'user' || m.role === 'assistant') lines = 1 + Math.ceil((m.content || '').length / Math.max(1, screen.cols - 8));
    if (m.toolCalls) lines += m.toolCalls.length;
    lines += 1; // blank
    if (used + lines > avail) break;
    used += lines;
    shown.unshift(m);
  }
  for (const m of shown) {
    if (m.role === 'user') {
      out.push(`${C_BOLD}${C_BLUE}you${C_RESET}`);
      for (const l of wrap(m.content, screen.cols - 8)) out.push(`  ${l}`);
    } else if (m.role === 'assistant') {
      out.push(`${C_BOLD}${C_GREEN}aura${C_RESET}`);
      for (const l of wrap(m.content, screen.cols - 8)) out.push(`  ${l}`);
      if (m.toolCalls) {
        for (const tc of m.toolCalls) {
          out.push(`  ${C_DIM}→ ${tc.function.name}(${JSON.stringify(tc.function.arguments || {}).slice(0, 60)})${C_RESET}`);
        }
      }
    } else if (m.role === 'tool') {
      out.push(`  ${C_DIM}↳ ${String(m.content).slice(0, 200)}${C_RESET}`);
    }
    out.push('');
  }
  return out.join('\n');
}

// ---------- agent ----------
const PLAIN = process.argv.includes('--auto');

async function runAgent(userMessage) {
  addMessage('user', userMessage);
  saveTranscript();
  let turns = 0;
  let finalContent = '';
  if (!PLAIN) {
    clear();
    console.log(renderHeader());
    console.log('');
    console.log(renderTranscript(0));
    process.stdout.write(`${C_CYAN}➜${C_RESET} `);
  }
  while (turns < 50) {
    turns++;
    // Pass ALL messages like OpenCode does (aisdk.ts passes request.messages directly without trimming)
    const fullMessages = [...messages, ...transcript.map(m => ({ role: m.role, content: m.content, tool_calls: m.toolCalls }))];
    const { content, toolCalls } = await callModel(fullMessages);
    finalContent = content;
    if (toolCalls.length > 0) {
      addMessage('assistant', content, toolCalls);
      saveTranscript();
      if (!PLAIN) {
        clear();
        console.log(renderHeader());
        console.log('');
        console.log(renderTranscript(0));
        process.stdout.write(`${C_CYAN}➜${C_RESET} `);
      }
      for (const tc of toolCalls) {
        let args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) { args = {}; }
        const name = tc.function.name;
        let result;
        try {
          if (!executors[name]) throw new Error(`Unknown tool: ${name}`);
          result = executors[name](args);
        } catch (e) { result = `Error: ${e.message}`; }
        if (PLAIN) console.log(`${C_DIM}→ ${name}(${JSON.stringify(args).slice(0, 80)})${C_RESET}`);
        addMessage('tool', String(result));
        saveTranscript();
        if (!PLAIN) {
          clear();
          console.log(renderHeader());
          console.log('');
          console.log(renderTranscript(0));
          process.stdout.write(`${C_CYAN}➜${C_RESET} `);
        }
      }
    } else {
      addMessage('assistant', content);
      saveTranscript();
      if (!PLAIN) {
        clear();
        console.log(renderHeader());
        console.log('');
        console.log(renderTranscript(0));
        process.stdout.write(`${C_CYAN}➜${C_RESET} `);
      }
      break;
    }
  }
  if (PLAIN && finalContent) console.log(finalContent);
}

// ---------- CLI ----------
function showHelp() {
  clear();
  console.log(`
${C_CYAN}${C_BOLD}Aura Code${C_RESET} - coding agent for the Aura model (nemotron-super)

Usage:
  ${C_BOLD}auracode${C_RESET}                      Start interactive coding agent (prompts login on first run)
  ${C_BOLD}auracode --auto "prompt"${C_RESET}      Single-shot non-interactive run (set AURA_ROLL_NO/AURA_PASSWORD)
  ${C_BOLD}auracode login${C_RESET}                (Re)login to your Aura account
  ${C_BOLD}auracode config${C_RESET}               Show stored configuration
  ${C_BOLD}auracode --version, -v${C_RESET}        Show version
  ${C_BOLD}auracode --help, -h${C_RESET}           Show this help

Examples:
  ${C_DIM}auracode --auto "Create a file hello.txt containing hi"${C_RESET}
  ${C_DIM}auracode --auto "Read package.json and list dependencies"${C_RESET}
  ${C_DIM}auracode${C_RESET}                      # interactive REPL

Environment:
  ${C_DIM}AURA_ROLL_NO${C_RESET}   Aura roll number (username) for non-interactive login
  ${C_DIM}AURA_PASSWORD${C_RESET}   Aura password for non-interactive login
  ${C_DIM}AURA_PROXY${C_RESET}      Proxy base URL (default: http://127.0.0.1:8787/v1)
  ${C_DIM}AURA_MODEL${C_RESET}      Model id (default: nemotron-super)

The proxy starts automatically on first use. Token is stored in ~/.aura-config/token.json.
`);
}

async function main() {
  const args = process.argv.slice(2);
  const auto = args.includes('--auto');
  const loginCmd = args.includes('login');
  const configCmd = args.includes('config');
  const versionFlag = args.includes('--version') || args.includes('-v');
  const helpFlag = args.includes('--help') || args.includes('-h');

  if (versionFlag) { console.log(`aura-code ${VERSION}`); return; }
  if (helpFlag) { showHelp(); return; }

  if (loginCmd) { await loginUser(); return; }
  if (configCmd) {
    const token = readStoredToken();
    console.log(JSON.stringify({ proxy: PROXY_URL, model: MODEL, token: token ? token.slice(0, 12) + '...' : '(none)', tokenFile: TOKEN_FILE }, null, 2));
    return;
  }

  const ok = await ensureProxy();
  if (!ok) { console.error('Proxy unavailable.'); process.exit(1); }
  // Load persisted conversation history so context carries across --auto runs
  transcript.push(...loadTranscript());

  const msgArgs = args.filter(a => a !== '--auto');
  const msg = msgArgs.join(' ');

  if (!msg) {
    hideCursor();
    clear();
    console.log(renderHeader());
    console.log('');
    console.log(renderTranscript(0));
    process.stdout.write(`${C_CYAN}➜${C_RESET} `);
    const handleInput = async (input) => {
      if (!input.trim()) { process.stdout.write(`${C_CYAN}➜${C_RESET} `); return; }
      if (input.trim() === 'exit' || input.trim() === 'quit') { showCursor(); clear(); console.log('Goodbye.'); rl.close(); process.exit(0); }
      await runAgent(input);
      process.stdout.write(`${C_CYAN}➜${C_RESET} `);
    };
    rl.on('line', handleInput);
  } else {
    await runAgent(msg).catch((e) => { showCursor(); console.error(e); process.exit(1); });
  }
}

main().catch((e) => { showCursor(); console.error(e); process.exit(1); });
