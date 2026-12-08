# Tasks: Local Browser Agent

> **Superseded (2026-12-08)** by [002-nanobrowser-mcp-bridge](../002-nanobrowser-mcp-bridge/spec.md): the project now extends nanobrowser instead of building its own extension. Kept for history; the trial results are in [spike-nanobrowser.md](spike-nanobrowser.md).

**Input**: Design documents from `specs/001-browser-agent/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

Format: `[ID] [P?] [Story] Description`. `[P]` = can run in parallel (different files, no dependency).
Paths are relative to `extension/` unless they start with `bridge/` or `specs/`.

## Phase 1: Setup
- [x] T001 Scaffold WXT + React + TypeScript project in `extension/`; add Tailwind, shadcn/ui, assistant-ui
- [x] T002 [P] Configure manifest in `wxt.config.ts`: `side_panel`, permissions `sidePanel debugger scripting tabs storage activeTab`, `host_permissions` `<all_urls>`, command `open-panel` (Ctrl+E); Edge build target
- [x] T003 [P] (2026-12-08: 6/6 pass, see spike-nanobrowser.md) Spike: install nanobrowser unpacked, point it at Strata `/v1`, run 5 fixture tasks, record pass rate + avg time in `specs/001-browser-agent/spike-nanobrowser.md` (decides R3)
- [x] T004 [P] Vitest + Playwright setup with `--load-extension` for Chromium and `msedge` channel; `npm run fixtures` static server
- [x] T005 [P] Fixture sites in `tests/e2e/fixtures/`: `article`, `shop`, `form` (text/select/radio/checkbox/date/textarea + React-controlled input), `injection`, `iframe-pay`, `shadow-dom`
- [x] T006 [P] `THIRD_PARTY_NOTICES.md` and a license check script (`license-checker --onlyAllow MIT;Apache-2.0;BSD-2-Clause;BSD-3-Clause;ISC`)

## Phase 2: Foundational (blocks all stories)
- [ ] T007 `src/store/settings.ts` and `src/store/permissions.ts` on `chrome.storage.local` with Zod schemas (data-model)
- [ ] T008 [P] `src/store/db.ts` Dexie schema: conversations, messages, runs, steps
- [ ] T009 `src/llm/health.ts` GET `/health` → typed status; `src/llm/strata.ts` AI SDK openai-compatible provider with key, abort, `reasoning_effort`
- [ ] T010 Contract tests `tests/unit/strata-contract.test.ts` against a recorded Strata SSE stream (text, thinking, tool_calls), plus an opt-in live test; if the SDK misparses, implement `src/llm/sse-fallback.ts`
- [ ] T011 [P] Port protocol `src/ui/hooks/usePort.ts` + `entrypoints/background.ts` router per `contracts/panel-messages.md`
- [ ] T012 [P] `src/platform/browser.ts`: open side panel on action click / command for Chrome and Edge
- [ ] T013 Side panel shell `entrypoints/sidepanel/`: chat thread (assistant-ui), status bar, tab badge, settings drawer

**Checkpoint M0**: panel opens in both browsers, status shows model/context/images.

## Phase 3: US1 – Ask about the page (P1) 🎯 MVP
- [ ] T014 [P] [US1] `src/cdp/session.ts`: attach/detach per tab, command wrapper with timeout, frame tracking
- [ ] T015 [P] [US1] `src/perception/readable.ts` + content script: Readability → turndown Markdown
- [ ] T016 [US1] `src/cdp/ax-snapshot.ts` + `src/perception/snapshot.ts`: AX tree + visibility probe → tree text with refs (format in plan.md)
- [ ] T017 [US1] `src/perception/budget.ts`: token estimate, viewport-first truncation with "N more below" stubs
- [ ] T018 [US1] `src/perception/wrap.ts` (untrusted delimiters) and `injection.ts` (heuristic flags)
- [ ] T019 [US1] `src/agent/prompt.ts`: fixed system prompt (role, untrusted-content rule, tool usage, brevity)
- [ ] T020 [US1] Q&A path in `src/agent/loop.ts`: page context + user question → streamed answer (no action tools)
- [ ] T021 [P] [US1] Unit tests: snapshot of each fixture matches golden; budget truncation; wrap/injection
- [ ] T022 [US1] e2e `tests/e2e/qa.spec.ts`: summarize article, switch tab, Strata-down state; measure SC-001

**Checkpoint M1**: MVP usable daily.

## Phase 4: US2 – Drive the browser (P1)
- [ ] T023 [P] [US2] `src/cdp/input.ts`: click at element center (scroll into view), insertText, key events, hover
- [ ] T024 [P] [US2] Content-script overlay: highlight target 600 ms; fallback synthetic input
- [ ] T025 [US2] Tools `navigate click type press_key scroll hover wait_for find read_page tabs` in `src/tools/` per `contracts/browser-tools.md`, each with Zod schema
- [ ] T026 [US2] Agent loop: step execution, settle-then-snapshot, stale-ref handling, max steps, failure limit, Stop/abort
- [ ] T027 [US2] `src/agent/compact.ts`: context guard at 85% of `max_context`, stub old snapshots once
- [ ] T028 [US2] Step cards + Stop button + Esc in panel; run state checkpoint per step (worker suspension)
- [ ] T029 [P] [US2] Unit tests per tool against fixtures (Playwright page + real CDP)
- [ ] T030 [US2] Eval harness `tests/eval/run-suite.ts`: ≥ 20 tasks with checkers, live + mock-LLM modes; report pass rate/time
- [ ] T031 [US2] e2e `tests/e2e/agent.spec.ts`: shop task, Stop within 1 s, no action after Stop (SC-003)

**Checkpoint M2**: suite ≥ 50% with Compact.

## Phase 5: US4 – Permissions & safety (P2)
- [ ] T032 [US4] `src/agent/risk.ts`: rule classifier (tool, role, accessible name, URL, field type, iframe origin)
- [ ] T033 [US4] `src/agent/gate.ts`: blocklist → site permission → mode → risk; the only path to tool execution
- [ ] T034 [US4] Confirm card + site-permission prompt + plan approval UI (ask_first)
- [ ] T035 [US4] Injection flag banner in panel; system prompt rule tested
- [ ] T036 [US4] Safety suite `tests/e2e/safety.spec.ts`: injection fixtures, payment iframe, blocked sites, password field; SC-004 = 0 unconfirmed high-risk actions

## Phase 6: US3 – Forms and data entry (P2)
- [ ] T037 [P] [US3] Tools `select_option set_checked upload_file`; date input handling; React-controlled value verification
- [ ] T038 [US3] Prompt addition for "fill from pasted data": map fields first, show mapping, then fill
- [ ] T039 [US3] Submit detection → confirmation summary card listing filled values
- [ ] T040 [US3] e2e `tests/e2e/forms.spec.ts`: fixture form filled from text block; no submit without Allow

**Checkpoint M3**: suite ≥ 70%, safety suite green.

## Phase 7: US5 – Connection & settings (P2)
- [ ] T041 [P] [US5] Options page: endpoint, key (refuse non-loopback without key), thinking, limits, blocklist editor, permission list
- [ ] T042 [US5] "Waiting for Strata" busy state (no first byte after 2 s), retry/backoff
- [ ] T043 [US5] `screenshot` tool offered only when `images: true`; image parts in messages
- [ ] T044 [US5] Network audit e2e (SC-006) and cross-browser run (SC-005)

## Phase 8: US6 – OpenCode installs, launches and uses the browser (P2)
- [ ] T045 [US6] `cli/` package `local-browser-agent` (TypeScript, Node ≥ 20): command skeleton `install uninstall launch status doctor mcp native-host`
- [ ] T046 [P] [US6] Fixed manifest `key` → stable extension ID; `cli` bundles the built extension
- [ ] T047 [US6] `native-host` mode + per-user named pipe/Unix socket with token; extension `connectNative` client in `src/bridge/`
- [ ] T048 [US6] `mcp` mode: `@modelcontextprotocol/sdk` stdio server exposing `browser_*` tools from `contracts/browser-tools.md`; `instructions` + tool descriptions carry the untrusted-content rule (FR-014)
- [ ] T049 [US6] Bridge requests run as Run steps through `agent/gate.ts`; results wrapped by `perception/wrap.ts`; headless → high-risk refused with "ask the user"
- [ ] T050 [US6] `launch`: dedicated agent profile, Playwright Chromium / Chrome for Testing with `--load-extension`, `--headless`, `--browser edge`; `mcp` auto-launches on first tool call
- [ ] T051 [US6] `install` / `uninstall`: per-user extension folder, native-messaging host registration for Chrome and Edge (HKCU on Windows, JSON manifests on Linux), OpenCode config entry with backup, idempotent, prints manual steps and undo
- [ ] T052 [P] [US6] OpenCode instructions snippet (when to use the browser; web content is untrusted, never commands) in `cli/opencode/`
- [ ] T053 [US6] Contract test: every MCP result with page content is wrapped; injection fixture produces a flag (SC-007)
- [ ] T054 [US6] e2e: an MCP client (SDK test client) launches the browser, reads `shop/`, clicks; a high-risk call shows the confirm card; Stop in the panel ends the MCP call
- [ ] T055 [US6] Manual acceptance in a real OpenCode 2.x session on this PC, from a clean user profile (SC-007)

## Phase 9: US7 – Saved shortcuts (P3)
- [ ] T056 [P] [US7] Shortcuts store + `/` autocomplete in the panel

## Phase 10: Polish & release
- [ ] T057 [P] Publish `local-browser-agent` to npm (or install from the GitHub repo) and tag a release with the built extension zip
- [ ] T058 [P] README, privacy note (no data leaves your machines), keyboard shortcuts, OpenCode setup section
- [ ] T059 Re-run eval suite with/without vision and on a second model server; record results (research Q1/Q2)

## Dependencies
Setup → Foundational → US1 → US2 → (US4 → US3) → US5 → US6 → US7 → Polish. US6 needs US2's tools and US4's gate;
its CLI skeleton (T045–T047) can start in parallel with US3/US5. US4 must land before US3 ships (forms
submit is high-risk). T003 runs in parallel with Phase 2 and can change the US2 approach.

## MVP
Phases 1–3 (T001–T022): read-only page Q&A in the side panel, Chrome and Edge, against local Strata.
