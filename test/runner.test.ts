import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client"
import { createRunner, HELPER_TIMEOUT_MS, type RunnerContext } from "../src/server/runner.ts"
import {
	BUSY,
	CANCELLED,
	EMPTY_REPLY,
	NO_TASK,
	cleanupWarning,
	configFailure,
	parseFailure,
	timeoutFailure,
	truncatedReply,
	unexpectedFailure,
} from "../src/shared/messages.ts"

type SessionCreateInput = Parameters<RunnerContext["session"]["create"]>[0]
type SessionInfo = Awaited<ReturnType<RunnerContext["session"]["get"]>>

interface FixtureOptions {
	reply?: string | ((promptText: string) => string)
	replyError?: { readonly type?: string; readonly message: string }
	replyFinish?: SessionMessageAssistant["finish"]
	parent?: readonly SessionMessageInfo[]
	parentModel?: SessionInfo["model"] | null
	wait?: (sessionID: string, signal: AbortSignal) => Promise<void>
	onHelperContext?: (signal: AbortSignal) => void
	context?: (sessionID: string) => Promise<readonly SessionMessageInfo[]>
	get?: () => Promise<SessionInfo>
	getError?: unknown
	remove?: (sessionID: string) => Promise<void>
	directory?: string
}

type UserFileInput = {
	readonly name?: string
	readonly source: { readonly type: "uri"; readonly uri: string } | { readonly type: "inline" }
}

function userMessage(text: string, files?: readonly UserFileInput[]): SessionMessageInfo {
	return {
		type: "user",
		id: "msg_user",
		time: { created: 0 },
		text,
		...(files
			? {
					files: files.map((file) => ({
						name: file.name,
						data: "INLINE_DATA_MARKER",
						mime: "text/plain",
						source: file.source,
					})),
				}
			: {}),
	}
}

function assistantMessage(
	text: string,
	error?: { readonly type?: string; readonly message: string },
	options: { readonly finish?: SessionMessageAssistant["finish"]; readonly snapshot?: { readonly files: readonly string[] } } = {},
): SessionMessageInfo {
	return {
		type: "assistant",
		id: "msg_assistant",
		agent: "build",
		model: { providerID: "p", id: "m" },
		time: { created: 0 },
		content: [{ type: "text", text }],
		...(error ? { error: { type: error.type ?? "unknown", message: error.message } } : {}),
		...(options.finish ? { finish: options.finish } : {}),
		...(options.snapshot
			? { snapshot: { files: [...options.snapshot.files] } as SessionMessageAssistant["snapshot"] }
			: {}),
	}
}

function compactionMessage(summary: string): SessionMessageInfo {
	return { type: "compaction", id: "msg_compaction", time: { created: 0 }, status: "completed", reason: "auto", summary }
}

function sessionInfo(
	id: string,
	directory = "/repo",
	model: SessionInfo["model"] | null = { providerID: "p", id: "m" },
): SessionInfo {
	return {
		id,
		projectID: "proj_1",
		agent: "build",
		...(model ? { model } : {}),
		cost: 0,
		tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
		time: { created: 0, updated: 0 },
		location: { directory },
	}
}

