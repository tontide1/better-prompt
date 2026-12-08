import { failureMessage } from "./failure.ts"
import { oneLine } from "./format.ts"

// One convention for every user-visible message: a stable prefix, one sentence built from semicolon clauses, a final
// period, and the underlying cause last. Error toasts use "failed", warnings use "warning"; informational outcomes use
// the bare command prefix.
const FAILED = "better-prompt failed: "
const WARNING = "better-prompt warning: "
const INFO = "better-prompt: "

interface MessageParts {
	readonly what: string
	readonly state: string
	readonly action: string
	readonly cause?: unknown
}

const causeText = (cause: unknown): string | undefined => {
	if (cause === undefined) return undefined
	const text = oneLine(failureMessage(cause)).replace(/[.;]+$/, "")
	return text || undefined
}

const compose = (prefix: string, parts: MessageParts): string => {
	const segments = [parts.what, parts.state, parts.action]
	const cause = causeText(parts.cause)
	if (cause) segments.push(`cause: ${cause}`)
	return `${prefix}${segments.join("; ")}.`
}

export const failureText = (parts: MessageParts): string => compose(FAILED, parts)
export const warningText = (parts: MessageParts): string => compose(WARNING, parts)
export const infoText = (parts: MessageParts): string => compose(INFO, parts)

/** True when a producer already built the full user-facing message instead of a bare cause. */
export function isUserFacingMessage(text: string): boolean {
	return text.startsWith(FAILED) || text.startsWith(WARNING) || text.startsWith(INFO)
}

// Validation and lifecycle messages shared by both frontends.
export const MISSING_PROMPT = failureText({
	what: "no prompt was given",
	state: "the run was not started",
	action: "run /better-prompt <prompt>",
})

export const NO_SESSION = failureText({
	what: "no session is open",
	state: "the run was not started",
	action: "open a session, then run /better-prompt <prompt>",
})

export const EMPTY_REVIEW_PROMPT = failureText({
	what: "the improved prompt is empty",
	state: "nothing was sent and the result is still stored",
	action: "add text, or press Esc to discard it",
})

export const BUSY = failureText({
	what: "a run is already active for this session",
	state: "the new run was not started",
	action: "wait for it, or run /better-prompt-cancel to stop it",
})

export const CREATING_SESSION = infoText({
	what: "a session is already being created",
	state: "the run has not started",
	action: "wait for the session to open",
})

export const RESULT_GONE = failureText({
	what: "the helper result is no longer available",
	state: "nothing was sent and no review was opened",
	action: "run /better-prompt again",
})

export const LOST_CONNECTION = warningText({
	what: "the connection to the server was lost",
	state: "the helper is still running",
	action: "wait for it to reconnect, or run /better-prompt-cancel to stop it",
})

export const CANCELLED = infoText({
	what: "the helper was stopped",
	state: "nothing was sent",
	action: "run /better-prompt when you are ready",
})

export const NOTHING_TO_CANCEL = infoText({
	what: "no run is active in this session",
	state: "nothing was cancelled",
	action: "start one with /better-prompt <prompt>",
})

export const cancelFailure = (running: boolean, cause: unknown): string =>
	running
		? failureText({
				what: "the server could not confirm the cancel",
				state: "the run was stopped locally",
				action: "retry /better-prompt-cancel if the helper is still running",
				cause,
			})
		: failureText({
				what: "the server could not cancel the run",
				state: "nothing was stopped",
				action: "retry /better-prompt-cancel",
				cause,
			})

export const unexpectedFailure = (cause: unknown): string =>
	failureText({
		what: "the helper run could not be completed",
		state: "the run was stopped and no result was stored",
		action: "reconnect the server if needed, then run /better-prompt again, or switch the helper model if it repeats",
		cause,
	})

export const sendFailure = (cause: unknown, copy: boolean): string =>
	failureText({
		what: "the improved prompt could not be sent to the session",
		state: "the result is still stored and your edits were kept",
		action: copy ? "retry Send, or use Copy and send it yourself" : "retry Send",
		cause,
	})

export const homeSessionFailure = (cause: unknown): string =>
	failureText({
		what: "a session for this directory could not be created",
		state: "the run was not started",
		action: "open a session yourself, then run /better-prompt <prompt>",
		cause,
	})

/** A bare cause: the surface that catches it adds its own state and next action. */
export const SERVER_UNAVAILABLE = "the server that owns this session is unavailable"

// Desktop draft-tab messages. Retry and Copy prompt are the actions the toast keeps.
export const draftStillDraft = (retried: boolean): string =>
	failureText({
		what: retried ? "this tab is still a draft" : "this tab is a draft",
		state: "no session exists and the run was not started",
		action: "send a message to create the session, then choose Retry, or choose Copy prompt",
	})

export const DRAFT_TAB_CLOSED = failureText({
	what: "the draft tab was closed",
	state: "no session was found and the run was not started",
	action: "open a session, then run /better-prompt again, or choose Copy prompt",
})

export const COPY_FAILED = failureText({
	what: "the prompt could not be copied",
	state: "the prompt is still on screen",
	action: "copy it by hand before dismissing the message",
})

// Server-side run failures.
export const configFailure = (cause: unknown): string =>
	failureText({
		what: "the better-prompt config was rejected",
		state: "the run was stopped before the helper started",
		action: "fix or remove better-prompt-config.json, then run /better-prompt again",
		cause,
	})

export const timeoutFailure = (minutes?: number): string =>
	failureText({
		what:
			minutes === undefined
				? "the helper timed out"
				: `the helper timed out after ${minutes} minute${minutes === 1 ? "" : "s"}`,
		state: "the run was stopped and no result was stored",
		action: 'retry, or raise "timeout" in better-prompt-config.json',
	})

export const NO_TASK = failureText({
	what: "there is no task to deepen yet",
	state: "the run was not started",
	action: "give a prompt with /better-prompt <prompt>, or send a message first",
})

export const EMPTY_REPLY = failureText({
	what: "the helper finished without replying",
	state: "the run was stopped, no result was stored and the helper session was removed",
	action: "retry /better-prompt, or switch the helper model",
})

export const parseFailure = (detail: string, helperSessionID: string): string =>
	failureText({
		what: detail,
		state: `the run was stopped and helper session ${helperSessionID} was kept so you can read its reply`,
		action: "run /better-prompt again when you are done",
	})

export const truncatedReply = (helperSessionID: string): string =>
	failureText({
		what: "the helper's reply was cut off at the model's output token limit before the <improved-prompt> block was complete",
		state: `the run was stopped and helper session ${helperSessionID} was kept so you can read its reply`,
		action: "retry /better-prompt, or switch to a model with a larger output limit",
	})

export const cleanupWarning = (helperSessionID: string, cause: unknown): string =>
	warningText({
		what: `the improved prompt is ready, but helper session ${helperSessionID} could not be removed`,
		state: "the result is stored and the helper session was kept",
		action: "review the prompt now, and remove the session manually if it remains",
		cause,
	})
