# Draft comment for nanobrowser#381 (for the user to post)

---

I'd like to help build this. I use nanobrowser 0.3.0 with a local model (Strata, Qwen4-35B-A3B, OpenAI-compatible)
and want OpenCode to use the same browser through MCP. A quick trial on local fixture pages went well: page reading,
actions, forms, an injection page and the payment hand-over all behaved.

My plan follows the architecture in this issue, in a fork first, as small PRs if you agree:

1. **`AGENTS.md` scope change plus a short design doc**: the bridge as the one external entry point. The layer itself
   doesn't change.
2. **Bridge module, read-only tools** (`navigate snapshot find read screenshot tabs wait`): a new worker module that
   imports the layer only through `src/browser-control/index.ts`, with pairing in Settings (off by default).
3. **Action tools under the product's own policy**: Ask/Auto, site rules, user steps, with cards in the side panel and
   bridge steps shown there. Stop ends a pending call.
4. **Hardening**: reconnection, several clients, budgets surfaced as errors.

The daemon and stdio MCP adapter would live in a separate npm package, not in this repo, so the extension gets no new
dependencies.

I'd also add some hardening on top of the proposal: bind 127.0.0.1 only; accept only an `Origin` of
`chrome-extension://<paired ID>`; send the token in the first message rather than the URL; cap message sizes; wrap
every page-content result with the layer's `untrusted()`; and allow no eval, devtools or raw CDP over the bridge.

Questions:
- Are you open to this direction, and to lifting the two `AGENTS.md` lines for it?
- Pairing: is a token copied from Settings acceptable for v1, or would you prefer another flow?
- Would you prefer native messaging over a localhost WebSocket? It needs no port, but each browser needs a registry
  entry and reconnection is harder.

Happy to start with the design doc PR.
