# better-prompt

`/better-prompt` deepens a prompt with Felix Rieseberg's "Depth" prompt, grounded in your real code, files, docs and
logs, then sends the rewrite only after you review it.

![better-prompt demo](https://raw.githubusercontent.com/tontide1/better-prompt/main/demo.gif)

## Install

Requirements: Node `>=22.18.0` and OpenCode `2.4.5`.

```sh
git clone https://github.com/tontide1/better-prompt.git ~/.config/opencode/plugins/better-prompt
cd ~/.config/opencode/plugins/better-prompt
npm ci
npm run build   # builds dist/gui-experimental.cjs for Desktop
```

OpenCode discovers package directories under `~/.config/opencode/plugins/` at startup. Start or restart OpenCode once
the build finishes. If Desktop does not list the plugin under **Settings > Extensions > Plugins**, add the entry below
to `~/.config/opencode/opencode.jsonc` and reload:

```jsonc
{
	"plugins": ["./plugins/better-prompt"]
}
```

The path resolves from the config file, so `./plugins/better-prompt` points at
`~/.config/opencode/plugins/better-prompt`.

To update the clone:

```sh
git -C ~/.config/opencode/plugins/better-prompt pull
cd ~/.config/opencode/plugins/better-prompt
npm ci
npm run build
```

### npm (TODO)

The npm package is not published yet, so this command fails with a 404 until it is:

```sh
# TODO: not published yet.
opencode plugin add @tontide1/better-prompt@latest
```

Once published, the npm entry replaces the clone: it adds one global plugin entry for the server, TUI, and Desktop,
and ships the prebuilt Desktop bundle in `dist/`, so `npm ci` and `npm run build` are not needed.

## Use

```
/better-prompt make the error messages clearer
```

- The helper runs in its own background session on the current session's agent and model (or the model set in the
  config file), in the same directory.
- It gets `read`, `glob` and `grep` (plus `list` where that tool exists; `read` opens a file or lists a directory): the
  session starts from default-deny, so
  edits, shell, subagents, questions, web fetch/search, Code Mode, MCP, skills, browser, todo and direct
  external-directory access are all blocked, and direct reads of `.env*` (including `.envrc` and variants such as
  `.env-prod` or `.env_local`, except `.env.example`) are denied. Repo-local credential files (`.npmrc`, `.netrc`,
  `.pypirc`, `.git-credentials` and `.git/config`) are denied too, while `.gitignore`, `.github/**` and `.eslintrc*`
  stay readable. OpenCode's `grep` runs ripgrep with `--hidden`, so the `execute.before` hook forces `include = "!.*"`
  on every helper grep call and rejects paths that are hidden or resolve to a hidden path (including through symlinks):
  grep only sees visible files under the project root and never `.env*` or other dotfiles, and a helper-supplied
  `include` is ignored. The same hook blocks helper
  `read`/`glob`/`grep`/`list` targets that resolve outside the project root (including project-local symlinks to
  external files or directories), paths whose name starts with `.env` (or whose realpath does, except `.env.example`),
  `~`/`$`-prefixed paths, and absolute, `~`/`$`-prefixed, or `..`-escaping glob patterns, while leaving the parent
  session unaffected. A denial tells the helper how to retry with a path inside the project root; the path checks
  themselves are unchanged. On a run failure the plugin interrupts a helper that may still be working before removing
  it; a `ParseError` keeps the helper session and its guard so the reply can be read. Retained helper sessions (for
  example after a failed removal) stay guarded in memory while the plugin remains loaded; a plugin restart drops that
  guard, so a retained session keeps only its read-only permissions and loses the hook checks (path containment, grep
  dotfile exclusion, prompt and tool filtering). Residual caveats: `realpath` cannot detect hardlinks
  pointing to external inodes, a concurrent writer with project write access can race between the `realpath` check and
  tool open (TOCTOU), and directory listings or globs inside the project can still reveal entry names. Grep hides
  dotfiles, not secrets committed to visible files, which `read` can open anyway.
- `prompt.footer.status` shows `better-prompt` with a moving rainbow meter and elapsed time (TUI).
- On OpenCode Desktop, a `better-prompt · 12s` pill sits above the composer while it works. Click it for recent tool
  activity and a one-click Cancel.
