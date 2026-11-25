export interface TranscriptMessage {
	readonly role: "user" | "assistant"
	readonly text: string
}

const TRANSCRIPT_MAX_CHARS = 24_000
const MESSAGE_MAX_CHARS = 4_000

export function buildTranscript(messages: readonly TranscriptMessage[], maxChars = TRANSCRIPT_MAX_CHARS): string {
	const kept: string[] = []
	let total = 0
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		const text = message.text.trim()
		if (!text) continue
		const header = `### ${message.role === "user" ? "User" : "Assistant"}\n\n`
		const clipped = text.length > MESSAGE_MAX_CHARS ? `${text.slice(0, MESSAGE_MAX_CHARS)}…` : text
		const block = `${header}${clipped}`
		const separator = kept.length > 0 ? 2 : 0
		if (kept.length > 0) {
			if (total + separator + block.length > maxChars) break
			kept.unshift(block)
			total += separator + block.length
			continue
		}
		// The newest message always survives, but a single oversized one is clipped to the budget.
		const room = maxChars - header.length
		if (room <= 1) return ""
		const first = block.length > maxChars ? `${header}${text.slice(0, room - 1)}…` : block
		kept.unshift(first)
		total = first.length
	}
	return kept.join("\n\n")
}
