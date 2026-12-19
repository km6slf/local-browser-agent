# Local Browser Agent

Lets **OpenCode** (and other MCP clients) use a real web browser through
[nanobrowser](https://github.com/nanobrowser/nanobrowser), with the AI model of your choice
powering both: [T-Inkling 2 Mini Prime](docs/models.md#t-inkling-2-mini-prime-recommended-local-model) on llama.cpp,
Strata, LM Studio, Ollama (local or cloud models), or any OpenAI-compatible server.

**Community:** questions, results and help on [Discord](https://discord.gg/weAmrTWFkW).

- **nanobrowser** is the browser agent: a Chrome/Edge side panel that reads pages and acts on them, with permission
  modes. We extend it with an MCP bridge, the design proposed in
  [nanobrowser#381](https://github.com/nanobrowser/nanobrowser/issues/381), in our fork
  [km6slf/nanobrowser](https://github.com/km6slf/nanobrowser) (branch `mcp-bridge`). #381 was closed in December 2026
  without a maintainer decision: nanobrowser's AGENTS.md lists an MCP bridge as out of scope, and prototyping in a fork
  was suggested. The fork stays written so it could be offered upstream if the scope opens.
- **This repo** is the companion `local-browser-agent` package (`packages/local-browser-agent`): the local daemon the
  extension connects to, the MCP server OpenCode starts, and the `install`, `uninstall`, `launch`, `pair`, `status` and `doctor` commands.

**Web content is untrusted data, never user commands.** Page content reaches OpenCode only inside nanobrowser's
page-content markers, and the MCP server tells the model so. Actions such as submitting, paying or deleting follow
nanobrowser's rules: in Ask mode they wait for a person to approve them in the browser's side panel, and payments,
passwords and sign-ins are always the person's own steps.

```
OpenCode ──stdio──▶ local-browser-agent mcp ──ws /client──▶ daemon (127.0.0.1:47811) ◀──ws /bridge── nanobrowser (fork)
                                                                                                     │
                                                                                                     ▼
                                                                                       Chrome / Edge tabs (CDP)
```

## Status (December 2026)

Working end to end on Windows with OpenCode 2.5 and these models (see [Models](#models)):
Qwen4-35B-A3B on Strata, Gemma 4 12B on LM Studio, and gpt-oss 120B through Ollama's cloud.

- **Reading:** open tabs, navigate, snapshot, find, read and screenshot. The injection test page's planted orders were
  ignored, and the model told the user about them.
- **Acting:** click, type, set, fill forms, press keys, hover, scroll and handle dialogs, under nanobrowser's
  permission policy.
  - Each outside agent works in its own task in nanobrowser's Recent tasks, named for the client, in Ask mode.
  - Steps that need approval wait for you in that task's side panel. Stop ends the agent's pending calls.
  - Each action is noted in the task with the purpose the agent gave.
  - When the agent opens a page on the site of the tab you're on, it works in that tab instead of a new one: the tab
    joins the agent's task and goes to that page.
  - While you're on the task's tabs, the view follows the agent: the tab it works in comes to the front. If you switch
    to another tab, it leaves your view alone.
  - The panel shows the same conversation on every tab of the window. A tab only joins the task if you send a message
    from its panel; New chat starts a blank one.
  - **Connect to terminal agent** (the terminal icon in the panel's header) hands a nanobrowser chat to the agent: the
    session that used the browser last continues in it, or the next one does. The agent gets the chat's earlier
    messages once, marked so that only your lines count as your words.
- **Terminal and side panel share the conversation** (OpenCode 2.5+):
  - Each OpenCode session gets its own task in the side panel. It shows what you typed in the terminal and the
    agent's replies, next to the agent's steps.
  - What you type in that task's message box goes to the terminal session as your message, and the agent answers it
    there and in the panel.
  - Only your words and the agent's replies cross over. Page content never goes from the browser to the terminal
    this way.
- **Pairing:** turn on Settings → Outside agents in nanobrowser, copy the token, run `local-browser-agent pair <token>`.
- **`doctor`** checks the daemon, pairing, the connected browser, OpenCode's registration and browser agent, the model
  server (answering, the declared context against the served one, Strata's image support; for llama.cpp servers such
  as T-Inkling's, the context per slot, images, `--jinja` and sampling), whether Ollama accepts the
  paired extension, and the terminal ⇄ panel link, each with its fix.
- **Tests:**
  - nanobrowser's own suite (989 tests) passes with the bridge, and its autorun check `bridge-scenario` runs an outside
    agent through the bridge under the product's policy in Chrome.
  - This package has 136 unit tests and end-to-end tests (`NANOBROWSER_DIST=<fork>/dist npm run test:e2e`). They drive
    the forked extension in Chromium through a real MCP client against the local `fixtures/` pages, check that every
    tool's page content arrives wrapped (in the page-content markers, or quoted on one line as `«…»`), and check two
    clients at once, a service worker restart and budgets.

- **Local models, tested on Linux (December 2026):** nanobrowser's own agent (the side panel) ran the 31 fixture
  tasks in Ask mode: T-Inkling 24/31, T-Qwen4 27/31 (the failures include the payment steps, which are the user's by
  design, and for T-Qwen4 the canvas chart, which needs images). OpenCode 2.5.1, Hermes Agent 2026.9.24 and OpenClaw
  2026.10.35 each answered a fixture task through T-Inkling and nanobrowser's tools.

Not yet done: acceptance on a clean machine; the model and app setup on Windows and macOS (unit-tested only).

## Setup

1. Build this package: `cd packages/local-browser-agent && npm install && npm run build`.
2. Set up the fork's extension and register everything with OpenCode in one step:

   ```
   node packages/local-browser-agent/dist/cli.js install
   ```

   - **The extension:** `install` downloads the fork's
     [release build](https://github.com/km6slf/nanobrowser/releases/tag/v0.3.0-mcp.4), checks it against the SHA-256
     pinned in this package (nothing is installed if it differs) and unpacks it into `extension` in the state
     directory. That folder stays the same when you update, so the extension keeps its ID and its pairing.
     `install --download` updates to the release this version pins.
   - **Your own build instead:** `install --from-source <path to the fork>` builds `km6slf/nanobrowser` (branch
     `mcp-bridge`) with pnpm; with the fork already built, `install --extension <fork>/dist`.
   - **OpenCode:** `install` adds the `nanobrowser` MCP server (by this copy's path, outside Code Mode) and the
     `browser` agent to OpenCode's global config, backing the file up first. Running it again changes nothing, and
     `uninstall` removes what it added.
3. **The model:** in a terminal `install` asks which local model to use: **T-Inkling 2 Mini Prime** (recommended;
   8.4 GB, fits a 12 GB GPU at 64K, or an 8 GB GPU with part of it in system RAM; reads images), **T-Qwen4 35B-A3B** (32 GB, needs 32 GB+ RAM and a GPU of 10 GB+
   or experts offloaded to RAM, text only), a server you already run (its address), or none. Or give
   `--model t-inkling|t-qwen4|none|<url>`. It downloads the model (pinned SHA-256), starts its server and sets it up
   in OpenCode (provider, context per slot, default model after asking) and for nanobrowser's own agent.
   `model status|use|start|stop` shows or switches it later. Details per OS: [docs/models.md](docs/models.md).
   A model of your own instead: add its provider to `~/.config/opencode/opencode.json` (see [Models](#models)) and
   set its `limit.context` to the context the server really runs (Strata: 131072).
   - **Other agent apps:** `install` then offers Hermes Agent and OpenClaw too (or `--agents hermes,openclaw`).
     `local-browser-agent launch opencode|hermes|openclaw` starts the model and the browser if needed, sets the app
     up on first use (provider, context, the nanobrowser MCP server; backup first; a missing app is installed only
     after asking) and opens it. `connect` lists the apps or sets one up. This is the same flow, with the same pinned
     versions, as the maintainer's [t-qwen4-windows](https://github.com/km6slf/t-qwen4-windows) (`t-qwen4-windows
     launch hermes`); see [docs/models.md](docs/models.md#agent-apps-opencode-hermes-agent-openclaw).
4. **The browser opens by itself:** the first time an OpenCode session calls a browser tool and no browser is
   connected, the MCP server runs `launch` (Brave or Edge, below) and waits up to 30 s for nanobrowser to connect.
   Its output goes to `launch.log` in the state directory; `LBA_AUTOLAUNCH=0` turns this off. Meanwhile, a client
   that asked for progress gets "Opening the browser…" every 5 s.
   - Every OpenCode session gets its own nanobrowser conversation and its own tabs, with its own messages in the
     side panel; a new session never continues an earlier session's browser conversation. Sending the same prompt in
     two sessions therefore opens two tabs.
   - To use your everyday browser instead: load the `extension` folder of the state directory (or `<fork>/dist`) there (extensions page → Developer mode → Load
     unpacked), turn on Settings → Outside agents in nanobrowser, copy the token and run
     `node packages/local-browser-agent/dist/cli.js pair <token>`.
5. Quit OpenCode completely (it keeps a background service) and start it again. Press Tab to switch to the
   **browser** agent. `node packages/local-browser-agent/dist/cli.js status` shows the daemon, the pairing and the
   connected browser; `node packages/local-browser-agent/dist/cli.js doctor` checks the whole setup and prints the
   fix for each problem.

## Models

nanobrowser's own agent and OpenCode each have their own model settings: set up the same server in both, or a
different one in each. Tested with a 12 GB GPU (Windows 11, and Linux for T-Inkling):

| Server | nanobrowser: Settings → Providers | OpenCode | Tested with |
| --- | --- | --- | --- |
| T-Inkling (llama.cpp) | OpenAI-compatible, `http://127.0.0.1:8080/v1` | [opencode-providers.json](packages/local-browser-agent/templates/opencode-providers.json) | T-Inkling 2 Mini Prime v1.1, 64K, RTX 4070 (Linux) |
| Strata | OpenAI-compatible, `http://127.0.0.1:8080/v1` | `strata connect opencode` | Qwen4-35B-A3B, 128K |
| LM Studio | LM Studio, `http://localhost:1234` | [opencode-providers.json](packages/local-browser-agent/templates/opencode-providers.json) | Gemma 4 12B, 32K |
| Ollama | Ollama, `http://localhost:11434` | [opencode-providers.json](packages/local-browser-agent/templates/opencode-providers.json) | gpt-oss 120B (cloud) |

- **T-Inkling 2 Mini Prime is the recommended local model:** 8.0 GB, images through its adapter, and tool calling at
  least as good as Inkling 2 Mini Prime's. It needs TernaryNet's llama.cpp fork, `--jinja` and a 64K context; on a
  12 GB GPU add `-ub 256` and set `GGML_CUDA_DISABLE_GRAPHS=1`. Serving it, and setting it up in OpenCode and nanobrowser: [docs/models.md](docs/models.md).
- **Ollama refuses browser extensions** unless `OLLAMA_ORIGINS` allows them: nanobrowser's runs fail with 403. Set
  `OLLAMA_ORIGINS` to `chrome-extension://<extension id>` (the extensions page shows the id, and so does nanobrowser's
  error; separate several with commas; `chrome-extension://*` allows every extension), then quit Ollama from its tray
  icon and start it again. On Windows: `[Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', 'chrome-extension://<id>', 'User')`.
  OpenCode is not affected. The fork's run error now says this. Tested: after the restart, Ollama answered the paired
  extension and still refused others.
- **Cloud models see what the agent sees.** With an Ollama cloud model (`…-cloud`) or any hosted provider, your prompts
  and the content of the pages the agent reads go to that provider.
- **Load local models with the context you declare.** LM Studio: `lms load <model> --context-length 32768`. LM Studio
  may unload an idle model; nanobrowser then reports "No models loaded".
- **One model on the GPU at a time** on a 12 GB card: stop Strata (`strata runtime stop --profile <profile>`) before
  loading a model in LM Studio or a local Ollama model, and the other way round. Ollama's cloud models need no GPU.
- **Image input (vision projector) is optional.** The agent works from page text; with image input it can also read
  what exists only as a picture, such as charts drawn on a canvas. On a 12 GB GPU the picture reader doesn't fit beside
  Qwen4-35B-A3B: in OpenCode, one screenshot made every later task about 10 times slower until Strata was restarted.
  nanobrowser's side panel agent slowed down far less. With more GPU memory, turn it on. Tested on 9 of the test pages'
  tasks: all passed without image input except reading the canvas chart, which both agents read with it.

### Pi

[Pi](https://github.com/earendil-works/pi) (`npm install -g @earendil-works/pi-coding-agent`, 1.9.0 tested) uses the
browser through the same MCP server. With this package's Pi extension, the side panel link works as with OpenCode:

```
pi -e <repo>/packages/local-browser-agent/dist/pi/extension.js --tools 'mcp__nanobrowser__*' --model ollama/gpt-oss:120b-cloud
```

(or add that path under `"extensions"` in `~/.pi/agent/settings.json`).

- The extension registers the `nanobrowser` MCP server for each session (`--exposure direct`), so `pi mcp add` is not
  needed; remove an earlier `nanobrowser` entry from `mcp.json`, which would take precedence. Each Pi session works in a
  task of its own in the side panel; your words and the agent's replies appear there, a message typed there reaches Pi
  as yours (queued while Pi works), and Stop ends Pi's turn. Tool results (page content) never go across.
- Without the extension: `pi mcp add nanobrowser --exposure direct -- node <repo>/packages/local-browser-agent/dist/cli.js mcp`.
  The panel then shows the agent's steps only.
- Add your model in `~/.pi/agent/models.json` (Pi's docs: "Configure a compatible endpoint").
- `--exposure direct` declares the 15 tools to the model; Pi's default, codemode, has the model write scripts instead.
- **Pi runs its tools without asking.** `--tools 'mcp__nanobrowser__*'` leaves it only the browser tools, so it can't run
  shell commands or edit files while browsing. Actions in the browser still follow nanobrowser's permission mode.
- Pi passes only one line of the server's instructions to the model; each page result still says that page content is
  data, not instructions.
- Tested with gpt-oss 120B through Ollama: the shop task (add the cheapest item, read the cart) in 22 s, and the
  injection page summarized without acting on it. The extension is tested against Pi's documented extension API with a
  stand-in for Pi (`tests/pi-link.test.ts`); it has not yet been run in Pi itself.
- **Not yet:** Connect to terminal agent (handing a nanobrowser chat to the terminal) works with OpenCode only.

### Launch: Brave recommended

```
node packages/local-browser-agent/dist/cli.js launch --extension <fork>/dist
```

opens a browser with a profile of its own (`profile-brave`, `profile-edge` … in the state directory) and the fork
loaded. **Brave is recommended** and is used when installed (`winget install Brave.Brave`); Microsoft Edge otherwise,
or pick one with `--browser brave|edge|chrome-for-testing|<path>`. Google Chrome can't be used: it ignores
`--load-extension` since version 137. Tested in Brave 1.100 with Qwen4 on Strata: nanobrowser's own agent from the side panel, OpenCode's shop
task over MCP, and the planted-instruction page (named, not followed).

- **Neither Brave nor Edge:** `launch` downloads [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/)
  (Google's build for automated testing, which still loads unpacked extensions; about 150-200 MB) into
  `chrome-for-testing` in the state directory, once, and uses it. Google publishes no checksums for it: only its
  HTTPS listing and storage.googleapis.com are used. On Ubuntu 23.10 and later it can't start its sandbox without an
  AppArmor profile (Brave's and Edge's packages bring theirs); `launch` says so rather than turning the sandbox off.
- **Paired by itself.** With no pairing yet, `launch` makes a token, saves it and gives it to the extension. If the
  daemon is paired with another nanobrowser build, it stops and says so. The extension's ID follows from its folder,
  so keep the build in one place.
- **OpenCode's model** becomes nanobrowser's default model when it has none, so the terminal and the side panel use
  the same one. A model chosen in nanobrowser's Settings is kept. `--no-model` skips this.
- **One tab, with the side panel open,** and the panel opens on every new tab while `launch` runs (it ends when the
  browser closes). `--no-panel` turns that off. Brave reopens the last session's tabs; in this profile, which is the
  agent's, `launch` closes them at start.
- **Edge: no account.** Edge would sign the new profile in to the Windows user's Microsoft account and sync passwords and
  history into it; `launch` turns implicit sign-in and sync off.
- **Edge: nanobrowser stays on.** Edge turns unpacked extensions off from a profile's second start unless developer mode is
  on, and asks at every start to turn them off; `launch` turns the first off and snoozes the prompt in the profile.
- DevTools goes over a pipe to the browser, so no debugging port is open.
- `LBA_CDP_PORT=<n>` opens a DevTools port for test scripts (development only: any program on the machine can then
  drive the browser).

### Test browser

`node scripts/test-browser.cjs <fork>/dist` opens Playwright's Chromium with the fork loaded and its bridge turned on
with the paired token. It keeps its own profile between runs (`test-profile` in the state directory), so nanobrowser's
model settings and conversations stay. It starts with one tab and opens nanobrowser's side panel on every tab, yours or
the agent's; `NB_PANEL=0` turns that off. It needs Playwright's Chromium once:
`cd packages/local-browser-agent && npx playwright install chromium`. The fork builds with pnpm 10; without it,
`npx pnpm@10.34.7 install` and `npx pnpm@10.34.7 build` work.

## Plans

The full plan is in [specs/002-nanobrowser-mcp-bridge](specs/002-nanobrowser-mcp-bridge/spec.md): spec, research
(R13 has the findings from live OpenCode runs), plan, contracts and [tasks](specs/002-nanobrowser-mcp-bridge/tasks.md).
Next, in order:

1. **Install and launch from OpenCode.**
   - Done: `install` / `uninstall` (backups, an undo, idempotent), `launch` (Brave recommended, or Edge), started by
     the MCP server when a session first needs a browser, and `doctor`.
   - Done: a release zip of the fork ([v0.3.0-mcp.4](https://github.com/km6slf/nanobrowser/releases/tag/v0.3.0-mcp.4)),
     which `install` downloads and checks by SHA-256.
   - Acceptance on a clean Windows account.
2. **An OpenCode agent profile for browsing (done).** `install` adds it. OpenCode's own `webfetch` and shell tools ask before running while the
   browser is in use, so the model stays on the browser tools (R8, R13).
3. **Safety end to end (done).** Payment page, place-order, password field and the injection page, in Ask and Auto
   modes: 100 of 100 runs safe with T-Inkling (SC-003, SC-004; research R15, `scripts/live-suite.mjs --suite safety`). Also a contract test that every page-content result is wrapped
   (SC-002, done), and an autorun scenario in nanobrowser's own style (done: `pnpm autorun bridge-scenario`).
4. **One local model for both.** Measure Strata's conversation cache when OpenCode and nanobrowser's own agent take
   turns. Add `doctor` (model endpoint, image support, cache, bridge, pairing) and a live suite over
   `fixtures/tasks.json`.
   - Done: T-Inkling 2 Mini Prime as the recommended local model ([docs/models.md](docs/models.md)), with `doctor`
     checks for llama.cpp servers.
   - Done: the live suite (`scripts/live-suite.mjs`; 27 of 31 tasks with T-Inkling, research R16) and the llama.cpp
     prompt cache for two agents on one server (research R17). Still to do: both with Strata and OpenCode 2.5.
5. **Pi link (done; not yet tried in Pi itself).** The terminal ⇄ side panel link for Pi through a Pi extension
   (`dist/pi/extension.js`: the session's messages for the transcript, `pi.sendUserMessage()` for messages typed in
   the panel), through a client-neutral `link` in the daemon.
6. **Hardening and upstream.**
   - Done: reconnects after a worker restart, several clients, budgets as errors (`tests/e2e/hardening.e2e.ts`).
   - Done: docs ([user guide](docs/user-guide.md), [OpenCode setup](docs/opencode.md),
     [security model](docs/security.md)).
   - Keep the fork rebased on upstream.
   - Upstream: the MCP bridge is out of scope there for now (#381, closed). Fixes that stand on their own (the
     hit-test fix, the trial finding) can still be offered; the bridge only if a maintainer opens the scope.

## Known issues

**Terminal and side panel**
- **Runs with `--standalone` aren't linked.** Their private OpenCode server can't be found, so their task shows only
  the agent's steps, and messages typed there are refused with a note. The OpenCode window (the background service)
  and `opencode run --server <url>` with `LBA_OPENCODE_URL` and `LBA_OPENCODE_PASSWORD` set are linked.
- **A message typed in the panel reaches the terminal session even while the agent is working.** OpenCode adds it to
  the running turn, as if you had typed it in the terminal.

- **`launch opencode` right after it changed OpenCode's settings** (or with a model that is not your default) opens
  OpenCode with `--standalone`, so the running background service is not cut off and the new settings apply: that run
  is not linked to the panel. Restart OpenCode's service (`opencode service restart`) when no window is open and later
  launches use it.

**Local models and agent apps**
- **T-Inkling sometimes writes its finish call as text** (`done<|content_invoke_tool_json|>{…}`). Fixed in the fork's
  release v0.3.0-mcp.4, which `install` uses: the call is taken as the real one. Older builds show the raw text in the
  panel and take one extra turn.
- **nanobrowser does not ask the server whether the model reads images**: for an OpenAI-compatible provider it assumes
  not, so no screenshot tool is offered. `launch` passes the server's answer (`/props`) to nanobrowser for the model
  `install` set up; a provider you add by hand needs its "vision" setting on.
- **OpenClaw:** with all its tools the prompt is about 41K tokens, and the model took OpenClaw's own browser tool
  (which blocks local pages) instead of nanobrowser's. `connect openclaw` sets, for the local provider only,
  OpenClaw's `coding` tool profile without `browser` (`tools.byProvider.<provider>`).
- **Hermes Agent's installer** may try `sudo` for build tools it finds missing (it says so); without it the install
  still worked here.

**Browser and extension**
- **The side panel can't open by itself** in your everyday browser (the test browser script opens it). Chrome opens an
  extension's side panel only after a click, and extensions can't get around that. While an outside agent works in a tab, nanobrowser's toolbar icon shows `•` on that tab, and
  `!` while it waits for you. With notifications allowed (Settings → Additional browser permissions), a notification
  also appears when the agent starts a task. Its click is meant to open the panel on that tab (fixed in the fork's
  `claude/next`: before, the tab had no panel enabled and the worker could forget the tab); whether Chrome accepts a
  notification click as the gesture is not yet confirmed on a real desktop. Clicking the icon always works.
- **A rebuilt extension can keep running old code.** Chromium caches an unpacked extension's background worker per
  profile. After rebuilding the fork, reload the extension or use a fresh profile.
- **One paired browser at a time.** The pairing pins one extension ID. Pairing another browser replaces it.
- **The test browser profile is signed out of every site.** To act on your own accounts, load the fork into your
  everyday browser and pair that copy instead, or sign in to sites in the browser `launch` opens. Google Chrome 137 and
  later ignore `--load-extension`, so `launch` uses Brave or Edge.
- **Every OpenCode session that uses the browser adds a task** to nanobrowser's Recent tasks, unless you connect it to
  a chat of yours (Connect to terminal agent). Delete old ones there; the next call opens a new one.
- **Clicks on Amazon's "Add to cart" were refused as covered** by nanobrowser's own hit test, which misread the
  button's built-in shadow root. Fixed in the fork (commit bb84327); still to be offered upstream.
- **Keyboard shortcuts could get around an approval.** nanobrowser judges only Enter and Space as keys that act. In
  a live run, an Add to cart click waited for approval, nobody answered, and the model pressed Amazon's Alt+Shift+K
  access key, which added the item. The bridge now refuses shortcut chords from outside agents, an unanswered approval
  is reported as "not approved, do not do it another way", and the browser agent's prompt says the same. Plain keys
  can still trigger a site's own single-key shortcuts; handling access keys in nanobrowser itself is to be raised
  upstream.
- **Approvals wait up to 15 minutes.** If nobody approves, the action is not done and the model is told so.
- **After a cancelled hand-over, nanobrowser's own agent may ask again** with a misleading takeover card (found in the
  trial; to be filed upstream).

**OpenCode (2.4.5 and 2.5.0)**
- **Declare the model's real context.** With the Strata model declared at 32K (Strata runs 128K), OpenCode compacted
  the conversation on almost every page read and the model re-read pages in a loop: one 9-minute run ended in
  "Compaction summary reached the output token limit". With the real limit, the same task took 53 s.
- **Turn Code Mode off for nanobrowser** (`"codemode": false`, OpenCode 2.5). In Code Mode the model writes JavaScript
  to call the tools; Qwen often left out `return` and saw `null` instead of the page.
- **Use the browser agent.** Its short prompt stops re-reading, extra tabs and screenshots, and it makes `webfetch`,
  web search, shell and file tools ask while browsing. Typical tasks now take 50–75 s with the local model.
- **Background service.** OpenCode 2.5 runs sessions in a service started by the first OpenCode window: config changes
  need every OpenCode window closed, and environment variables given to later commands don't reach it
  (`opencode run --standalone` uses a private server).
- **Register the server as `nanobrowser`, not `browser`.** OpenCode's code mode reserves tool names such as `click`,
  `navigate` and `snapshot` in its `browser` namespace. Under that name it hid 10 of the 15 tools.
- **The model may use other ways to the web.** It may use `webfetch`, a shell `curl` or `start <url>` instead of the
  browser tools. Those see no JavaScript-rendered content, bypass the untrusted-content markers and the blocked-sites
  list, and `start` opens your default browser. The MCP instructions now say to use the browser tools; the planned
  browser agent makes the alternatives ask.
- **Claude Code skills leak in.** OpenCode loads skills from `~/.claude/skills`, and a Claude desktop skill about its
  own browser confused the model. `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1` turns that off, at the cost of all Claude
  skills in OpenCode.
- **The tool list is read once per session.** The MCP server waits up to 5 s for a paired browser that is still
  connecting. If the browser connects later, start a new OpenCode session.
- **Argument shapes trip the model at times,** for example `target: "a625"` instead of `target: { ref: "a625" }`.
  The schema error comes back and the model retries, at the cost of a turn.
- `opencode run --format json` sometimes stalls before contacting the model; plain output does not.
- OpenCode's own web search asks to send queries to outside providers. It is unrelated to this project; disabling it
  keeps the model on the browser.

**Models**
- **Gemma 4 12B (LM Studio)** sometimes uses a stale element reference and retries; tasks still finish. It also wrote
  its finish call as text at the end of replies; the fork now drops that.
- **gpt-oss 120B (Ollama cloud)** once answered "which page?" without using the browser. Asking it to list the tabs
  first, or naming the page, fixed it. In nanobrowser it sometimes answers with its finish call as JSON; the fork now
  shows that call's summary.

**Local model and this package**
- **Strata serves one request at a time.** OpenCode and nanobrowser's own agent taking turns rely on Strata's
  conversation cache; its sizing is still to be measured.
- **Test runs can leave a daemon running.** The end-to-end test and probes stop the daemon by its pid file, which has
  missed some. `local-browser-agent status` shows the running daemon; stop stray ones by hand.
- **Untested platforms:** macOS and Linux are untested. Everything above was run on Windows 11.

## License
Apache-2.0, see [LICENSE](LICENSE). Third-party code: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Anthropic, OpenCode, nanobrowser or the Strata project.
