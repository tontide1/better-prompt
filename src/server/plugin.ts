import { Plugin } from "@opencode/plugin"
import type { Context } from "@opencode/plugin/promise/plugin"
import { BetterPromptRpc } from "../shared/rpc.ts"
import { loadHelperConfig, type HelperConfig } from "./config.ts"
import { guardHelperToolCall, HELPER_TOOLS, isInstructionPart } from "./guard.ts"
import { createRunStore } from "./run-store.ts"
import { createRunner, type RunnerContext } from "./runner.ts"

export interface PluginContext {
	readonly rpc: Pick<Context["rpc"], "register">
	readonly session: RunnerContext["session"] & Pick<Context["session"], "hook">
	readonly tool: Pick<Context["tool"], "hook">
}

export async function setupPlugin(
	ctx: PluginContext,
	loadConfig: () => HelperConfig = loadHelperConfig,
): Promise<() => Promise<void>> {
	let emitStarted: ((sessionID: string, helperSessionID: string) => void) | undefined
	let emitFinished: ((sessionID: string, runID: string) => void) | undefined

	const runner = createRunner(
		ctx,
		(sessionID, helperSessionID) => emitStarted?.(sessionID, helperSessionID),
		loadConfig,
	)
	const store = createRunStore()
	// Runs started through `start` outlive the request that asked for them; the runner's own timeout and `cancel` stop them.
	const detached = new AbortController().signal

	// Strip auto-loaded instruction parts (e.g. repo AGENTS.md/CLAUDE.md) from helper model requests so untrusted
	// project files cannot act as privileged system instructions outside the nonce fence.
	const contextHook = await ctx.session.hook("context", (request) => {
		if (!runner.isHelper(request.sessionID)) return
		request.system = request.system.filter((part) => !isInstructionPart(part))
		for (const name of Object.keys(request.tools)) {
			if (!HELPER_TOOLS.has(name)) delete request.tools[name]
		}
	})

	// Enforce realpath containment plus .env* and credential-file denial for helper tool calls so project-local
	// symlinks cannot bypass OpenCode's lexical permission checks.
	const toolHook = await ctx.tool.hook("execute.before", (event) => {
		if (!runner.isHelper(event.sessionID)) return
		const root = runner.rootOf(event.sessionID)
		if (!root) return
		guardHelperToolCall(event.tool, event.input, root)
	})

	const registration = await ctx.rpc.register(BetterPromptRpc, {
		start: async (input) => {
			if (runner.busy(input.sessionID)) {
				return {
					started: false as const,
					message: "/better-prompt is already running; /better-prompt-cancel stops it.",
				}
			}
			const { sessionID } = input
			const { runID, startedAt } = store.start(sessionID)
			void runner.run(sessionID, input.prompt, detached).then((result) => {
				if (!store.store(sessionID, runID, startedAt, result)) return
				emitFinished?.(sessionID, runID)
			})
			return { started: true as const, runID, startedAt }
		},
		poll: async (input) => store.poll(input.sessionID),
		ack: async (input) => store.ack(input.sessionID, input.runID),
		// A reloaded surface seeds its active and pending sessions from one bootstrap query; visiting a session still
		// probes it as a fallback for runs started later in another window.
		active: async () => store.active(),
		cancel: async (input) => {
			const { sessionID } = input
			// Capture and remove both entries synchronously: a run that settles during the runner's interrupt/remove
			// await must not store a cancelled result, and `poll` must not keep reporting a run being cancelled.
			const captured = store.cancel(sessionID)
			const result = await runner.cancel(sessionID)
			// A newer run may have stored a result in the meantime; only the captured run may be deleted here.
			if (captured.runID) store.removeIfRun(sessionID, captured.runID)
			if (result.cancelled && captured.runID) emitFinished?.(sessionID, captured.runID)
			// Cancelling also dismisses a finished result that was still waiting for its review.
			return { cancelled: result.cancelled || captured.stored }
		},
	})

	emitStarted = (sessionID, helperSessionID) => {
		void registration.events.emit("started", { sessionID, helperSessionID }).catch(() => {})
	}
	emitFinished = (sessionID, runID) => {
		void registration.events.emit("finished", { sessionID, runID }).catch(() => {})
	}

	return async () => {
		await runner.dispose()
		await Promise.allSettled([toolHook.dispose(), contextHook.dispose(), registration.dispose()])
	}
}

export default Plugin.define({
	id: "better-prompt",
	setup: (ctx) => setupPlugin(ctx),
})
