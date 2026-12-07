# AGENTS.md

Pointer doc for AI coding agents. Read the linked docs instead of duplicating them here.

`better-prompt` is an OpenCode plugin: `/better-prompt` runs a separate read-only helper session
that rewrites the user's prompt from real project files, then shows it for review before sending.
Runs live on the OpenCode server; TUI and Desktop are two frontends over the same client code.

## Repository map

```text
index.ts, tui.tsx   entrypoints (thin re-exports)
src/server/         plugin wiring, hooks, run store, runner, guard, config, protocol
src/client/         shared flow, review coordination, run-state reducer, RPC transport
src/shared/         RPC contract and cross-surface helpers
src/tui/, src/gui/  the two frontends
test/               node:test, one file per module
```

## Commands

```sh
npm ci            # install
npm run check     # typecheck + test + build; the gate for every change
```

Individual steps: `npm run typecheck`, `npm test`, `npm run build`. Node `>=22.18.0`.

## Conventions

- Tabs; strict TypeScript; no `any`.
- `NodeNext` with `allowImportingTsExtensions`: relative imports carry `.ts`/`.tsx`.
- `erasableSyntaxOnly`: no enums, namespaces or parameter properties.
- One test file per module: `src/server/run-store.ts` -> `test/run-store.test.ts`.
- Two tsconfigs (node/opentui and DOM/Solid). `src/shared/` and `src/client/` must pass both.
- Conventional Commits, lowercase imperative subject.

## Constraints

- `src/shared/rpc.ts` is a contract: a schema change touches the server handler, both frontends and
  the RPC tests together.
- The helper tool set, the guard, and the two hooks in `src/server/plugin.ts` are security
  boundaries. Never widen permissions, add tools or drop a guard check without an explicit request.
- Runs belong to the server. Keep `poll` and `active` non-destructive; `ack` follows a real
  send/discard decision.
- Never read `.env*` or credential files, never log secrets, never weaken realpath containment.

## Before editing

`README.md` (behavior), `docs/ARCHITECTURE.md` (structure), `docs/SECURITY.md` (security model),
`CONTRIBUTING.md` (process).

## Done

`npm run check` green, diff limited to the intended change, affected docs updated.
