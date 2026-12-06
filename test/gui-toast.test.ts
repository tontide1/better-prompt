import assert from "node:assert/strict"
import test from "node:test"
import { deferredReviewDescription } from "../src/gui/toast.ts"

test("two servers with the same session label and id get distinct deferred review descriptions", () => {
	const first = deferredReviewDescription({ sessionID: "ses_1", sessionLabel: "better-prompt", serverID: "server-a" })
	const second = deferredReviewDescription({ sessionID: "ses_1", sessionLabel: "better-prompt", serverID: "server-b" })

	assert.equal(first, "For better-prompt (ses_1 on server-a).")
	assert.equal(second, "For better-prompt (ses_1 on server-b).")
	assert.notEqual(first, second)
})

test("a deferred review without a server keeps the previous wording", () => {
	assert.equal(
		deferredReviewDescription({ sessionID: "ses_1", sessionLabel: "better-prompt" }),
		"For better-prompt (ses_1).",
	)
	assert.equal(deferredReviewDescription({ sessionID: "ses_1" }), "For session ses_1.")
})

test("a deferred review for an unlabelled session names the server too", () => {
	assert.equal(
		deferredReviewDescription({ sessionID: "ses_1", serverID: "server-a" }),
		"For session ses_1 on server-a.",
	)
})
