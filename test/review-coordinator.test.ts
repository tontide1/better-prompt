import assert from "node:assert/strict"
import test from "node:test"
import type { FlowReviewOutcome } from "../src/client/flow.ts"
import { createReviewCoordinator } from "../src/client/review-coordinator.ts"

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((r) => {
		resolve = r
	})
	return { promise, resolve }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

test("a deferred review does not block a review that is ready", async () => {
	const current = new Set<string>(["b"])
	const shown: string[] = []
	const showA = deferred<FlowReviewOutcome>()
	const showB = deferred<FlowReviewOutcome>()
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })

	const a = coordinator.present("a", new AbortController().signal, () => {
		shown.push("a")
		return showA.promise
	})
	const b = coordinator.present("b", new AbortController().signal, () => {
		shown.push("b")
		return showB.promise
	})
	await flush()

	// "a" is deferred and must not hold the queue; "b" opens at once.
	assert.deepEqual(shown, ["b"])
	assert.deepEqual(coordinator.pending(), ["a"])

	current.add("a")
	coordinator.focus("a")
	await flush()
	// "a" is ready now but waits behind the dialog that is already showing.
	assert.deepEqual(shown, ["b"])
	assert.deepEqual(coordinator.pending(), [])

	showB.resolve("sent")
	assert.equal(await b, "sent")
	await flush()
	assert.deepEqual(shown, ["b", "a"])

	showA.resolve("discarded")
	assert.equal(await a, "discarded")
})

test("focus opens a deferred review when its session becomes current", async () => {
	const current = new Set<string>()
	let shown = 0
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })
	const review = coordinator.present("a", new AbortController().signal, () => {
		shown++
		return Promise.resolve<FlowReviewOutcome>("sent")
	})
	await flush()
	assert.equal(shown, 0)
	assert.deepEqual(coordinator.pending(), ["a"])

	current.add("a")
	coordinator.focus("a")
	assert.equal(await review, "sent")
	assert.equal(shown, 1)
	assert.deepEqual(coordinator.pending(), [])
})

test("discard settles a deferred review without touching the open dialog", async () => {
	const current = new Set<string>(["b"])
	const showB = deferred<FlowReviewOutcome>()
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })

	const b = coordinator.present("b", new AbortController().signal, () => showB.promise)
	const a = coordinator.present("a", new AbortController().signal, () => Promise.resolve<FlowReviewOutcome>("sent"))
	await flush()

	coordinator.discard("b")
	let settledB = false
	void b.then(() => {
		settledB = true
	})
	await flush()
	assert.equal(settledB, false)

	coordinator.discard("a")
	assert.equal(await a, "discarded")
	assert.deepEqual(coordinator.pending(), [])

	showB.resolve("sent")
	assert.equal(await b, "sent")
})

test("aborting a deferred review resolves null and clears pending", async () => {
	const coordinator = createReviewCoordinator({ isCurrent: () => false })
	const controller = new AbortController()
	let shown = 0
	const review = coordinator.present("a", controller.signal, () => {
		shown++
		return Promise.resolve<FlowReviewOutcome>("sent")
	})
	assert.deepEqual(coordinator.pending(), ["a"])

	controller.abort()

	assert.equal(await review, null)
	assert.equal(shown, 0)
	assert.deepEqual(coordinator.pending(), [])
})

test("discard removes a queued review before it opens", async () => {
	const current = new Set<string>(["a", "b"])
	const showA = deferred<FlowReviewOutcome>()
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })

	const a = coordinator.present("a", new AbortController().signal, () => showA.promise)
	let shownB = 0
	const b = coordinator.present("b", new AbortController().signal, () => {
		shownB++
		return Promise.resolve<FlowReviewOutcome>("sent")
	})
	await flush()

	coordinator.discard("b")

	assert.equal(await b, "discarded")
	assert.equal(shownB, 0)
	showA.resolve("sent")
	assert.equal(await a, "sent")
})

