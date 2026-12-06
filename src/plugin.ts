import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { Plugin } from "@opencode/plugin"
import type { Context } from "@opencode/plugin/promise/plugin"
import { loadHelperConfig, type HelperConfig } from "./config.ts"
import { BetterPromptRpc, type ActiveResult, type RunResult } from "./rpc.ts"
import { createRunner, type RunnerContext } from "./runner.ts"

export interface PluginContext {
	readonly rpc: Pick<Context["rpc"], "register">
	readonly session: RunnerContext["session"] & Pick<Context["session"], "hook">
	readonly tool: Pick<Context["tool"], "hook">
}

const GUARDED_TOOLS = new Set(["read", "glob", "grep", "list"])
// Deny rules block execution, but helper requests still carry every enabled tool's schema on each turn. Removing the
// others saves input tokens and stops the model from attempting denied tools. `list` is forward compatibility: no such
// tool exists in 2.4.x, so its entry is a no-op there.
const HELPER_TOOLS = new Set(["read", "glob", "grep", "list"])
// OpenCode's grep passes `include` straight to ripgrep as `--glob=` and always runs with `--hidden`. One `--glob` field
// cannot combine a positive include with a negative glob (`{*.ts,!.*}` is parsed as a positive pattern), so every helper
// grep call gets this exclusion instead and loses its own `include`.
const GREP_INCLUDE = "!.*"
const DOTDOT_SEGMENT = /(?:^|[/\\{,])\.\.(?:$|[/\\},])/

function isInstructionPart(part: { readonly metadata?: Readonly<Record<string, unknown>> }): boolean {
	const experimental = part.metadata?.experimental
	return typeof experimental === "object" && experimental !== null && "instructions" in experimental
}

