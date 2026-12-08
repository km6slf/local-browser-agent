# Quickstart (developer)

## 1. Start Strata (laptop)
```powershell
strata launch --model compact --family qwen4-35b-a3b --context 128k --vision on
# check
curl http://127.0.0.1:8080/health
```
`/health` must show `"images": true` (see research Q2 if it doesn't).

## 2. Build and load the extension
```powershell
cd extension
npm install
npm run dev            # WXT: opens Chrome with the extension loaded, HMR on the side panel
npm run dev:edge       # same for Edge
npm run build          # .output/chrome-mv3 (Chrome and Edge both load this)
```
Manual load: `chrome://extensions` or `edge://extensions` → Developer mode → Load unpacked → `extension/.output/chrome-mv3`.

## 3. Try it
1. Click the Strata icon (or `Ctrl+E`); the status bar shows model, context, images.
2. On any article: "summarize this page" (US1).
3. On `tests/e2e/fixtures/shop` (served by `npm run fixtures`): "add the cheapest red item to the cart" (US2).

## 4. Tests
```powershell
npm test               # Vitest
npm run e2e            # Playwright, Chromium + Edge, mock LLM
npm run eval           # task suite against the live Strata at $env:STRATA_URL
```

## 5. A model server on another machine
Run Strata with `--host 0.0.0.0 --api-key <secret>` (ideally behind a TLS reverse proxy), put the URL + key in settings. The extension refuses a
non-loopback endpoint without a key.
