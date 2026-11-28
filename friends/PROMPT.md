# Prompt to give to OpenCode (for friends)

Paste this into OpenCode:

---

Set up the Aura AI proxy for me so I can use the Aura model in OpenCode. Do the following:

1. Prompt the user for their own Aura roll number (username) and password, then:
   POST https://api.aura.adityauniversity.in/api/login with JSON body {"roll_no":"<their roll_no>","password":"<their password>"}.
   Extract the `token` from the response. Each user uses their own credentials — do not hardcode any account.

2. Create folder `%USERPROFILE%\aura-proxy` and write `server.js` there: an OpenAI-compatible proxy listening on 127.0.0.1:8787 that forwards to https://api.aura.adityauniversity.in/api/chat using the token from step 1 (Bearer auth). It must strip reasoning deltas from SSE streams (only forward content) and buffer non-stream requests, returning only final content. Expose /v1/chat/completions and /v1/models (model id nemotron-super).

3. Update `%USERPROFILE%\.config\opencode\opencode.json`: add provider "aura" with npm "@ai-sdk/openai-compatible", baseURL "http://127.0.0.1:8787/v1", apiKey "aura-proxy", model "nemotron-super" (id nemotron-super, name "Aura Nemotron Super"). Preserve existing config.

4. Create a VBS at `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\aura-proxy.vbs` that runs `C:\Program Files\nodejs\node.exe "%USERPROFILE%\aura-proxy\server.js"` hidden (window style 0) so the proxy auto-starts on login.

5. Start the proxy now.

6. Verify with: `opencode run -m aura/nemotron-super "Reply with exactly: SETUP_OK"` and show the output.

Use Node.js for the proxy. Do not modify anything else.
---
