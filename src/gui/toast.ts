export interface DeferredReviewToast {
	readonly sessionID: string
	readonly sessionLabel?: string
	readonly serverID?: string
}

// A deferred review's toast is the only entry point to that review, and the host deduplicates toasts with equal
// descriptions. Two servers can share a bare session id and a directory label, so the description includes the server
// when the shell knows it.
export function deferredReviewDescription(input: DeferredReviewToast): string {
	if (input.sessionLabel) {
		return input.serverID
			? `For ${input.sessionLabel} (${input.sessionID} on ${input.serverID}).`
			: `For ${input.sessionLabel} (${input.sessionID}).`
	}
	return input.serverID
		? `For session ${input.sessionID} on ${input.serverID}.`
		: `For session ${input.sessionID}.`
}
