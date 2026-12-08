# Data Model: Local Browser Agent

TypeScript shapes; persisted in IndexedDB (Dexie) unless marked `chrome.storage`.

## Settings (`chrome.storage.local`)
| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| endpoint | string (URL) | `http://127.0.0.1:8080` | base; `/v1` appended |
| apiKey | string | "" | required for non-loopback endpoints (UI warns) |
| model | string | "strata" | passed through; Strata accepts any |
| thinking | "off"\|"low"\|"medium"\|"high" | "low" | → `reasoning_effort` |
| temperature | number | 0.3 | |
| maxSteps | int | 30 | per run |
| snapshotTokens | int | 6000 | budget per snapshot |
| actionMode | "ask_first"\|"autonomous" | "ask_first" | |
| detachDebuggerAfterRun | bool | true | hides banner between runs |
| blockedPatterns | string[] | bank/broker list, browser internal pages | user-editable |
| shortcutKey | string | `Ctrl+E` | via `commands` |

## SitePermission (`chrome.storage.local`)
`{ origin: string; level: "always" | "deny"; createdAt: number }`. "Allow once" lives only in the Run.

## Conversation
`{ id; tabId?: number; title; createdAt; updatedAt }`. One per tab by default; the user can pin a conversation
across tabs.

## Message
`{ id; conversationId; role: "system"|"user"|"assistant"|"tool"; content: string; toolCalls?: ToolCall[];
toolCallId?: string; pageContext?: { url; title; snapshotId }; createdAt }`.
Kept **append-only** (prefix cache). `compactedAt?` marks messages whose snapshot was stubbed by compaction.

## Run
`{ id; conversationId; task: string; status: "planning"|"awaiting_approval"|"running"|"paused"|"done"|"stopped"|"failed";
stepCount; startedAt; endedAt?; error?; allowOnceOrigins: string[] }`.
Transitions: planning → awaiting_approval (ask_first) → running ⇄ paused (confirm card / user input) → done | stopped | failed.

## Step
`{ id; runId; index; tool: string; args: object; target?: { ref; role; name; frame? }; risk: "low"|"high"|"blocked";
decision: "auto"|"allowed"|"denied"; result: { ok: boolean; summary: string; urlAfter?: string }; ms: number }`.

## PageSnapshot
`{ id; tabId; url; title; text: string /* rendered tree */; tokens: number; refs: Record<string, ElementRef>;
truncated: boolean; injectionFlags: InjectionFlag[]; createdAt }`. Not persisted beyond the run except its text in
the Message.

## ElementRef
`{ ref: "e42"; backendNodeId: number; frameId: string; role; name; bbox?: {x,y,w,h}; inViewport: boolean;
attrs: { type?; autocomplete?; href? } }`. Valid only for the snapshot that created it.

## InjectionFlag
`{ snippet: string; reason: "imperative_to_ai"|"hidden_text"|"offscreen_text"|"role_override"; ref? }`.

## McpClientSession (US6)
`{ id; clientName: "opencode" | string; connectedAt; runId?: string }`. Each MCP connection maps to a Run so its steps
show in the panel and Stop applies.

## Shortcut (P3)
`{ id; name: "/summarize"; prompt: string; createdAt }`.
