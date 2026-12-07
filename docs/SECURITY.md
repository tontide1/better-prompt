# Security Policy

## Supported versions

Only `main` and the latest release are patched. The supported OpenCode line is the one pinned in
`devDependencies` (`@opencode/client` and `@opencode/plugin` `2.4.5`); other versions may load the
plugin but are not covered.

## Reporting

Use GitHub's private advisory form: **Security** tab -> **Report a vulnerability**. Do not open a
public issue or describe the problem in a PR before a fix exists.

Include what breaks, the affected version or commit, the surface (TUI or Desktop), reproduction
steps, and what an attacker gains with which preconditions.

We aim to acknowledge within 7 days and to agree a disclosure timeline after triage.

## Scope and data flow

The security-relevant surface is the helper session: its permissions (`HELPER_PERMISSIONS`), the
guard, and the two hooks in `src/server/plugin.ts`. The plugin adds no network endpoints, runs no
shell commands, and does not change the parent session's permissions.

The helper's instructions, a budgeted transcript (24,000 characters) and the request are sent to the
configured model provider, and every file the helper reads is returned to that model. A file it never
reads is never sent, but anything reachable with `read`/`glob`/`grep` can be. Treat it like any tool
that sends repository content to a provider.

Out of scope: OpenCode itself, the model provider, and the repository the helper is pointed at.

## Controls

- **Default deny.** `{ action: "*", resource: "*", effect: "deny" }`, then allow `read`, `grep`,
  `glob`, `list` (`list` does not exist in 2.4.x). Edits, shell, subagents, questions, web, Code
  Mode, MCP, skills, browser, todo and external directories stay denied.
- **Secret files.** `.env*` at any depth except `.env.example`; `.npmrc`, `.netrc`, `.pypirc`,
  `.git-credentials`, `.git/config`.
- **Realpath containment.** `realpathSync` must stay under the project root; for a missing path the
  nearest existing ancestor is checked. This catches project-local symlinks out of the root.
- **Path and glob hygiene.** Rejects `~`/`$` prefixes, padded paths, and glob patterns that are
  absolute or contain `..`.
- **Grep.** Forced `include = "!.*"`, model-supplied `include` ignored, hidden paths and hidden
  realpaths rejected.
- **Prompt hardening.** Conversation and request are nonce-fenced; instruction parts are stripped
  from the system prompt; denied tool schemas are removed; repository instruction files are treated
  as data.
- **Cleanup.** Helper removed after a run and interrupted before removal on failure. Kept on
  `ParseError` so the reply can be read; a failed removal also leaves the session and its in-memory
  guard entry behind until unload.

## Residual risks

- **Hardlinks:** a hardlink inside the project to an external inode is readable.
- **TOCTOU:** a writer can swap a path between the realpath check and the open.
- **Names leak:** directory listings and globs reveal entry names.
- **Visible secrets:** a secret in a committed, visible file is readable.
- **Restart window:** both hooks are gated on an in-memory helper map. A plugin restart empties it,
  so a retained session (`ParseError` or failed removal) loses every hook check: realpath
  containment, glob validation, the forced grep `include` and hidden-path rejection, and
  prompt/tool-schema filtering. Only `HELPER_PERMISSIONS` still applies.
- **Prompt injection:** fencing and instruction stripping reduce it; the review step is the last
  defense.

## Guidance

Keep `.env` files out of the repository, run the command only in repositories you trust to send to
the configured provider, and read the rewrite before sending it.
