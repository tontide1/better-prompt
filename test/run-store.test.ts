import assert from "node:assert/strict"
import test from "node:test"
import { createRunStore } from "../src/server/run-store.ts"

const OK = { ok: true as const, improved: "improved", helperSessionID: "helper" }

test("tracks a run from start to its stored result", () => {
	const store = createRunStore()
	const { runID, startedAt } = store.start("ses_1", 1000)

	assert.equal(typeof runID, "string")
	assert.deepEqual(store.poll("ses_1"), { state: "running", startedAt })

	assert.equal(store.store("ses_1", "stale", startedAt, OK), false)
	assert.deepEqual(store.poll("ses_1"), { state: "running", startedAt })

	assert.equal(store.store("ses_1", runID, startedAt, OK), true)
	assert.deepEqual(store.poll("ses_1"), { state: "done", runID, startedAt, result: OK })
	// Polling is non-destructive.
	assert.deepEqual(store.poll("ses_1"), { state: "done", runID, startedAt, result: OK })
})

test("a new run replaces an unread result and a stale ack cannot delete it", () => {
	const store = createRunStore()
	const first = store.start("ses_1", 1000)
	store.store("ses_1", first.runID, first.startedAt, OK)

	const second = store.start("ses_1", 2000)
	assert.deepEqual(store.poll("ses_1"), { state: "running", startedAt: 2000 })
	assert.deepEqual(store.ack("ses_1", first.runID), { acknowledged: false })

	store.store("ses_1", second.runID, second.startedAt, OK)
	assert.deepEqual(store.ack("ses_1", second.runID), { acknowledged: true })
	assert.deepEqual(store.poll("ses_1"), { state: "gone" })
})

test("active reports running runs and unacknowledged results", () => {
	const store = createRunStore()
	const running = store.start("ses_1", 1000)
	const done = store.start("ses_2", 1100)
	store.store("ses_2", done.runID, done.startedAt, OK)

	assert.deepEqual(store.active(), {
		sessions: [
			{ sessionID: "ses_1", runID: running.runID, startedAt: 1000, state: "running" },
			{ sessionID: "ses_2", runID: done.runID, startedAt: 1100, state: "done" },
		],
	})
})

test("cancel captures both entries and a late store leaves nothing behind", () => {
	const store = createRunStore()
	const { runID, startedAt } = store.start("ses_1", 1000)

	assert.deepEqual(store.cancel("ses_1"), { runID, stored: false })
	assert.deepEqual(store.poll("ses_1"), { state: "gone" })
	assert.equal(store.store("ses_1", runID, startedAt, OK), false)
	assert.deepEqual(store.active(), { sessions: [] })
})

test("cancel reports and removes a finished result", () => {
	const store = createRunStore()
	const { runID, startedAt } = store.start("ses_1", 1000)
	store.store("ses_1", runID, startedAt, OK)

	assert.deepEqual(store.cancel("ses_1"), { runID, stored: true })
	assert.deepEqual(store.poll("ses_1"), { state: "gone" })
})

test("removeIfRun only deletes the captured run", () => {
	const store = createRunStore()
	const first = store.start("ses_1", 1000)
	store.store("ses_1", first.runID, first.startedAt, OK)
	const second = store.start("ses_1", 2000)
	store.store("ses_1", second.runID, second.startedAt, OK)

	store.removeIfRun("ses_1", first.runID)
	assert.deepEqual(store.poll("ses_1"), {
		state: "done",
		runID: second.runID,
		startedAt: 2000,
		result: OK,
	})
})

test("prunes results older than its lifetime", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 })
	const store = createRunStore(1000)
	const { runID, startedAt } = store.start("ses_1", 10_000)
	store.store("ses_1", runID, startedAt, OK, 10_000)

	t.mock.timers.tick(500)
	assert.equal(store.poll("ses_1").state, "done")
	t.mock.timers.tick(1000)
	assert.deepEqual(store.poll("ses_1"), { state: "gone" })
})
