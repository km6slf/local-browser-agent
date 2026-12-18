# Models

nanobrowser's own agent (the side panel) and OpenCode each have their own model settings: set up the same server in
both, or a different one in each. The [README](../README.md#models) has the table of tested servers; this page has the
details for serving a local model.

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
key (the server checks none unless started with `--api-key`). nanobrowser reads from the server that the model takes
images. `launch` sets this up by itself from OpenCode's default model, with its context.

llama.cpp's server answers browser extensions without extra settings (unlike Ollama's `OLLAMA_ORIGINS`).

### Check it

```
node packages/local-browser-agent/dist/cli.js doctor
```

For a llama.cpp server, `doctor` reads the context per slot from `/props` and compares it with OpenCode's
`limit.context`, and checks images (`--mmproj`), tool calls (`--jinja`) and, for T-Inkling, a context of at least 32K
and the sampling settings.
