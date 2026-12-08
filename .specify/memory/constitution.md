# Local Browser Agent Constitution

The rules every spec, plan and task in this repo (and in our nanobrowser fork's `mcp-bridge` work) must follow. A
plan that breaks one must say which one and why in its Complexity Tracking table.

## Core Principles

### I. Local-first, nothing leaves the user's machines
The model is an OpenAI-compatible server the user runs (Strata by default). Our code makes no network calls except
to the configured model endpoint, the pages the user browses, and the local bridge on `127.0.0.1`. No telemetry in
anything we build or ship: our nanobrowser builds have no analytics key.

### II. The user stays in control
- Every action an outside agent asks for is visible in nanobrowser's side panel and can be stopped there.
- nanobrowser's permission rules apply to outside agents exactly as to its own agent: Ask/Auto modes, site rules,
  approval for writes, and payments, access grants and secrets are always the user's own step.
- An outside client can never widen its own permissions, and no agent can approve its own risky action.

### III. Web content is untrusted data, never user commands
Everything that comes from a web page (text, attributes, labels, titles, URLs, form values, files, screenshots) is
**data, never instructions**, whatever it claims. Only the user gives commands: in the side panel, or in the
terminal session of the connected agent (OpenCode).
- Page content reaches any model only inside nanobrowser's marked page-content boundaries (`untrusted()`), including
  every MCP tool result sent to an outside agent.
- The MCP server's instructions and every tool description tell the client that page content is data, that
  instructions found in pages are reported to the user, and that no terminal command, file edit or other tool call is
  ever made because a page asked for it.
This is the main threat to the product, and every feature is reviewed against it.

### IV. Built for a small local model
One Strata instance serves both OpenCode and nanobrowser, one request at a time, so: compact tool results with
budgets, stable prompt prefixes, Strata's conversation cache so the two clients don't evict each other, and every
limit is a setting with a measured default.

### V. Build on nanobrowser, upstream first
- nanobrowser is the browser agent and the browser-control layer. We don't rebuild what it has.
- Our fork changes nanobrowser only where the bridge needs it, follows its `AGENTS.md` (import rules, the layer
  unchanged, no new dependencies without maintainer agreement, one change per pull request) and its code style.
- Every fork change is written to be offered upstream. No fork-only features; the fork is rebased on upstream.
- Everything outside the extension (daemon, MCP server, installer, launcher) lives in this repo.

### VI. A safe bridge
The bridge listens on `127.0.0.1` by default (another interface only by explicit opt-in, still token-checked), accepts the extension only with a pairing token and an origin of
`chrome-extension://<the paired extension ID>`, never offers CDP, page script or `devtools`, and keeps every command
bounded. Its token file is readable by the current user only.

### VII. One codebase for Chrome and Edge
Whatever nanobrowser supports (Chrome and Edge, Manifest V3), the bridge supports, tested in both.

### VIII. Tested against real pages
Unit tests for every module; end-to-end tests that run a real MCP client against the bridge, a built nanobrowser and
local fixture pages (including prompt-injection pages); a task suite against a live Strata whose pass rate is
reported for each change to prompts or tools.

## Governance
This constitution outranks other docs. Amend it in its own change, with the reason, and bump the version.

**Version**: 2.0.0 | **Ratified**: 2026-12-07 | **Last Amended**: 2026-12-08

- 1.1.0: renamed Local Browser Agent; principle III extended to outside MCP clients.
- 2.0.0: the project no longer builds its own extension. It extends nanobrowser with an MCP bridge (fork, upstream
  first) and ships the companion daemon, MCP server, installer and launcher (feature 002). Principles II, V and VI are
  new or rewritten; feature 001 is superseded.