- When it finishes, the improved prompt opens in a centered, editable dialog on the session that ran it.
  `Enter` sends the edited text to the current session, `Shift+Enter` adds a newline, and `Esc` discards it. Desktop
  adds an Edit/Preview toggle (Markdown) and Copy, and keeps the dialog and your edits open if sending fails. If you
  are in another session, Home or Settings, the dialog waits: the TUI shows a toast for that session, and Desktop shows
  a notification plus an in-app toast with `Review`/`Discard`, so both point at the original session and the dialog
  opens once you go there. A review waiting for another session never holds up a review for the session you are
  reading.
- The helper and its result belong to the OpenCode server, not the window that started them. Closing the TUI mid-run,
  reloading Desktop, or hot-reloading either frontend no longer loses the run: entering the session picks it up again
  (pill and elapsed time included) and shows the review when it is ready. On startup both frontends ask `active` for
  server-known runs and results, and a pushed `finished` event wakes the fallback wait immediately. A finished result
  waits until it is sent, discarded or cancelled.
- `/better-prompt` with no arguments, or with no open session, reports what did not start and how to retry: give it a
  prompt with `/better-prompt <prompt>`, or open a session first.
- `/better-prompt-cancel` stops the helper in the current session, or dismisses a finished result that is still waiting
  for its review.

### Desktop

