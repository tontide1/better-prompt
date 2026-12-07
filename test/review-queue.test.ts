import assert from "node:assert/strict"
import test from "node:test"
import { createReviewQueue } from "../src/client/review-queue.ts"

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((r) => {
		resolve = r
	})
	return { promise, resolve }
}

test("shows reviews one at a time in FIFO order", async () => {
	const queue = createReviewQueue()
	const shown: string[] = []
	const first = deferred<string | null>()
	const second = deferred<string | null>()

	const firstResult = queue.enqueue("ses_1", () => {
		shown.push("ses_1")
		return first.promise
	})
	const secondResult = queue.enqueue("ses_2", () => {
		shown.push("ses_2")
		return second.promise
	})
	await Promise.resolve()
	assert.deepEqual(shown, ["ses_1"])

	first.resolve("one")
	assert.equal(await firstResult, "one")
	await Promise.resolve()
	assert.deepEqual(shown, ["ses_1", "ses_2"])

	second.resolve(null)
	assert.equal(await secondResult, null)
})

test("skips a queued review that was cancelled before its turn", async () => {
	const queue = createReviewQueue()
	const shown: string[] = []
	const first = deferred<string | null>()

	const firstResult = queue.enqueue("ses_1", () => {
		shown.push("ses_1")
		return first.promise
	})
	const secondResult = queue.enqueue("ses_2", () => {
		shown.push("ses_2")
		return Promise.resolve("two")
	})
	await Promise.resolve()

	queue.cancel("ses_2")
	assert.equal(await secondResult, null)

	first.resolve("one")
	assert.equal(await firstResult, "one")
	await Promise.resolve()
	assert.deepEqual(shown, ["ses_1"])
})

test("does not cancel a review that is already showing", async () => {
	const queue = createReviewQueue()
	const first = deferred<string | null>()

	const firstResult = queue.enqueue("ses_1", () => first.promise)
	await Promise.resolve()

	queue.cancel("ses_1")
	first.resolve("one")
	assert.equal(await firstResult, "one")
})

test("resolves every queued review with null on dispose", async () => {
	const queue = createReviewQueue()
	const first = deferred<string | null>()

	const firstResult = queue.enqueue("ses_1", () => first.promise)
	const secondResult = queue.enqueue("ses_2", () => Promise.resolve("two"))
	await Promise.resolve()

	queue.dispose()
	assert.equal(await secondResult, null)

	first.resolve("one")
	assert.equal(await firstResult, "one")
})

test("a failing dialog does not wedge the queue", async () => {
	const queue = createReviewQueue()
	const failing = queue.enqueue("ses_1", () => {
		throw new Error("dialog broke")
	})
	const next = queue.enqueue("ses_2", () => Promise.resolve("two"))

	await assert.rejects(failing, /dialog broke/)
	assert.equal(await next, "two")
})

test("ignores enqueue after dispose", async () => {
	const queue = createReviewQueue()
	let shown = 0
	queue.dispose()

	const result = queue.enqueue("ses_1", () => {
		shown++
		return Promise.resolve("one")
	})

	assert.equal(await result, null)
	assert.equal(shown, 0)
})
