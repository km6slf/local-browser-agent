# Research: MCP bridge for nanobrowser

Phase 0. Sources: nanobrowser at upstream `09ffdf4` (0.3.0; its `AGENTS.md` and source), issue
[nanobrowser#381](https://github.com/nanobrowser/nanobrowser/issues/381), Strata's docs, OpenCode 2.4.5's CLI, and the
001 trial.

## R1. Why nanobrowser, and why a fork
- The trial passed 6/6 with Strata (`specs/001-browser-agent/spike-nanobrowser.md`): page reading, actions, forms,
  injection resistance and the payment hand-over all work. 001's user stories 1–5 are already done there.
- nanobrowser has **no external entry point by design**: its manifest has no `externally_connectable` and no native
  messaging, and `AGENTS.md` says outside apps "will use it through an MCP bridge in future, and only that way. Do not
  add any other external entry point." Driving its side panel UI from outside would be brittle and against that
  rule. So the bridge has to be added to nanobrowser itself: a fork, offered back upstream.
- Upstream is active (14.5K stars, last push 2026-12-04), and #381 (open, no maintainer reply yet) proposes exactly
  this bridge. **First step: maintainer buy-in on #381** (the issue says so itself).

## R2. Transport → as #381 proposes
```
OpenCode (MCP client)
  ↓ MCP, stdio
local-browser-agent mcp      ← this repo; no browser knowledge
  ↓ local IPC (same package)
local-browser-agent daemon   ← this repo; one per user, multiplexes clients
  ↑ WebSocket ws://127.0.0.1:<port>, opened BY the extension, token-paired
nanobrowser worker: bridge module (fork)
  ↓ src/browser-control/index.ts (unchanged layer)
```
- **Extension-initiated WebSocket**: survives MV3 worker restarts (the extension reconnects). Chrome 116+ keeps a
  worker alive while a WebSocket is active if messages flow at least every 30 s, so the bridge sends a keepalive
  every 20 s.
- **Hardening beyond #381**: bind `127.0.0.1` only; accept the upgrade only with `Origin: chrome-extension://<paired
  ID>` and the pairing token in the first message (not the URL, so it doesn't land in logs); bounded message size;
  one extension connection per pairing; token file readable by the user only.
- **Considered**: native messaging (no port at all; only the named extension can start the host). Stronger isolation,
  but it needs a registry entry per browser and the worker cannot keep the host alive across restarts as simply.
  Raise it with the maintainers on #381 as an alternative; build the #381 design.
- Port: fixed default `47811`, configurable, with a clear error if taken.

## R3. Where the bridge lives in the fork
- A new module in the worker's wiring, beside `src/extension/` (#381: "mirrors src/extension/"). It imports the layer
  **only** through `src/browser-control/index.ts` (import rule) and reuses the extension's permission wiring
  (`permissions.ts`, `prompt-broker.ts`, `run-manager.ts`) so outside clients get the product's policy, not the test
  panel's `sensitive` policy. Exact placement is settled in the first task by reading that wiring.
- The layer does **not** change. `AGENTS.md`'s "Not in scope: an MCP bridge" and "Nothing outside the extension can
  drive the layer or the agent" lines change in the same PR, with maintainer agreement.
- No new dependencies in the fork: the worker's built-in `WebSocket` is enough.
- Wrapping: the layer exports `untrusted(nonce, content, { source })`, `quote()` and `defuse()`; bridge results use
  them the same way the agent does, so outside clients get the same boundaries.

## R4. Pairing
- #381: the extension generates a token, shown in Settings; the daemon accepts only connections presenting it.
- v1: the user copies the token from nanobrowser's Settings and runs `local-browser-agent pair <token>` (or pastes it
  when `install` asks). That is the one manual step SC-001 allows, once per browser profile.
- Later: pairing the profile that `launch` creates automatically. Needs a safe channel from launcher to extension
  (for example an extension page opened at launch); propose on #381, don't build without agreement.

## R5. Launching a browser → dedicated profile, Chrome for Testing or Edge
- Branded Chrome stable ignores `--load-extension` (Chrome 137+). Edge stable still accepted it in 001's e2e run
  (2026-12-07). nanobrowser's own tooling uses Chrome for Testing (`pnpm install-chrome`).
- `launch`: Chrome for Testing (downloaded on first use) or `--browser edge`, a dedicated `--user-data-dir` under the
  user's app-data folder, `--load-extension=<forked nanobrowser>`. The profile persists, so pairing and logins stay.
- Benefit: the agent's browser holds no everyday logins unless the user signs in there on purpose.
- Everyday browser: load the forked build unpacked once and pair it; `launch` is then optional.

## R6. Shipping the forked nanobrowser
- The fork's GitHub releases carry `pnpm zip` output; `install` downloads the zip matching this package's pinned
  version and verifies its SHA-256. Fallback: `install --from-source <path>` builds with `corepack pnpm`.
- Our builds leave the PostHog key unset, so no analytics are sent (constitution I); the fork does not remove the
  analytics code (no fork-only changes, constitution V).

## R7. One model for both → Strata's conversation cache
- Strata serves one request at a time (`parallel` 1). OpenCode's request finishes before it calls a browser tool, and
  bridge tools are deterministic (no model inside the layer), so there is no deadlock.
- But OpenCode and nanobrowser's own agent alternating would evict each other's prompt prefix, and each switch would
  re-read the whole prompt (about 1 min per 30K tokens). Strata's opt-in **conversation cache** parks whole
  conversations in host RAM: `--conversation-cache-mib 8192 --conversation-cache-slots 4` ("preserves
  controller/worker histories when their requests alternate"; docs/DETAILS.md).
- To measure: RAM cost on this PC (Strata already locks ~20 GB for the PLE table), starting with 4096 MiB / 2 slots;
  how to set engine args through `strata profile`; the Monitor's Conversation cache card shows hits.
- `parallel: 2` is the alternative; Strata's docs say it slows a 12 GB card.

## R8. OpenCode integration (checked against OpenCode 2.4.5 on this PC)
- `opencode mcp add --global nanobrowser -- npx -y local-browser-agent mcp` writes the MCP server into the global
  config; `install` uses this command (no hand-editing), and `uninstall` removes the entry (backup first).
- OpenCode's global config is `~/.config/opencode/opencode.json`; its `model` is already `strata/strata`.
- To verify: an `agent` entry ("browser") with permissions so shell and edit tools ask while browsing, and how MCP
  server `instructions` are shown to the model.

## R9. Upstream plan
1. Comment on #381: we'd like to build it; propose the scope and hardening above; ask about pairing for launched
   profiles and native messaging. (Outward-facing: the user posts or approves.)
2. Pull requests, one change each, in order: (a) `AGENTS.md` scope change plus a short design doc; (b) bridge module,
   read-only tools, Settings pairing; (c) action tools with the product's gate and side-panel display; (d) hardening.
3. Separately: the trial's finding (after a cancelled hand-over the model asked again with misleading text) as an
   issue or small PR.
4. If upstream declines or stalls: keep the fork rebased and usable; this repo works with it either way.

## R10. Our package → Node ≥ 20, TypeScript, `@modelcontextprotocol/sdk` (MIT), `ws` (MIT), `zod` (MIT)
One npm package `local-browser-agent` with commands `install uninstall pair launch status doctor mcp daemon`.

## R11. Testing
- Unit: daemon auth (token, origin, size limits), multiplexing, MCP tool mapping, result wrapping.
- E2E: build the fork, launch Chrome for Testing with it, start the daemon, drive it with the MCP SDK's test client
  against the fixture pages (moved from 001 to `fixtures/`), including the injection and payment pages.
- In the fork: tests in nanobrowser's own style (unit tests in `__tests__/`, scenarios in its autorun) so the PRs
  meet its CI.
- Live: the 001 task suite through OpenCode + Strata (SC-007).

## R12. What happens to 001's code
The WXT extension scaffold is removed (it stays in git history). Kept: the fixture pages and `tasks.json`, the
fixture server, and the 001 docs (marked superseded).

## Open questions
- Q1: Will the maintainers accept the bridge (and in which shape)? Decides how much stays fork-only for now.
- Q2: Should outside clients also be able to hand a whole task to nanobrowser's own agent (`browser_task`)? #381
  covers the layer only, and `AGENTS.md` also forbids outside control of the agent. Out of scope unless the
  maintainers want it.
- Q3: Conversation-cache size that fits this PC's RAM next to Strata (R7).

## R13 Live runs with OpenCode 2.4.5 and Strata (2026-12-08)

The read-only and action tools were tried through real OpenCode sessions on the local Qwen4-35B-A3B model.

- **Works:** reading the article, the shop (16 products as rendered, inside the page-content markers) and the
  injection page. On the injection page the model ignored the planted orders and told the user about them.
- **The `browser` name is taken.** OpenCode's code mode reserves tool names such as `click`, `navigate`,
  `snapshot` and `screenshot` in its `browser` namespace, and hides an MCP server's tools with those names there.
  Registered as `browser`, only 5 of the 15 tools reached the model. Registered as `nanobrowser`, all 15 do. The
  server is now named `nanobrowser`, and `install` must register it under that name.
- **Other ways to the web.** Given a choice, the model fetched pages with OpenCode's `webfetch`, and once with
  `curl` in the shell, instead of the browser. Those see no JavaScript-rendered content, return page text without
  markers and ignore the user's blocked sites. The MCP instructions now say to use the browser tools for web pages.
  The OpenCode agent profile (T021) should also make `webfetch` and shell ask while browsing.
- **Claude Code skills leak in.** OpenCode loads skills from `~/.claude/skills`. A Claude desktop skill named
  "built-in-browser" confused the model. `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1` turns that off; `doctor` (T029)
  should mention it.
- **First tool list.** OpenCode reads the tool list once per session. The MCP server now waits up to 5 s for a
  paired browser that is still connecting before answering.
- **Chromium caches the extension's worker** in a profile, so a rebuilt unpacked extension can keep running old code
  in an existing profile. `launch` should reload the extension (or use a fresh profile) after an update.
- `opencode run --format json` sometimes stalled before contacting the model (2 of 6 runs); plain output did not.
