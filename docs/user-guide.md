# User guide

How to set up `local-browser-agent`, use the browser from OpenCode, and stay in control of what the agent does. For
OpenCode's configuration in detail see [opencode.md](opencode.md); for local models, [models.md](models.md); for what
is protected and how, [security.md](security.md).

## 1. Set up (once)

You need Node 20 or later, OpenCode (2.5 recommended), a model server (see [models.md](models.md)), and Brave or Edge.
With neither browser, `launch` downloads Chrome for Testing.

```
git clone https://github.com/km6slf/local-browser-agent
cd local-browser-agent/packages/local-browser-agent
npm install && npm run build
node dist/cli.js install
```

`install` downloads the fork of nanobrowser (checked by SHA-256), unpacks it into the state directory, and adds to
OpenCode's global config the `nanobrowser` MCP server and the `browser` agent (backing the file up first).
`node dist/cli.js uninstall` undoes it.

In a terminal, `install` then lists your GPUs and memory and asks which model to use (shortened):

```
  1. T-Inkling 2 Mini Prime v1.1 (recommended)   8.4 GB download; ~11 GB of GPU memory at 64K; reads images
  2. T-Qwen4 35B-A3B                              32 GB download; 32 GB+ RAM; 10-11 GB GPU at 96K; text only
  3. A server you already run (LM Studio, Ollama, Strata, llama-server…): you give its address
  4. None for now
Choose 1-4 [1]:
```
 It downloads the model, starts its server and sets it up in OpenCode
and for nanobrowser's own agent; it asks before replacing a default model of your own. Without a terminal, or to
choose up front: `install --model t-inkling` (or `t-qwen4`, `none`, `http://127.0.0.1:1234/v1`). Then it offers
Hermes Agent and OpenClaw (`--agents hermes,openclaw`), which get the same model and the browser tools.

Later:

```
node dist/cli.js model status          # what is set up, whether it answers, its context
node dist/cli.js model use t-qwen4     # switch (the other model's server is stopped first)
node dist/cli.js model stop            # free the GPU
node dist/cli.js launch hermes         # model + browser + Hermes Agent, set up on first use (or opencode, openclaw)
```

A model of your own instead: add its provider to OpenCode (for T-Inkling, the `tinkling` provider in
[opencode-providers.json](../packages/local-browser-agent/templates/opencode-providers.json)) and set `limit.context`
to the context the server really runs. Quit OpenCode completely and start it again. Check everything:

```
node dist/cli.js doctor
```

Each line is `ok`, `info`, `warn` or `FAIL`, with the fix under it.

## 2. Use it

1. In OpenCode, press Tab until the agent is **browser**, and ask for something on the web: "Open
   http://127.0.0.1:5179/shop/ and add the cheapest red item to the cart" (`node scripts/serve-fixtures.mjs` in the repo
   serves the test pages).
2. The first browser call opens the browser by itself (`launch`): Brave, Edge or Chrome for Testing, with a profile
   of its own, nanobrowser paired, and nanobrowser's side panel open. Its output goes to `launch.log` in the state
   directory.
3. The agent's work appears in the side panel as a task named for the client (`opencode`) in **Recent tasks**: each
   step with the purpose the agent gave, your words from the terminal and its replies.
4. You can type in that task's message box: it goes to the terminal session as your message, and the agent answers
   there and in the panel.

**State directory:** `%LOCALAPPDATA%\local-browser-agent` on Windows, `~/.local/state/local-browser-agent` on Linux
(`$XDG_STATE_HOME` if set), or `LBA_STATE_DIR`. `status` prints it.

## 3. Approvals and your steps

- **Ask mode** (the default for every outside agent): a submit, send or delete waits for you. The side panel shows a
  card with what the agent wants to do and why; **Approve** or **Decline**. The toolbar icon shows `!` on that tab
  while it waits, and `•` while the agent works there.
- **Auto mode:** choose it in the task's panel when you trust the task. Writes then run without asking.
- **Your steps, in every mode:** payments, passwords and card numbers, sign-ins and access grants, and a page's
  `prompt` dialog. The agent prepares everything around them and tells you what to do; you do the step in the browser.
- **Stop** in the panel ends the agent's pending browser calls and its turn in OpenCode.
- If you don't answer a card within 15 minutes, the step is not done and the agent is told so.

## 4. Your everyday browser instead

Load the `extension` folder of the state directory unpacked (extensions page → Developer mode → Load unpacked), turn
on Settings → Outside agents in nanobrowser, copy the token and run `node dist/cli.js pair <token>`. Set
`LBA_AUTOLAUNCH=0` in the MCP server's environment if OpenCode should never open a browser itself.

In your everyday browser the side panel can't open by itself (Chrome opens an extension's panel only after a click).
Click nanobrowser's toolbar icon on the tab the agent works in; with notifications allowed (nanobrowser Settings →
Additional browser permissions), a notification appears when the agent starts a task.

## 5. Hand a chat to the terminal

In a nanobrowser chat, **Connect to terminal agent** (the terminal icon in the panel's header) gives that chat to the
agent: the OpenCode session that used the browser last continues in it, or the next one does. The agent gets the
chat's earlier messages once, marked so that only your lines count as your words.

## 6. Housekeeping

- Every OpenCode session that uses the browser adds a task to Recent tasks; delete old ones there.
- One paired browser at a time: pairing another browser replaces the pairing.
- After updating the fork's build, `launch` clears the profile's cached extension code; in your everyday browser,
  reload the extension.
- `node dist/cli.js status` shows the daemon (with its pid), the pairing and the connected browser. A stray daemon
  from a test run can be stopped by that pid.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "No browser is connected" | `doctor`; look at `launch.log`; is Settings → Outside agents on and paired? |
| The model fetches pages with `webfetch` or `curl` | Use the `browser` agent; it makes those tools ask |
| OpenCode compacts after every page read | Declare the model's real context in `limit.context` (`doctor` compares) |
| Tool results come back as `null` | Code Mode is on for nanobrowser: `"codemode": false` (`install` sets it) |
| nanobrowser's own agent gets 403 from Ollama | Set `OLLAMA_ORIGINS` to the extension's origin (`doctor` checks) |
| T-Inkling: "tools param requires --jinja flag" | Start llama-server with `--jinja` |
| T-Inkling crashes with a CUDA out-of-memory error on a 12 GB GPU | `-ub 256` and `GGML_CUDA_DISABLE_GRAPHS=1`, or a smaller `-c` ([models.md](models.md)) |
| Linux: "could not start its sandbox" | Install Brave or Edge from their packages ([security.md](security.md#the-browser-launch-opens)) |