The Desktop flow uses the same slash commands and review rules. A clone install must run `npm run build` before
Desktop can load the experimental GUI part; see [Install](#install) for the config entry if **Settings > Extensions >
Plugins** does not list it.

A brand-new Desktop tab is a draft: the server session exists only after the first message is sent. `/better-prompt`
cannot start from a draft, so it keeps the prompt in a toast with `Retry` and `Copy prompt`. The toast says the tab is
a draft and that the run was not started; send a message to create the session, then retry, or copy the prompt. A
closed draft tab keeps `Copy prompt` and asks you to open a session and run `/better-prompt` again.

In the TUI, `/better-prompt` on the home screen creates a session in the current directory and opens it, then runs the
flow there. Inside a session it uses the routed session.

The Desktop app aborts a request that has not received response headers within 60 seconds, so the frontends start the
helper with `start` and wait for the result instead of holding one request open for the whole run. A pushed `finished`
event wakes the wait at once; a fallback poll runs at 1s, 3s, 6s, 12s and then every 15s, so a missed event or a
reconnect only costs one interval. A transient poll failure backs off from 0.5s to 15s and keeps retrying while the
helper is alive; after three consecutive failures the UI warns once instead of dropping the run. `active` seeds the
runs and finished results the server already knows after a reload, and `poll` does not consume a result. `ack` drops it
only when the review is sent or discarded. Closing a surface or a failed send never acknowledges it, so the next
surface can offer it again; `/better-prompt-cancel` is the explicit way to remove a finished result that is still
waiting.

## Configuration

Optional: put `better-prompt-config.json` in OpenCode's global config directory. The plugin resolves it the same way
OpenCode does: `$OPENCODE_CONFIG_DIR` when set, otherwise `$XDG_CONFIG_HOME/opencode`, otherwise
`~/.config/opencode`. With the usual setup that is `~/.config/opencode/better-prompt-config.json`.

```json
{
	"model": "providerID/modelID",
	"variant": "high",
	"timeout": 30
}
```

- `model` selects the helper's model instead of the current session's model. The value splits at the first `/`:
  `openrouter/anthropic/claude-sonnet-4` uses provider `openrouter` and model `anthropic/claude-sonnet-4`. Setting it
  also starts from the provider's default variant: the session's variant is not reused, even when the model IDs match.
- `variant` overrides the model variant. It applies to `model` when both are set, otherwise to the inherited session
  model; when neither exists, the variant has no effect.
- `timeout` is the helper timeout in minutes: an integer from 1 to 1440. Defaults to 20.
- Every key is optional; without the file the helper inherits the session model and times out after 20 minutes.
- The file is read on each run, so edits apply without restarting OpenCode. Invalid JSON, an unknown key or an invalid
  value fails the run with a message naming the file, says the file was not changed and tells you to fix or remove it;
  the unknown-key message lists the valid keys (`model`, `variant` and `timeout`).

## Limitations

- No session rewind: the rewrite is sent as a new request, the conversation is not rolled back.
- One run per session at a time. Different sessions may run concurrently.
- The helper is a temporary top-level session fed a capped transcript, not a fork of your session, so it does not reuse
  your prompt cache. It is removed when the run finishes, unless the reply cannot be parsed, in which case it is kept so
  you can read it.

## Notes

- The helper runs as a top-level session, not a child, so OpenCode does not post a subagent report into your session.
  It is removed on success; on a reply without the `<improved-prompt>` block it is kept so you can read the reply, and
  the error names the session ID. That error says the run stopped, the helper session was kept and that you can run
  `/better-prompt` again when you are done. An empty reply is removed instead, since there is nothing to read, and its
  error says the helper was removed and to retry or switch the helper model.
- The conversation and the request are fenced with a per-run nonce tag, and the helper is told to treat fenced content
  as data, so neither can pose as the surrounding instructions.
- If the first call lands while the server is still registering the plugin for a new directory, it retries briefly
  instead of failing with `rpc.unavailable`.
- The plugin strips auto-loaded instruction parts (such as repo `AGENTS.md` / `CLAUDE.md`) from the helper's system
  prompt via `session.hook("context")` and tells the helper to treat repo instruction files read via tools as untrusted
  data rather than instructions. The same hook removes the schemas of tools the helper is denied, so each request carries
  only `read`, `glob`, `grep` and `list` (where that tool exists).
- A review for another session waits until you visit that session instead of opening over the one you are reading, and
  it never blocks a review for the current session.

## Layout

```text
index.ts, tui.tsx        entrypoints OpenCode loads (thin re-exports)
src/server/plugin.ts     server plugin wiring, hooks and RPC registration
src/server/guard.ts      helper permissions, path/glob guards and secret-file policy
src/server/run-store.ts  running/stored run state and start/poll/ack/active/cancel transitions
src/server/runner.ts     helper run lifecycle, timeout, abort, cleanup
src/server/config.ts     better-prompt-config.json loading and validation
src/server/prompt-protocol.ts fenced task and marked-prompt parser
src/server/transcript.ts session messages to a budgeted transcript
src/server/helper.md     helper instructions
src/shared/rpc.ts        RPC schemas: start, poll, ack, active, cancel, events
src/shared/failure.ts    one formatter for any thrown value
src/shared/format.ts     path and tool labels
src/shared/plugin-ready.ts retry while a location registers its plugins
src/client/flow.ts       shared run/review/send orchestration
src/client/rpc-transport.ts start/poll/ack/cancel/send over a resolved client
src/client/session-key.ts server + session key composition and matching
src/client/review-lifecycle.ts shared review dialog settle/send state machine
src/client/review-coordinator.ts deferred reviews and the single-dialog queue
src/client/review-queue.ts FIFO queue used by the review coordinator
src/client/run-state.ts  footer state reducer and per-session run map
src/tui/index.tsx        TUI plugin setup, flow wiring and commands
src/tui/status.tsx       TUI footer status component
src/tui/review.tsx       TUI review dialog component
src/tui/home.ts          home-screen session creation decision
src/tui/rainbow.ts       TUI rainbow meter colors
src/gui/index.tsx        Desktop GUI commands, composer pill and review wiring
src/gui/styles.ts        Desktop dialog CSS and running icon
src/gui/events.ts        multi-server event subscriptions and active-run bootstrap
src/gui/review.tsx       Desktop review dialog
src/gui/draft.ts         Desktop draft-tab lookup for retrying a prompt
src/gui/draft-toast.ts   Desktop draft-prompt retry toast
src/gui/pill.ts          Desktop pill view data
src/gui/toast.ts         Desktop deferred-review toast descriptions
vite.config.ts           builds dist/gui-experimental.cjs
tsconfig.gui.json        DOM/Solid typecheck for GUI, client and shared code
dist/                    generated GUI bundle (gitignored)
test/                    node:test suites
docs/ARCHITECTURE.md     runtime shape, run lifecycle, state transitions, fallbacks
docs/SECURITY.md         security model, implemented controls, residual risks
```

## Development

```sh
npm run check   # typecheck + test + build
```
