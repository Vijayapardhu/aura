# Aura Code

Installable coding agent CLI for the **Aura model** (`nemotron-super`). Works like `npm install -g opencode`.

## Install

```bash
npm install -g aura-code
```

## Usage

```bash
# Interactive coding agent (prompts for Aura login on first run)
aura-code

# Single-shot non-interactive run
aura-code --auto "Create a file hello.txt containing hi"

# (Re)login to your Aura account
aura-code login

# Show stored configuration
aura-code config

aura-code --version
aura-code --help
```

## How it works

1. On first run you sign in with your **own Aura account** (roll number + password).
2. A local OpenAI-compatible proxy starts automatically on `http://127.0.0.1:8787/v1`, forwarding to `https://api.aura.adityauniversity.in/api/chat`.
3. Your token is stored in `~/.aura-config/token.json` (never shared).
4. The agent runs with built-in tools: `read`, `write`, `edit`, `bash`, `glob`, `grep`, `list_dir`.
5. Default model is `aura/nemotron-super`.

## Environment variables

| Var | Purpose | Default |
|-----|---------|---------|
| `AURA_ROLL_NO` | Aura roll number (username) for non-interactive login | — |
| `AURA_PASSWORD` | Aura password for non-interactive login | — |
| `AURA_PROXY` | Proxy base URL | `http://127.0.0.1:8787/v1` |
| `AURA_MODEL` | Model id | `nemotron-super` |

## Examples

```bash
aura-code --auto "Create a C++ snake game in a folder called snake_game"
aura-code --auto "Read package.json and list the dependencies"
aura-code --auto "Fix the bug in src/index.js"
```

Each user logs in with their own Aura account — no shared credentials.
