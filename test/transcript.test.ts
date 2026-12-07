import assert from "node:assert/strict"
import test from "node:test"
import { buildTranscript } from "../src/server/transcript.ts"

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

test("lists files on their own line under the message header", () => {
	const transcript = buildTranscript(
		[{ role: "user", text: "fix it", files: ["src/a.ts", "src/b.ts"] }],
		900,
	)
	assert.match(transcript, /^### User\nFiles: src\/a\.ts, src\/b\.ts\n\nfix it$/)
})

test("headers a compaction message as a compaction summary", () => {
	const transcript = buildTranscript([{ role: "compaction", text: "earlier work" }], 900)
	assert.match(transcript, /^### Compaction summary\n\nearlier work$/)
})

test("counts the files line against the budget and caps it", () => {
	const files = Array.from({ length: 50 }, (_, index) => `src/${index}/${"d".repeat(20)}.ts`)
	const transcript = buildTranscript([{ role: "user", text: "x".repeat(2_000), files }], 500)
	assert.ok(transcript.length <= 500)
	assert.ok(transcript.split("\n")[1]!.length <= 400)
})

test("renders a files-only message as a header and files line", () => {
	const transcript = buildTranscript([{ role: "assistant", text: "", files: ["src/d.ts"] }], 900)
	assert.equal(transcript, "### Assistant\nFiles: src/d.ts")
})

test("keeps kept messages in chronological order", () => {
	const transcript = buildTranscript(
		[
			{ role: "user", text: "first" },
			{ role: "assistant", text: "second" },
			{ role: "user", text: "third" },
		],
		900,
	)
	assert.equal(transcript, "### User\n\nfirst\n\n### Assistant\n\nsecond\n\n### User\n\nthird")
})

test("keeps a chronological suffix when the oldest messages do not fit", () => {
	const messages = Array.from({ length: 6 }, (_, index) => ({
		role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
		text: `message ${index} ${"x".repeat(100)}`,
	}))
	const transcript = buildTranscript(messages, 400)
	assert.doesNotMatch(transcript, /message 0 /)
	assert.ok(transcript.indexOf("message 3 ") < transcript.indexOf("message 5 "))
	assert.match(transcript, /message 5 /)
})

test("keeps a files-only message within the budget", () => {
	const files = Array.from({ length: 50 }, (_, index) => `src/${index}/${"d".repeat(40)}.ts`)
	for (const budget of [60, 200, 900]) {
		assert.ok(buildTranscript([{ role: "user", text: "", files }], budget).length <= budget)
	}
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
