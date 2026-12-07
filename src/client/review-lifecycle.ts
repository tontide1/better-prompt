import type { FlowReviewOutcome } from "./flow.ts"

/** What a surface should do after a send failed. */
export type SendFailure = "ignore" | "reopen"

export interface ReviewLifecycle {
	readonly settled: boolean
	/** The text the user last submitted, so a reopened dialog starts from it. */
	readonly text: string
	/** Settles once; returns false when the review had already settled. */
	settle(outcome: FlowReviewOutcome | null): boolean
	/** Records a send that started with the submitted text. */
	beginSend(text: string): void
	/** Records a successful send; the caller then settles as "sent". */
	endSend(): void
	/** Records a host close: discard when idle, otherwise wait for the send outcome. */
	close(): "discard" | "wait" | "settled"
	/** Records a failed send: reopen only when the dialog closed while it was in flight. */
	sendFailed(): SendFailure
}

// Both review dialogs share one state machine: a single settle, a send that keeps the review alive when the host closes
// mid-flight, and a reopen instead of an acknowledgement when that send fails.
export function createReviewLifecycle(improved: string): ReviewLifecycle {
	let settled = false
	let sending = false
	let closedWhileSending = false
	let text = improved
	return {
		get settled() {
			return settled
		},
		get text() {
			return text
		},
		settle(outcome) {
			if (settled) return false
			settled = true
			sending = false
			return true
		},
		beginSend(value) {
			text = value
			sending = true
			closedWhileSending = false
		},
		endSend() {
			sending = false
		},
		close() {
			if (settled) return "settled"
			if (!sending) return "discard"
			closedWhileSending = true
			return "wait"
		},
		sendFailed() {
			sending = false
			if (settled || !closedWhileSending) return "ignore"
			closedWhileSending = false
			return "reopen"
		},
	}
}
