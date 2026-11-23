import assert from "node:assert/strict"
import test from "node:test"
import {
	buildHelperTask,
	buildTranscript,
	parseMarkedPrompt,
	ParseError,
	replyProgress,
	toolLabel,
} from "./better-prompt.ts"

const replied = `(1) A pro would write it down.
(2) The source is index.ts.
(3) grep and node --test.
(4) The test suite.

<improved-prompt>
Fix the parse error so the message names the file.
</improved-prompt>`

test("parses the marked prompt out of a reply", () => {
	assert.equal(parseMarkedPrompt(replied), "Fix the parse error so the message names the file.")
})

test("ignores the tags when the prompt mentions them inline", () => {
	const reply = `The reply talks about <improved-prompt> inline.

<improved-prompt>
Mention <improved-prompt> in the docs.
</improved-prompt>`
	assert.equal(parseMarkedPrompt(reply), "Mention <improved-prompt> in the docs.")
})

test("rejects a reply without the block", () => {
	assert.throws(() => parseMarkedPrompt("(1) nothing marked"), ParseError)
})

test("rejects an empty block", () => {
	assert.throws(() => parseMarkedPrompt("<improved-prompt>\n\n</improved-prompt>"), ParseError)
})

test("counts the answered questions and notices the rewrite", () => {
	assert.deepEqual(replyProgress(""), { answered: 0, writingPrompt: false })
	assert.deepEqual(replyProgress("(1) one\n(3) three"), { answered: 3, writingPrompt: false })
	assert.deepEqual(replyProgress("(1) one\n\n<improved-prompt>\nrewrite"), { answered: 1, writingPrompt: true })
})

test("builds the task with the transcript and the return section", () => {
	const task = buildHelperTask("HELPER", "make it better", "### User\n\nfix the docs")
	assert.match(task, /^HELPER\n\n## Conversation so far\n\n### User\n\nfix the docs/)
	assert.match(task, /## Prompt to deepen\n\nmake it better/)
	assert.match(task, /<improved-prompt>\nthe rewritten prompt\n<\/improved-prompt>$/)
})

test("deepens the task in progress when no prompt is given", () => {
	assert.match(buildHelperTask("HELPER", "", "### User\n\nfix the docs"), /None given: deepen the task in progress/)
})

test("keeps the newest transcript messages inside the budget", () => {
	const messages = Array.from({ length: 20 }, (_, index) => ({
		role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
		text: `message ${index} ${"x".repeat(100)}`,
	}))
	const transcript = buildTranscript(messages, 900)
	assert.ok(transcript.length <= 1_200)
	assert.match(transcript, /message 19/)
	assert.doesNotMatch(transcript, /message 0 /)
})

test("labels tools from their real input", () => {
	assert.equal(toolLabel("bash", { command: "cd repo && rg -n TODO src" }, "/home/me/repo"), "rg -n TODO src")
	assert.equal(toolLabel("grep", { pattern: "wasAborted=true" }), "grep wasAborted=true")
	assert.equal(toolLabel("read", { filePath: "/home/me/repo/src/index.ts" }, "/home/me/repo"), "read src/index.ts")
	assert.equal(toolLabel("mystery", {}), "mystery")
})
