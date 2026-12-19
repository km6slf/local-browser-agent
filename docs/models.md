# Models

nanobrowser's own agent (the side panel) and OpenCode each have their own model settings: set up the same server in
both, or a different one in each. The [README](../README.md#models) has the table of tested servers; this page has the
details for serving a local model.

## Set up by `install`

`install` asks which model OpenCode and nanobrowser's own agent should use (or take `--model`), downloads it, starts
its server and sets both up:

| | T-Inkling 2 Mini Prime v1.1 (recommended) | T-Qwen4 35B-A3B |
|---|---|---|
| Download | 8.4 GB (model 8.0 GB, image adapter 0.35 GB) | 32 GB (two files) |
| GPU memory | about 11 GB at 64K with images: fits a 12 GB NVIDIA GPU; smaller GPUs keep part of it in RAM (slower) | about 10-11 GB at 96K; smaller GPUs keep some experts in RAM (slower) |
| System RAM | a few GB | 32 GB or more (its 21.8 GB table stays in RAM) |
| Images | yes | no (text only) |
| Context `install` sets up | 64K | the largest that fits the free GPU memory, 32K-96K |
| Port | 8080 | 8070 |

```
node dist/cli.js install                          # asks (in a terminal)
node dist/cli.js install --model t-inkling        # or t-qwen4, none, or http://127.0.0.1:1234/v1 (a server you run)
node dist/cli.js model status                     # what is set up, whether it answers, its context and images
node dist/cli.js model use t-qwen4                # switch (stops the other model's server first: one GPU, one model)
node dist/cli.js model start | model stop         # its server (launch starts it too when it is not running)
```

What it does:

- **T-Inkling:** fetches the model's own launcher, [`tinkling.py`](https://github.com/km6slf/T-Inkling-2-Mini-Prime)
  (one Python file; Python 3.9 or later), from its repository at a pinned commit and checks its SHA-256, then runs it:
  `tinkling.py download` gets the model, the image adapter and a prebuilt `llama-server` of TernaryNet's fork for your
  system (SHA-256 checked), and `tinkling.py launch` places the model on your GPU(s) and starts the server at 64K with
  images, on 127.0.0.1 only. Its files stay in the launcher's folder (`TINKLING_HOME`, else
  `~/.local/share/t-inkling` or `%LOCALAPPDATA%\T-Inkling`), so `tinkling.py` itself uses the same downloads.
  - The prebuilt servers are release `runner-inkling-v1.1-93375f4` of the model's repository. Until it is published,
    or with your own build: `--server <path to llama-server>`. Files you already have: `--model-file`, `--mmproj`.
- **T-Qwen4, Windows:** uses the maintainer's [t-qwen4-windows](https://github.com/km6slf/t-qwen4-windows) scripts:
  `start.ps1`, `common.ps1`, `stop.ps1` and `context-relay.py`, fetched at a pinned commit (SHA-256 checked), and its
  prebuilt server zip (RTX 20-50, CUDA 13 runtime included: needs an NVIDIA driver 580 or newer), into
  `%LOCALAPPDATA%\T-Qwen4\t-qwen4-windows`; the model goes into its `models` folder. Already have that repository set
  up? `--tqwen4-dir <folder>` uses it as it is. `start.ps1 -Detach` sizes the context and the experts kept in RAM to
  the free GPU memory and starts llama-server with the continuation relay in front (8070; the server itself on 8071).
  It needs Python 3.10 or later for the relay.
- **T-Qwen4, Linux:** downloads the two files from Hugging Face at a pinned revision (sizes and SHA-256 checked,
  resumable) into `~/.local/share/t-qwen4/models` (or `--model-dir` with files you have; they are checked once),
  builds TernaryNet's llama.cpp fork (tag `t-qwen4-v1.1-7e92780`; needs git, cmake, a C++ compiler and the CUDA
  toolkit) unless you give `--server`, and starts llama-server with `start.ps1`'s settings and sizing (f16 KV cache, the
  table in RAM, `--cache-ram 8192`, its sampling), without the relay.
