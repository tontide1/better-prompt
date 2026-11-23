import { readFileSync } from "node:fs"
import { Plugin } from "@opencode/plugin"
import type { SessionMessageInfo } from "@opencode/client"
import type { Context } from "@opencode/plugin/promise/plugin"
import {
	buildHelperTask,
	buildTranscript,
	oneLine,
	ParseError,
	parseMarkedPrompt,
	type TranscriptMessage,
} from "./better-prompt.ts"
import { BetterPromptRpc, type RunResult } from "./rpc.ts"

const HELPER_TIMEOUT_MS = 20 * 60 * 1000 // 20 minutes

const helperText = readFileSync(new URL("./helper.md", import.meta.url), "utf8")

class Cancelled extends Error {
	constructor() {
		super("/better-prompt was cancelled; nothing was sent.")
	}
}

class Timeout extends Error {
	constructor() {
		super(`The helper timed out after ${HELPER_TIMEOUT_MS / 60_000} minutes.`)
	}
}

interface Run {
	readonly sessionID: string
	readonly controller: AbortController
}

export default Plugin.define({
	id: "better-prompt",
	async setup(ctx) {
		const runs = new Map<string, Run>()
		let emitStarted: ((sessionID: string, helperSessionID: string) => void) | undefined

		const registration = await ctx.rpc.register(BetterPromptRpc, {
			async run(input, call): Promise<RunResult> {
				const { sessionID, prompt } = input as { sessionID: string; prompt: string }
				if (runs.has(sessionID)) {
					return { ok: false, reason: "busy", message: "/better-prompt is already running; /better-prompt-cancel stops it." }
				}
				const controller = new AbortController()
				const run: Run = { sessionID, controller }
				runs.set(sessionID, run)
				const timer = setTimeout(() => controller.abort(new Timeout()), HELPER_TIMEOUT_MS)
				try {
					const signal = AbortSignal.any([call.signal, controller.signal])
					const result = await deepen(ctx, run, prompt, signal, (helperSessionID) =>
						emitStarted?.(sessionID, helperSessionID),
					)
					return { ok: true, improved: result.improved, helperSessionID: result.helperSessionID }
				} catch (error) {
					if (error instanceof Cancelled) return { ok: false, reason: "cancelled", message: error.message }
					return { ok: false, reason: "failed", message: error instanceof Error ? error.message : String(error) }
				} finally {
					clearTimeout(timer)
					runs.delete(sessionID)
				}
			},
			async cancel(input) {
				const { sessionID } = input as { sessionID: string }
				const run = runs.get(sessionID)
				if (!run) return { cancelled: false }
				run.controller.abort(new Cancelled())
				return { cancelled: true }
			},
		})

		emitStarted = (sessionID, helperSessionID) => {
			void registration.events.emit("started", { sessionID, helperSessionID }).catch(() => {})
		}

		return () => {
			for (const run of runs.values()) run.controller.abort(new Cancelled())
			runs.clear()
		}
	},
})

async function deepen(
	ctx: Context,
	run: Run,
	prompt: string,
	signal: AbortSignal,
	onStarted: (helperSessionID: string) => void,
): Promise<{ improved: string; helperSessionID: string }> {
	const transcript = buildTranscript(toTranscript(await ctx.session.context({ sessionID: run.sessionID })))
	if (!prompt.trim() && !transcript) {
		throw new Error("/better-prompt has no task to deepen yet; give it a prompt: /better-prompt <prompt>")
	}

	const parent = await ctx.session.get({ sessionID: run.sessionID })
	const helperSessionID = (
		await ctx.session.create({
			// A top-level session, not a child: OpenCode would otherwise deliver a subagent report to the parent.
			title: `better-prompt: ${oneLine(prompt || "current task").slice(0, 60)}`,
			location: { directory: parent.location.directory },
			...(parent.agent ? { agent: parent.agent } : {}),
			...(parent.model ? { model: parent.model } : {}),
			// The helper runs on the chat's agent and model with only the tools that can read the project.
			permissions: [
				{ action: "edit", resource: "*", effect: "deny" },
				{ action: "shell", resource: "*", effect: "deny" },
				{ action: "execute", resource: "*", effect: "deny" },
				{ action: "subagent", resource: "*", effect: "deny" },
				{ action: "question", resource: "*", effect: "deny" },
				{ action: "webfetch", resource: "*", effect: "deny" },
				{ action: "websearch", resource: "*", effect: "deny" },
			],
		})
	).id
	onStarted(helperSessionID)

	try {
		// The helper is a separate session, so the parent's history is passed as raw material instead of being forked.
		await ctx.session.prompt({
			sessionID: helperSessionID,
			text: buildHelperTask(helperText, prompt, transcript),
		})
		await waitFor(ctx, helperSessionID, signal)
		const improved = parseMarkedPrompt(assistantReply(await ctx.session.context({ sessionID: helperSessionID })))
		await ctx.session.remove({ sessionID: helperSessionID }).catch(() => {})
		return { improved, helperSessionID }
	} catch (error) {
		if (error instanceof Cancelled || error instanceof Timeout) {
			await ctx.session.interrupt({ sessionID: helperSessionID, resume: false }).catch(() => {})
		}
		if (error instanceof ParseError) {
			// Keep the helper's work so the reply can be read instead of lost.
			throw new Error(`${error.message} The helper's whole reply is in session ${helperSessionID}.`)
		}
		await ctx.session.remove({ sessionID: helperSessionID }).catch(() => {})
		throw error
	}
}

function toTranscript(messages: readonly SessionMessageInfo[]): TranscriptMessage[] {
	const transcript: TranscriptMessage[] = []
	for (const message of messages) {
		if (message.type === "user" && message.text.trim()) {
			transcript.push({ role: "user", text: message.text })
		} else if (message.type === "assistant") {
			const text = assistantText(message)
			if (text) transcript.push({ role: "assistant", text })
		}
	}
	return transcript
}

function assistantText(message: Extract<SessionMessageInfo, { type: "assistant" }>): string {
	return message.content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n")
		.trim()
}

function assistantReply(messages: readonly SessionMessageInfo[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		if (message.type !== "assistant") continue
		if (message.error) {
			const detail = (message.error as { message?: unknown }).message
			throw new Error(`The helper's model call failed${typeof detail === "string" && detail ? `: ${detail}` : "."}`)
		}
		const text = assistantText(message)
		if (text) return text
	}
	return ""
}

function abortReason(signal: AbortSignal): Error {
	const reason = signal.reason
	if (reason instanceof Cancelled || reason instanceof Timeout) return reason
	if (reason instanceof DOMException && reason.name === "TimeoutError") {
		return new Timeout()
	}
	return new Cancelled()
}

function waitFor(ctx: Context, sessionID: string, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(abortReason(signal))
		const onAbort = () => reject(abortReason(signal))
		signal.addEventListener("abort", onAbort, { once: true })
		ctx.session.wait({ sessionID }).then(
			() => {
				signal.removeEventListener("abort", onAbort)
				resolve()
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort)
				reject(error)
			},
		)
	})
}
