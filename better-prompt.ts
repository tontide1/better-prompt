import { homedir } from "node:os"

const OPEN = "<improved-prompt>"
const CLOSE = "</improved-prompt>"
// The opening tag counts only on a line of its own; the prompt itself may mention the tag inline.
const OPEN_LINE = `\n${OPEN}\n`

const returnSection = (last: number, what: string) => `## Return

Give answers (1) to (${last}) in your reply, each starting a new line with its number, like "(1)". Then end it with the ${what}, complete, between these two lines and nothing after them:

${OPEN}
the ${what}
${CLOSE}`

export class ParseError extends Error {}

export function buildHelperTask(helper: string, prompt: string, transcript = ""): string {
	const parts = [helper.trim()]
	if (transcript.trim()) parts.push(`## Conversation so far\n\n${transcript.trim()}`)
	parts.push(
		`## Prompt to deepen\n\n${
			prompt || "None given: deepen the task in progress in the conversation so far, including any feedback I gave on work already done."
		}`,
	)
	parts.push(returnSection(4, "rewritten prompt"))
	return parts.join("\n\n")
}

export function parseMarkedPrompt(reply: string): string {
	const end = reply.lastIndexOf(CLOSE)
	const before = `\n${reply.slice(0, Math.max(end, 0))}`
	const start = before.lastIndexOf(OPEN_LINE)
	if (end < 0 || start < 0) throw new ParseError(`The reply has no ${OPEN} … ${CLOSE} block.`)
	const prompt = before.slice(start + OPEN_LINE.length).trim()
	if (!prompt) throw new ParseError(`The reply's ${OPEN} block is empty.`)
	return prompt
}

export function replyProgress(text: string): { answered: number; writingPrompt: boolean } {
	let answered = 0
	for (const [, n] of text.matchAll(/^\W*\(([1-4])\)/gm)) answered = Math.max(answered, Number(n))
	return { answered, writingPrompt: `\n${text}`.includes(OPEN_LINE) }
}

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
		const message = messages[i]
		const text = message.text.trim()
		if (!text) continue
		const clipped = text.length > MESSAGE_MAX_CHARS ? `${text.slice(0, MESSAGE_MAX_CHARS)}…` : text
		const block = `### ${message.role === "user" ? "User" : "Assistant"}\n\n${clipped}`
		if (kept.length > 0 && total + block.length > maxChars) break
		kept.unshift(block)
		total += block.length
	}
	return kept.join("\n\n")
}

export function oneLine(value: string): string {
	return value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()
}

export function shortPath(path: string, projectDir?: string): string {
	if (projectDir) {
		const prefix = projectDir.endsWith("/") ? projectDir : `${projectDir}/`
		if (path.startsWith(prefix)) return path.slice(prefix.length)
	}
	const home = homedir()
	if (path === home) return "~"
	if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
	return path
}

function firstCommand(command: string): string {
	const parts = command
		.split(/&&|\|\||[;|\n]/)
		.map((part) => part.trim())
		.filter(Boolean)
	const first = parts.find((part) => !/^cd(\s|$)/.test(part) && !/^\w+=\S*$/.test(part)) ?? parts[0] ?? command
	return first.replace(/^(\w+=\S*\s+)+/, "") || command
}

export function toolLabel(name: string, input: unknown, projectDir?: string): string {
	const args = (input !== null && typeof input === "object" ? input : {}) as Record<string, unknown>
	const text = (value: unknown) => (typeof value === "string" && value ? value : undefined)
	let label = name
	if (name === "bash" || name === "shell") {
		const command = text(args.command)
		if (command) label = firstCommand(command)
	} else if (name === "grep" || name === "glob") {
		const pattern = text(args.pattern)
		if (pattern) label = `${name} ${pattern}`
	} else {
		const path = text(args.filePath) ?? text(args.path)
		const pattern = text(args.pattern)
		if (path) label = `${name} ${shortPath(path, projectDir)}`
		else if (pattern) label = `${name} ${pattern}`
	}
	return oneLine(label) || name
}
