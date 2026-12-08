import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client"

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

const FILES_PER_MESSAGE = 12

export function toTranscript(messages: readonly SessionMessageInfo[]): TranscriptMessage[] {
	const candidates = (message: SessionMessageInfo): readonly string[] => {
		if (message.type === "user") {
			return (message.files ?? []).flatMap((file) => (file.source?.type === "uri" ? [file.source.uri] : []))
		}
		if (message.type === "assistant") return message.snapshot?.files ?? []
		return []
	}

	// Newest wins: list each path only at the last message that mentions it, so a trimmed older message never hides a
	// path that is still referenced later.
	const lastMention = new Map<string, number>()
	messages.forEach((message, index) => {
		for (const path of candidates(message)) lastMention.set(path, index)
	})

	const filesAt = (message: SessionMessageInfo, index: number): readonly string[] | undefined => {
		const files: string[] = []
		const seen = new Set<string>()
		for (const path of candidates(message)) {
			if (lastMention.get(path) !== index || seen.has(path)) continue
			seen.add(path)
			files.push(path)
			if (files.length === FILES_PER_MESSAGE) break
		}
		return files.length ? files : undefined
	}

	const transcript: TranscriptMessage[] = []
	messages.forEach((message, index) => {
		if (message.type === "user") {
			const text = message.text.trim()
			const files = filesAt(message, index)
			if (!text && !files) return
			transcript.push({ role: "user", text: message.text, ...(files ? { files } : {}) })
		} else if (message.type === "assistant") {
			const text = assistantText(message)
			const files = filesAt(message, index)
			if (!text && !files) return
			transcript.push({ role: "assistant", text, ...(files ? { files } : {}) })
		} else if (message.type === "compaction") {
			if (message.status === "completed" && message.summary.trim()) {
				transcript.push({ role: "compaction", text: message.summary })
			}
		}
	})
	return transcript
}

export function assistantText(message: Extract<SessionMessageInfo, { type: "assistant" }>): string {
	return message.content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n")
		.trim()
}

export interface AssistantReply {
	readonly text: string
	readonly finish: SessionMessageAssistant["finish"]
}

export function assistantReply(messages: readonly SessionMessageInfo[]): AssistantReply {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		if (message.type !== "assistant") continue
		if (message.error) {
			const detail = (message.error as { message?: unknown }).message
			throw new Error(
				`the helper's model call failed${typeof detail === "string" && detail ? `: ${detail}` : ""}`,
			)
		}
		const text = assistantText(message)
		if (text) return { text, finish: message.finish }
	}
	return { text: "", finish: undefined }
}