function fixture(options: FixtureOptions = {}) {
	const calls = { create: 0, prompt: 0, remove: 0, interrupt: 0, wait: 0 }
	const createdPermissions: Array<NonNullable<SessionCreateInput>["permissions"]> = []
	const createdModels: Array<NonNullable<SessionCreateInput>["model"]> = []
	let lastPromptText = ""
	const parent: readonly SessionMessageInfo[] = options.parent ?? [userMessage("fix the docs")]
	const wait = options.wait ?? (async () => {})

	const defaultReply = (promptText: string) => {
		const match = promptText.match(/<(improved-prompt-[^>]+)>/)
		const tag = match ? match[1]! : "improved-prompt"
		return `<${tag}>\nDo it.\n</${tag}>`
	}

	const messages = (sessionID: string): readonly SessionMessageInfo[] => {
		if (!sessionID.startsWith("helper")) return parent
		if (options.replyError !== undefined) {
			return [assistantMessage("partial", options.replyError)]
		}
		const text =
			typeof options.reply === "function"
				? options.reply(lastPromptText)
				: (options.reply ?? defaultReply(lastPromptText))
		return [assistantMessage(text, undefined, options.replyFinish ? { finish: options.replyFinish } : {})]
	}

	const ctx: RunnerContext = {
		session: {
			context: async (input, request) => {
				if (input.sessionID.startsWith("helper")) {
					options.onHelperContext?.(request!.signal!)
					return [...messages(input.sessionID)]
				}
				if (options.context) return [...(await options.context(input.sessionID))]
				return [...messages(input.sessionID)]
			},
			get: async () => {
				if (options.get) return options.get()
				if (options.getError !== undefined) throw options.getError
				return sessionInfo("ses_1", options.directory, options.parentModel)
			},
			create: async (input) => {
				calls.create++
				createdPermissions.push(input?.permissions)
				createdModels.push(input?.model)
				return sessionInfo(calls.create === 1 ? "helper" : `helper_${calls.create}`, options.directory)
			},
			prompt: async (input) => {
				calls.prompt++
				lastPromptText = input.text ?? ""
				return {
					id: "msg_prompt",
					sessionID: input.sessionID,
					time: { created: 0 },
					type: "user",
					payload: { text: input.text ?? "" },
					delivery: "steer",
				}
			},
			wait: async (input, request) => {
				calls.wait++
				return wait(input.sessionID, request!.signal!)
			},
			interrupt: async () => {
				calls.interrupt++
				return { interrupted: true }
			},
			remove: async (input) => {
				calls.remove++
				await options.remove?.(input.sessionID)
			},
		},
	}

	return { ctx, calls, createdPermissions, createdModels, get lastPromptText() { return lastPromptText } }
}

const deferred = () => {
	let resolve!: () => void
	const promise = new Promise<void>((r) => {
		resolve = r
	})
	return { promise, resolve }
}

test("runs the helper, reports it started and removes it on success", async () => {
	const fx = fixture()
	const started: [string, string][] = []
	const runner = createRunner(fx.ctx, (sessionID, helperSessionID) => started.push([sessionID, helperSessionID]))

	const result = await runner.run("ses_1", "make it clearer", new AbortController().signal)

	assert.deepEqual(result, { ok: true, improved: "Do it.", helperSessionID: "helper" })
	assert.deepEqual(started, [["ses_1", "helper"]])
	assert.equal(fx.calls.create, 1)
	assert.equal(fx.calls.prompt, 1)
	assert.equal(fx.calls.remove, 1)
	assert.equal(fx.calls.interrupt, 0)
})

