import assert from "node:assert/strict"
import test from "node:test"
import { createReviewLifecycle } from "../src/client/review-lifecycle.ts"

test("settles once and keeps the submitted text", () => {
	const lifecycle = createReviewLifecycle("improved")
	assert.equal(lifecycle.text, "improved")
	lifecycle.beginSend("edited")
	assert.equal(lifecycle.text, "edited")
	assert.equal(lifecycle.settle("sent"), true)
	assert.equal(lifecycle.settled, true)
	assert.equal(lifecycle.settle("discarded"), false)
})

test("closing an idle review discards it", () => {
	const lifecycle = createReviewLifecycle("improved")
	assert.equal(lifecycle.close(), "discard")
})

test("closing while sending waits for the outcome and a failure reopens", () => {
	const lifecycle = createReviewLifecycle("improved")
	lifecycle.beginSend("edited")
	assert.equal(lifecycle.close(), "wait")
	assert.equal(lifecycle.sendFailed(), "reopen")
	assert.equal(lifecycle.text, "edited")
	assert.equal(lifecycle.settled, false)
})

test("a failure in an open dialog is left to the dialog", () => {
	const lifecycle = createReviewLifecycle("improved")
	lifecycle.beginSend("edited")
	assert.equal(lifecycle.sendFailed(), "ignore")
	assert.equal(lifecycle.close(), "discard")
})

test("a settled review ignores a late close or failure", () => {
	const lifecycle = createReviewLifecycle("improved")
	lifecycle.beginSend("edited")
	lifecycle.settle(null)
	assert.equal(lifecycle.close(), "settled")
	assert.equal(lifecycle.sendFailed(), "ignore")
})

test("a successful send closes as sent", () => {
	const lifecycle = createReviewLifecycle("improved")
	lifecycle.beginSend("edited")
	lifecycle.endSend()
	assert.equal(lifecycle.close(), "discard")
	assert.equal(lifecycle.settle("sent"), true)
})
