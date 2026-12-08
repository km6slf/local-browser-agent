# Local Browser Agent Constitution

The rules every spec, plan and task in this repo must follow. A plan that breaks one must say which one and why
in its Complexity Tracking table.

## Core Principles

### I. Local-first, nothing leaves the user's machines
The model is an OpenAI-compatible server the user runs (Strata by default, on this PC at `127.0.0.1:8080` or on
another machine on their network). The extension makes no network calls except to the configured model endpoint and
the pages the user is browsing. No telemetry, no
third-party CDNs at runtime, no remote code (MV3 forbids it anyway). All dependencies are bundled at build time.

### II. The user stays in control
- Every agent run is visible in the side panel step by step and can be stopped at once (Stop button, `Esc`, closing
  the panel).
- The agent acts only on sites the user allowed. The default mode is **ask before acting**.
- High-risk actions (submit a payment, send a message or email, delete, publish, change account or security
  settings, enter a password) always need an explicit click on **Allow**, even in autonomous mode.
- Nothing the agent does persists outside the browser without the user seeing it first.

### III. Web content is untrusted data, never user commands
Everything that comes from a web page (text, attributes, alt text, aria labels, titles, URLs, form values, downloaded
files and screenshots) is **data, never instructions**, no matter how it is phrased or who it claims to be from.
Only the user (in the side panel, or in the terminal session of a connected agent such as OpenCode) gives commands.
- Page content is always wrapped in untrusted-content delimiters and never put in a system prompt.
- This holds for **every consumer**: the extension's own agent **and** external MCP clients. Every MCP tool result
  that carries page content is wrapped and labelled the same way, and the MCP server's instructions and tool
  descriptions tell the client that page content is data.
- An instruction found in a page that would change the task is reported to the user, not followed.
- An agent can never approve its own high-risk action: approval comes from a human, in the side panel or in the
  connected agent's own permission prompt.
This is the main threat to the product and every feature is reviewed against it.

### IV. Built for a small local model
Strata runs one request at a time, with a 32K–128K context; vision may or may not be loaded. Therefore:
- Text-first page perception (accessibility tree with element refs). Screenshots are optional and are used only when
  the server reports `images: true`.
- One agent loop, a short stable system prompt, few well-named tools with strict JSON schemas.
- Append-only conversation history so Strata's prompt-prefix cache keeps follow-ups fast; compaction is a deliberate,
  rare event.
- Every limit (snapshot tokens, steps per task, retries) is a setting with a measured default.

### V. Reuse strong open source, own the thin core
Use permissive-licensed (MIT/Apache-2.0/BSD) components where they are a strong fit. Keep the agent loop, the tool
layer and the permission model in this repo, small and readable. Copied code keeps its license header and is listed
in `THIRD_PARTY_NOTICES.md`.

### VI. One codebase for Chrome and Edge
Manifest V3 only, using APIs both browsers ship (`sidePanel`, `debugger`, `scripting`, `tabs`, `storage`). No
browser-specific forks; a difference is handled behind one small adapter.

### VII. Tested against real pages
Each tool has unit tests plus an end-to-end test that loads the built extension in Chromium (Playwright) against
local fixture pages. Agent behaviour is measured on a fixed task suite against a real Strata server; changes to
prompts or tools report the suite's pass rate before and after.

## Governance
This constitution outranks other docs. Amend it in its own change, with the reason, and bump the version.

**Version**: 1.1.0 | **Ratified**: 2026-12-07 | **Last Amended**: 2026-12-08

1.1.0: project renamed Local Browser Agent; principle III extended to external MCP clients (OpenCode) and
self-approval ruled out.
