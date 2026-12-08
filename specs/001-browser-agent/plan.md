# Implementation Plan: Local Browser Agent

> **Superseded (2026-12-08)** by [002-nanobrowser-mcp-bridge](../002-nanobrowser-mcp-bridge/spec.md): the project now extends nanobrowser instead of building its own extension. Kept for history; the trial results are in [spike-nanobrowser.md](spike-nanobrowser.md).

**Branch**: `001-browser-agent` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/001-browser-agent/spec.md`

## Summary
A Manifest V3 extension for Chrome and Edge with a side panel chat that talks to the user's Strata server over its
OpenAI-compatible API. One agent loop in the service worker reads pages as accessibility-tree snapshots, acts through
CDP (`chrome.debugger`) with trusted input events, and passes every action through a permission gate (site
permissions, action mode, high-risk confirmation). Built with WXT, React and assistant-ui; DOM and agent ideas
taken from nanobrowser, browser-use and Playwright MCP. A companion CLI/MCP server (`local-browser-agent`) lets
OpenCode install the extension, launch an agent browser profile and use the browser tools, with web content always
returned as untrusted data.

## Technical Context
**Language/Version**: TypeScript 5.x, Node 22 LTS for tooling
**Primary Dependencies**: WXT, React 19, assistant-ui, Tailwind + shadcn/ui, Vercel AI SDK
(`ai`, `@ai-sdk/openai-compatible`), Zod, @mozilla/readability, turndown, Dexie, react-markdown + rehype-sanitize
**Storage**: `chrome.storage.local` (settings, permissions), IndexedDB via Dexie (conversations, runs, steps)
**Testing**: Vitest (unit), Playwright with `--load-extension` on Chromium and `msedge` channel (e2e), agent task
suite against live Strata + recorded mock mode
**Target Platform**: Chrome ≥ 120 and Edge ≥ 120 on Windows 11 (Linux works by design, not a release gate)
**Project Type**: Browser extension + Node CLI/MCP server (`cli/`, US6)
**Performance Goals**: see SC-001..003; snapshot build ≤ 300 ms on a typical page; panel input latency < 50 ms
**Constraints**: Strata one-request-at-a-time, 32K context default, vision usually off; MV3 service worker can be
suspended after 30 s idle; no remote code
**Scale/Scope**: one user, ~10 tabs; ≈ 6–8K LOC own code

## Constitution Check
| Principle | How this plan complies |
| --- | --- |
| I Local-first | Only `host_permissions` for the configured endpoint (+ `<all_urls>` for page access); no analytics; all deps bundled; SC-006 test; MCP bridge is a local pipe, no TCP port |
| II User in control | Step log, Stop/Esc, ask-first default, high-risk gate in `agent/gate.ts` that no tool can bypass |
| III Untrusted content | `perception/wrap.ts` is the only path from page → prompt **and** page → MCP result; injection flags shown in UI and returned to MCP clients |
| IV Small model | Text-first snapshots, 13 tools, append-only history, budgets in settings, single loop |
| V Reuse OSS | WXT, AI SDK, assistant-ui, Readability, turndown, Dexie; ideas from nanobrowser/browser-use/Playwright MCP with notices |
| VI Chrome + Edge | Only shared MV3 APIs; `platform/browser.ts` adapter; e2e on both |
| VII Tested | Unit + e2e per tool; task-suite pass rate reported per change |

No violations.

## Architecture

```
┌──────────── Side panel (React, assistant-ui) ────────────┐
│ Chat · step cards · confirm cards · settings · shortcuts  │
└───────────────▲──────────────── runtime.Port ─────────────┘
                │ events (token, step, confirm-request, status)