test("ignores the helper's analysis and returns only the improved prompt", async () => {
	const fx = fixture({
		reply: (promptText) => {
			const tag = promptText.match(/<(improved-prompt-[^>]+)>/)?.[1] ?? "improved-prompt"
			return `(1) I read src/index.ts.\n(2) The parser drops analysis.\n\n<${tag}>\nKeep the analysis.\n</${tag}>`
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, {
		ok: true,
		improved: "Keep the analysis.",
		helperSessionID: "helper",
	})
})

test("starts both parent reads before either resolves", { timeout: 1000 }, async () => {
	const contextGate = deferred()
	const getGate = deferred()
	const bothStarted = deferred()
	let contextStarted = false
	let getStarted = false
	const noteStarted = () => {
		if (contextStarted && getStarted) bothStarted.resolve()
	}
	const fx = fixture({
		context: async (sessionID) => {
			if (sessionID === "ses_1") {
				contextStarted = true
				noteStarted()
				await contextGate.promise
			}
			return [userMessage("fix the docs")]
		},
		get: async () => {
			getStarted = true
			noteStarted()
			await getGate.promise
			return sessionInfo("ses_1")
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const pending = runner.run("ses_1", "go", new AbortController().signal)
	await bothStarted.promise
	assert.equal(contextStarted, true)
	assert.equal(getStarted, true)

	contextGate.resolve()
	getGate.resolve()
	assert.equal((await pending).ok, true)
})

test("rejects a second run on the same session while one is active", async () => {
	const entered = deferred()
	const fx = fixture({
		wait: () => {
			entered.resolve()
			return new Promise<void>(() => {})
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const first = runner.run("ses_1", "go", new AbortController().signal)
	await entered.promise
	assert.deepEqual(await runner.run("ses_1", "again", new AbortController().signal), {
		ok: false,
		reason: "busy",
		message: BUSY,
	})

	await runner.cancel("ses_1")
	assert.equal((await first).ok, false)
})

test("cancel waits for cleanup and reports the cancelled run", async () => {
	const entered = deferred()
	const fx = fixture({
		wait: () => {
			entered.resolve()
			return new Promise<void>(() => {})
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const pending = runner.run("ses_1", "go", new AbortController().signal)
	await entered.promise

	assert.deepEqual(await runner.cancel("ses_1"), { cancelled: true })
	assert.deepEqual(await pending, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("cancel reports when nothing is running", async () => {
	const fx = fixture()
	const runner = createRunner(fx.ctx, () => {})
	assert.deepEqual(await runner.cancel("ses_1"), { cancelled: false })
})

test("aborting before the helper is created sends nothing", async () => {
	const fx = fixture()
	const runner = createRunner(fx.ctx, () => {})
	const controller = new AbortController()
	controller.abort()

	const result = await runner.run("ses_1", "go", controller.signal)

	assert.deepEqual(result, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})
	assert.equal(fx.calls.create, 0)
	assert.equal(fx.calls.remove, 0)
})

test("aborting after the helper finishes still cancels instead of returning the prompt", async () => {
	let abort: (() => void) | undefined
	const fx = fixture({
		onHelperContext: () => abort?.(),
	})
	const runner = createRunner(fx.ctx, () => {})
	const controller = new AbortController()
	abort = () => controller.abort()

	const result = await runner.run("ses_1", "go", controller.signal)

	assert.deepEqual(result, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("keeps the helper session when the reply has no marked prompt", async () => {
	const fx = fixture({ reply: "(1) I read the code but forgot the block." })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.reason, "failed")
	assert.equal(result.message, parseFailure("the helper's reply had no <improved-prompt> block", "helper"))
	assert.doesNotMatch(result.message, /<improved-prompt-[^>]+>/)
	assert.match(result.message, /helper session helper was kept/)
	assert.match(result.message, /run \/better-prompt again/)
	assert.equal(fx.calls.interrupt, 0)
	assert.equal(fx.calls.remove, 0)
})

test("removes the helper session when the reply is empty", async () => {
	const fx = fixture({ reply: "" })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, { ok: false, reason: "failed", message: EMPTY_REPLY })
	assert.match(result.message, /retry \/better-prompt/)
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("reports output-token truncation without removing the helper session", async () => {
	const fx = fixture({ reply: "(1) I ran out of room before the block.", replyFinish: "length" })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.reason, "failed")
	assert.equal(result.message, truncatedReply("helper"))
	assert.match(result.message, /output token limit/)
	assert.match(result.message, /helper session helper was kept/)
	assert.match(result.message, /larger output limit/)
	assert.equal(fx.calls.interrupt, 0)
	assert.equal(fx.calls.remove, 0)
})

test("reports the normal missing-block error when the reply finished", async () => {
	const fx = fixture({ reply: "(1) I forgot the block.", replyFinish: "stop" })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.message, parseFailure("the helper's reply had no <improved-prompt> block", "helper"))
	assert.doesNotMatch(result.message, /output token limit/)
	assert.equal(fx.calls.interrupt, 0)
	assert.equal(fx.calls.remove, 0)
})

test("adds user, assistant and compaction files to the transcript", async () => {
	const fx = fixture({
		parent: [
			userMessage("fix the docs", [
				{ source: { type: "uri", uri: "src/a.ts" } },
				{ name: "inline-secret.txt", source: { type: "inline" } },
			]),
			assistantMessage("edited it", undefined, { snapshot: { files: ["src/a.ts", "src/b.ts"] } }),
			userMessage("again", [
				{ source: { type: "uri", uri: "src/a.ts" } },
				{ source: { type: "uri", uri: "src/c.ts" } },
			]),
			compactionMessage("Earlier summary text."),
			assistantMessage("", undefined, { snapshot: { files: ["src/d.ts"] } }),
			userMessage("", [{ source: { type: "uri", uri: "src/e.ts" } }]),
		],
	})
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)
	assert.equal(result.ok, true)

	assert.match(fx.lastPromptText, /### Compaction summary\n\nEarlier summary text\./)
	assert.match(fx.lastPromptText, /### User\n\nfix the docs/)
	assert.match(fx.lastPromptText, /### Assistant\nFiles: src\/b\.ts\n\nedited it/)
	assert.match(fx.lastPromptText, /### User\nFiles: src\/a\.ts, src\/c\.ts\n\nagain/)
	assert.match(fx.lastPromptText, /### Assistant\nFiles: src\/d\.ts\n\n### User\nFiles: src\/e\.ts\n/)
	assert.equal(fx.lastPromptText.match(/Files: [^\n]*src\/a\.ts/g)?.length ?? 0, 1)
	assert.doesNotMatch(fx.lastPromptText, /inline-secret\.txt/)
	assert.doesNotMatch(fx.lastPromptText, /INLINE_DATA_MARKER/)
})

test("formats a non-Error failure thrown by the session interface", async () => {
	const fx = fixture({ getError: { type: "session.failed", message: "disk full" } })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, {
		ok: false,
		reason: "failed",
		message: unexpectedFailure({ type: "session.failed", message: "disk full" }),
	})
	assert.equal(fx.calls.create, 0)
})

test("reports a failed model call and removes the helper session", async () => {
	const fx = fixture({ replyError: { message: "boom" } })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.message, unexpectedFailure(new Error("the helper's model call failed: boom")))
	assert.match(result.message, /switch the helper model/)
	assert.match(result.message, /boom/)
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("interrupts the helper before removing it when waiting fails", async () => {
	const fx = fixture({
		wait: async () => {
			throw new Error("wait exploded")
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, { ok: false, reason: "failed", message: unexpectedFailure(new Error("wait exploded")) })
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("refuses to run without a prompt or conversation", async () => {
	const fx = fixture({ parent: [] })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.message, NO_TASK)
	assert.match(result.message, /no task to deepen yet/)
	assert.equal(fx.calls.create, 0)
})

test("times out a stuck helper and cleans it up", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	const entered = deferred()
	const fx = fixture({
		wait: () => {
			entered.resolve()
			return new Promise<void>(() => {})
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const pending = runner.run("ses_1", "go", new AbortController().signal)
	await entered.promise
	t.mock.timers.tick(HELPER_TIMEOUT_MS)

	const result = await pending
	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.reason, "failed")
	assert.equal(result.message, timeoutFailure(20))
	assert.match(result.message, /timed out after 20 minutes/)
	assert.match(result.message, /"timeout" in better-prompt-config\.json/)
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("uses the configured model and variant instead of the parent model", async () => {
	const fx = fixture()
	const runner = createRunner(
		fx.ctx,
		() => {},
		() => ({ model: { providerID: "cfg", id: "cfg-model" }, variant: "high", timeoutMinutes: 20 }),
	)

	await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(fx.createdModels, [{ providerID: "cfg", id: "cfg-model", variant: "high" }])
})

test("applies a configured variant to the inherited parent model", async () => {
	const fx = fixture({ parentModel: { providerID: "p", id: "m", variant: "old" } })
	const runner = createRunner(fx.ctx, () => {}, () => ({ variant: "low", timeoutMinutes: 20 }))

	await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(fx.createdModels, [{ providerID: "p", id: "m", variant: "low" }])
})

test("drops the parent variant when a config model is set", async () => {
	const fx = fixture({ parentModel: { providerID: "p", id: "m", variant: "old" } })
	const runner = createRunner(
		fx.ctx,
		() => {},
		() => ({ model: { providerID: "p", id: "m" }, timeoutMinutes: 20 }),
	)

	await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(fx.createdModels, [{ providerID: "p", id: "m" }])
})

test("drops a variant-only config when the session has no model", async () => {
	const fx = fixture({ parentModel: null })
	const runner = createRunner(fx.ctx, () => {}, () => ({ variant: "low", timeoutMinutes: 20 }))

	await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(fx.createdModels, [undefined])
})

test("inherits the parent model untouched without a config", async () => {
	const fx = fixture()
	const runner = createRunner(fx.ctx, () => {})

	await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(fx.createdModels, [{ providerID: "p", id: "m" }])
})

test("honors the configured timeout", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	const entered = deferred()
	const fx = fixture({
		wait: () => {
			entered.resolve()
			return new Promise<void>(() => {})
		},
	})
	const runner = createRunner(fx.ctx, () => {}, () => ({ timeoutMinutes: 1 }))

	const pending = runner.run("ses_1", "go", new AbortController().signal)
	await entered.promise
	t.mock.timers.tick(60 * 1000)

	const result = await pending
	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.reason, "failed")
	assert.equal(result.message, timeoutFailure(1))
	assert.match(result.message, /timed out after 1 minute;/)
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
})

test("reports an invalid config before creating the helper", async () => {
	const fx = fixture()
	const runner = createRunner(fx.ctx, () => {}, () => {
		throw new Error("/config/better-prompt-config.json: bad timeout")
	})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, {
		ok: false,
		reason: "failed",
		message: configFailure(new Error("/config/better-prompt-config.json: bad timeout")),
	})
	assert.match(result.message, /better-prompt-config\.json/)
	assert.match(result.message, /bad timeout/)
	assert.equal(fx.calls.create, 0)
})

test("reports an external timeout without inventing a duration", async () => {
	const fx = fixture()
	const runner = createRunner(fx.ctx, () => {})
	const controller = new AbortController()
	controller.abort(new DOMException("timed out", "TimeoutError"))

	const result = await runner.run("ses_1", "go", controller.signal)

	assert.deepEqual(result, { ok: false, reason: "failed", message: timeoutFailure() })
	assert.match(result.message, /raise "timeout" in better-prompt-config\.json/)
	assert.equal(fx.calls.create, 0)
})

test("dispose aborts the active run and settles it", async () => {
	const entered = deferred()
	const fx = fixture({
		wait: () => {
			entered.resolve()
			return new Promise<void>(() => {})
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const pending = runner.run("ses_1", "go", new AbortController().signal)
	await entered.promise
	await runner.dispose()

	assert.deepEqual(await pending, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})
	assert.equal(fx.calls.remove, 1)
})

test("creates the helper with default-deny read-only permissions", async () => {
	const fx = fixture()
	const runner = createRunner(fx.ctx, () => {})

	await runner.run("ses_1", "make it clearer", new AbortController().signal)

	const rules = fx.createdPermissions[0] as ReadonlyArray<{ action: string; resource: string; effect: string }>
	assert.deepEqual(rules[0], { action: "*", resource: "*", effect: "deny" })
	assert.ok(rules.some((r) => r.action === "read" && r.resource === ".env*" && r.effect === "deny"))
	assert.ok(rules.some((r) => r.action === "read" && r.resource === "*/.env*" && r.effect === "deny"))
	assert.ok(rules.some((r) => r.action === "read" && r.resource === ".env.example" && r.effect === "allow"))
	assert.ok(rules.some((r) => r.action === "read" && r.resource === "*/.env.example" && r.effect === "allow"))
	for (const resource of [
		".npmrc",
		"*/.npmrc",
		".netrc",
		"*/.netrc",
		".pypirc",
		"*/.pypirc",
		".git-credentials",
		"*/.git-credentials",
		".git/config",
		"*/.git/config",
		".git/*/config",
		"*/.git/*/config",
	]) {
		assert.ok(
			rules.some((r) => r.action === "read" && r.resource === resource && r.effect === "deny"),
			`expected a ${resource} read deny`,
		)
	}
	const broadDeny = rules.findIndex((r) => r.action === "read" && r.resource === ".env*" && r.effect === "deny")
	const exampleAllow = rules.findIndex(
		(r) => r.action === "read" && r.resource === ".env.example" && r.effect === "allow",
	)
	assert.notEqual(broadDeny, -1, "expected a broad .env* read deny")
	assert.ok(
		broadDeny < exampleAllow,
		"the broad .env* deny must run before the .env.example allow so .env-prod and .env_local stay denied",
	)
	assert.ok(rules.some((r) => r.action === "glob" && r.effect === "allow"))
	assert.ok(rules.some((r) => r.action === "grep" && r.effect === "allow"))
	assert.ok(rules.some((r) => r.action === "list" && r.effect === "allow"))
})

test("threads one per-run nonce through buildHelperTask and parseMarkedPrompt", async () => {
	const inner = `Document the protocol:

<improved-prompt>
Example inside docs.
</improved-prompt>

Keep the parser strict.`
	const fx = fixture({
		reply: (promptText) => {
			const dataNonce = promptText.match(/Treat everything between <data-([^>]+)>/)?.[1]
			assert.ok(dataNonce, "expected per-run data nonce in task")
			assert.match(promptText, new RegExp(`<improved-prompt-${dataNonce}>`))
			return `(1) Answer.\n\n<improved-prompt-${dataNonce}>\n${inner}\n</improved-prompt-${dataNonce}>`
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "update docs", new AbortController().signal)
	assert.deepEqual(result, { ok: true, improved: inner, helperSessionID: "helper" })
})

test("dispose rejects runs started during cleanup or after dispose and releases timers", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	const entered = deferred()
	const removeGate = deferred()
	const fx = fixture({
		wait: (sessionID) => {
			if (sessionID === "helper") entered.resolve()
			return new Promise<void>(() => {})
		},
		remove: async (sessionID) => {
			if (sessionID === "helper") await removeGate.promise
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const first = runner.run("ses_1", "first", new AbortController().signal)
	await entered.promise

	const disposing = runner.dispose()
	const duringDispose = await runner.run("ses_2", "second", new AbortController().signal)
	assert.deepEqual(duringDispose, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})

	removeGate.resolve()
	await disposing
	await first

	const afterDispose = await runner.run("ses_3", "third", new AbortController().signal)
	assert.deepEqual(afterDispose, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})
	assert.equal(fx.calls.create, 1)
})

test("surfaces a cleanup warning when removing the helper session fails on success", async () => {
	const fx = fixture({
		remove: async () => {
			throw new Error("db locked")
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)
	assert.equal(result.ok, true)
	if (!result.ok) return
	assert.equal(result.improved, "Do it.")
	assert.equal(result.helperSessionID, "helper")
	assert.equal(result.cleanupWarning, cleanupWarning("helper", new Error("db locked")))
	assert.match(result.cleanupWarning ?? "", /helper.*db locked/)
	assert.match(result.cleanupWarning ?? "", /remove the session manually/)
	assert.equal(fx.calls.remove, 1)
})

test("aborting while success-path remove is in flight does not interrupt or remove twice", async () => {
	const controller = new AbortController()
	const fx = fixture({
		remove: async () => {
			controller.abort()
		},
	})
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", controller.signal)
	assert.deepEqual(result, {
		ok: false,
		reason: "cancelled",
		message: CANCELLED,
	})
	assert.equal(fx.calls.remove, 1)
	assert.equal(fx.calls.interrupt, 0)
})

test("tracks realpath helper root while active and clears it after completion", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "bp-runner-root-"))
	try {
		const realDir = join(tmp, "real-project")
		const linkDir = join(tmp, "link-project")
		mkdirSync(realDir)
		symlinkSync(realDir, linkDir)

		let activeRoot: string | undefined
		let activeFlag = false
		const fx = fixture({
			directory: linkDir,
			wait: async (sessionID) => {
				activeFlag = runner.isHelper(sessionID)
				activeRoot = runner.rootOf(sessionID)
			},
		})
		const runner = createRunner(fx.ctx, () => {})

		const result = await runner.run("ses_1", "go", new AbortController().signal)
		assert.equal(result.ok, true)
		assert.equal(activeFlag, true)
		assert.equal(activeRoot, realpathSync(realDir))
		assert.equal(runner.isHelper("helper"), false)
		assert.equal(runner.rootOf("helper"), undefined)
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
})

test("retains helper root after ParseError or remove failure and clears it on dispose", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "bp-runner-retain-"))
	try {
		const realDir = join(tmp, "project")
		mkdirSync(realDir)
		const expectedRoot = realpathSync(realDir)

		const parseFx = fixture({ directory: realDir, reply: "(1) forgot the marked block." })
		const parseRunner = createRunner(parseFx.ctx, () => {})
		const parseResult = await parseRunner.run("ses_1", "go", new AbortController().signal)
		assert.equal(parseResult.ok, false)
		assert.equal(parseRunner.isHelper("helper"), true)
		assert.equal(parseRunner.rootOf("helper"), expectedRoot)
		await parseRunner.dispose()
		assert.equal(parseRunner.isHelper("helper"), false)
		assert.equal(parseRunner.rootOf("helper"), undefined)

		const removeFailFx = fixture({
			directory: realDir,
			remove: async () => {
				throw new Error("db locked")
			},
		})
		const removeFailRunner = createRunner(removeFailFx.ctx, () => {})
		const removeFailResult = await removeFailRunner.run("ses_1", "go", new AbortController().signal)
		assert.equal(removeFailResult.ok, true)
		if (removeFailResult.ok) assert.match(removeFailResult.cleanupWarning ?? "", /db locked/)
		assert.equal(removeFailRunner.isHelper("helper"), true)
		assert.equal(removeFailRunner.rootOf("helper"), expectedRoot)
		await removeFailRunner.dispose()
		assert.equal(removeFailRunner.isHelper("helper"), false)
		assert.equal(removeFailRunner.rootOf("helper"), undefined)
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
})
