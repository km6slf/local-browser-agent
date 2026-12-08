# Contract: Browser tools offered to the model

The same tools are offered to MCP clients (US6) with a `browser_` prefix (`browser_click`, …), the same schemas,
the same gate, and results wrapped as untrusted content (`<untrusted-web-content source="https://…">…</untrusted-web-content>`
plus any injection flags).

Few tools, short names, strict schemas (constitution IV). All element-targeting tools take a `ref` from the latest
snapshot. Every result is a short text the model can read, plus a fresh snapshot when the page changed.
`risk` is the default; `agent/risk.ts` can raise it from context (URL, element label, field type).

| Tool | Args (JSON schema summary) | Result | Default risk |
| --- | --- | --- | --- |
| `read_page` | `{ mode?: "snapshot" \| "text", full?: boolean }` | snapshot or Readability Markdown | low (no site permission needed for the active tab in Q&A) |
| `find` | `{ query: string }` | matching refs with labels (text + accessible name search) | low |
| `navigate` | `{ url: string }` \| `{ action: "back"\|"forward"\|"reload" }` | new URL + snapshot | low; blocked list applies |
| `click` | `{ ref: string, button?: "left"\|"right", double?: boolean }` | outcome + snapshot | high if label/role matches submit/pay/send/delete/publish… |
| `type` | `{ ref: string, text: string, clear?: boolean, submit?: boolean }` | field value after | high if `submit` or the field is password / cc-* / OTP (→ refused, user types) |
| `press_key` | `{ keys: string }` e.g. `"Enter"`, `"Control+A"` | outcome | high for `Enter` in a form with a submit |
| `select_option` | `{ ref: string, values: string[] }` | selected values | low |
| `set_checked` | `{ ref: string, checked: boolean }` | state | low |
| `scroll` | `{ ref?: string, direction: "up"\|"down", amount?: "page"\|"half"\|"end" }` | snapshot | low |
| `hover` | `{ ref: string }` | snapshot | low |
| `wait_for` | `{ text?: string, ms?: number }` (max 10000) | found/not | low |
| `tabs` | `{ action: "list"\|"switch"\|"open"\|"close", tabId?: number, url?: string }` | tab list / active | low (close = high if the tab isn't one the agent opened) |
| `screenshot` | `{ ref?: string }` | image part | low; **offered only when `/health` says `images: true`** |
| `upload_file` | `{ ref: string }` | asks the user to choose the file in the panel | high (always confirmed) |

## Rules
- Unknown or stale `ref` → error `"ref e42 is stale; page changed"` + fresh snapshot (no silent guessing).
- Each action highlights the target (content-script overlay) for 600 ms before acting.
- After any action: wait for network idle ≤ 2 s or DOM settle, then snapshot.
- High-risk → `gate` emits `confirm-request` to the panel; the loop pauses until Allow/Deny. Deny returns
  `"user denied: <reason>"` to the model.
- Blocked → error `"this site is blocked for actions"`; the model must not retry.
