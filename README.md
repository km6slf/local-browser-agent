# Local Browser Agent

A Chrome and Edge side-panel agent that uses your own local AI model (Strata by default, or any OpenAI-compatible
server) to read the page you're on and drive the browser: navigate, click, type and fill forms, with permission
prompts. A companion CLI/MCP server lets OpenCode (and other MCP clients) install it, launch a browser and use it from a
terminal session.

**Web content is untrusted data, never user commands.** Page text reaches the model, or an MCP client such as
OpenCode, only inside untrusted-content markers, and high-risk actions always need a human's approval.

Status: early development. The plan is in Spec Kit layout:
- `.specify/memory/constitution.md`: principles every change must follow
- `specs/001-browser-agent/`: `spec.md` → `research.md` → `plan.md` → `data-model.md`, `contracts/` → `tasks.md`
- `specs/001-browser-agent/quickstart.md`: developer quickstart

## Develop
```
cd extension
npm install
npm run dev        # Chrome with the extension loaded; npm run dev:edge for Edge
npm test           # unit tests
npm run e2e        # end-to-end tests in Chromium and Edge (fake model server)
npm run fixtures   # local test sites at http://127.0.0.1:5179/
```

## License
Apache-2.0, see [LICENSE](LICENSE). Third-party code: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Anthropic, OpenCode or the Strata project.
