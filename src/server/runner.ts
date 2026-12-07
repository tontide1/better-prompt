import { readFileSync, realpathSync } from "node:fs"
import { resolve } from "node:path"
import type { Context } from "@opencode/plugin/promise/plugin"
import { failureMessage } from "../shared/failure.ts"
import { oneLine } from "../shared/format.ts"
import type { CancelResult, RunResult } from "../shared/rpc.ts"
import {
	DEFAULT_HELPER_CONFIG,
	DEFAULT_TIMEOUT_MINUTES,
	type HelperConfig,
	type HelperModel,
} from "./config.ts"
import { HELPER_PERMISSIONS } from "./guard.ts"
import { buildHelperTask, ParseError, parseMarkedPrompt, randomNonce } from "./prompt-protocol.ts"
import { assistantReply, buildTranscript, toTranscript } from "./transcript.ts"

export const HELPER_TIMEOUT_MS = DEFAULT_TIMEOUT_MINUTES * 60 * 1000

const helperText = readFileSync(new URL("./helper.md", import.meta.url), "utf8")

class Cancelled extends Error {
	constructor() {
		super("/better-prompt was cancelled; nothing was sent.")
	}
}

class Timeout extends Error {
	constructor(minutes?: number) {
		super(
			minutes === undefined
				? "The helper timed out."
				: `The helper timed out after ${minutes} minute${minutes === 1 ? "" : "s"}.`,
		)
	}
}

interface Run {
	readonly sessionID: string
	readonly controller: AbortController
	/** Resolves after the helper session has been cleaned up, so `cancel()` can report a settled run. */
	readonly done: Promise<void>
	readonly config: HelperConfig
}

export interface RunnerContext {
	readonly session: Pick<
		Context["session"],
		"context" | "get" | "create" | "prompt" | "wait" | "interrupt" | "remove"
	>
}

export interface Runner {
	run(sessionID: string, prompt: string, signal: AbortSignal): Promise<RunResult>
	cancel(sessionID: string): Promise<CancelResult>
	busy(sessionID: string): boolean
	isHelper(sessionID: string): boolean
	rootOf(sessionID: string): string | undefined
	dispose(): Promise<void>
}

