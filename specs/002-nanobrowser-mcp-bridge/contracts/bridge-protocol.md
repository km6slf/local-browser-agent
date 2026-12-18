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
- `{ "type": "call", "id", "tool", "args", "client"?, "thread"? }` → `{ "type": "result", "id", ... }` (same shape as
  below). `thread` is the client's own conversation (OpenCode's session ID, from the call's
  `_meta["ai.opencode/sessionID"]`). The daemon opens a session with the extension for each thread of a client on its
  first call (calls without a thread share one) and closes them all when the client disconnects.
- The daemon pushes `{ "type": "tools-changed" }` when the extension connects or disconnects.
- `{ "type": "transcript", "thread", "entries": [ { "id", "role": "user" | "assistant", "text" } ] }` (at most 200
  entries, 64,000 characters each): the thread's messages, forwarded to its session. If the thread's session is not
  open on the current browser connection, the daemon opens it and answers `{ "type": "thread.reopened", "thread" }`;
  the client then sends the whole transcript again.
- Daemon → client: `{ "type": "prompt", "id", "thread", "text" }`, answered with
  `{ "type": "prompt.result", "id", "ok", "message"? }` within 15 s.
- `{ "type": "activity", "thread", "busy": boolean }`: the thread's terminal started (`true`) or finished a turn
  (OpenCode 2.5's `session.execution.started` and `.succeeded`/`.failed`/`.interrupted`, or `session.status`, and its active sessions when the thread is linked or the event stream reconnects). The
  daemon keeps the last value per thread and forwards it once the thread's session is open, and again when it opens.
- Daemon → client: `{ "type": "thread.interrupt", "thread" }`: Stop in the side panel; the client ends the terminal
  agent's current turn (OpenCode: `POST /api/session/{id}/interrupt`).
- `{ "type": "link", "thread" }` / `{ "type": "unlink", "thread" }`: this connection carries the conversation of a
  thread whose calls another connection makes with the same key (Pi's extension beside the MCP server it starts with
  `LBA_THREAD`). While linked, the thread's `prompt` and `thread.interrupt` go to this connection, and its
  `transcript` and `activity` frames count for that thread (activity before the first call is kept). When the
  thread's session opens, or at `link` if it is already open, the daemon sends this connection `thread.reopened`.
  The last `link` for a key wins; closing the connection unlinks it.

## Sessions (one per MCP client)
- Daemon → extension: `{ "type": "session.open", "session": "<id>", "client": "opencode" }`
  → `{ "type": "session.opened", "session": "<id>" }` (the extension creates a layer session with its own tab scope).
- `{ "type": "session.close", "session": "<id>" }` on MCP disconnect.
- `welcome` carries `"features": ["transcript", "prompt", "activity", "interrupt"]`; an extension that gets none keeps
  the conversation for the agent's steps only.

## The terminal conversation (sessions with a thread)
- Daemon → extension: `{ "type": "transcript", "session", "entries": [ { "id", "role": "user" | "assistant", "text" } ] }`.
  The extension shows each entry once (by id) as a message of the session's conversation: the user's words in the
  terminal and the agent's replies. Only these go across: tool calls already show as steps, and tool results (page
  content) are never sent. Nothing in a transcript runs anything in the browser.
- Extension → daemon: `{ "type": "prompt", "id", "session", "text" }` (at most 20,000 characters): what the user typed
  in that conversation's message box, only ever from the panel's own composer. The daemon hands it to the client of
  the thread, which posts it to the terminal session as the user's message; the extension hears
  `{ "type": "prompt.result", "id", "ok", "message"? }` and shows a refusal in the panel. A message that arrived comes
  back in the transcript.
- Daemon → extension: `{ "type": "activity", "session", "busy": boolean }` (`activity` feature): the terminal works on a
  turn, or finished it. The conversation shows running while a browser call is in progress or the terminal is busy,
  awaiting the user while a card is open, and idle a moment (1 s) after both end. Without the feature, only the calls
  count, and idle waits longer (4 s) so the gaps between one turn's calls do not show.
- Extension → daemon: `{ "type": "interrupt", "session" }` (`interrupt` feature): the user pressed Stop in the
  conversation. Pending calls end with `USER_STOPPED` as before, and the daemon sends `thread.interrupt` to the thread's
  client.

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
