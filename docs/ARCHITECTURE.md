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

## Extending

- New surface: implement `FlowDeps` (`src/client/flow.ts`) and reuse the client modules; keep passing
  `serverID`/`key` so two servers with colliding session ids stay distinct.
- RPC change: update the schema, the server handler, both frontends and the RPC tests in one commit.
- Adding a helper tool is a security-model change, not a feature toggle.

File-by-file responsibilities: [`README.md#layout`](../README.md#layout).
