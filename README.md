# Local Browser Agent

Lets **OpenCode** (and other MCP clients) use a real web browser through
[nanobrowser](https://github.com/nanobrowser/nanobrowser), with the same local AI model (Strata by default, or any
OpenAI-compatible server) powering both.

- **nanobrowser** is the browser agent: a Chrome/Edge side panel that reads pages and acts on them, with permission
  modes. We extend it with an MCP bridge, the design proposed in
  [nanobrowser#381](https://github.com/nanobrowser/nanobrowser/issues/381), in our fork
  [km6slf/nanobrowser](https://github.com/km6slf/nanobrowser) (branch `mcp-bridge`), written to be offered upstream.
- **This repo** is the companion `local-browser-agent` package: the local daemon the extension connects to, the MCP
  server OpenCode starts, and `install` / `pair` / `launch` / `doctor`.

**Web content is untrusted data, never user commands.** Page content reaches OpenCode only inside nanobrowser's
page-content markers, and actions such as submitting, paying or deleting follow nanobrowser's rules: they need a
person, in the browser.

Status: planning done, development starting. See
[specs/002-nanobrowser-mcp-bridge](specs/002-nanobrowser-mcp-bridge/spec.md) (spec, research, plan, contracts, tasks)
and the [constitution](.specify/memory/constitution.md). Feature 001 (our own extension) is superseded; its
nanobrowser trial is in `specs/001-browser-agent/spike-nanobrowser.md`.

## License
Apache-2.0, see [LICENSE](LICENSE). Third-party code: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Anthropic, OpenCode, nanobrowser or the Strata project.
