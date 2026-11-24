# TODO: review findings

Source: independent read-only review of this plugin (agy, 2026-11-24), report at
`~/.herdr-orch/opencode/task-better-prompt-review/review.md`, checked against `@opencode/plugin@2.4.1` and the
`@opencode/cli@2.4.0` bundle.

Result: **pass-with-findings** — 0 blocker, 8 major, 6 minor, 3 nit. All findings below are fixed (2026-11-24).

Lead-verified claims (checked against source, not just accepted from the review):
`dialog.show` resets `size`/`centered` because it calls `replace()` without options; the global config allows
`external_directory`; `SESSION.text.started` carries `assistantMessageID` + `ordinal`; `events.on` starts its SSE loop
without awaiting connection readiness; `OPEN_LINE`/`buildTranscript` behave as described.

## Major

- [x] **1. `dialog.set()` runs before `dialog.show()` and is overwritten**
  - `tui.tsx:99-103`
  - `show()` calls the dialog store's `replace()` without options, which resets `size` to `"medium"` and `centered` to
    `false`, so the review dialog is never large or centered.
  - Fix: call `context.ui.dialog.set({ size: "large", centered: true })` after `show()`, or from inside `Review` on mount.

- [x] **2. `global` keymap layer at priority 100 steals Enter/Esc from modal overlays**
  - `tui.tsx:238-251`
  - It shadows the dialog host's `escape` handler, which first clears a text selection; copying text from the scrollbox
    then closes the dialog. It also intercepts `return`/`escape` for any overlay opened above `Review`.
  - Fix: use `mode: "modal"` at default priority, bind only `return`, and let the host `onClose` (`settle(false)`) handle
    Esc.

- [x] **3. Race between the `started` subscription and `rpc.run()` can drop helper tracking**
  - `tui.tsx:125-133`
  - `events.on` starts a background SSE loop without awaiting readiness; if `started` is emitted first,
    `state.helper` stays empty, `track()` never matches, and the footer shows 0 tools for the whole run.
  - Fix: subscribe once during `setup()` (filtered by `state.sessionID`) and unsubscribe on teardown.

- [x] **4. `session.text.started` clears `state.text`, losing progress across text parts**
  - `tui.tsx:45-50`
  - The event fires per assistant text part; clearing resets `replyProgress` from e.g. 2 of 4 back to "reading your
    code and files".
  - Fix: append with a separator instead of clearing, or track monotonic `answered`/`writingPrompt` in `RunState`.

- [x] **5. Permission deny-list leaves `external_directory`, MCP, `skill`, `browser`, `todowrite` and plugin tools open**
  - `index.ts:107-115`, `README.md:22`
  - `session.permissions` are appended after global and agent rules (last match wins) and the base policy is allow. The
    global config allows `external_directory`, so the helper can read arbitrary paths (`~/.ssh/*`, `~/.aws/credentials`,
    session logs); other unlisted actions stay allowed, contradicting the README.
  - Fix: default-deny allow-list, e.g. `{ action: "*", resource: "*", effect: "deny" }` then allow only
    `read`/`glob`/`grep`/`list`, keeping `.env` denied; update the README to match.

- [x] **6. No abort checks around `session.create`, `session.prompt`, or the post-`waitFor` context read**
  - `index.ts:86-140`
  - Aborting while `context`/`get`/`create` is in flight still creates the helper and prompts it; aborting after
    `waitFor` resolves still returns `ok: true` and opens the review dialog even though `cancel()` reported success.
  - Fix: pass `{ signal }` where `RequestOptions` supports it and check `signal.aborted` at each async boundary.

- [x] **7. Unfenced prompt/transcript concatenation allows injection and delimiter collision**
  - `better-prompt.ts:18-28`, `index.ts:122-125`
  - Any transcript text or file content can contain `## Prompt to deepen` or a standalone `<improved-prompt>` block and
    hijack `parseMarkedPrompt` (it takes `lastIndexOf`). The result is then sent to the full-permission session.
  - Fix: fence the untrusted parts in tags (per-run nonce) and tell the helper to treat fenced content as data only.

- [x] **8. Test coverage gaps in `index.ts`, `tui.tsx`, and `better-prompt.ts` edge cases**
  - `better-prompt.test.ts:1-75`
  - Only 9 happy-path tests for 5 pure helpers. Nothing covers `run`/`cancel`/busy/cleanup, abort and timeout paths,
    `ParseError` retention, TUI store/event/dialog logic, or CRLF and transcript-budget edges.
  - Fix: add mocked-`ctx` lifecycle tests, a small TUI state reducer test, and the missing helper cases.

## Minor

- [x] **9. `cancel()` returns before cleanup finishes** — `index.ts:66-72`, `79-82`, `130-140`
  - An immediate retry returns `busy`; teardown does not await `interrupt`/`remove`; `remove` errors are swallowed.
  - Fix: keep a `done: Promise<void>` on `Run` and await settlement, or track a `cancelling` state.

- [x] **10. `ParseError` keeps the helper session even for an empty reply** — `index.ts:134-137`, `163-175`
  - If the helper returns no assistant text, the error says the reply is in the session while the session is empty.
  - Fix: handle `reply.trim() === ""` separately and remove the session in that case.

- [x] **11. `rpc.ts` uses raw `JsonSchema`, so inputs/outputs infer as `unknown` and the code casts** — `rpc.ts:13-50`,
  `index.ts:44`, `tui.tsx:133`, `159`
  - `RunResult` is a hand-synced, non-discriminated duplicate; `cancel` and `started` shapes are not shared.
  - Fix: define schemas with `Schema.toStandardSchemaV1(...)` from `effect` (already installed), or at minimum export
    typed `CancelResult`/`StartedEvent` and make `RunResult` discriminated. Deferred: larger refactor, separate change.

- [x] **12. Hot-reload `busy`/storage mismatch, unguarded `cancel()`, uncancelled `start()` on unload** —
  `tui.tsx:35-37`, `148`, `156-163`, `195-197`
  - `storage.memory` survives reloads while `let busy` resets, leaving a stuck footer; teardown does not abort the
    in-flight run or unsubscribe; `cancel()` lacks `try/catch`.
  - Fix: derive busy state from storage, hold an `AbortController` aborted in cleanup, and toast RPC errors.

- [x] **13. Footer re-render and O(N²) regex scan on every delta** — `tui.tsx:51-55`, `201-227`
  - The whole reply is stored in the reactive store and `replyProgress` + `tools.filter` run on every token and every
    one-second tick.
  - Fix: keep only rolling `answered`/`writingPrompt`/`failedCount` reactive, and isolate the clock into its own text.
    Optional: only if the footer ever feels slow.

- [x] **14. CRLF breaks marker parsing; transcript budget can overshoot** — `better-prompt.ts:6`, `30-38`, `54-68`
  - `OPEN_LINE` requires `\n`; `buildTranscript` ignores the `\n\n` separators and always keeps the newest message even
    past `maxChars`.
  - Fix: normalise `\r\n` (or match `\r?\n`) and account for separators plus clipping in the budget.

## Nit

- [x] **15. Tool events dropped when `session.tool.input.started` was missed** — `tui.tsx:63-83`
  - `called`/`success`/`failed` only update an existing entry; upsert by `event.data.id` instead.

- [x] **16. `ui.slot` unsubscribe is discarded** — `tui.tsx:186-193`
  - Preference: push the returned disposer into `offs` for symmetry.

- [x] **17. Redundant `bindings` arrays** — `tui.tsx:183`, `245`
  - Preference: drop `bindings` where commands have no bind or already declare inline `bind`.
