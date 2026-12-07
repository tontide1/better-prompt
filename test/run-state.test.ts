import assert from "node:assert/strict"
import test from "node:test"
import {
	beginTool,
	callTool,
	clearSessionRun,
	elapsedSeconds,
	emptyRun,
	emptyRuns,
	finishRun,
	finishTool,
	parentForHelper,
	resetRun,
	sessionRun,
	setRunHelper,
	startSessionRun,
	toolSummary,
} from "../src/run-state.ts"

test("starts a run clean and scoped to the session", () => {
	const state = emptyRun()
	assert.equal(state.active, false)
	resetRun(state, "ses_1", 100)
	assert.equal(state.sessionID, "ses_1")
	assert.equal(state.started, 100)
	assert.equal(state.finished, 0)
	assert.equal(state.active, true)
	assert.equal(state.helper, "")
	assert.equal(state.toolCount, 0)
})

test("freezes elapsed time when the run finishes", () => {
	const state = emptyRun()
	resetRun(state, "ses_1", 100)
	assert.equal(elapsedSeconds(state, 2_100), 2)
	assert.equal(elapsedSeconds(state, 0), 0)

	finishRun(state, 6_100)
	assert.equal(state.active, false)
	assert.equal(state.finished, 6_100)
	assert.equal(elapsedSeconds(state, 99_000), 6)

	resetRun(state, "ses_1", 10_000)
	assert.equal(state.finished, 0)
	assert.equal(elapsedSeconds(state, 11_500), 1)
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

test("keeps separate runs keyed by parent session", () => {
	const runs = emptyRuns()
	startSessionRun(runs, "ses_1", 100)
	startSessionRun(runs, "ses_2", 200)

	assert.equal(sessionRun(runs, "ses_1")?.started, 100)
	assert.equal(sessionRun(runs, "ses_2")?.started, 200)
	assert.equal(sessionRun(runs, "ses_3"), undefined)
	assert.equal(sessionRun(runs, undefined), undefined)

	clearSessionRun(runs, "ses_1")
	assert.equal(sessionRun(runs, "ses_1"), undefined)
	assert.equal(sessionRun(runs, "ses_2")?.started, 200)
})

test("routes a helper back to the parent run that owns it", () => {
	const runs = emptyRuns()
	startSessionRun(runs, "ses_1", 100)
	startSessionRun(runs, "ses_2", 200)

	assert.equal(setRunHelper(runs, "ses_1", "helper_1"), true)
	assert.equal(setRunHelper(runs, "ses_2", "helper_2"), true)
	assert.equal(setRunHelper(runs, "ses_missing", "helper_3"), false)

	assert.equal(parentForHelper(runs, "helper_1"), "ses_1")
	assert.equal(parentForHelper(runs, "helper_2"), "ses_2")
	assert.equal(parentForHelper(runs, "helper_3"), undefined)
	assert.equal(parentForHelper(runs, ""), undefined)

	clearSessionRun(runs, "ses_1")
	assert.equal(parentForHelper(runs, "helper_1"), undefined)
})

test("summarizes the last tool and its outcome on one line", () => {
	const state = emptyRun()
	assert.equal(toolSummary(state), "0 tools")

	beginTool(state, { id: "t1", name: "read" })
	assert.equal(toolSummary(state), "1 tool · read running")
	callTool(state, { id: "t1", name: "read", input: { filePath: "/repo/src/index.ts" } }, "/repo")
	assert.equal(toolSummary(state), "1 tool · read src/index.ts running")

	finishTool(state, "t1", "ok")
	assert.equal(toolSummary(state), "1 tool · read src/index.ts ok")

	beginTool(state, { id: "t2", name: "grep" })
	callTool(state, { id: "t2", name: "grep", input: { pattern: "TODO" } }, "/repo")
	finishTool(state, "t2", "failed")
	assert.equal(toolSummary(state), "2 tools · grep TODO failed · 1 failed")
})

test("truncates a long last tool label", () => {
	const state = emptyRun()
	callTool(state, { id: "t1", name: "read", input: { filePath: "/repo/a-very-long-file-name.ts" } }, "/repo")
	finishTool(state, "t1", "ok")
	assert.equal(toolSummary(state, 10), "1 tool · read a-ve… ok")
})

test("caps tracked tools while keeping the run totals and last tool", () => {
	const state = emptyRun()
	for (let index = 0; index < 20; index++) {
		const id = `t${index}`
		beginTool(state, { id, name: "read" })
		callTool(state, { id, name: "read", input: { filePath: `/repo/f${index}.ts` } }, "/repo")
		finishTool(state, id, index % 4 === 0 ? "failed" : "ok")
	}

	assert.equal(state.toolCount, 20)
	assert.ok(state.tools.length <= 8)
	assert.deepEqual(
		state.tools.slice(-2).map((tool) => tool.id),
		["t18", "t19"],
	)
	assert.equal(state.failedCount, 5)
	assert.equal(state.lastLabel, "read f19.ts")
	assert.equal(state.lastState, "ok")
	assert.equal(toolSummary(state), "20 tools · read f19.ts ok · 5 failed")
})

test("keeps a running tool while evicting older finished tools", () => {
	const state = emptyRun()
	beginTool(state, { id: "running", name: "read" })
	for (let index = 0; index < 9; index++) {
		const id = `t${index}`
		beginTool(state, { id, name: "read" })
		finishTool(state, id, "ok")
	}

	assert.equal(state.toolCount, 10)
	assert.ok(state.tools.length <= 8)
	assert.equal(
		state.tools.some((tool) => tool.id === "running"),
		true,
	)

	finishTool(state, "t8", "failed")
	assert.equal(state.failedCount, 1)
	finishTool(state, "t8", "ok")
	assert.equal(state.failedCount, 0)
})
