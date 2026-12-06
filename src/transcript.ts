export interface TranscriptMessage {
	readonly role: "user" | "assistant" | "compaction"
	readonly text: string
	readonly files?: readonly string[]
}

const TRANSCRIPT_MAX_CHARS = 24_000
const MESSAGE_MAX_CHARS = 4_000
const FILES_LINE_MAX_CHARS = 400

const HEADERS = {
	user: "### User",
	assistant: "### Assistant",
	compaction: "### Compaction summary",
} as const

function filesLine(files: readonly string[]): string {
	const line = `Files: ${files.join(", ")}`
	return line.length > FILES_LINE_MAX_CHARS ? `${line.slice(0, FILES_LINE_MAX_CHARS - 1)}…` : line
}

export function buildTranscript(messages: readonly TranscriptMessage[], maxChars = TRANSCRIPT_MAX_CHARS): string {
	const kept: string[] = []
	let total = 0
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		const text = message.text.trim()
		if (!text && !message.files?.length) continue
		const head = message.files?.length ? `${HEADERS[message.role]}\n${filesLine(message.files)}` : HEADERS[message.role]
		const prefix = text ? `${head}\n\n` : head
		const clipped = text.length > MESSAGE_MAX_CHARS ? `${text.slice(0, MESSAGE_MAX_CHARS)}…` : text
		const block = `${prefix}${clipped}`
		const separator = kept.length > 0 ? 2 : 0
		if (kept.length > 0) {
			if (total + separator + block.length > maxChars) break
			kept.push(block)
			total += separator + block.length
			continue
		}
		// The newest message always survives, but a single oversized one is clipped to the budget.
		const room = maxChars - prefix.length
		if (room <= 1) return ""
		const first = block.length > maxChars ? `${prefix}${text.slice(0, room - 1)}…` : block
		kept.push(first)
		total = first.length
	}
	// Messages are visited newest first; reverse once instead of prepending every accepted block.
	return kept.reverse().join("\n\n")
}
