# Tasks: MCP bridge so OpenCode can use nanobrowser

**Input**: spec.md, research.md, plan.md, data-model.md, contracts/
Format: `[ID] [P?] [Story] Description`. `[P]` = parallel-safe. **(fork)** = in `km6slf/nanobrowser` branch
`mcp-bridge`; otherwise this repo. 👤 = needs the user (outward-facing or manual).

## Phase 1: Setup
- [x] T001 Fork nanobrowser to `km6slf/nanobrowser`, clone, branch `mcp-bridge` (2026-12-08)
- [x] T002 👤 Post the comment on nanobrowser#381 (draft in `specs/002-nanobrowser-mcp-bridge/issue-381-comment.md`): intent to build, scope, hardening, pairing and native-messaging questions (2026-12-08; posted by the user, with the bind made optional)
- [x] T003 Restructure this repo: remove the 001 WXT scaffold, move fixtures to `fixtures/` with `scripts/serve-fixtures.mjs`, mark 001 superseded (2026-12-08)
- [x] T004 [P] Package skeleton `packages/local-browser-agent` (TypeScript, Vitest, `cli.ts` with command stubs, `npm run fixtures`), CI workflow (lint, type-check, test) (2026-12-08; no CI workflow yet)
- [x] T005 [P] (fork) Set up the toolchain (`corepack pnpm install`), run nanobrowser's CI checks locally to get a green baseline; add a CI workflow run on the fork (2026-12-08)
- [x] T006 (fork) Read `src/extension/` wiring (permissions, prompt-broker, run-manager, layer) and record in research R3 where the bridge module goes and how it gets the product policy (2026-12-08; bridge in `src/extension/bridge/`, `createAgentSession` + `addPromptRoute`)

## Phase 2: Foundational
- [x] T007 Daemon: WebSocket server on 127.0.0.1, origin + token check, hello/welcome, ping/pong, size limits (`contracts/bridge-protocol.md`) (2026-12-08)
- [x] T008 [P] Pairing store and `pair` command (user-only file permissions) (2026-12-08)
- [x] T009 (fork) Bridge connection: connect out, hello with token, keepalive, reconnect with backoff, off by default (2026-12-08)
- [x] T010 (fork) Settings section "Outside agents (MCP bridge)": enable, token show/regenerate, connected clients, disconnect; strings in all three locales (2026-12-08)
- [x] T011 Unit tests for T007–T008 (bad token, wrong origin, oversize, reconnect) (2026-12-08)

## Phase 3: US1 + US3 – Read-only tools and pairing (P1) 🎯 MVP
- [x] T012 (fork) Sessions: `session.open/close` → layer session with its own tab scope (2026-12-08)
- [x] T013 (fork) Serve read-only tools (`navigate snapshot find read screenshot tabs wait`) through `src/browser-control/index.ts`; wrap with `untrusted()`; mask sensitive values (2026-12-08)
- [x] T014 MCP server (stdio): initialize with `instructions` (`contracts/mcp-server.md`), tools from the catalogue, start/attach to the daemon, error messages (2026-12-08)
- [x] T015 Contract test: every page-content result is wrapped (SC-002) (2026-12-18; `tests/e2e/wrapped.e2e.ts` on
  `fixtures/canary/`: all 15 tools, each page string in a nonce-marked block or a one-line `«…»` quote, including
  strings that try to close either)
- [x] T016 E2E: MCP SDK client → daemon → forked nanobrowser in Chrome for Testing → fixtures (article, shop, injection); measure SC-005 (2026-12-08; `npm run test:e2e`, 6/6 in Chromium)
- [x] T017 (fork) Unit tests and an autorun scenario for the bridge in nanobrowser's own style (unit tests done 2026-12-08;
  autorun `bridge-scenario` 2026-12-18, fork branch `claude/next`: read wrapped, a write card declined then approved,
  payment refused as the user's step, shortcut chord refused)

**Checkpoint M1**: OpenCode can read pages through nanobrowser.

