# Contract: extension ⇄ daemon (WebSocket)

Draft, to be agreed on nanobrowser#381 before the fork's PR. JSON text frames, one object each, max 4 MiB.

## Connection
1. The extension opens `ws://127.0.0.1:<port>/bridge` (default port 47811).
2. The daemon checks `Origin` is `chrome-extension://<paired extension ID>`; otherwise it closes with 4403.
3. First frame from the extension, within 5 s:
   `{ "type": "hello", "protocol": 1, "token": "<pairing token>", "extensionVersion": "0.3.x", "browser": "chrome" | "edge", "tools": [ { "name", "description", "inputSchema" (JSON Schema), "readOnly": boolean } ] }`
   `tools` is what the bridge serves right now (phase 1: the read-only set), from the layer's catalogue
   (`argsJsonSchema`).
4. Daemon: `{ "type": "welcome", "protocol": 1 }`, or closes with 4401 (bad token) / 4426 (protocol mismatch).
5. Keepalive: either side sends `{ "type": "ping" }` every 20 s; the other answers `{ "type": "pong" }`.

## Port, binding and the client side (daemon-internal)
- The daemon listens on `127.0.0.1:47811` by default (`--port`). Binding another interface is an explicit opt-in
  (`--host`), logged as a warning, and still needs the tokens.
- Two paths on the same server:
  - `/bridge`: the extension. Requires `Origin: chrome-extension://<paired ID>` and the pairing token (above).
  - `/client`: MCP adapters on this machine. Requires **no** `Origin` header (browsers always send one, so web pages
    are refused) and `Authorization: Bearer <client token>` from the per-user file `client-token` (created by the
    daemon, user-only permissions).
- Pairing file `pairing.json` (per user): `{ "token", "extensionId" }`. Written by `local-browser-agent pair <token>
  [--extension-id <id>]`; if the ID is omitted, the first extension connection presenting the token pins it.

## Client ⇄ daemon (`/client`)
- `{ "type": "tools" }` → `{ "type": "tools", "connected": boolean, "tools": [...] }` (the extension's list, or empty).
- `{ "type": "call", "id", "tool", "args" }` → `{ "type": "result", "id", ... }` (same shape as below). The daemon
  opens a session with the extension for each client connection on its first call and closes it when the client
  disconnects.
- The daemon pushes `{ "type": "tools-changed" }` when the extension connects or disconnects.

## Sessions (one per MCP client)
- Daemon → extension: `{ "type": "session.open", "session": "<id>", "client": "opencode" }`
  → `{ "type": "session.opened", "session": "<id>" }` (the extension creates a layer session with its own tab scope).
- `{ "type": "session.close", "session": "<id>" }` on MCP disconnect.

## Calls
- Daemon → extension:
  `{ "type": "call", "id": "<n>", "session": "<id>", "tool": "<layer tool name>", "args": { … }, "deadlineMs": 30000 }`
- Daemon → extension: `{ "type": "cancel", "id": "<n>" }` when the client goes away; the extension aborts the call.
- Extension → daemon, exactly one per call:
  `{ "type": "result", "id": "<n>", "ok": true, "content": [ { "type": "text", "text": "<untrusted()-wrapped …>" } | { "type": "image", "data": "<base64>", "mimeType": "image/png" } ], "receipt": { … } }`
  or `{ "type": "result", "id": "<n>", "ok": false, "error": { "code": "<layer error code>", "message": "…" } }`
- While waiting for the user (approval card or user step) the extension may send
  `{ "type": "progress", "id": "<n>", "state": "awaiting_user", "card": "approve" | "user_step" }`.
- Outcomes from the user are results, not errors: `receipt.user = "approved" | "declined" | "did_it" | "stopped"`.

## Rules
- Tool names and argument schemas are the layer's catalogue (`TOOL_SPECS`), minus agent-only tools (`ask_user`).
  Read-only tools first (#381 phase 1); action tools only once the gate wiring exists (phase 2).
- Every text that contains page content is wrapped with the layer's `untrusted()`; masked fields stay masked.
- No `devtools`, page script (`eval`) or raw CDP over the bridge.
