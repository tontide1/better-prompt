// RPC failures cross the transport as plain objects ({ type, message }) rather than Error instances, and the session
// interface can throw arbitrary values. One formatter keeps user-facing text identical at every boundary instead of
// letting String(value) print "[object Object]".
const UNKNOWN_FAILURE = "an unrecognized error value"

export function failureMessage(error: unknown): string {
	if (error instanceof Error) return error.message
	if (typeof error === "string") return error
	if (typeof error === "object" && error !== null) {
		const record = error as { readonly message?: unknown; readonly type?: unknown }
		if (typeof record.message === "string" && record.message.trim()) return record.message
		if (typeof record.type === "string" && record.type) return record.type
		try {
			const json = JSON.stringify(error)
			if (json !== undefined) return json
		} catch {
			// Circular values cannot be serialized; report an unknown value instead of "[object Object]".
		}
		return UNKNOWN_FAILURE
	}
	return String(error)
}

/** The text used when a thrown value has no readable form; exported so the fallback contract stays testable. */
export const fallbackFailureMessage = UNKNOWN_FAILURE
