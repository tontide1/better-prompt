import { readFileSync } from "node:fs"
import type { SessionMessageInfo } from "@opencode/client"
import type { Context } from "@opencode/plugin/promise/plugin"
import { failureMessage } from "./failure.ts"
import { oneLine } from "./format.ts"
import { buildHelperTask, ParseError, parseMarkedPrompt } from "./prompt-protocol.ts"
import type { CancelResult, RunResult } from "./rpc.ts"
import { buildTranscript, type TranscriptMessage } from "./transcript.ts"

export const HELPER_TIMEOUT_MS = 20 * 60 * 1000 // 20 minutes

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
	/** Resolves after the helper session has been cleaned up, so `cancel()` can report a settled run. */
	readonly done: Promise<void>
}

export interface Runner {
	run(sessionID: string, prompt: string, signal: AbortSignal): Promise<RunResult>
	cancel(sessionID: string): Promise<CancelResult>
	dispose(): Promise<void>
}

// Default-deny: the helper may read within the project, nothing else. Global and agent rules run first, and the last
// matching rule wins, so this closes external directories, MCP, skills, browser, todo and plugin tools too.
const HELPER_PERMISSIONS = [
	{ action: "*", resource: "*", effect: "deny" },
	{ action: "read", resource: "*", effect: "allow" },
	{ action: "read", resource: "*.env", effect: "deny" },
	{ action: "read", resource: "*.env.*", effect: "deny" },
	{ action: "read", resource: "*.env.example", effect: "allow" },
	{ action: "glob", resource: "*", effect: "allow" },
	{ action: "grep", resource: "*", effect: "allow" },
	{ action: "list", resource: "*", effect: "allow" },
] as const

export function createRunner(ctx: Context, onStarted: (sessionID: string, helperSessionID: string) => void): Runner {
	const runs = new Map<string, Run>()

	async function run(sessionID: string, prompt: string, callSignal: AbortSignal): Promise<RunResult> {
		if (runs.has(sessionID)) {
			return { ok: false, reason: "busy", message: "/better-prompt is already running; /better-prompt-cancel stops it." }
		}
		const controller = new AbortController()
		let settle: () => void = () => {}
		const done = new Promise<void>((resolve) => {
			settle = resolve
		})
		const current: Run = { sessionID, controller, done }
		runs.set(sessionID, current)
		const timer = setTimeout(() => controller.abort(new Timeout()), HELPER_TIMEOUT_MS)
		try {
			const signal = AbortSignal.any([callSignal, controller.signal])
			const result = await deepen(ctx, current, prompt, signal, (helperSessionID) =>
				onStarted(sessionID, helperSessionID),
			)
			return { ok: true, improved: result.improved, helperSessionID: result.helperSessionID }
		} catch (error) {
			if (error instanceof Cancelled) return { ok: false, reason: "cancelled", message: error.message }
			return { ok: false, reason: "failed", message: failureMessage(error) }
		} finally {
			clearTimeout(timer)
			runs.delete(sessionID)
			settle()
		}
	}

	async function cancel(sessionID: string): Promise<CancelResult> {
		const current = runs.get(sessionID)
		if (!current) return { cancelled: false }
		current.controller.abort(new Cancelled())
		await current.done
		return { cancelled: true }
	}

	async function dispose(): Promise<void> {
		const active = [...runs.values()]
		for (const current of active) current.controller.abort(new Cancelled())
		await Promise.allSettled(active.map((current) => current.done))
		runs.clear()
	}

	return { run, cancel, dispose }
}

async function deepen(
	ctx: Context,
	run: Run,
	prompt: string,
	signal: AbortSignal,
	onStarted: (helperSessionID: string) => void,
): Promise<{ improved: string; helperSessionID: string }> {
	const transcript = buildTranscript(
		toTranscript(await ctx.session.context({ sessionID: run.sessionID }, { signal })),
	)
	checkAborted(signal)
	if (!prompt.trim() && !transcript) {
		throw new Error("/better-prompt has no task to deepen yet; give it a prompt: /better-prompt <prompt>")
	}

	const parent = await ctx.session.get({ sessionID: run.sessionID }, { signal })
	checkAborted(signal)
	let helperSessionID: string | undefined
	try {
		helperSessionID = (
			await ctx.session.create(
				{
					// A top-level session, not a child: OpenCode would otherwise deliver a subagent report to the parent.
					title: `better-prompt: ${oneLine(prompt || "current task").slice(0, 60)}`,
					location: { directory: parent.location.directory },
					...(parent.agent ? { agent: parent.agent } : {}),
					...(parent.model ? { model: parent.model } : {}),
					permissions: [...HELPER_PERMISSIONS],
				},
				{ signal },
			)
		).id
		checkAborted(signal)
		onStarted(helperSessionID)

		// The helper is a separate session, so the parent's history is passed as raw material instead of being forked.
		await ctx.session.prompt(
			{ sessionID: helperSessionID, text: buildHelperTask(helperText, prompt, transcript) },
			{ signal },
		)
		await waitFor(ctx, helperSessionID, signal)
		checkAborted(signal)
		const reply = assistantReply(await ctx.session.context({ sessionID: helperSessionID }, { signal }))
		checkAborted(signal)
		if (!reply.trim()) throw new Error("The helper finished without replying.")
		const improved = parseMarkedPrompt(reply)
		await ctx.session.remove({ sessionID: helperSessionID }).catch(() => {})
		checkAborted(signal)
		return { improved, helperSessionID }
	} catch (error) {
		// A request aborted mid-flight rejects with a transport error; report the cancel that caused it.
		if (signal.aborted && !(error instanceof ParseError)) error = abortReason(signal)
		if (helperSessionID) {
			if (error instanceof Cancelled || error instanceof Timeout) {
				await ctx.session.interrupt({ sessionID: helperSessionID, resume: false }).catch(() => {})
			}
			if (error instanceof ParseError) {
				// Keep the helper's work so the reply can be read instead of lost.
				throw new Error(`${error.message} The helper's whole reply is in session ${helperSessionID}.`)
			}
			await ctx.session.remove({ sessionID: helperSessionID }).catch(() => {})
		}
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

function checkAborted(signal: AbortSignal): void {
	if (signal.aborted) throw abortReason(signal)
}

function waitFor(ctx: Context, sessionID: string, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(abortReason(signal))
		const onAbort = () => reject(abortReason(signal))
		signal.addEventListener("abort", onAbort, { once: true })
		ctx.session.wait({ sessionID }, { signal }).then(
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
