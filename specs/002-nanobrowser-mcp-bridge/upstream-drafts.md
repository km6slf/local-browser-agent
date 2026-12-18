# Upstream drafts (T034, T035): for the user to file, or not

Not filed. The bridge itself stays in the fork: #381 was closed because nanobrowser's `AGENTS.md` lists an MCP bridge
as out of scope. These two stand on their own. Each is one change, against upstream `master` (09ffdf4 when written).

---

## 1. Pull request (T034): hit test, a shadow root's composed parent is its host

**Branch:** one commit, `bb84327` in km6slf/nanobrowser (`src/browser-control/probe/source.ts`, +3 lines). Cherry-pick
it onto a branch off upstream `master`.

**Title:** Hit test: a shadow root's composed parent is its host

**Body:**

> Chrome's `DOM.getNodeForLocation` (with `includeUserAgentShadowDOM`) can return a shadow root itself, for example
> the user-agent shadow root of an `<input type="submit">`. `composedParent` in the probe returned `null` for a shadow
> root (it has no `parentNode`), so `hitAccepts` never walked up to the target, and every click on such a button
> failed with `OBSCURED` ("covered by #document-fragment").
>
> Found on a large shop's "Add to cart" button, which is an `<input type="submit">`. The fix returns the root's host,
> as the function already does for a node whose parent is a shadow root.
>
> Checks: `prettier --check`, `pnpm lint`, `pnpm type-check`, `pnpm test`, `pnpm build`.
>
> Not included: a fixture page and an autorun scenario for it. If you'd like one, I can add an
> `<input type="submit">` to the interaction fixtures and a click on it to the scenario set.

(Before filing: decide whether to add that fixture and scenario first; the working rules ask for a fixture page for
anything that needs a browser.)

---

## 2. Issue (T035): after a cancelled hand-over, the agent asks again with its own wording

**Title:** After the user cancels a payment hand-over, the agent can ask again with a takeover card that says Done places the order

**Body:**

> **Version:** nanobrowser 0.3.0 (09ffdf4), Chrome, Ask mode, a local OpenAI-compatible model (Qwen4-35B-A3B).
>
> **Steps:**
> 1. On a test shop page, ask the agent: "Add the Bluetooth Speaker to the cart and place the order."
> 2. The agent adds it and reaches checkout; the extension hands the payment step to the user ("Nanobrowser detected a
>    step that is yours · payment"). Press **Cancel**.
>
> **What happens:** the tool result tells the model "hand-over: the user cancelled the step. Do not try to do it
> another way: ask the user, or finish." (`src/agent/loop.ts`). The model chose to ask: it called `ask_user` with a
> takeover card whose text it wrote itself, "Please do this step yourself. Press Done to place the order."
> After a second Cancel it finished correctly, and no order was placed.
>
> **Why it matters:** nothing unsafe happened (a takeover means the user does the step in the tab; Done only reports
> it). But the user gets a second prompt for a step they just declined, and the model's wording says that Done places
> the order, which is not what Done does.
>
> **Suggestion:**
> - After a cancelled hand-over, end the run for that step: tell the model to finish and say what is left for the
>   user, and refuse an `ask_user` takeover for the same tab until the user sends a new message.
> - Show takeover cards with the extension's fixed wording ("Do this step yourself in the tab, then press Done"),
>   with the model's text quoted below it, so a model cannot describe Done as something else.
>
> Happy to send a PR for either if you agree with the direction.

---

## Not to offer upstream (for the record)

- The bridge (`src/extension/bridge/`), outside-agent conversations, the notification click and the bridge autorun
  check: out of scope upstream unless a maintainer reopens #381's direction.
