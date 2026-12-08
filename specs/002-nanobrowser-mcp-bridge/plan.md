# Implementation Plan: MCP bridge so OpenCode can use nanobrowser

**Branch**: `002-nanobrowser-mcp-bridge` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary
Fork nanobrowser and add the bridge issue #381 proposes: a module in the extension's worker that connects out to a
local daemon over a token-paired WebSocket and serves nanobrowser's browser-control layer to it, under the product's
own permission rules, with page content wrapped as untrusted. In this repo, build the `local-browser-agent` npm
package: the daemon, the stdio MCP server OpenCode starts, and `install`/`pair`/`launch`/`doctor` so OpenCode can set
it up and open a browser. OpenCode and nanobrowser share one Strata server, helped by Strata's conversation cache.
Offer the fork's changes upstream as small pull requests.

## Technical Context
**Repos**: `km6slf/local-browser-agent` (this; npm package + docs + tests), `km6slf/nanobrowser` branch `mcp-bridge`
(fork of `nanobrowser/nanobrowser`)
**Language**: TypeScript. This repo: Node ≥ 20. Fork: nanobrowser's toolchain (Node 24, pnpm 10.34.7 via corepack,
WXT, TypeScript 6, Vitest, React 18).
**Dependencies (this repo)**: `@modelcontextprotocol/sdk`, `ws`, `zod`; dev: Vitest, Playwright (or puppeteer-core) for
e2e. **Fork**: none new.
**Testing**: unit tests in both; e2e (MCP client → daemon → forked nanobrowser in Chrome for Testing → fixture pages);
the fork's own CI; live task suite with OpenCode + Strata.
**Target platform**: Windows 11 first, Linux by design; Chrome for Testing, Edge, Chrome (everyday profile, loaded
unpacked).
**Constraints**: nanobrowser's `AGENTS.md` (layer unchanged, import rules, no new deps, one change per PR); MV3
worker lifetime; Strata one request at a time.

## Constitution Check
| Principle | How the plan complies |
| --- | --- |
| I Local-first | Daemon on 127.0.0.1 only; no analytics key in our builds |
| II User in control | Product policy applies to bridge sessions; cards in the side panel; Stop ends pending calls |
| III Untrusted content | Layer's `untrusted()` on every page-content result; MCP `instructions` and tool descriptions; injection e2e |
| IV Small local model | Compact layer results; conversation cache (R7); budgets as settings |
| V Upstream first | Fork limited to the bridge module + wiring + Settings section; PR sequence (R9) |
| VI Safe bridge | Token + origin check, localhost, no CDP/eval/devtools, bounded |
| VII Chrome + Edge | e2e in Chrome for Testing and Edge |
| VIII Tested | Unit, e2e, fork CI, live suite |

## Architecture
```
 OpenCode ──stdio MCP──► local-browser-agent mcp ──IPC──► local-browser-agent daemon
                                                            ▲ ws://127.0.0.1:47811 (token, origin)
                                    nanobrowser (fork) worker: bridge module ┘
                                         │  src/browser-control/index.ts (unchanged layer)
                                         │  product permission policy → side-panel cards
                                         ▼
                                    browser tabs (dedicated profile or everyday browser)
 OpenCode ──HTTP──► Strata ◄──HTTP── nanobrowser's own agent (side panel)
```

## Project Structure

### This repo
```
specs/002-nanobrowser-mcp-bridge/   spec, research, plan, data-model, contracts/, quickstart, tasks
packages/local-browser-agent/
├── src/
│   ├── cli.ts                 # install uninstall pair launch status doctor mcp daemon
│   ├── daemon/   server.ts  auth.ts  sessions.ts  log.ts
│   ├── mcp/      server.ts  tools.ts  instructions.ts  errors.ts
│   ├── setup/    opencode.ts  nanobrowser.ts (download/verify/build)  pairing.ts  paths.ts
│   ├── launch/   browser.ts  (Chrome for Testing / Edge, dedicated profile)
│   └── doctor/   strata.ts  bridge.ts
└── tests/  unit/  e2e/
fixtures/          # moved from extension/tests/e2e/fixtures (001), served by scripts/serve-fixtures.mjs
docs/              # user guide, OpenCode setup, security notes
```

### Fork (`km6slf/nanobrowser`, branch `mcp-bridge`)
```
src/bridge/ (name to settle with maintainers)   connection.ts  pairing.ts  sessions.ts  serve.ts  __tests__/
src/options/   + "Outside agents (MCP bridge)" section
src/side-panel/ + bridge steps shown with the client's name
src/ui/locales/ + strings (English, Simplified and Traditional Chinese, as the project requires)
AGENTS.md      scope lines changed (with maintainer agreement)
```

## Phases
- **Phase 0 – Research**: research.md (done). Open: maintainer buy-in (Q1), cache size (Q3).
- **Phase 1 – Design**: data-model.md, contracts/, quickstart.md (this commit).
- **Phase 2 – Tasks**: tasks.md.

## Milestones
| M | Scope | Exit check |
| --- | --- | --- |
| M0 | #381 comment posted; repo restructured; package skeleton | CI green in both repos |
| M1 | US1 + US3: read-only bridge, pairing, daemon, MCP server | MCP test client reads fixture pages; SC-002, SC-005 |
| M2 | US2: install / launch from OpenCode | SC-001 on a clean user account |
| M3 | US4: actions under the product's gate | SC-003, SC-004 |
| M4 | US5: conversation cache measured, doctor | live suite SC-007 |
| M5 | US6: hardening, upstream PRs | SC-006; PRs opened (with the user's approval) |

## Risks
| Risk | Mitigation |
| --- | --- |
| Maintainers decline or reshape #381 | Ask first; keep the fork minimal and rebased; follow their changes |
| Upstream moves fast (0.3.x rewrite) | Small diff in a new module; rebase weekly; CI on the fork |
| Prompt injection reaching OpenCode's shell | Constitution III, wrapped results, MCP instructions, OpenCode "browser" agent with ask-permissions (R8), dedicated profile |
| Two clients evicting Strata's cache | Conversation cache (R7); measure |
| MV3 worker sleeps | Extension-initiated socket, 20 s keepalive, reconnect |
| Pairing friction | One manual step in v1; propose auto-pairing on #381 |

## Complexity Tracking
Two repos instead of one: required by constitution V (the bridge must live in nanobrowser; everything else must not).
