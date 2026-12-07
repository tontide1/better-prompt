import { sessionKey } from "../client/session-key.ts"

export interface DeferredReviewToast {
	readonly sessionID: string
	readonly sessionLabel?: string
	readonly serverID?: string
}

// A deferred review's toast is the only entry point to that review, and the host deduplicates toasts with equal
// descriptions. The short suffix keeps two reviews distinct without putting the raw session id or server in the toast.
function shortKey(input: DeferredReviewToast): string {
	let hash = 2166136261
	const source = sessionKey(input.serverID, input.sessionID)
	for (let index = 0; index < source.length; index++) {
		hash ^= source.charCodeAt(index)
		hash = Math.imul(hash, 16777619)
	}
	return (hash >>> 0).toString(36).padStart(4, "0").slice(0, 4)
}

export function deferredReviewDescription(input: DeferredReviewToast): string {
	const label = input.sessionLabel ? `For ${input.sessionLabel}` : "For session"
	return `${label} · ${shortKey(input)}.`
}
