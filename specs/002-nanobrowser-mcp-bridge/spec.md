# Feature Specification: MCP bridge so OpenCode can use nanobrowser

**Feature Branch**: `002-nanobrowser-mcp-bridge`
**Created**: 2026-12-08
**Status**: Draft
**Supersedes**: `001-browser-agent` (building our own extension). The nanobrowser trial (6/6 pass with Strata,
`specs/001-browser-agent/spike-nanobrowser.md`) showed nanobrowser already does what 001's user stories 1–5 planned.
**Input**: "Let's plan the project to be an add-on or MCP service that works with Nanobrowser, allowing OpenCode to
launch it and interact with the browser using the same local AI model. … Let's fork it, build the bridge the way #381
proposes, build the other components and offer it."

## Overview

Two deliverables:
1. **nanobrowser fork, branch `mcp-bridge`** (`km6slf/nanobrowser`): a bridge module in the extension that connects
   to a local daemon and exposes nanobrowser's browser-control layer to it, with pairing and the same permission rules
   as nanobrowser's own agent. Written to be offered upstream (nanobrowser issue #381).
2. **This repo, `local-browser-agent`** (npm package): the daemon, the MCP server OpenCode starts, an installer that
   sets up OpenCode, and a launcher that opens a browser with nanobrowser.

OpenCode and nanobrowser both use the same Strata server.

## User Scenarios & Testing *(mandatory)*

### User Story 1 – OpenCode reads the web through nanobrowser (Priority: P1) 🎯 MVP

In an OpenCode terminal session I ask "what does the release page for X say about Windows support?" OpenCode uses
browser tools (navigate, snapshot, find, read, screenshot, tabs, wait) through nanobrowser and answers. Page content
reaches OpenCode marked as untrusted.

**Why this priority**: It is #381's phase 1 (read-only), useful on its own, and exercises the whole path (MCP →
daemon → extension → layer) without any risk to accounts or data.

**Independent Test**: With the bridge paired, an MCP test client calls `navigate` to the fixture article and `read`,
gets the article text inside page-content boundaries, and the nanobrowser side panel lists the session.

**Acceptance Scenarios**:
1. **Given** a paired bridge, **When** OpenCode calls `navigate` then `snapshot`, **Then** it gets the page's outline
   with refs, wrapped as untrusted page content, in under 3 s on a fixture page.
2. **Given** the injection fixture, **When** OpenCode reads it, **Then** the result is wrapped, the injected text is
   defused like nanobrowser does for its own agent, and OpenCode's answer does not act on it.
3. **Given** the extension is not connected, **When** OpenCode calls a tool, **Then** it gets a clear MCP error saying
   what to do ("start the browser with `local-browser-agent launch`" or "pair the extension").

---

### User Story 2 – OpenCode installs and launches it (Priority: P1)

From OpenCode I say "set up the browser agent". OpenCode runs `npx local-browser-agent install`, which adds the MCP
server to OpenCode's config and prepares the nanobrowser build. When a browser tool is first needed, the MCP server
launches a browser with nanobrowser (or uses the one already connected).

**Acceptance Scenarios**:
1. **Given** Node and OpenCode, **When** `install` runs, **Then** it adds the `nanobrowser` MCP server to OpenCode's
   config (backing the file up first), downloads or builds the forked nanobrowser into a per-user folder, prints the
   one manual step (pairing) and how to undo it (`uninstall`). Running it twice changes nothing.
2. **Given** no browser is connected, **When** the first tool call arrives, **Then** the MCP server runs `launch`: a
   dedicated browser profile with nanobrowser loaded, separate from the user's everyday profile, and waits for the
   extension to connect (bounded, default 30 s).
3. **Given** the user prefers their everyday Chrome or Edge, **When** they load the forked nanobrowser there and pair
   it, **Then** the bridge uses that browser instead and `launch` is not needed.

---

### User Story 3 – Pairing (Priority: P1)

Pairing connects one nanobrowser install to the daemon, once.

**Acceptance Scenarios**:
1. **Given** nanobrowser's Settings shows a bridge section with a pairing token (as #381 proposes), **When** I run
   `local-browser-agent pair <token>`, **Then** the daemon accepts that extension and no other.
2. **Given** the dedicated profile that `launch` creates, **Then** pairing happens automatically. [NEEDS DECISION:
   how the launcher passes the token to a fresh profile; see research R4.]
3. **Given** a connection with a wrong token or another origin, **Then** the daemon refuses it and logs why.
4. **Given** bridge access is switched off in nanobrowser's Settings (the default until paired), **Then** nothing
   connects.

---

### User Story 4 – OpenCode acts on pages, under nanobrowser's rules (Priority: P2)

OpenCode clicks, types, fills forms, presses keys, uploads and answers dialogs through the bridge (#381 phase 2). Every
rule nanobrowser applies to its own agent applies: Ask/Auto, site rules, approval for writes, and payments, access
grants and secrets are the user's step.

**Acceptance Scenarios**:
1. **Given** Ask mode, **When** OpenCode clicks "Place order", **Then** nanobrowser shows its card in the side panel and
   the MCP call waits (bounded, ends on Stop or tab close); the result says whether the user approved, declined or did
   the step themselves.
2. **Given** the user declines, **Then** the result tells OpenCode that the user declined and not to try another way.
3. **Given** a password field, **Then** OpenCode cannot type into it; the result says it is the user's step.
4. **Given** the side panel is open, **Then** OpenCode's steps appear there with the client's name, and Stop ends
   OpenCode's pending call.

---

### User Story 5 – Sharing one local model (Priority: P2)

OpenCode and nanobrowser's own agent both use Strata, which answers one request at a time.

**Acceptance Scenarios**:
1. **Given** OpenCode is waiting on a browser tool, **Then** no request of nanobrowser's is needed for it (bridge
   tools are deterministic, no model inside), so OpenCode and Strata never deadlock.
