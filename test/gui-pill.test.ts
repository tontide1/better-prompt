import assert from "node:assert/strict"
import test from "node:test"
import { beginTool, callTool, emptyRun, finishTool } from "../src/client/run-state.ts"
import { formatElapsed } from "../src/shared/format.ts"
import { runningPill } from "../src/gui/pill.ts"

test("formats the elapsed clock compactly", () => {
	assert.equal(formatElapsed(9), "9s")
	assert.equal(formatElapsed(75), "1m 15s")
})

test("a running pill shows recent tool activity and cancels from its menu", () => {
	const run = emptyRun()
	run.started = 1000
	run.active = true
	beginTool(run, { id: "t1", name: "read" })
	callTool(run, { id: "t1", name: "read", input: { filePath: "src/plugin.ts" } })
	finishTool(run, "t1", "ok")

	let cancelled = 0
	const view = runningPill(run, 5000, () => {
		cancelled++
	})

	assert.equal(view.label, "better-prompt · 4s")
	assert.match(view.rows?.[0]?.label ?? "", /^1 tool · read src\/plugin\.ts ok$/)
	const cancel = view.rows?.find((row) => row.id === "cancel")
	assert.equal(cancel?.tone, "warning")
	cancel?.run?.()
	assert.equal(cancelled, 1)
})

