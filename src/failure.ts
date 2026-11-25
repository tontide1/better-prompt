// RPC failures cross the transport as plain objects ({ type, message }) rather than Error instances, and the session
// interface can throw arbitrary values. One formatter keeps user-facing text identical at every boundary instead of
// letting String(value) print "[object Object]".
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
			// Circular values cannot be serialized; fall through to the default string form.
		}
	}
	return String(error)
}
