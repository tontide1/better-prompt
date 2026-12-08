# Architecture

`/better-prompt` hands the user's prompt to a separate read-only helper session that reads the
project and rewrites the prompt. The rewrite returns for review and is sent only after the user
accepts it; the helper never edits or sends anything.

Principles, each enforced in code:

- **Server-owned runs.** A run survives a closed TUI or a reloaded Desktop
  (`src/server/run-store.ts`).
- **Review before send.** A result reaches the session only through the review dialog
  (`src/client/flow.ts`).
- **Read-only helper.** Default-deny permissions with `read`, `glob`, `grep`, plus `list` where the
  tool exists (`src/server/guard.ts`).
- **One run per session,** concurrent across sessions.

## Shape

```text
TUI  src/tui/index.tsx        Desktop  src/gui/index.tsx
        \                          /
         \    src/client/flow.ts  /     shared: flow, review queue,
          \______________________/      RPC transport, run-state reducer
                     |
          src/shared/rpc.ts (contract)
                     |
           src/server/plugin.ts
             /                \
   run-store.ts            runner.ts
                               |
                 helper OpenCode session (read, glob, grep, list)
```

`src/server/` owns state and the helper session. `src/tui/` and `src/gui/` only present it, over the
shared logic in `src/client/`.

## Run lifecycle

```text
/better-prompt <text>
  start RPC      busy? -> started:false | else store.start + runner.run (detached)
  runner         creates a top-level helper session, registers the guard root, sends helper.md
                 plus a 24k-char transcript (4k per message), waits, parses the nonce-tagged
                 reply, removes the session
  store.store    result stored, `finished` event emitted
  client         awaits the result (push event or fallback poll), opens the review dialog
  send/discard   ack RPC drops the stored result
```

The helper is top-level, not a child: a child reply would be posted back as a subagent report, and a
fork would copy the whole history. It inherits the parent's directory, agent and model unless the
config file sets `model`/`variant`.

## State

`src/server/run-store.ts` is the only writer.

| RPC | Effect |
| --- | --- |
| `start` | track a run, return `runID`; drops an older unread result in that session |
| `poll` | `running` / `done` / `gone`; never consumes |
| `active` | snapshot for a reloaded surface; never consumes |
| `ack` | delete the stored result when `runID` matches |
| `cancel` | remove state, abort, interrupt and remove the helper |

`poll` and `active` are non-destructive by design: a surface that closes or fails to send leaves the
result stored for the next one. Results are pruned after two hours. `cancel` captures state before
awaiting the runner, so a run settling mid-cancel cannot store a result.

## Review coordination

`src/client/review-coordinator.ts` shows one dialog at a time. Reviews for the current session queue
FIFO (`review-queue.ts`); reviews for other sessions are deferred so they never block the session
being read, and `focus(key)` opens them when that session is visited. Each surface advertises
deferred reviews itself: an attention notification, plus a background toast that names the session;
Desktop adds Review/Discard.

## Security hooks

Two hooks in `src/server/plugin.ts`, scoped to helper sessions:

1. `session.hook("context")` removes auto-loaded instruction parts (`AGENTS.md`/`CLAUDE.md`) from
   the system prompt and deletes the schemas of tools outside `HELPER_TOOLS`.
2. `tool.hook("execute.before")` runs the guard on every helper tool call: path and glob
   validation, realpath containment, and a forced `include = "!.*"` on grep.

They cover gaps OpenCode's lexical permissions cannot: symlinks pointing outside the root, a
model-supplied grep `include` that re-includes dotfiles, and absolute or `..`-escaping globs. Policy
and residual risks live in [`SECURITY.md`](SECURITY.md).

## Fallbacks

- `rpc.unavailable` while a directory registers: up to 6 attempts, 250 ms apart
  (`src/shared/plugin-ready.ts`).
- Result wait: pushed `finished` event first; poll at 1, 3, 6, 12, 15 s. Transient failures back off
  0.5, 1, 2, 4, 15 s, warn once after three, keep retrying.
- `ParseError` keeps the helper session so the reply can be read; an empty reply removes it; a failed
  removal returns the result with `cleanupWarning` and keeps the guard until unload.
- `dispose` aborts every run, clears the runner's helper map and refuses new runs.

## Failure surfaces

