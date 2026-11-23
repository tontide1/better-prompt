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
- It gets `read`, `glob`, `grep` and `list`; edits, shell, subagents, questions, web fetch/search and Code Mode are
  denied, so it can research but never change the project.
- `prompt.footer.status` shows its phase, elapsed time, tool count and last tool while it works.
- When it finishes, the improved prompt opens in a dialog. Enter sends it to the current session, Esc discards it.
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
  the error names session ID.
- The helper sees the same `AGENTS.md`, skills and tools your agent does, minus the denied actions above.
- One run per session at a time.
