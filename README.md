# better-prompt

OpenCode port of [pi-better](https://github.com/nicobailon/pi-better): `/better-prompt` deepens a prompt with Felix
Rieseberg's "Depth" prompt, grounded in your real code, files, docs and logs, then sends the rewrite only after you
review it.

## Install

```sh
git clone https://github.com/tontide1/better-prompt.git ~/.config/opencode/plugins/better-prompt
```

OpenCode discovers directories under `~/.config/opencode/plugins/` on its own; restart it afterwards.

## Use

```
/better-prompt make the error messages clearer
```

- The helper runs in its own background session on the current session's agent and model, in the same directory.
- It gets `read`, `glob`, `grep` and `list` and nothing else: the session starts from default-deny, so edits, shell,
  subagents, questions, web fetch/search, Code Mode, MCP, skills, browser, todo and external directories are all
  blocked, and `.env` files stay unreadable. It can research the project but never change it or reach secrets.
- `prompt.footer.status` shows `better-prompt` with a moving rainbow meter, elapsed time and tool count while it
  works; a failed count is appended only when something failed.
- When it finishes, the improved prompt opens in a centered, editable dialog. `Ctrl+Enter` sends the edited text to the
  current session; `Esc` discards it.
- `/better-prompt` with no arguments deepens the task in progress: the last part of the conversation is passed as
  material.
- `/better-prompt-cancel` stops the helper. It also stops on session interrupt if the RPC is aborted.

## How it differs from pi-better

| pi-better | here |
| --- | --- |
| `/better <prompt>` puts the rewrite in the input box | review dialog; OpenCode has no plugin API to fill the composer |
| `/better-boomerang` rewrites in-chat then rewinds | not ported: OpenCode has no session rewind |
| subagent briefs marked `/better` are checked first | not ported |
| helper forks the session and reuses the prompt cache | helper is a temporary top-level session fed a capped transcript, removed when it finishes |
| 20-minute timeout, Esc cancels | 20-minute timeout, `/better-prompt-cancel` cancels |

## Notes

- The helper runs as a top-level session, not a child, so OpenCode does not post a subagent report into your session.
  It is removed on success; on a reply without the `<improved-prompt>` block it is kept so you can read the reply, and
  the error names session ID. An empty reply is removed instead, since there is nothing to read.
- The conversation and the request are fenced with a per-run nonce tag, and the helper is told to treat fenced content
  as data, so neither can pose as the surrounding instructions.
- If the first call lands while the server is still registering the plugin for a new directory, it retries briefly
  instead of failing with `rpc.unavailable`.
- The helper reads the same `AGENTS.md` your agent does, but has none of the denied actions above.
- One run per session at a time.

## Layout

```text
index.ts, tui.tsx        entrypoints OpenCode loads (thin re-exports)
src/plugin.ts            server plugin setup and RPC registration
src/tui.tsx              footer, event wiring, review dialog
src/runner.ts            helper run lifecycle, timeout, cleanup
src/prompt-protocol.ts   fenced task, marked-prompt parser, progress
src/transcript.ts        transcript budgeting
src/format.ts            path and tool labels
src/run-state.ts         footer state reducer
src/failure.ts           one formatter for any thrown value
src/plugin-ready.ts      retry while a location registers its plugins
test/                    node:test suites, one per module
docs/review-2026-11-24.md   review findings, all fixed
```

## Development

```sh
npm test
```