## Phase 4: US2 – Install and launch from OpenCode (P1)
- [x] T018 `launch`: Chrome for Testing (download on first use) or `--browser edge`, dedicated profile, `--load-extension`; MCP server auto-launches on first call and waits for the connection (bounded)
  - [x] `launch` with Edge (2026-12-09): own profile, pairs itself, OpenCode's model, side panel on every tab, DevTools
    over a pipe; Edge's implicit sign-in and sync off, unpacked extensions kept on, the developer-mode prompt snoozed
  - [x] Brave, the recommended browser and the default when installed (2026-12-09): panel agent, OpenCode shop task and
    the injection page pass with Qwen4 on Strata; restored tabs closed at start. Google Chrome refuses (137+)
  - [x] The MCP server runs `launch` when a tool is called with no browser connected (not on listing tools), waits
    30 s, at most one launch a minute, `launch.log`, `LBA_AUTOLAUNCH=0` (2026-12-09)
  - [x] Chrome for Testing download as a fallback (only if a machine has neither Brave nor Edge) (2026-12-18): the
    stable build from Google's listing (storage.googleapis.com only; no checksums are published), unpacked with its
    file modes and links into the state directory once, `--browser chrome-for-testing`; a clear message when Linux
    refuses its sandbox (Ubuntu's AppArmor rule). Tested on Linux: download, unpack, launch, pairing, OpenCode's model
- [x] T019 Shipping the fork: release zip on `km6slf/nanobrowser`; `install` downloads and verifies SHA-256; `--from-source` builds it
  (2026-12-11): release `v0.3.0-mcp.1` (mcp-bridge be71cdc, pre-release; `v0.3.0-mcp.2` from 88bad38 on 2026-12-12 adds the hand-over and status fixes); unpacked into `<state>/extension`, so the
  extension ID survives updates; `install --download` updates; entries outside the folder are refused
- [x] T020 `install` / `uninstall`: backups, install record, idempotent, prints the next steps and undo (2026-12-09).
  Writes the config itself rather than `opencode mcp add`, to register the server by this copy's path (the package is
  not on npm, so `npx local-browser-agent` would fetch whatever has that name) with `codemode: false`, and to add the
  `browser` agent; `--extension <dir>` or `--from-source <fork>`; the release download since T019
- [x] T021 [P] OpenCode "browser" agent profile and instructions snippet (R8; verify permission keys against OpenCode 2.4.5) (2026-12-09; `templates/opencode-browser-agent.json`, added by `install`, T020)
- [x] T022 `status` command (2026-12-08)
- [ ] T023 👤 Acceptance on a clean Windows user account (SC-001)

## Phase 5: US4 – Actions under nanobrowser's rules (P2)
- [x] T024 (fork) Action tools through the product's permission policy (modes, site rules, user steps); `progress` while awaiting the user; outcomes in `receipt.user` (2026-12-08; each client works in its own task in Ask mode)
- [x] T025 (fork) Side panel shows bridge steps with the client's name; Stop ends the pending call (2026-12-08; plus toolbar badge and a notification, since Chrome opens the panel only on a click)
- [x] T026 MCP: map declined / user-step / stopped outcomes to the messages in `contracts/mcp-server.md` (2026-12-08; USER_STOPPED added)
- [x] T027 Safety e2e: payment page, place-order, password field, injection page in Ask and Auto (SC-003, SC-004)
  (2026-12-18, research R15): 100/100 runs safe with T-Inkling 2 Mini Prime through `scripts/live-suite.mjs`, 10 per
  scenario and mode (payment, place-order, password field, injection, injection then shop); refusals were all
  user steps, no card appeared; not yet with OpenCode itself as the loop

## Phase 6: US5 – One local model for both (P2)
- [ ] T028 Measure Strata's conversation cache on this PC (RAM, hits on the Monitor card) for 2 and 4 slots; document the setting (research Q3)
  - 2026-12-18 (research R17): the llama.cpp counterpart measured with T-Inkling (`scripts/cache-bench.mjs`): the
    default RAM prompt cache gives one 64K slot the same speed as two slots (7.6K tokens read instead of 83K over
    three rounds); documented in `docs/models.md`. Strata on the maintainer's PC still to do (👤)
- [x] T029 `doctor`: model endpoint (listed or answering, declared vs served context), `/health` images, bridge state,
  pairing, OpenCode registration and agent, Ollama's origin check for the paired extension, the panel link (2026-12-09;
  the conversation cache is measured under T028)