┌───────────────┴──── Service worker (background) ──────────┐
│ agent/loop.ts ──► llm/strata.ts ──► Strata /v1/chat/completions
│     │   ▲                                   (SSE, tools)
│     ▼   │
│ agent/gate.ts (site perms, mode, high-risk, blocklist)
│     │
│ tools/*.ts ──► cdp/session.ts (chrome.debugger: Input, Page,
│     │                            Accessibility, DOM, Runtime)
│     └──────► content script (overlay highlight, visibility,
│                               readability extract, fallback input)
│ store/ (Dexie, chrome.storage)                              │
└────────────────────────────────────────────────────────────┘
   US6: OpenCode ─stdio MCP─► local-browser-agent mcp ─named pipe─► native-host ─connectNative─► same tools + gate
```

### Agent loop (one task)
1. Build system prompt (fixed text + tool schemas; stable across turns → prefix cache hits).
2. Append user message + **page context block**: tab title, URL, snapshot (wrapped as untrusted).
3. `streamText` one step with `tools`, `reasoning_effort` from settings, `AbortSignal` from Stop.
4. Tool call → `gate.check()` → (maybe confirm card) → execute → append result (compact: changed URL, new snapshot
   diff or fresh snapshot if navigation) → repeat; final text → done.
5. Limits: max steps (30), max consecutive failures (3), context guard: at 85% of `max_context` compact once (old
   snapshots replaced with one-line stubs), accepting one cold prefill.

### Snapshot format (example)
```
<page url="https://shop.local/search?q=nvme" title="Search: nvme" untrusted="true">
- banner
  - link "Home" [e1]
  - searchbox "Search" [e2] value="nvme"
- main
  - heading "12 results" [e3]
  - listitem
    - link "Acme 2TB NVMe Gen4" [e4]
    - text "$119.99"
    - button "Add to cart" [e5]
  … 9 more items below viewport (scroll to see)
</page>
```

## Project Structure

### Documentation (this feature)
```
specs/001-browser-agent/
├── spec.md  plan.md  research.md  data-model.md  quickstart.md  tasks.md
└── contracts/
    ├── browser-tools.md     # tool names, JSON schemas, results, risk levels
    ├── strata-api.md        # the subset of Strata's API we rely on
    └── panel-messages.md    # side panel ⇄ service worker port protocol
```

### Source Code
```
extension/
├── wxt.config.ts                 # manifest: sidePanel, debugger, scripting, tabs, storage, commands
├── entrypoints/
│   ├── background.ts             # wires port, loop, tools
│   ├── sidepanel/                # React app (index.html, main.tsx, App.tsx)
│   ├── options/                  # full settings page
│   └── content.ts                # overlay, visibility probe, readability, fallback input
├── src/
│   ├── agent/      loop.ts  prompt.ts  gate.ts  risk.ts  compact.ts
│   ├── llm/        strata.ts  health.ts  sse-fallback.ts
│   ├── tools/      index.ts navigate.ts click.ts type.ts keys.ts select.ts scroll.ts
│   │               read.ts find.ts tabs.ts wait.ts screenshot.ts upload.ts
│   ├── cdp/        session.ts  input.ts  ax-snapshot.ts  frames.ts
│   ├── perception/ snapshot.ts  refs.ts  budget.ts  wrap.ts  injection.ts  readable.ts
│   ├── store/      db.ts  settings.ts  permissions.ts
│   ├── platform/   browser.ts   # Chrome/Edge differences
│   └── ui/         components/ (StepCard, ConfirmCard, StatusBar, TabBadge), hooks/
└── tests/
    ├── unit/
    ├── e2e/        fixtures/ (shop, form, article, injection, iframe-pay)  *.spec.ts
    └── eval/       tasks/*.json  run-suite.ts  mock-llm/
cli/             (US6) npm package local-browser-agent: install/uninstall/launch/status/doctor/mcp/native-host
THIRD_PARTY_NOTICES.md
```

**Structure Decision**: one WXT extension project plus the `cli/` package (US6).

## Phases
- **Phase 0 – Research & spike** (done in research.md; spike T003 runs nanobrowser against Strata for a baseline).
- **Phase 1 – Design**: data-model.md, contracts/, quickstart.md (this commit).
- **Phase 2 – Tasks**: tasks.md, by user story, MVP = US1.

## Milestones (rough, one part-time developer + Claude Code)
| M | Scope | Exit check |
| --- | --- | --- |
| M0 | Setup + foundational | panel opens in Chrome & Edge, `/health` status green |
| M1 | US1 page Q&A (MVP) | SC-001 measured; e2e green |
| M2 | US2 agent control | task suite ≥ 50% |
| M3 | US4 safety + US3 forms | SC-003, SC-004 green; suite ≥ 70% |
| M4 | US5 polish | SC-005, SC-006 green |
| M5 | US6 OpenCode install/launch/use via MCP | SC-007 green, manual OpenCode session |
| M6 | US7 shortcuts, release | npm package + GitHub release |

## Risks
| Risk | Mitigation |
| --- | --- |
| Compact (35B-A3B) too weak for multi-step tasks | Task suite from M2 on; try a larger model on a second server; tighten tools/prompts; keep "ask first" default |
| Tool-call parsing quirks in streaming | Contract test T010; SSE fallback client |
| Prompt injection | Constitution III, gate is mandatory, injection fixtures in CI |
| MV3 worker suspension mid-run | Open port from panel keeps it alive; run state checkpointed per step |
| Debugger banner annoys | Detach after each run (setting); content-script fallback for read-only |
| VRAM if vision enabled | Measured: vision on, no change in experts on card (Q2) |
| Injection reaching OpenCode's shell | Constitution III, wrapped MCP results, server instructions, OpenCode "ask" permissions, dedicated agent profile |
| Chrome/Edge block `--load-extension` | Dedicated Chromium/Chrome for Testing profile (R13); manual Load unpacked for everyday browser |

## Complexity Tracking
None.
