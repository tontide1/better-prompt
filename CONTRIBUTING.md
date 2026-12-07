# Contributing

Setup, checks and the process for changing this plugin.

## Setup

Node `>=22.18.0` (`engines` in `package.json`); tests run `.ts` directly through `node --test`.

```sh
git clone https://github.com/tontide1/better-prompt.git ~/.config/opencode/plugins/better-prompt
cd ~/.config/opencode/plugins/better-prompt
npm ci
npm run build   # Desktop only: builds dist/gui-experimental.cjs
```

OpenCode discovers that directory on its own. Restart OpenCode after a change; for Desktop, rebuild
the GUI with `npm run build` (or `npm run build:watch` while editing `src/gui/`). If Desktop does not
list the plugin, add `"./plugins/better-prompt"` to the `plugins` array in
`~/.config/opencode/opencode.jsonc`.

## Checks

```sh
npm run typecheck   # node/opentui config, then the GUI config
npm test            # node --test test/*.test.ts
npm run check       # typecheck + test + build; CI runs the same command
```

`npm run check` must be green before a PR is ready.

## Layout and architecture

Do not keep a file list here: `README.md#layout` maps each file to its responsibility, and
`docs/ARCHITECTURE.md` explains how the pieces fit. Read the architecture doc before touching the
run lifecycle, the RPC contract or the guard.

## Conventions

- Tabs; strict TypeScript; no `any`; check `node_modules/@types` instead of guessing.
- `NodeNext` with `allowImportingTsExtensions`: relative imports carry `.ts`/`.tsx`.
- `erasableSyntaxOnly`: no enums, namespaces or parameter properties.
- One `node:test` file per module (`src/server/run-store.ts` -> `test/run-store.test.ts`). Extend the
  existing test rather than adding a parallel one.
- Two tsconfigs; `src/shared/` and `src/client/` must typecheck under both, so keep them free of
  Node-only and DOM-only assumptions.
- Conventional Commits, lowercase imperative, one logical change per commit. Examples from history:
  `feat: add desktop GUI and server-backed run recovery`, `docs: complete the README layout`.

## Pull requests

Fork, branch, implement with tests, run `npm run check`, then open a PR with the repository template
and link the issue. A PR merges when the check is green, non-trivial logic has a test, docs match
behavior, and the change is one logical unit.

Open an issue before: RPC schema changes, guard or permission changes, new dependencies, and
anything touching the security model (read `docs/SECURITY.md` first).

## AI-generated code

Allowed under the same rules: you must understand what you submit, be able to explain it during
review, have run `npm run check` yourself, and take responsibility for it. Generated PRs the author
cannot explain will be closed.

## Reporting

Bugs go to the Issues tab using the Bug report template, with the OpenCode version, the surface (TUI
or Desktop), the exact command and expected versus actual behavior. Security issues use the private
advisory process in `docs/SECURITY.md`, never a public issue.
