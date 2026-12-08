# Quickstart (target experience, once built)

## For a user, from OpenCode
1. Start Strata (vision on).
2. In OpenCode: "set up the browser agent". OpenCode runs:
   ```
   npx -y local-browser-agent install
   ```
   It adds the `nanobrowser` MCP server to OpenCode (`opencode mcp add --global nanobrowser -- npx -y local-browser-agent mcp`),
   downloads the forked nanobrowser, and tells you the one manual step:
3. `npx local-browser-agent launch` opens a browser with nanobrowser. In nanobrowser: Settings → Providers → add
   Strata (as in the 001 trial), then Settings → Outside agents → turn on, copy the token, and run
   `npx local-browser-agent pair <token>`.
4. Restart OpenCode. Ask: "open http://127.0.0.1:5179/shop/ and tell me the cheapest red item."

Undo everything: `npx local-browser-agent uninstall`.

## For a developer
```
# this repo
cd packages/local-browser-agent && npm install && npm test
npm run fixtures            # test pages at http://127.0.0.1:5179/

# the fork
cd ../nanobrowser           # C:\Users\<you>\source\repos\nanobrowser, branch mcp-bridge
corepack pnpm install
corepack pnpm dev           # load dist/ unpacked
corepack pnpm lint && corepack pnpm type-check && corepack pnpm test
```