test("a queued review that lost its session defers and lets the next current review open", async () => {
	const current = new Set<string>(["b"])
	const shown: string[] = []
	const showB = deferred<FlowReviewOutcome>()
	const showC = deferred<FlowReviewOutcome>()
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })

	const b = coordinator.present("b", new AbortController().signal, () => {
		shown.push("b")
		return showB.promise
	})
	current.add("a")
	const a = coordinator.present("a", new AbortController().signal, () => {
		shown.push("a")
		return Promise.resolve<FlowReviewOutcome>("sent")
	})
	current.add("c")
	const c = coordinator.present("c", new AbortController().signal, () => {
		shown.push("c")
		return showC.promise
	})
	await flush()
	assert.deepEqual(shown, ["b"])

	// The user moves from a to c while b's dialog is open. When a's turn arrives it must defer instead of opening over
	// c and blocking c behind it.
	current.delete("a")
	showB.resolve("sent")
	assert.equal(await b, "sent")
	await flush()
	assert.deepEqual(shown, ["b", "c"])
	assert.deepEqual(coordinator.pending(), ["a"])

	current.add("a")
	coordinator.focus("a")
	await flush()
	assert.deepEqual(shown, ["b", "c"])

	showC.resolve("sent")
	assert.equal(await c, "sent")
	await flush()
	assert.deepEqual(shown, ["b", "c", "a"])
	assert.equal(await a, "sent")
})

test("aborting a queued review removes it without disturbing the dialog", async () => {
	const current = new Set<string>(["a", "b"])
	const showA = deferred<FlowReviewOutcome>()
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })

	const a = coordinator.present("a", new AbortController().signal, () => showA.promise)
	const controller = new AbortController()
	let shownB = 0
	const b = coordinator.present("b", controller.signal, () => {
		shownB++
		return Promise.resolve<FlowReviewOutcome>("sent")
	})
	await flush()
	assert.equal(shownB, 0)

	controller.abort()

	assert.equal(await b, null)
	assert.equal(shownB, 0)
	showA.resolve("sent")
	assert.equal(await a, "sent")
})

test("dispose resolves deferred and queued reviews and never rejects", async () => {
	const current = new Set<string>(["c"])
	const showC = deferred<FlowReviewOutcome>()
	const coordinator = createReviewCoordinator({ isCurrent: (key) => current.has(key) })

	const c = coordinator.present("c", new AbortController().signal, () => showC.promise)
	const a = coordinator.present("a", new AbortController().signal, () => Promise.resolve<FlowReviewOutcome>("sent"))
	const b = coordinator.present("b", new AbortController().signal, () => Promise.resolve<FlowReviewOutcome>("sent"))
	await flush()

	coordinator.dispose()

	assert.equal(await a, null)
	assert.equal(await b, null)
	assert.deepEqual(coordinator.pending(), [])
	let settledC = false
	void c.then(() => {
		settledC = true
	})
	await flush()
	assert.equal(settledC, false)

	showC.resolve("sent")
	assert.equal(await c, "sent")

	let lateShown = false
	const late = coordinator.present("d", new AbortController().signal, () => {
		lateShown = true
		return Promise.resolve<FlowReviewOutcome>("sent")
	})
	assert.equal(await late, null)
	assert.equal(lateShown, false)
})

test("settles once and reports every pending change", async () => {
	const changes: string[][] = []
	const coordinator = createReviewCoordinator({
		isCurrent: () => false,
		onChange: (keys) => changes.push([...keys]),
	})
	const controller = new AbortController()
	const review = coordinator.present("a", controller.signal, () => Promise.resolve<FlowReviewOutcome>("sent"))
	assert.deepEqual(changes, [["a"]])

	coordinator.discard("a")
	coordinator.discard("a")
	controller.abort()

	assert.equal(await review, "discarded")
	assert.deepEqual(changes, [["a"], []])
})
