# Data Model: MCP bridge

## Pairing
- In the extension (`chrome.storage.local`, fork): `{ enabled: boolean (default false); token: string (32 random
  bytes, base64url); createdAt; daemonPort: number (default 47811) }`.
- In the daemon (per-user file, user-only permissions): `{ token; extensionId; browser: "chrome" | "edge";
  pairedAt }`. One entry per paired browser profile.

## BridgeConnection (daemon, in memory)
`{ extensionId; browser; version; connectedAt; lastPongAt; state: "connected" | "closing" }`.

## ClientSession (daemon and extension)
`{ id; client: string /* from MCP initialize, e.g. "opencode" */; layerSessionId; tabScope: number[]; openedAt }`.
The extension shows it in the side panel; closing the MCP connection closes it.

## BridgeCall
`{ id; sessionId; tool; args; startedAt; deadlineMs; state: "running" | "awaiting_user" | "done";
outcome?: { ok; errorCode?; user?: "approved" | "declined" | "did_it" | "stopped" }; ms? }`.
Logged by the daemon (arguments of `type`/`set`/`fill_form` masked) and shown as steps in the side panel.

## Install record (this repo)
`{ version; nanobrowserPath; nanobrowserSha256; opencodeConfigBackup?: string; profileDir; installedAt }`, used by
`status`, `doctor` and `uninstall`.
