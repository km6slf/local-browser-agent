# Contract: side panel ⇄ service worker

Transport: `chrome.runtime.connect({ name: "panel:<windowId>" })`. The open port also keeps the MV3 worker alive
during a run. All messages are `{ type, ...payload }`, validated with Zod on both ends.

## Panel → worker
| type | payload |
| --- | --- |
| `chat.send` | `{ conversationId, text, attachments?, mode: "ask" \| "act" }` |
| `run.approvePlan` | `{ runId, approved: boolean, editedPlan?: string }` |
| `run.confirm` | `{ runId, stepId, decision: "allow_once" \| "allow_site" \| "deny" }` |
| `run.stop` | `{ runId }` |
| `run.resume` | `{ runId }` |
| `settings.test` | `{}` |

## Worker → panel
| type | payload |
| --- | --- |
| `status` | `{ reachable, model, maxContext, images, busy, error? }` |
| `token` | `{ messageId, text, channel: "answer" \| "thinking" }` |
| `step` | `Step` (data-model) |
| `plan` | `{ runId, plan: string }` (ask_first mode) |
| `confirm.request` | `{ runId, stepId, tool, target, summary, risk, reason }` |
| `injection.flag` | `{ runId, flags: InjectionFlag[] }` |
| `run.state` | `{ runId, status, error? }` |
| `tab.context` | `{ tabId, url, title, allowed: boolean }` |
