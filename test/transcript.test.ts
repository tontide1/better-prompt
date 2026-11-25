import assert from "node:assert/strict"
import test from "node:test"
import { buildTranscript } from "../src/transcript.ts"

test("keeps the newest transcript messages inside the budget", () => {
	const messages = Array.from({ length: 20 }, (_, index) => ({
		role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
		text: `message ${index} ${"x".repeat(100)}`,
	}))
	const transcript = buildTranscript(messages, 900)
	assert.ok(transcript.length <= 900)
	assert.match(transcript, /message 19/)
	assert.doesNotMatch(transcript, /message 0 /)
})

test("clips a single oversized message to the budget", () => {
	const transcript = buildTranscript([{ role: "user", text: "x".repeat(2_000) }], 200)
	assert.ok(transcript.length <= 200)
	assert.match(transcript, /^### User\n\nx+…$/)
})

test("never returns a transcript above the budget", () => {
	const messages = Array.from({ length: 50 }, (_, index) => ({
		role: "user" as const,
		text: `m${index} ${"y".repeat(3_000)}`,
	}))
	for (const budget of [50, 200, 900, 4_000]) {
		assert.ok(buildTranscript(messages, budget).length <= budget)
	}
})