- **OpenCode:** adds the provider (`tinkling`, `tqwen4`, or `local-server` for an address you gave) with the context
  the server reports per slot, makes it the default model (in a terminal it asks first when you have another default;
  `--keep-default` never changes it) and keeps a backup. `uninstall` removes what it added and sets the default back.
- **nanobrowser's own agent:** the next `launch` sets the same model in the side panel, with the server's context and
  image support. A model you chose in nanobrowser's Settings is kept; one `install` set earlier is replaced when you
  switch. In your everyday browser, add it in Settings → Providers by hand (below).
- **macOS:** T-Inkling through its launcher (Apple GPUs); T-Qwen4 is not set up there: start it yourself and give its
  address.

**Tested so far:** on Linux, T-Inkling through the launcher with `--server`, `--model-file` and `--mmproj` (the prebuilt
servers were not yet published), and T-Qwen4 with `--server` and `--model-dir` (files already downloaded, fork already
built). nanobrowser's own agent ran the 31 fixture tasks (Ask mode) with each: T-Inkling 24/31, T-Qwen4 27/31. The downloads, the fork's build and the Windows steps are covered by unit tests with stand-ins only: not yet run
on real hardware.

## Agent apps: OpenCode, Hermes Agent, OpenClaw

```
node dist/cli.js launch hermes            # or opencode, openclaw; --project <dir>, --no-open, --install
node dist/cli.js connect                  # which apps are installed, tested, set up
node dist/cli.js connect openclaw         # set one up (all = every app); --install installs a missing one
node dist/cli.js install --agents hermes,openclaw [--install-agents]
```

`launch <app>` does what t-qwen4-windows' `t-qwen4-windows launch <app>` does, for whichever model `install` set up:

1. starts the model's server if it does not answer (and reads the context it really runs);
2. opens the browser with nanobrowser in the background if none is connected (log: `browser.log` in the state
   folder); it stays open after the app closes;
3. sets the app up when it never was, or the model or its context changed; a missing app is installed only after you
   say yes (or with `--install`);
4. opens the app in this terminal, in `--project` (default: the current folder).

What it writes (a backup of each file first; nothing when nothing changes):

| App | How | Model | Browser tools |
|---|---|---|---|
| OpenCode | `opencode.json` (as `install`) | provider with the context per slot; default after asking | the `nanobrowser` MCP server |
| Hermes Agent | `hermes config set` | provider `lmstudio` with `context_length` (Hermes refuses a window under 64K from its other local providers), compression at 60% | `mcp_servers.nanobrowser` |
| OpenClaw | `openclaw config patch` | provider with `contextWindow`, `contextTokens` 71% of it, compaction | `mcp.servers.nanobrowser`; for this provider only, the `coding` tool profile without OpenClaw's own `browser` tool |

- **Your own default model is kept unless you say so:** in a terminal it asks; `--make-default` / `--keep-default`
  answer up front, and without a terminal it is kept. Kept, OpenCode lists the model next to yours (and `launch`
  uses it for that run only), OpenClaw lists it, and Hermes gets a profile of its own (`hermes -p tinkling`). An app
  installed just now has a placeholder default, which is replaced.
- **Installing an app** (the versions t-qwen4-windows tested, pinned the same way):
  - OpenCode 2.5.1 (`@opencode/cli`) and OpenClaw 2026.10.35 with npm; OpenClaw needs Node.js 24.16+ or 26.1+.
    On Linux and macOS, when npm's global folder is not yours, into `~/.local` (`~/.local/bin` must be on PATH); on
    Windows into npm's folder in your profile. No administrator rights.
  - Hermes Agent 2026.9.24 with its own installer (`install.sh`, on Windows `install.ps1`) from the commit of tag
    v2026.9.24, checked by SHA-256 before it runs; it sets Python up with uv in `~/.hermes` and links
    `~/.local/bin/hermes`. Its own browser (Playwright) is skipped: nanobrowser is the browser.
