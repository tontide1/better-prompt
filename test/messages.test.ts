import assert from "node:assert/strict"
import test from "node:test"
import { failureMessage } from "../src/shared/failure.ts"
import {
	BUSY,
	CANCELLED,
	COPY_FAILED,
	CREATING_SESSION,
	DRAFT_TAB_CLOSED,
	EMPTY_REPLY,
	EMPTY_REVIEW_PROMPT,
	LOST_CONNECTION,
	MISSING_PROMPT,
	NO_SESSION,
	NO_TASK,
	NOTHING_TO_CANCEL,
	RESULT_GONE,
	SERVER_UNAVAILABLE,
	cancelFailure,
	cleanupWarning,
	configFailure,
	draftStillDraft,
	homeSessionFailure,
	parseFailure,
	sendFailure,
	timeoutFailure,
	truncatedReply,
	unexpectedFailure,
} from "../src/shared/messages.ts"
import { parseHelperConfig } from "../src/server/config.ts"

interface MessageRow {
	readonly name: string
	readonly text: string
	readonly action: string
	readonly state?: string
	readonly cause?: string
}

const thrown = (run: () => unknown): string => {
	try {
		run()
	} catch (error) {
		return failureMessage(error)
	}
	throw new Error("expected the call to throw")
}

const rpcCause = new Error("rpc down")
const configCauses = {
	unreadable: "the config file cfg.json could not be read and was not changed: EACCES",
	invalidJson: thrown(() => parseHelperConfig("{", "cfg.json")),
	unknownKey: thrown(() => parseHelperConfig('{"timeoutMs":1000}', "cfg.json")),
	badModel: thrown(() => parseHelperConfig('{"model":1}', "cfg.json")),
	badVariant: thrown(() => parseHelperConfig('{"variant":""}', "cfg.json")),
	badTimeout: thrown(() => parseHelperConfig('{"timeout":0}', "cfg.json")),
}