Every user-visible message follows one convention: `better-prompt failed:`, `better-prompt warning:` or
`better-prompt:`, one sentence of semicolon clauses, and the underlying cause last. Each row below names the trigger,
the rendered text and the test that owns it. The shared table in `test/messages.test.ts` has one row per entry here.

| Surface | Trigger | Rendered text | Owner test |
| --- | --- | --- | --- |
| Flow start | no prompt | `better-prompt failed: no prompt was given; the run was not started; run /better-prompt <prompt>.` | `flow.test.ts` |
| Flow start | prompt but no session | `better-prompt failed: no session is open; the run was not started; open a session, then run /better-prompt <prompt>.` | `flow.test.ts` |
| Review dialog | submitting an empty edit | `better-prompt failed: the improved prompt is empty; nothing was sent and the result is still stored; add text, or press Esc to discard it.` | `messages.test.ts` |
| Flow start / start RPC | run already active | `better-prompt failed: a run is already active for this session; the new run was not started; wait for it, or run /better-prompt-cancel to stop it.` | `flow.test.ts`, `runner.test.ts` |
| TUI home | session create already running | `better-prompt: a session is already being created; the run has not started; wait for the session to open.` | `messages.test.ts` |
| Cancel | run stopped | `better-prompt: the helper was stopped; nothing was sent; run /better-prompt when you are ready.` | `flow.test.ts`, `runner.test.ts` |
| Cancel | nothing running | `better-prompt: no run is active in this session; nothing was cancelled; start one with /better-prompt <prompt>.` | `flow.test.ts` |
| Cancel | cancel RPC failed while local run stopped | `better-prompt failed: the server could not confirm the cancel; the run was stopped locally; retry /better-prompt-cancel if the helper is still running; cause: <cause>.` | `flow.test.ts` |
| Cancel | cancel RPC failed while idle | `better-prompt failed: the server could not cancel the run; nothing was stopped; retry /better-prompt-cancel; cause: <cause>.` | `flow.test.ts` |
| Result wait | stored result disappeared | `better-prompt failed: the helper result is no longer available; nothing was sent and no review was opened; run /better-prompt again.` | `flow.test.ts` |
| Result wait | three failed polls | `better-prompt warning: the connection to the server was lost; the helper is still running; wait for it to reconnect, or run /better-prompt-cancel to stop it.` | `flow.test.ts` |
| Config | file unreadable | `better-prompt failed: the better-prompt config was rejected; the run was stopped before the helper started; fix or remove better-prompt-config.json, then run /better-prompt again; cause: the config file <file> could not be read and was not changed; check its permissions or remove it: <cause>.` | `config.test.ts`, `runner.test.ts` |
| Config | invalid JSON | `better-prompt failed: the better-prompt config was rejected; the run was stopped before the helper started; fix or remove better-prompt-config.json, then run /better-prompt again; cause: the config file <file> is not valid JSON and was not changed; fix the JSON: <cause>.` | `config.test.ts` |
| Config | unknown key | `better-prompt failed: the better-prompt config was rejected; the run was stopped before the helper started; fix or remove better-prompt-config.json, then run /better-prompt again; cause: the config file <file> has unknown key "<key>" and was not changed; valid keys are "model", "variant" and "timeout".` | `config.test.ts` |
| Config | bad `model` | `better-prompt failed: the better-prompt config was rejected; the run was stopped before the helper started; fix or remove better-prompt-config.json, then run /better-prompt again; cause: the config file <file> has an invalid "model" and was not changed; set it to a "providerID/modelID" string.` | `config.test.ts` |
| Config | bad `variant` | `better-prompt failed: the better-prompt config was rejected; the run was stopped before the helper started; fix or remove better-prompt-config.json, then run /better-prompt again; cause: the config file <file> has an invalid "variant" and was not changed; set it to a non-empty string.` | `config.test.ts` |
| Config | bad `timeout` | `better-prompt failed: the better-prompt config was rejected; the run was stopped before the helper started; fix or remove better-prompt-config.json, then run /better-prompt again; cause: the config file <file> has an invalid "timeout" and was not changed; set it to an integer from 1 to 1440 minutes.` | `config.test.ts` |
| Runner | no prompt and empty conversation | `better-prompt failed: there is no task to deepen yet; the run was not started; give a prompt with /better-prompt <prompt>, or send a message first.` | `runner.test.ts` |
| Runner | helper replied with no text | `better-prompt failed: the helper finished without replying; the run was stopped, no result was stored and the helper session was removed; retry /better-prompt, or switch the helper model.` | `runner.test.ts` |
| Runner | reply has no marked block | `better-prompt failed: the helper's reply had no <improved-prompt> block; the run was stopped and helper session <id> was kept so you can read its reply; run /better-prompt again when you are done.` | `runner.test.ts`, `prompt-protocol.test.ts` |
| Runner | reply block is empty | `better-prompt failed: the helper's reply had an empty <improved-prompt> block; the run was stopped and helper session <id> was kept so you can read its reply; run /better-prompt again when you are done.` | `prompt-protocol.test.ts` |
| Runner | output token limit hit | `better-prompt failed: the helper's reply was cut off at the model's output token limit before the <improved-prompt> block was complete; the run was stopped and helper session <id> was kept so you can read its reply; retry /better-prompt, or switch to a model with a larger output limit.` | `runner.test.ts` |
| Runner | helper session removal failed | `better-prompt warning: the improved prompt is ready, but helper session <id> could not be removed; the result is stored and the helper session was kept; review the prompt now, and remove the session manually if it remains; cause: <cause>.` | `runner.test.ts` |
| Runner | configured/external timeout | `better-prompt failed: the helper timed out after <n> minutes; the run was stopped and no result was stored; retry, or raise "timeout" in better-prompt-config.json.` | `runner.test.ts` |
| Runner | helper model call failed | `better-prompt failed: the helper run could not be completed; the run was stopped and no result was stored; reconnect the server if needed, then run /better-prompt again, or switch the helper model if it repeats; cause: the helper's model call failed: <detail>.` | `runner.test.ts` |
| Runner | any other run failure | `better-prompt failed: the helper run could not be completed; the run was stopped and no result was stored; reconnect the server if needed, then run /better-prompt again, or switch the helper model if it repeats; cause: <cause>.` | `runner.test.ts` |
| Desktop | session's server unavailable | `better-prompt failed: the helper run could not be completed; the run was stopped and no result was stored; reconnect the server if needed, then run /better-prompt again, or switch the helper model if it repeats; cause: the server that owns this session is unavailable.` | `flow.test.ts`, `messages.test.ts` |
| Review send | send failed (TUI) | `better-prompt failed: the improved prompt could not be sent to the session; the result is still stored and your edits were kept; retry Send; cause: <cause>.` | `messages.test.ts` |
| Review send | send failed (Desktop) | `better-prompt failed: the improved prompt could not be sent to the session; the result is still stored and your edits were kept; retry Send, or use Copy and send it yourself; cause: <cause>.` | `messages.test.ts` |
| TUI home | session create failed | `better-prompt failed: a session for this directory could not be created; the run was not started; open a session yourself, then run /better-prompt <prompt>; cause: <cause>.` | `messages.test.ts` |
| Desktop draft | tab is still a draft | `better-prompt failed: this tab is a draft; no session exists and the run was not started; send a message to create the session, then choose Retry, or choose Copy prompt.` | `draft-toast.test.ts` |
| Desktop draft | Retry while still a draft | `better-prompt failed: this tab is still a draft; no session exists and the run was not started; send a message to create the session, then choose Retry, or choose Copy prompt.` | `draft-toast.test.ts` |
| Desktop draft | Retry after the tab closed | `better-prompt failed: the draft tab was closed; no session was found and the run was not started; open a session, then run /better-prompt again, or choose Copy prompt.` | `draft-toast.test.ts` |
| Desktop draft | copying the prompt failed | `better-prompt failed: the prompt could not be copied; the prompt is still on screen; copy it by hand before dismissing the message.` | `draft-toast.test.ts` |

Helper-facing guard denials are not user toasts. They keep the same policy and path checks, and add the correction the
helper should retry with, such as `retry with a path inside the project root`
(`guard.test.ts`). They never mention a run state or a user action.

## Extending

- New surface: implement `FlowDeps` (`src/client/flow.ts`) and reuse the client modules; keep passing
  `serverID`/`key` so two servers with colliding session ids stay distinct.
- RPC change: update the schema, the server handler, both frontends and the RPC tests in one commit.
- Adding a helper tool is a security-model change, not a feature toggle.

File-by-file responsibilities: [`README.md#layout`](../README.md#layout).
