import assert from "node:assert/strict"
import test from "node:test"
import { beginText, beginTool, callTool, emptyRun, finishTool, pushDelta, resetRun } from "../src/run-state.ts"

test("starts a run clean and scoped to the session", () => {
	const state = emptyRun()
	assert.equal(state.active, false)
	resetRun(state, "ses_1", 100)
	assert.equal(state.sessionID, "ses_1")
	assert.equal(state.started, 100)
	assert.equal(state.active, true)
	assert.equal(state.helper, "")
	assert.equal(state.toolCount, 0)
})

test("keeps answer progress across text parts", () => {
	const state = emptyRun()
	pushDelta(state, "(1) one\n")
	assert.equal(state.answered, 1)

	beginText(state)
	pushDelta(state, "still gathering material\n")
	assert.equal(state.answered, 1)

	beginText(state)
	pushDelta(state, "(3) three\n")
	assert.equal(state.answered, 3)

	beginText(state)
	pushDelta(state, "<improved-prompt>\n")
	assert.equal(state.answered, 3)
	assert.equal(state.writingPrompt, true)
})

test("tails the reply so it cannot grow without bound", () => {
	const state = emptyRun()
	pushDelta(state, "x".repeat(2_000))
	assert.ok(state.tail.length <= 512)
})

test("upserts a tool that was called without input-started", () => {
	const state = emptyRun()
	callTool(state, { id: "t1", input: { filePath: "/repo/src/index.ts" } }, "/repo")
	assert.deepEqual(state.tools[0], {
		id: "t1",
		name: "tool",
		label: "tool src/index.ts",
		state: "running",
	})
	assert.equal(state.toolCount, 1)
	assert.equal(state.lastLabel, "tool src/index.ts")
})

test("upserts a tool that finished without any earlier event", () => {
	const state = emptyRun()
	finishTool(state, "t1", "failed")
	assert.equal(state.toolCount, 1)
	assert.equal(state.failedCount, 1)
	assert.equal(state.lastState, "failed")
})

test("counts tools and the last label", () => {
	const state = emptyRun()
	beginTool(state, { id: "t1", name: "read" })
	callTool(state, { id: "t1", name: "read", input: { filePath: "/repo/a.ts" } }, "/repo")
	finishTool(state, "t1", "ok")
	beginTool(state, { id: "t2", name: "grep" })
	callTool(state, { id: "t2", name: "grep", input: { pattern: "TODO" } }, "/repo")
	finishTool(state, "t2", "failed")

	assert.equal(state.toolCount, 2)
	assert.equal(state.failedCount, 1)
	assert.equal(state.lastLabel, "grep TODO")
	assert.equal(state.lastState, "failed")
})