// The config loader is injected: setupPlugin passes the real file reader, while tests (and any embedding caller) stay
// deterministic by defaulting to the built-in values.
export function createRunner(
	ctx: RunnerContext,
	onStarted: (sessionID: string, helperSessionID: string) => void,
	loadConfig: () => HelperConfig = () => DEFAULT_HELPER_CONFIG,
): Runner {
	const runs = new Map<string, Run>()
	const helpers = new Map<string, string>()
	let disposed = false

	async function run(sessionID: string, prompt: string, callSignal: AbortSignal): Promise<RunResult> {
		if (disposed) {
			return { ok: false, reason: "cancelled", message: new Cancelled().message }
		}
		if (runs.has(sessionID)) {
			return { ok: false, reason: "busy", message: "/better-prompt is already running; /better-prompt-cancel stops it." }
		}
		let config: HelperConfig
		try {
			config = loadConfig()
		} catch (error) {
			return { ok: false, reason: "failed", message: failureMessage(error) }
		}
		const controller = new AbortController()
		let settle: () => void = () => {}
		const done = new Promise<void>((resolve) => {
			settle = resolve
		})
		const current: Run = { sessionID, controller, done, config }
		runs.set(sessionID, current)
		const timer = setTimeout(
			() => controller.abort(new Timeout(config.timeoutMinutes)),
			config.timeoutMinutes * 60 * 1000,
		)
		try {
			const signal = AbortSignal.any([callSignal, controller.signal])
			const result = await deepen(ctx, current, prompt, signal, helpers, (helperSessionID) =>
				onStarted(sessionID, helperSessionID),
			)
			return {
				ok: true,
				improved: result.improved,
				helperSessionID: result.helperSessionID,
				...(result.cleanupWarning ? { cleanupWarning: result.cleanupWarning } : {}),
			}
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

	function busy(sessionID: string): boolean {
		return runs.has(sessionID)
	}

	function isHelper(sessionID: string): boolean {
		return helpers.has(sessionID)
	}

	function rootOf(sessionID: string): string | undefined {
		return helpers.get(sessionID)
	}

	async function dispose(): Promise<void> {
		disposed = true
		const active = [...runs.values()]
		for (const current of active) current.controller.abort(new Cancelled())
		await Promise.allSettled(active.map((current) => current.done))
		helpers.clear()
	}

	return { run, cancel, busy, isHelper, rootOf, dispose }
}

function realRoot(directory: string): string {
	try {
		return realpathSync(directory)
	} catch {
		return resolve(directory)
	}
}

// A configured model replaces the parent's model and starts from the provider default variant; a configured variant
// alone overrides the variant of whichever model would be used. Parent variants are not reused, even when the IDs
// match, because variants are model-specific.
function helperModel(
	parentModel: { readonly providerID: string; readonly id: string; readonly variant?: string } | undefined,
	config: HelperConfig,
): HelperModel | undefined {
	if (config.model) return config.variant ? { ...config.model, variant: config.variant } : config.model
	if (!parentModel) return undefined
	if (!config.variant) return parentModel
	return { providerID: parentModel.providerID, id: parentModel.id, variant: config.variant }
}

async function deepen(
	ctx: RunnerContext,
	run: Run,
	prompt: string,
	signal: AbortSignal,
	helpers: Map<string, string>,
	onStarted: (helperSessionID: string) => void,
): Promise<{ improved: string; helperSessionID: string; cleanupWarning?: string }> {
	// Both parent reads are independent and can be slow, so start them together and let one signal abort either.
	const [parentContext, parent] = await Promise.all([
		ctx.session.context({ sessionID: run.sessionID }, { signal }),
		ctx.session.get({ sessionID: run.sessionID }, { signal }),
	])
	const transcript = buildTranscript(toTranscript(parentContext))
	checkAborted(signal)
	if (!prompt.trim() && !transcript) {
		throw new Error("/better-prompt has no task to deepen yet; give it a prompt: /better-prompt <prompt>")
	}

	const model = helperModel(parent.model, run.config)
	const nonce = randomNonce()
	let helperSessionID: string | undefined
	try {
		helperSessionID = (
			await ctx.session.create(
				{
					// A top-level session, not a child: OpenCode delivers an ordinary child's last reply to the parent as a
					// subagent report. A fork is a root (parent_id null, fork_session_id set): it stays quiet, but copies the
					// whole history. The runner therefore sends a capped transcript instead.
					title: `better-prompt: ${oneLine(prompt || "current task").slice(0, 60)}`,
					location: { directory: parent.location.directory },
					...(parent.agent ? { agent: parent.agent } : {}),
					...(model ? { model } : {}),
					permissions: [...HELPER_PERMISSIONS],
				},
				{ signal },
			)
		).id
		helpers.set(helperSessionID, realRoot(parent.location.directory))
		checkAborted(signal)
		onStarted(helperSessionID)

		// The helper is a separate session, so the parent's history is passed as raw material instead of being forked.
		await ctx.session.prompt(
			{ sessionID: helperSessionID, text: buildHelperTask(helperText, prompt, transcript, nonce) },
			{ signal },
		)
		await waitFor(ctx, helperSessionID, signal)
		checkAborted(signal)
		const reply = assistantReply(await ctx.session.context({ sessionID: helperSessionID }, { signal }))
		checkAborted(signal)
		if (!reply.text.trim()) throw new Error("The helper finished without replying.")
		let improved: string
		try {
			improved = parseMarkedPrompt(reply.text, nonce)
		} catch (error) {
			if (error instanceof ParseError && reply.finish === "length") {
				throw new ParseError(
					"The helper's reply was cut off at the model's output token limit before the prompt block was complete.",
				)
			}
			throw error
		}
		const completedID = helperSessionID
		helperSessionID = undefined
		let cleanupWarning: string | undefined
		try {
			await ctx.session.remove({ sessionID: completedID })
			helpers.delete(completedID)
		} catch (removeError) {
			cleanupWarning = `Could not remove helper session ${completedID}: ${failureMessage(removeError)}`
		}
		checkAborted(signal)
		return {
			improved,
			helperSessionID: completedID,
			...(cleanupWarning ? { cleanupWarning } : {}),
		}
	} catch (error) {
		// A request aborted mid-flight rejects with a transport error; report the cancel that caused it.
		if (signal.aborted) error = abortReason(signal)
		if (helperSessionID) {
			if (error instanceof ParseError) {
				// Keep the helper's work so the reply can be read instead of lost; keep its guard entry too.
				throw new Error(`${error.message} The helper's whole reply is in session ${helperSessionID}.`)
			}
			// Any other failure leaves the helper possibly still executing; interrupt before removing it.
			await ctx.session.interrupt({ sessionID: helperSessionID, resume: false }).catch(() => {})
			try {
				await ctx.session.remove({ sessionID: helperSessionID })
				helpers.delete(helperSessionID)
			} catch {
				// Session may still exist; keep its guard entry until dispose.
			}
		}
		throw error
	}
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

function waitFor(ctx: RunnerContext, sessionID: string, signal: AbortSignal): Promise<void> {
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
