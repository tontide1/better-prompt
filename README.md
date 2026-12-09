# better-prompt

`/better-prompt` deepens a prompt with Felix Rieseberg's "Depth" prompt, grounded in your real code, files, docs and
logs, then sends the rewrite only after you review it.

![better-prompt demo](demo.gif)

## Install

Requires Node `>=22.18.0` and OpenCode `2.4.5`.

```sh
git clone https://github.com/tontide1/better-prompt.git ~/.config/opencode/plugins/better-prompt
cd ~/.config/opencode/plugins/better-prompt
npm ci
npm run build   # Desktop GUI bundle
```

OpenCode discovers package directories under `~/.config/opencode/plugins/` at startup. If Desktop does not list the
plugin under **Settings > Extensions > Plugins**, add this to `~/.config/opencode/opencode.jsonc` and reload:

```jsonc
{
	"plugins": ["./plugins/better-prompt"]
}
```

Update the clone with:

```sh
git -C ~/.config/opencode/plugins/better-prompt pull
cd ~/.config/opencode/plugins/better-prompt && npm ci && npm run build
```

### npm (TODO)

The npm package is not published yet: `opencode plugin add @tontide1/better-prompt@latest` returns a 404. Use the clone
install above until it ships.

## Usage

```
/better-prompt make the error messages clearer
```

The helper runs read-only in a background session on the current agent and model, in the same directory. It gets
`read`, `glob`, `grep` and `list` (where that tool exists), reads the project, and opens the rewritten prompt for
review. `Enter` sends, `Shift+Enter` adds a newline, and `Esc` discards. Desktop also offers Markdown preview and Copy.
`/better-prompt-cancel` stops a run or dismisses a pending result.

On Desktop, a new draft tab has no server session yet: send a message first, then run the command.

## Configuration

Optional `~/.config/opencode/better-prompt-config.json`:

```json
{
	"model": "providerID/modelID",
	"variant": "high",
	"timeout": 30
}
```

- `model`: helper model instead of the current session model.
- `variant`: model variant override.
- `timeout`: minutes, `1`–`1440`, default `20`.

The file is re-read on each run. Invalid JSON or unknown keys fail with an actionable message. See
[docs/SECURITY.md](docs/SECURITY.md) for the tool permissions and residual risks.

## Limitations

- No session rewind; the rewrite is sent as a new request.
- One run per session at a time.
- The helper is a temporary top-level session, not a fork, so it does not reuse your prompt cache.

## Development

```sh
npm run check   # typecheck + tests + build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

MIT. Portions are adapted from [pi-better](https://github.com/nicobailon/pi-better); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
