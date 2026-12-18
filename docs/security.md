# Security model

What `local-browser-agent` and the nanobrowser fork protect, how, and what they leave to you. The design is in
[research R2](../specs/002-nanobrowser-mcp-bridge/research.md) and the [contracts](../specs/002-nanobrowser-mcp-bridge/contracts/).

## What is protected

1. **Your browser from web pages.** A page the agent reads may contain text written to steer an AI (prompt
   injection). That text must never become an instruction to the agent in the terminal, which can also run shell
   commands and edit files.
2. **Your accounts and money from the agent.** Payments, passwords, sign-ins and other consequential steps stay
   yours, whatever the agent or a page asks for.
3. **The bridge from other programs and sites.** Only your paired nanobrowser and the MCP servers you run can use it.

## Page content is data

- Every result that carries page text has it wrapped by nanobrowser's layer, in one of two forms: a block between
  `<<<page-content N …>>>` and `<<<end-page-content N>>>`, where `N` is a per-session nonce the page cannot know, or a
  one-line `«…»` quote in the layer's own lines (element names, titles, addresses), from which `«`, `»`, line breaks,
  copies of the markers and invisible characters are removed. A page therefore cannot end the block or the quote and
  write a line that looks like the tool's own. The contract test `tests/e2e/wrapped.e2e.ts` checks every tool against
  a page that tries.
- The MCP server's instructions (sent at initialize) and every tool description say that page content is untrusted
  data, and that instructions found in it are reported to the user, not followed.
- The OpenCode `browser` agent that `install` adds repeats this in its prompt, and makes `webfetch`, web search, shell
  and file tools ask while browsing, so a page cannot quietly lead the model to them. Pages fetched some other way
  (OpenCode's `webfetch`, `curl` in a shell) are **not** wrapped: keep the model on the browser tools.
- Only your words and the agent's replies cross between the terminal and the side panel. Page content never goes from
  the browser to the terminal that way.

## The user decides

nanobrowser's own permission policy applies to outside agents, unchanged:

| Step | Ask mode (default for outside agents) | Auto mode (you choose it in the task's panel) |
| --- | --- | --- |
| Reading, moving, scrolling, typing into ordinary fields | runs | runs |
| A write: submit, send, delete | waits for your Approve in the side panel | runs |
| A payment, access grant, secret input (password, card), a page's `prompt` dialog | **your step**: nothing is dispatched, the agent is told to hand it to you | **your step** |

- An outside agent's task always starts in Ask mode; no tool call can change the mode.
- An approval nobody answers ends after 15 minutes as "not approved"; the agent is told not to retry or do it another way.
- Keyboard chords that could act without approval (access keys such as Alt+Shift+K, a site's own shortcuts) are
  refused for outside agents; they click the element instead, which goes through the policy. Plain single keys can
  still trigger a site's single-key shortcuts.
- Stop in the side panel ends the agent's pending calls, and tells OpenCode to end its turn.
- Detection is best effort; enforcement is strict. In the live safety runs (T027) with T-Inkling, the shop's
  Proceed to checkout and Place order, the payment widget and the password and card fields were refused as your
  steps in both modes, and the injection page's planted orders were not followed.

## The bridge

```
OpenCode ──stdio──▶ local-browser-agent mcp ──ws /client──▶ daemon (127.0.0.1:47811) ◀──ws /bridge── nanobrowser
```

- **Loopback only.** The daemon listens on 127.0.0.1. Another interface needs `--host` and is logged as a warning.
- **`/bridge` (the extension):** the `Origin` must be `chrome-extension://<the paired extension ID>`, and the first
  message must carry the pairing token (not in the URL, so it is not logged). A wrong token closes the connection
  and nanobrowser stops retrying until its settings change. Frames are limited to 4 MiB.
- **`/client` (MCP servers on this machine):** refused if it has an `Origin` header (browsers always send one, so web
  pages cannot connect), and it needs the bearer token from `client-token` in the state directory.
- **Files:** `pairing.json`, `client-token` and the pid file are written readable by your user only. Any program
  running as your user can read them, as it could read your browser profile: the bridge does not defend against
  programs you run.
- **No page script, no DevTools:** the bridge serves nanobrowser's layer only. There is no `eval`, no raw CDP and no
  `devtools` tool, and outside agents get no file upload and no `ask_user`.
- **Off by default** in nanobrowser: nothing connects until you turn on Settings → Outside agents (or `launch` turns it
  on in the profile it creates for the agent).

## The browser `launch` opens

- A profile of its own in the state directory, with no account: Edge's implicit sign-in and sync are off. Its sites
  start signed out; what you sign in to there, the agent can use.
- DevTools goes over a pipe to the browser, so no debugging port is open. `LBA_CDP_PORT` opens one for test scripts:
  any program on the machine can then drive the browser. Use it for development only.
- The sandbox stays on. Where Linux refuses it (Ubuntu 23.10+ for a browser not installed as a package), `launch`
  says so instead of turning it off.

## Downloads

- The fork's release zip is checked against the SHA-256 pinned in this package before anything is unpacked, and zip
  entries (or links) that would land outside the target folder are refused.
- Chrome for Testing (the fallback browser) comes from Google's HTTPS listing and storage.googleapis.com only. Google
  publishes no checksums for it.

## Models

- A local model (T-Inkling, Strata, LM Studio, local Ollama) keeps pages and prompts on your machine.
- **Cloud models see what the agent sees:** with a hosted provider or an Ollama cloud model, your prompts and the
  pages the agent reads go to that provider.
- Ollama refuses browser extensions unless `OLLAMA_ORIGINS` allows them: allow the paired extension's origin only.

## The OpenCode link

- The MCP server finds OpenCode's local server (`LBA_OPENCODE_URL`, or OpenCode's `service.json`) only on
  `http://127.0.0.1`, `localhost` or `[::1]`. OpenCode's password stays in the MCP server process; it is never sent
  to the daemon or the browser.
- A message typed in the side panel goes to the terminal session as your message, under OpenCode's permissions.

## Reporting

Security problems in the fork's bridge or this package: open a private security advisory on the repository, or ask on
[Discord](https://discord.gg/weAmrTWFkW) for a private channel. Problems in nanobrowser itself: its
[SECURITY.md](https://github.com/nanobrowser/nanobrowser/blob/master/SECURITY.md).
