# Contract: the subset of Strata's API we depend on

Checked against `Strata-main/serve/server.py` (local copy, 2026-12-07). Contract tests (T010) pin these.

## GET `{endpoint}/health`
```json
{ "status": "ok", "max_context": 32768, "model": "...", "images": false,
  "api_key": false, "loaded": true, "service": "strata" }
```
Used for: status bar, `max_context` → compaction threshold, `images` → offer `screenshot`, `api_key` → warn if the
extension has no key set.

## POST `{endpoint}/v1/chat/completions`
- Headers: `Content-Type: application/json`; `Authorization: Bearer <key>` when a key is set.
- Body: `model`, `messages` (system/user/assistant/tool; user content may include `image_url` parts when
  `images: true`), `tools` (OpenAI function format), `tool_choice: "auto"`, `stream: true`,
  `reasoning_effort`, `temperature`, `max_tokens`.
- Stream: SSE `data:` chunks with `choices[0].delta.{content, reasoning_content?, tool_calls[]}`, ending `[DONE]`.
- Abort: closing the connection cancels generation (Stop).
- Busy: with `parallel` = 1 a second client waits, so the request may sit before its first byte. Panel shows
  "waiting for Strata" after 2 s without a byte.

## Origin / auth
- Requests from `chrome-extension://<id>` are accepted without a key (`origin_allowed`, non-http scheme).
- Non-loopback endpoints (another machine, `--host 0.0.0.0`) **must** use `--api-key`; settings refuses to save such an
  endpoint without a key.

## Not depended on
`/v1/messages`, `/v1/responses`, `/settings`, `/mcp`, `/status` (may be used for a busy indicator later).