- **Shared with t-qwen4-windows:** the versions, the `hermes config set` / `openclaw config patch` route and their
  values (60% compaction, OpenClaw's 71% token margin), asking before changing a default, and the launch steps. This
  package adds the nanobrowser server itself (t-qwen4-windows copies OpenCode's MCP servers into the other apps),
  OpenClaw's per-provider tool policy, and Linux/macOS. `uninstall` removes the nanobrowser server from Hermes and
  OpenClaw; their model settings stay, with the backups listed.
- **Tested (Linux, scratch home, T-Inkling at 64K):** OpenCode 2.5.1 (`opencode run`), Hermes Agent 2026.9.24
  (`hermes -z`) and OpenClaw 2026.10.35 (`openclaw agent --local`) each opened a fixture page with nanobrowser's tools
  and answered correctly. The interactive screens (`hermes`, `openclaw tui`) were not driven; Windows and macOS are
  covered by unit tests only.

## T-Inkling 2 Mini Prime (recommended local model)

[T-Inkling 2 Mini Prime](https://huggingface.co/km6slf/T-Inkling-2-Mini-Prime) v1.1 is an 8.0 GB ternary build of
Inkling 2 Mini Prime that fits on one consumer GPU. It reads images with its image adapter, its tool calling scores at
least as well as Prime's (BFCL, tau2-bench), and it runs on llama.cpp's OpenAI-compatible server, so OpenCode,
nanobrowser and Pi all use it the same way.

### Serve it

The model needs **TernaryNet's llama.cpp fork** ([TernaryNet/llama.cpp](https://github.com/TernaryNet/llama.cpp), tag
`inkling-v1.1-93375f4`): stock llama.cpp, Ollama and LM Studio cannot load its ternary weights. The fork has kernels for
NVIDIA (CUDA), Apple (Metal) and CPU. Build it and download the model and image adapter as the model's
[Linux](https://github.com/km6slf/T-Inkling-2-Mini-Prime/blob/main/docs/INSTALL-linux.md) and
[Windows](https://github.com/km6slf/T-Inkling-2-Mini-Prime/blob/main/docs/INSTALL-windows.md) guides say. Then start the
server with the context agents need:

```bash
# Linux, from the T-Inkling repository (scripts/run-linux.sh); the image adapter next to the model is found by itself
GGML_CUDA_DISABLE_GRAPHS=1 LLAMA_SERVER=<fork>/build/bin/llama-server \
  scripts/run-linux.sh T-Inkling-2-Mini-Prime.gguf 65536 -ub 256
```

```powershell
# Windows (the script takes no extra llama-server options: on a 12 GB GPU, start the server by hand as below)
scripts\run-windows.ps1 -Model T-Inkling-2-Mini-Prime.gguf -Context 65536 -Server <fork>\build\bin\Release\llama-server.exe
```

or by hand:

```bash
GGML_CUDA_DISABLE_GRAPHS=1 llama-server -m T-Inkling-2-Mini-Prime.gguf --mmproj mmproj-Inkling-2-Mini-Q8_0.gguf \
  -ngl 99 -fa on -c 65536 -np 1 -ub 256 -ctk q8_0 -ctv q8_0 --jinja \
  --temp 0.6 --top-p 1.0 --top-k 0 --min-p 0.0 --alias t-inkling-2-mini-prime \
  --spec-type ngram-mod --spec-ngram-mod-n-match 24 --spec-ngram-mod-n-min 48 --spec-ngram-mod-n-max 64 \
  --host 127.0.0.1 --port 8080
```

- **`--jinja` is required:** the browser tools are tool calls, and without it the server refuses every request that
  has tools. `local-browser-agent doctor` checks it.
- **64K context** (`-c 65536`): OpenCode's prompt and the 15 browser tools take about 15K tokens before the first page.
  With `-np 2` (two conversations at once, for example OpenCode and nanobrowser's side panel agent without waiting for
  each other), each slot gets half of `-c`: declare that half in OpenCode.
- **12 GB GPUs (RTX 4070):** 64K with the image adapter fits with `-ub 256` and `GGML_CUDA_DISABLE_GRAPHS=1` (on
  Windows, `$env:GGML_CUDA_DISABLE_GRAPHS = "1"` before starting it). Measured on Linux: a 62K-token prompt peaked
  at 11.2 of 11.9 GB; prompts are read at about 1,250 tokens/s at 62K, and answers come at about 70 tokens/s (81 with
  CUDA graphs). Without these, live browser runs crashed the server with CUDA out-of-memory errors: the default batch
  size on the first request, `-ub 256` alone at about 14K tokens and `-ub 128` at about 54K, when CUDA graphs were
  built for a longer context. One slot of 64K or two of 32K fit; not more.
- **Smaller GPUs:** the run scripts take `RAM_EXPERTS=N` (Windows: `-RamExperts N`) to keep N expert layers in system
  RAM, slower but smaller; see the model's [memory guide](https://github.com/km6slf/T-Inkling-2-Mini-Prime/blob/main/docs/MEMORY.md).
- **Sampling:** the model was tested with temperature 0.6, top-p 1.0, top-k 0 and min-p 0; the server uses them for
  requests that set none. `doctor` says when the server's defaults differ.
- **Port:** the examples use 8080, as the model's card does. Strata also defaults to 8080: run one of them on another
  port, and use that port below.

### OpenCode and nanobrowser on one server

When OpenCode and nanobrowser's own side panel agent use the same server, their conversations take turns. llama-server
keeps a finished conversation's state in system RAM (its prompt cache, `--cache-ram`, 8192 MiB by default) and puts it
back when that conversation's next request comes, so each turn reads only what is new. Measured with
`scripts/cache-bench.mjs` (two conversations of about 15K and 7K tokens taking turns, four rounds, RTX 4070):

| Server | Tokens read after the first round | Prompt time |
|---|---|---|
| `-np 1`, default `--cache-ram` | 7,632 (75,288 from the cache) | 5.4 s |
| `-np 1 --cache-ram 0` | 82,920 (each turn reads the whole conversation again) | 41.7 s |
| `-np 2` (two slots of 32K) | 7,632 | 5.2 s |

- **Keep the default** (or raise `--cache-ram`): one slot of 64K with the RAM cache is as fast as two slots here, and
  leaves OpenCode the full 64K. One cached conversation took 1.5–3.6 GB of RAM in these runs, so the default keeps two
  or three.
- `-np 2` helps only when both agents must run at the same moment; each then gets 32K, so declare 32768 in OpenCode.
- Strata's conversation cache (its Monitor card) is the same idea; measuring it is left for a Strata machine.

### OpenCode

Add the `tinkling` provider from [opencode-providers.json](../packages/local-browser-agent/templates/opencode-providers.json)
to `~/.config/opencode/opencode.json` and set `"model": "tinkling/t-inkling-2-mini-prime"`. Set `limit.context` to the
server's context per slot (`-c` divided by `-np`). For OpenCode 1.x, the same provider is written as:

```json
"provider": {
  "tinkling": {
    "npm": "@ai-sdk/openai-compatible",
    "options": { "baseURL": "http://127.0.0.1:8080/v1" },
    "models": { "t-inkling-2-mini-prime": { "limit": { "context": 65536, "output": 8192 } } }
  }
}
```

### nanobrowser

Settings → Providers → OpenAI-compatible, base URL `http://127.0.0.1:8080/v1`, model `t-inkling-2-mini-prime`, any API
key (the server checks none unless started with `--api-key`). nanobrowser does not ask the server whether the
model takes images: for an OpenAI-compatible provider it assumes not, so turn the model's vision setting on, or no
screenshot tool is offered. `launch` sets all this up by itself (from the model `install` set up, else OpenCode's
default model), with the context and image support the server reports (`/props`).

llama.cpp's server answers browser extensions without extra settings (unlike Ollama's `OLLAMA_ORIGINS`).

### Check it

```
node packages/local-browser-agent/dist/cli.js doctor
```

For a llama.cpp server, `doctor` reads the context per slot from `/props` and compares it with OpenCode's
`limit.context`, and checks images (`--mmproj`), tool calls (`--jinja`) and, for T-Inkling, a context of at least 32K
and the sampling settings.
