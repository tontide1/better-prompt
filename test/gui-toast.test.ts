import assert from "node:assert/strict"
import test from "node:test"
import { deferredReviewDescription } from "../src/gui/toast.ts"

const SHORT = /^For better-prompt · [a-z0-9]{4}\.$/

test("two servers with the same session label and id get distinct deferred review descriptions", () => {
	const first = deferredReviewDescription({ sessionID: "ses_1", sessionLabel: "better-prompt", serverID: "server-a" })
	const second = deferredReviewDescription({ sessionID: "ses_1", sessionLabel: "better-prompt", serverID: "server-b" })

	assert.match(first, SHORT)
	assert.match(second, SHORT)
	assert.notEqual(first, second)
	assert.doesNotMatch(first, /ses_1|server-a|sidecar/)
})

test("a deferred review without a server keeps a short description", () => {
	const description = deferredReviewDescription({ sessionID: "ses_1", sessionLabel: "better-prompt" })

	assert.match(description, SHORT)
	assert.doesNotMatch(description, /ses_1/)
})

test("a deferred review for an unlabelled session uses the session fallback", () => {
	const description = deferredReviewDescription({ sessionID: "ses_1" })

	assert.match(description, /^For session · [a-z0-9]{4}\.$/)
	assert.doesNotMatch(description, /ses_1/)
})

test("the short suffix is stable for the same session and server", () => {
	const input = { sessionID: "ses_1", serverID: "sidecar", sessionLabel: "better-prompt" }

	assert.equal(deferredReviewDescription(input), deferredReviewDescription(input))
})