function isOutsideRoot(target: string, root: string): boolean {
	const rel = relative(root, target)
	return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

function isBlockedEnvFile(target: string): boolean {
	const name = basename(target).toLowerCase()
	return name.startsWith(".env") && name !== ".env.example"
}

// Repo-local credential files that are not `.env*`: package manager and VCS tokens usually live here even though the
// file is not hidden from a lexical path check. `.github/**`, `.eslintrc*`, `.gitignore` and `.env.example` stay readable.
const BLOCKED_SECRET_FILES = new Set([".npmrc", ".netrc", ".pypirc", ".git-credentials"])

function isBlockedSecretFile(target: string, root: string): boolean {
	// Judge only the path inside the project: a project that itself lives under a `.git` directory (a worktree
	// fixture, for example) must not turn every file named `config` into a credential file.
	const rel = relative(root, target)
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
	const segments = rel.split(/[\\/]+/).filter(Boolean)
	const name = segments[segments.length - 1]?.toLowerCase()
	if (!name) return false
	if (BLOCKED_SECRET_FILES.has(name)) return true
	return name === "config" && segments.some((segment) => segment.toLowerCase() === ".git")
}

function errnoCode(error: unknown): string | undefined {
	return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
		? error.code
		: undefined
}

function nearestExistingRealpath(candidate: string): string {
	let current = dirname(candidate)
	while (true) {
		try {
			return realpathSync(current)
		} catch (error) {
			const code = errnoCode(error)
			if (code !== "ENOENT" && code !== "ENOTDIR") throw error
			const parent = dirname(current)
			if (parent === current) return current
			current = parent
		}
	}
}

function hasHiddenSegment(fromRoot: string): boolean {
	return fromRoot
		.split(/[\\/]+/)
		.some((segment) => segment !== "" && segment !== "." && segment !== ".." && segment.startsWith("."))
}

// `visible` is grep-only: ripgrep cannot see dotfiles through its forced `!.*` include, but a symlink can still point
// into one. Both the requested lexical path and its realpath are checked, so a hidden alias or a visible alias to a
// hidden target is refused; the check is relative to the project root so hidden ancestors above it are harmless.
function assertAllowedPath(rawPath: string, root: string, visible = false): void {
	const trimmed = rawPath.trim()
	if (trimmed !== rawPath) {
		throw new Error(`Helper tool path must not have leading or trailing whitespace: ${JSON.stringify(rawPath)}`)
	}
	if (trimmed.startsWith("~") || trimmed.startsWith("$")) {
		throw new Error(`Helper tool path cannot use shell-expanded prefix: ${rawPath}`)
	}
	const assertVisible = (candidate: string): void => {
		if (!visible || isOutsideRoot(candidate, root)) return
		if (hasHiddenSegment(relative(root, candidate))) {
			throw new Error(`Helper grep path must not be hidden or resolve to a hidden path: ${rawPath}`)
		}
	}
	const resolved = resolve(root, rawPath)
	let real: string
	try {
		real = realpathSync(resolved)
	} catch (error) {
		const code = errnoCode(error)
		if (code === "ENOENT" || code === "ENOTDIR") {
			const ancestor = nearestExistingRealpath(resolved)
			if (isOutsideRoot(resolved, root) || isOutsideRoot(ancestor, root)) {
				throw new Error(`Helper tool path is outside project root: ${rawPath}`)
			}
			assertVisible(resolved)
			assertVisible(ancestor)
			if (isBlockedEnvFile(resolved)) {
				throw new Error(`Helper tool cannot access secret env file: ${rawPath}`)
			}
			if (isBlockedSecretFile(resolved, root)) {
				throw new Error(`Helper tool cannot access secret credential file: ${rawPath}`)
			}
			return
		}
		throw new Error(`Helper tool path could not be verified: ${rawPath}`)
	}
	if (isOutsideRoot(real, root)) {
		throw new Error(`Helper tool path resolves outside project root: ${rawPath}`)
	}
	assertVisible(resolved)
	assertVisible(real)
	// A `.env` symlink to an in-repo non-env file must be refused by its lexical name, while a visible alias to a
	// hidden target is refused by its realpath.
	if (isBlockedEnvFile(resolved) || isBlockedEnvFile(real)) {
		throw new Error(`Helper tool cannot access secret env file: ${rawPath}`)
	}
	if (isBlockedSecretFile(resolved, root) || isBlockedSecretFile(real, root)) {
		throw new Error(`Helper tool cannot access secret credential file: ${rawPath}`)
	}
}

function assertAllowedGlobPattern(pattern: string, base: string, root: string): void {
	const trimmed = pattern.trim()
	if (
		isAbsolute(trimmed) ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("~") ||
		trimmed.startsWith("$") ||
		DOTDOT_SEGMENT.test(trimmed)
	) {
		throw new Error(`Helper glob pattern must stay within the project root: ${pattern}`)
	}
	const wildcard = trimmed.search(/[*?[{!]/)
	const literal = (wildcard === -1 ? trimmed : trimmed.slice(0, wildcard)).replace(/[/\\]+$/, "")
	// The literal is only a lexical prefix, not a helper path: spaces before a wildcard are valid in a filename, so
	// trim the edges before the containment/realpath check instead of rejecting the whole pattern as whitespace-padded.
	if (literal.trim()) assertAllowedPath(resolve(base, literal.trim()), root)
}

function guardHelperToolCall(tool: string, input: unknown, root: string): void {
	if (!GUARDED_TOOLS.has(tool)) return
	const args = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : undefined
	if (!args) return
	const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined)
	// Keep whitespace-only paths so assertAllowedPath rejects them instead of silently skipping the guard.
	const pathArg = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined)

	const paths: string[] = []
	if (tool === "read") {
		const filePath = pathArg(args.filePath)
		const path = pathArg(args.path)
		if (filePath) paths.push(filePath)
		if (path && path !== filePath) paths.push(path)
	} else {
		const path = pathArg(args.path)
		if (path) paths.push(path)
	}

	// ripgrep applies the forced `!.*` glob to directory searches, but an explicitly named path bypasses it and an
	// explicit symlink is followed, so grep validates visibility against the realpath as well.
	for (const path of paths) assertAllowedPath(path, root, tool === "grep")

	if (tool === "grep") args.include = GREP_INCLUDE

	if (tool === "glob") {
		const pattern = text(args.pattern)
		if (pattern) {
			const base = paths[0] ? resolve(root, paths[0]) : root
			assertAllowedGlobPattern(pattern, base, root)
		}
	}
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

	// Frontends cannot keep one request open for the whole run (Desktop aborts after 60 seconds, and TUI must survive
	// closing), so `start` returns at once and every surface polls `poll` for the stored result. `poll` does not consume
	// it: a window that reloads mid-run or mid-review asks again, and `ack` drops the result once the review settled.
	// Results are pruned by age because a surface that never acknowledges (crashed, uninstalled) cannot clean up.
	interface StoredResult {
		readonly runID: string
		readonly startedAt: number
		readonly at: number
		readonly result: RunResult
	}
	const results = new Map<string, StoredResult>()
	// A run being tracked from `start` to its stored result. The runID makes a late store from a cancelled run a no-op
	// and keeps an old review's `ack` from deleting a newer result in the same session.
	const starts = new Map<string, { readonly runID: string; readonly at: number }>()
	const resultLifetimeMs = 2 * 60 * 60 * 1000
	let sequence = 0
	const newRunID = () => `${Date.now().toString(36)}-${++sequence}`
	const pruneResults = (now: number) => {
		for (const [sessionID, entry] of results) {
			if (now - entry.at > resultLifetimeMs) results.delete(sessionID)
		}
	}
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
					started: false,
					message: "/better-prompt is already running; /better-prompt-cancel stops it.",
				}
			}
			const { sessionID } = input
			const startedAt = Date.now()
			pruneResults(startedAt)
			// A new run replaces an unread result from an earlier run in the same session.
			results.delete(sessionID)
			const runID = newRunID()
			starts.set(sessionID, { runID, at: startedAt })
			void runner.run(sessionID, input.prompt, detached).then((result) => {
				// A cancel removed the tracking entry, so a cancelled run must not leave a review behind.
				if (starts.get(sessionID)?.runID !== runID) return
				starts.delete(sessionID)
				results.set(sessionID, { runID, startedAt, at: Date.now(), result })
				emitFinished?.(sessionID, runID)
			})
			return { started: true, runID, startedAt }
		},
		poll: async (input) => {
			pruneResults(Date.now())
			const entry = results.get(input.sessionID)
			if (entry) {
				return {
					state: "done" as const,
					runID: entry.runID,
					startedAt: entry.startedAt,
					result: entry.result,
				}
			}
			const started = starts.get(input.sessionID)
			if (started) return { state: "running" as const, startedAt: started.at }
			return { state: "gone" as const }
		},
		ack: async (input) => {
			const entry = results.get(input.sessionID)
			if (!entry || entry.runID !== input.runID) return { acknowledged: false }
			results.delete(input.sessionID)
			return { acknowledged: true }
		},
		// A reloaded surface seeds its active and pending sessions from one bootstrap query; visiting a session still
		// probes it as a fallback for runs started later in another window. `starts` holds running runs, `results`
		// holds finished ones still awaiting review.
		active: async () => {
			pruneResults(Date.now())
			const sessions: Array<ActiveResult["sessions"][number]> = []
			for (const [sessionID, started] of starts) {
				sessions.push({ sessionID, runID: started.runID, startedAt: started.at, state: "running" })
			}
			for (const [sessionID, entry] of results) {
				sessions.push({ sessionID, runID: entry.runID, startedAt: entry.startedAt, state: "done" })
			}
			return { sessions }
		},
		cancel: async (input) => {
			const { sessionID } = input
			// Capture and remove both entries synchronously: a run that settles during the runner's interrupt/remove
			// await must not store a cancelled result, and `poll` must not keep reporting a run being cancelled.
			const started = starts.get(sessionID)
			const stored = results.get(sessionID)
			const runID = started?.runID ?? stored?.runID
			starts.delete(sessionID)
			results.delete(sessionID)
			const result = await runner.cancel(sessionID)
			// A newer run may have stored a result in the meantime; only the captured run may be deleted here.
			if (runID && results.get(sessionID)?.runID === runID) results.delete(sessionID)
			if (result.cancelled && runID) emitFinished?.(sessionID, runID)
			// Cancelling also dismisses a finished result that was still waiting for its review.
			return { cancelled: result.cancelled || stored !== undefined }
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
