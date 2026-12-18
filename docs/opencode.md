# OpenCode setup

What `install` writes into OpenCode's global config, why, and how to do it by hand. OpenCode's global config is
`~/.config/opencode/opencode.json` (or `.jsonc`; `OPENCODE_CONFIG` overrides it).

## The MCP server

```json
"mcp": {
  "servers": {
    "nanobrowser": {
      "type": "local",
      "command": ["node", "<repo>/packages/local-browser-agent/dist/cli.js", "mcp"],
      "codemode": false
    }
  }
}
```

- **Name it `nanobrowser`, not `browser`.** OpenCode reserves tool names such as `click`, `navigate` and `snapshot`
  in its Code Mode `browser` namespace and hides an MCP server's tools of the same names there.
- **`"codemode": false`** (OpenCode 2.5): the tools become ordinary tool calls (`nanobrowser_read` …). In Code Mode the
  model writes JavaScript to call them, and local models often leave out `return` and see `null`.
- **By path, not `npx`.** The package is not published on npm: `npx local-browser-agent` would fetch whatever package
  has that name. `install` registers this copy's path, and `doctor` flags an `npx` command.
- Environment for the server (`"environment": { … }`): `LBA_AUTOLAUNCH=0` stops it from opening a browser;
  `LBA_STATE_DIR` moves the state directory; `LBA_OPENCODE_URL` and `LBA_OPENCODE_PASSWORD` point the terminal ⇄ side
  panel link at an OpenCode server it can't find by itself.

OpenCode 2.4 and 1.x keep MCP servers directly under `"mcp"` (no `"servers"`), and have no `codemode` switch.

## The browser agent

`install` adds the `browser` agent from
[opencode-browser-agent.json](../packages/local-browser-agent/templates/opencode-browser-agent.json): a short system
prompt (open a page once, read once, act by ref, give each action a purpose, stop at a declined approval or a user
step, say what the user must do) and permissions that deny skills and subagents and make `webfetch`, web search,
shell and file tools ask. Press Tab in OpenCode to switch to it. `install --no-agent` leaves it out.

## The model

Declare the context the server really runs (`limit.context`): with a smaller one OpenCode compacts on almost every
page read and the model reads pages again in a loop. For llama.cpp servers that is `-c` divided by `-np`. `doctor`
compares the two. Provider examples (T-Inkling, LM Studio, Ollama):
[opencode-providers.json](../packages/local-browser-agent/templates/opencode-providers.json); T-Inkling for OpenCode 1.x:
[models.md](models.md#opencode).

## Things to know

- **The background service (2.5):** sessions run in a service started by the first OpenCode window. Config changes
  need every OpenCode window closed; environment variables given to a later command don't reach it.
  `opencode run --standalone` uses a private server, which the side panel link cannot find.
- **The tool list is read once per session.** If the browser connects after the session started, start a new session.
- **Claude Code skills:** OpenCode loads skills from `~/.claude/skills`; `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`
  turns that off if one confuses the model.
- **OpenCode's own web search** asks to send queries to outside providers; it is unrelated to this project.