// One row per user-visible failure surface, in the same order as the inventory in docs/ARCHITECTURE.md.
const ROWS: readonly MessageRow[] = [
	{ name: "missing prompt", text: MISSING_PROMPT, action: "/better-prompt <prompt>", state: "was not started" },
	{ name: "open session", text: NO_SESSION, action: "open a session", state: "was not started" },
	{
		name: "empty review prompt",
		text: EMPTY_REVIEW_PROMPT,
		action: "press Esc to discard it",
		state: "still stored",
	},
	{ name: "busy run", text: BUSY, action: "/better-prompt-cancel", state: "new run was not started" },
	{ name: "creating a session", text: CREATING_SESSION, action: "wait for the session to open" },
	{ name: "cancelled run", text: CANCELLED, action: "run /better-prompt when you are ready", state: "nothing was sent" },
	{ name: "cancel no-op", text: NOTHING_TO_CANCEL, action: "start one with /better-prompt" },
	{
		name: "cancel RPC failure while running",
		text: cancelFailure(true, rpcCause),
		action: "retry /better-prompt-cancel",
		state: "stopped locally",
		cause: "rpc down",
	},
	{
		name: "cancel RPC failure while idle",
		text: cancelFailure(false, rpcCause),
		action: "retry /better-prompt-cancel",
		state: "nothing was stopped",
		cause: "rpc down",
	},
	{ name: "result gone", text: RESULT_GONE, action: "run /better-prompt again", state: "no review was opened" },
	{ name: "lost connection", text: LOST_CONNECTION, action: "reconnect", state: "still running" },
	{
		name: "config unreadable",
		text: configFailure(new Error(configCauses.unreadable)),
		action: "fix or remove better-prompt-config.json",
		cause: "could not be read",
	},
	{
		name: "config invalid JSON",
		text: configFailure(new Error(configCauses.invalidJson)),
		action: "fix or remove better-prompt-config.json",
		cause: "not valid JSON and was not changed",
	},
	{
		name: "config unknown key",
		text: configFailure(new Error(configCauses.unknownKey)),
		action: "fix or remove better-prompt-config.json",
		cause: 'valid keys are "model", "variant" and "timeout"',
	},
	{
		name: "config bad model",
		text: configFailure(new Error(configCauses.badModel)),
		action: "fix or remove better-prompt-config.json",
		cause: "invalid \"model\"",
	},
	{
		name: "config bad variant",
		text: configFailure(new Error(configCauses.badVariant)),
		action: "fix or remove better-prompt-config.json",
		cause: "invalid \"variant\"",
	},
	{
		name: "config bad timeout",
		text: configFailure(new Error(configCauses.badTimeout)),
		action: "fix or remove better-prompt-config.json",
		cause: "integer from 1 to 1440 minutes",
	},
	{ name: "no task to deepen", text: NO_TASK, action: "give a prompt with /better-prompt", state: "was not started" },
	{
		name: "empty reply",
		text: EMPTY_REPLY,
		action: "retry /better-prompt, or switch the helper model",
		state: "helper session was removed",
	},
	{
		name: "parse failure with retained helper session",
		text: parseFailure("the helper's reply had no <improved-prompt> block", "ses_helper"),
		action: "run /better-prompt again when you are done",
		state: "helper session ses_helper was kept",
	},
	{
		name: "empty prompt block with retained helper session",
		text: parseFailure("the helper's reply had an empty <improved-prompt> block", "ses_helper"),
		action: "run /better-prompt again when you are done",
		state: "helper session ses_helper was kept",
	},
	{
		name: "output-token truncation",
		text: truncatedReply("ses_helper"),
		action: "switch to a model with a larger output limit",
		state: "helper session ses_helper was kept",
	},
	{
		name: "helper timeout",
		text: timeoutFailure(20),
		action: 'raise "timeout" in better-prompt-config.json',
		state: "no result was stored",
	},
	{
		name: "cleanup warning",
		text: cleanupWarning("ses_helper", new Error("db locked")),
		action: "remove the session manually",
		state: "result is stored",
		cause: "db locked",
	},
	{
		name: "unavailable server",
		text: unexpectedFailure(new Error(SERVER_UNAVAILABLE)),
		action: "reconnect the server",
		cause: SERVER_UNAVAILABLE,
	},
	{
		name: "model call failure",
		text: unexpectedFailure(new Error("the helper's model call failed: boom")),
		action: "switch the helper model",
		cause: "boom",
	},
	{
		name: "generic run failure",
		text: unexpectedFailure(new Error("boom")),
		action: "run /better-prompt again",
		cause: "boom",
	},
	{
		name: "review send failure in the TUI",
		text: sendFailure(rpcCause, false),
		action: "retry Send",
		state: "edits were kept",
		cause: "rpc down",
	},
	{
		name: "review send failure in Desktop",
		text: sendFailure(rpcCause, true),
		action: "use Copy and send it yourself",
		state: "edits were kept",
		cause: "rpc down",
	},
	{
		name: "home-screen session failure",
		text: homeSessionFailure(rpcCause),
		action: "open a session yourself",
		cause: "rpc down",
	},
	{
		name: "draft tab",
		text: draftStillDraft(false),
		action: "choose Retry, or choose Copy prompt",
		state: "no session exists",
	},
	{
		name: "draft tab after Retry",
		text: draftStillDraft(true),
		action: "choose Retry, or choose Copy prompt",
		state: "still a draft",
	},
	{
		name: "closed draft tab",
		text: DRAFT_TAB_CLOSED,
		action: "choose Copy prompt",
		state: "no session was found",
	},
	{ name: "draft copy failure", text: COPY_FAILED, action: "copy it by hand", state: "still on screen" },
]

for (const row of ROWS) {
	test(`message: ${row.name}`, () => {
		assert.match(row.text, /^better-prompt(?: (?:failed|warning))?: /, row.name)
		assert.ok(row.text.endsWith("."), `${row.name}: a message ends with one period`)
		assert.ok(row.text.includes(row.action), `${row.name}: states the next action`)
		if (row.state) assert.ok(row.text.includes(row.state), `${row.name}: states the run state`)
		if (row.cause) assert.ok(row.text.includes(row.cause), `${row.name}: keeps the cause`)
		assert.doesNotMatch(row.text, /<improved-prompt-[0-9a-f-]{8,}>/i, `${row.name}: no nonce`)
		assert.doesNotMatch(row.text, /\[object Object\]|secret-nonce/, `${row.name}: no internal value`)
		assert.doesNotMatch(row.text, /failed: better-prompt failed:/, `${row.name}: one prefix`)
	})
}

test("the cause is the final clause", () => {
	const text = unexpectedFailure(new Error("boom"))
	assert.match(text, /; cause: boom\.$/)
	assert.equal(timeoutFailure(1), timeoutFailure(1))
	assert.doesNotMatch(timeoutFailure(1), /cause:/)
})
