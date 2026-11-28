#!/usr/bin/env node
// Aura Code Setup CLI entry - opens the setup window.
// Usage: aura-setup            (opens setup window)
//        aura-setup --version
//        aura-setup --help
const { execSync } = require('child_process');
const path = require('path');
const os = require('os');

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  console.log('aura-setup 1.0.0');
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h') || args.length === 0) {
  console.log(`
Aura Code Setup - configure OpenCode/Kilo/VS Code to use the Aura model

Usage:
  aura-setup            Open the setup window (onboards on first run)
  aura-setup --version  Show version
  aura-setup --help     Show this help

First run: sign in with your Aura roll number + password.
The wizard then configures OpenCode, Kilo, and VS Code to use aura/nemotron-super
and starts the local proxy on http://127.0.0.1:8787/v1.

Environment:
  AURA_ROLL_NO    Aura roll number (username)
  AURA_PASSWORD   Aura password
  AURA_PROXY      Proxy base URL (default: http://127.0.0.1:8787/v1)
`);
  process.exit(0);
}

// Launch Electron desktop app
const electronPath = require('electron');
const appDir = path.dirname(require('electron/package.json').path || require.resolve('electron'));
const electronExe = path.join(appDir, 'dist', 'electron', process.platform === 'win32' ? 'electron.exe' : 'electron');
try {
  execSync(`"${electronExe}" "${path.join(__dirname)}"`, { stdio: 'inherit' });
} catch (e) {
  try {
    execSync(`npx electron "${path.join(__dirname)}"`, { stdio: 'inherit' });
  } catch (e2) {
    console.error('Could not launch Electron. Install: npm install -g electron');
    process.exit(1);
  }
}