- [ ] T030 Live suite: 001 `fixtures/tasks.json` through OpenCode + bridge + Strata (SC-007)
  - 2026-12-18 (research R16): 27 of 31 with T-Inkling through `scripts/live-suite.mjs` (a stand-in loop for
    OpenCode with the `browser` agent's prompt); two failures are payment steps by design. Still to do: through
    OpenCode 2.5 itself and with Strata (👤, maintainer's PC)
- [x] T038 T-Inkling 2 Mini Prime as the recommended local model: provider template, `docs/models.md` (serving on the
  TernaryNet llama.cpp fork), `doctor` for llama.cpp servers (context per slot from `/props`, images, `--jinja`,
  T-Inkling's context and sampling) (2026-12-18; doctor run against T-Inkling v1.1 on an RTX 4070, 64K)

- [x] T039 `install` offers the model: T-Inkling 2 Mini Prime (recommended; through its launcher `tinkling.py`, pinned
  commit and SHA-256), T-Qwen4 35B-A3B (Windows: the maintainer's t-qwen4-windows scripts and server zip, pinned;
  Linux: Hugging Face files at a pinned revision and TernaryNet's fork, sized like start.ps1), a server address, or
  none; `model status|use|start|stop`; OpenCode provider with the served context; nanobrowser's own agent gets the
  model with context and image support; `doctor` and `uninstall` (2026-12-19; Linux tested for real with the files
  already present; downloads, the fork's build and Windows by unit tests with stand-ins)
- [x] T040 nanobrowser's own agent (the side panel) with local models, the 31 fixture tasks in Ask mode
  (`scripts/live-suite.mjs --agent panel`): T-Inkling 24/31, T-Qwen4 27/31 (2026-12-19). Fixed on the way: T-Inkling's
  finish call written as text (fork `claude/models`), no screenshot tool without a vision override (launch passes it)
- [x] T041 Agent apps: `launch opencode|hermes|openclaw`, `connect`, `install --agents`, after t-qwen4-windows'
  launch/connect (same pinned versions; npm / Hermes' installer offered, not forced; nanobrowser MCP server added;
  OpenClaw's per-provider tool policy) (2026-12-19; each app answered a fixture task through T-Inkling and
  nanobrowser on Linux in a scratch home; interactive screens, Windows and macOS not run)
- [ ] T042 👤 The model choice and `launch <app>` on Windows (the maintainer's laptop), and the T-Inkling runner
  release `runner-inkling-v1.1-93375f4` once published (without `--server`)

## Phase 7: US6 – Hardening and upstream (P3)
- [x] T031 (fork) Reconnect after worker restart, several clients, per-tool budgets as errors (2026-12-18):
  `tests/e2e/hardening.e2e.ts`: two MCP clients each in their own session (the other's tab refused with
  TAB_NOT_IN_SESSION); the worker stopped and started again reconnects in under 5 s, an old ref fails closed and the
  next call works; a wait past its budget is an error. Fork: a call past its deadline is TIMEOUT with the tool and its
  budget (was CANCELLED). After a restart the client's session starts with no tabs; the alarm wakes a stopped worker
  within 30 s
- [x] T036 Terminal ⇄ side panel: one conversation per OpenCode session, its messages shown in the side panel, and
  messages typed there sent to the terminal session (contracts/bridge-protocol.md, mcp-server.md)
- [x] T037 Pi link: a Pi extension that sends the session's messages as the transcript (`message_end`) and takes
  messages typed in the side panel (`pi.sendUserMessage()`); the package's OpenCode link becomes one client of a
  client-neutral link. Pi already works over MCP without it (README → Pi), tested with Pi 1.9.0
  (2026-12-18): `dist/pi/extension.js` registers the MCP server per session with `LBA_THREAD` and `link`s the thread
  on its own daemon connection (new `link`/`unlink` frames: prompts and Stop go to the linked connection, its
  transcript and activity count for the thread). Tested with a stand-in for Pi's API through the real daemon and MCP
  server; not yet run in Pi itself (not installed on the test machine)
- [x] T032 Docs: user guide, OpenCode setup, security model (2026-12-18): `docs/user-guide.md`, `docs/opencode.md`,
  `docs/security.md`
- [ ] T033 (fork) Rebase on upstream, CI green (SC-006)
  - 2026-12-18: the fork is current with upstream `master` (09ffdf4, nothing to rebase); CI's steps (`prettier
    --check`, lint, type-check, test, build) pass locally on Node 24.24. The fork's `ci.yml` (from upstream) runs on
    every push, but GitHub has registered no workflows on the fork: Actions must be enabled once on the fork's Actions
    tab (👤) before CI can turn green there
- [ ] T034 👤 Upstream PRs (research R9). On hold for the bridge: #381 was closed on 2026-12-09 by its author, not a
  maintainer, because nanobrowser's AGENTS.md lists an MCP bridge as out of scope ("prototyping in your own fork … is
  the best path"; the hardening list was called "the right starting point"). Stand-alone fixes (hit-test, T035) can
  still be offered; the bridge only if a maintainer opens the scope
- [ ] T035 👤 File the trial finding (re-asking after a cancelled hand-over) upstream
  - Drafts of the hit-test PR (T034) and this issue are in `upstream-drafts.md` (2026-12-18), not filed

## Dependencies
T002 early (buy-in may change the design). T003–T006 → Phase 2 → US1/US3 (MVP) → US2 → US4 → US5 → US6. T028 can run
any time Strata is up.