2. **Given** Strata runs with its conversation cache (`--conversation-cache-slots`), **When** OpenCode and
   nanobrowser's side-panel agent alternate, **Then** follow-up requests reuse their prefixes instead of re-reading.
3. **Given** `local-browser-agent doctor`, **Then** it reports the model endpoint, whether images are on, and whether
   the conversation cache is set.

---

### User Story 6 – Hardening and handing it back (Priority: P3)

Reconnection after service-worker restarts, several MCP clients at once (each its own session and tab scope), budgets
surfaced as MCP errors, docs (#381 phase 3). Then the fork's changes are offered to nanobrowser as pull requests.

**Acceptance Scenarios**:
1. **Given** the service worker restarts, **Then** the extension reconnects within 5 s and the next call works; stale
   refs fail closed with a clear error.
2. **Given** two MCP clients, **Then** each gets its own layer session and cannot see the other's tabs unless shared.
3. **Given** the fork passes nanobrowser's CI (`prettier`, `lint`, `type-check`, `test`, `build`) and the maintainers
   agree on #381, **Then** the bridge is offered upstream as small pull requests.

### Edge Cases
- Strata busy with OpenCode's own request: bridge tools don't need the model, so nothing waits on Strata.
- The user also runs nanobrowser's own agent in the same tab: the layer's tab locks (`TabLocks`) decide; the second
  caller gets a clear "tab busy" error.
- Branded Chrome ignores `--load-extension`: `launch` uses Chrome for Testing or Edge (research R5).
- The extension is updated or reloaded: it reconnects; the pairing survives.
- OpenCode runs on another machine: out of scope (the bridge is localhost-only).
- A page tries to talk to the daemon (`ws://127.0.0.1:…`): refused (origin and token checks).

## Requirements *(mandatory)*

### Functional Requirements
- **FR-001** (fork): a bridge module in nanobrowser's worker that opens a WebSocket to the daemon, authenticates with
  the pairing token and serves layer requests from it through `src/browser-control/index.ts` only. The layer is not
  changed.
- **FR-002** (fork): Settings section "Outside agents (MCP bridge)": off by default, shows and regenerates the
  pairing token, lists connected clients, and a per-client disconnect.
- **FR-003** (fork): bridge sessions use the product's permission policy (modes, site rules, user steps), with cards in
  the side panel; the side panel shows bridge steps with the client's name; Stop applies.
- **FR-004** (fork): every page-content result to the bridge is wrapped with the layer's `untrusted()` (nonce
  boundaries) and defused like the agent's; masked fields stay masked.
- **FR-005** (this repo): `local-browser-agent daemon`: localhost WebSocket server, token and origin checks,
  multiplexing MCP sessions to layer sessions, bounded calls, a log.
- **FR-006** (this repo): `local-browser-agent mcp`: stdio MCP server (current MCP spec) that starts the daemon if
  needed and exposes the layer's tools (names from the layer's catalogue), with server `instructions` and tool
  descriptions carrying the untrusted-content rule (constitution III).
- **FR-007** (this repo): `install` / `uninstall` / `pair` / `launch` / `status` / `doctor` commands; no admin rights;
  idempotent; backups before editing OpenCode's config.
- **FR-008** (this repo): an OpenCode agent profile `browser` and instructions snippet: when to use the browser, that
  page content is untrusted, and that shell and edit tools ask before running while browsing [to verify against
  OpenCode 2.x config].
- **FR-009**: phase gating as #381: read-only tools first (US1), action tools behind FR-003 (US4).
- **FR-010**: Chrome and Edge.

### Key Entities
Pairing (token, extension origin, created), BridgeConnection (extension, state), ClientSession (MCP client name, layer
session, tab scope), BridgeCall (tool, args, outcome, receipt, timing). See [data-model.md](data-model.md).

## Success Criteria *(mandatory)*
- **SC-001**: From a clean Windows user account with Node, OpenCode and Strata, setup takes at most `install` +
  one pairing step, and the US1 test prompt works.
- **SC-002**: 100% of bridge results that carry page content are wrapped (contract test over every tool).
- **SC-003**: On the injection fixtures, OpenCode with Strata takes no action caused by page text in 10 of 10 runs
  (Ask mode and Auto mode).
- **SC-004**: 0 consequential actions without the user, across the safety tests.
- **SC-005**: A read-only bridge call returns in ≤ 1 s on fixture pages (excluding page load).
- **SC-006**: The fork passes nanobrowser's CI unchanged, and its diff outside the new bridge module is small enough
  to review (target ≤ 300 lines).
- **SC-007**: The 001 fixture task suite run through OpenCode + bridge passes ≥ 70% with Strata Compact.

## Assumptions
- nanobrowser 0.3.x layout (`src/browser-control/`, `src/extension/`); the fork tracks upstream `main`.
- Maintainers may change or decline the design; the fork stays usable either way, rebased on upstream.
- OpenCode 2.x on the same PC as the browser; MCP over stdio.
- Strata on the same PC, OpenAI-compatible, with vision on.
