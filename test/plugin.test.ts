import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { DEFAULT_HELPER_CONFIG } from "../src/config.ts"
import plugin, { type PluginContext, setupPlugin } from "../src/plugin.ts"
import { BetterPromptRpc } from "../src/rpc.ts"

const boot = (ctx: PluginContext) => setupPlugin(ctx, () => DEFAULT_HELPER_CONFIG)

type SessionInfo = Awaited<ReturnType<PluginContext["session"]["get"]>>
type SessionCreateInput = NonNullable<Parameters<PluginContext["session"]["create"]>[0]>
type ExecuteBeforeEvent = ToolHooks["execute.before"]

function sessionInfo(id: string, directory = "/repo"): SessionInfo {
	return {
		id,
		projectID: "proj_1",
		agent: "build",
		model: { providerID: "p", id: "m" },
		cost: 0,
		tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
		time: { created: 0, updated: 0 },
		location: { directory },
	}
}

function makeContextRequest(
	sessionID: string,
	instructionsText: string,
	tools: SessionContext["tools"] = {},
): SessionContext {
	return {
		sessionID: sessionID as SessionContext["sessionID"],
		agent: "build" as SessionContext["agent"],
		model: {
			providerID: "p" as SessionContext["model"]["providerID"],
			id: "m" as SessionContext["model"]["id"],
		},
		system: [
			{ type: "text", text: "base system prompt" },
			{
				type: "text",
				text: instructionsText,
				metadata: { experimental: { instructions: [{ key: "AGENTS.md", text: instructionsText }] } },
			},
		],
		messages: [],
		options: {},
		tools,
	}
}

const toolSchema = { description: "", input: {} as never }
const ALL_TOOLS: SessionContext["tools"] = {
	read: toolSchema,
	glob: toolSchema,
	list: toolSchema,
	grep: toolSchema,
	shell: toolSchema,
	webfetch: toolSchema,
	execute: toolSchema,
}

function makeToolEvent(sessionID: string, tool: string, input: unknown): ExecuteBeforeEvent {
	return {
		tool,
		codemode: false,
		sessionID: sessionID as ExecuteBeforeEvent["sessionID"],
		agent: "build" as ExecuteBeforeEvent["agent"],
		messageID: "msg_1" as ExecuteBeforeEvent["messageID"],
		id: "call_1" as ExecuteBeforeEvent["id"],
		input,
	}
}

function createHarness(options: {
	directory?: string
	reply?: string
	remove?: (sessionID: string) => Promise<void>
	onWait?: (helperSessionID: string) => Promise<void> | void
} = {}) {
	let rpcHandlers: RpcHandlers<typeof BetterPromptRpc> | undefined
	let contextHook: ((req: SessionContext) => Promise<void> | void) | undefined
	let toolHook: ((event: ExecuteBeforeEvent) => Promise<void> | void) | undefined
	const emitted: Array<{ event: string; data: unknown }> = []
	let rpcDisposed = 0
	let contextHookDisposed = 0
	let toolHookDisposed = 0
	let lastPromptText = ""
	const createdModels: Array<SessionCreateInput["model"]> = []
	let helperSystemAfterHook: SessionContext["system"] | undefined
	let helperToolsAfterHook: SessionContext["tools"] | undefined

	const ctx: PluginContext = {
		rpc: {
			register: async (definition, handlers) => {
				assert.equal(definition, BetterPromptRpc)
				rpcHandlers = handlers as unknown as RpcHandlers<typeof BetterPromptRpc>
				return {
					events: {
						emit: async (...args) => {
							emitted.push({ event: String(args[0]), data: args[1] })
						},
					},
					dispose: async () => {
						rpcDisposed++
					},
				}
			},
		},
		session: {
			hook: async (name, callback) => {
				assert.equal(name, "context")
				contextHook = callback as unknown as (req: SessionContext) => Promise<void> | void
				return {
					dispose: async () => {
						contextHookDisposed++
					},
				}
			},
			context: async (input) => {
				if (input.sessionID !== "helper_1") {
					return [{ type: "user", id: "msg_u1", time: { created: 0 }, text: "fix docs" }]
				}
				const match = lastPromptText.match(/<(improved-prompt-[^>]+)>/)
				const tag = match ? match[1]! : "improved-prompt"
				const text = options.reply ?? `<${tag}>\nImproved.\n</${tag}>`
				return [
					{
						type: "assistant",
						id: "msg_a1",
						agent: "build",
						model: { providerID: "p", id: "m" },
						time: { created: 0 },
						content: [{ type: "text", text }],
					},
				]
			},
			get: async () => sessionInfo("ses_parent", options.directory),
			create: async (input) => {
				createdModels.push(input?.model)
				return sessionInfo("helper_1", options.directory)
			},
			prompt: async (input) => {
				lastPromptText = input.text ?? ""
				const req = makeContextRequest(input.sessionID, "AGENTS.md injected payload", { ...ALL_TOOLS })
				await contextHook?.(req)
				helperSystemAfterHook = req.system
				helperToolsAfterHook = req.tools
				return {
					id: "msg_p1",
					sessionID: input.sessionID,
					time: { created: 0 },
					type: "user",
					payload: { text: input.text ?? "" },
					delivery: "steer",
				}
			},
			wait: async (input) => {
				await options.onWait?.(input.sessionID)
			},
			interrupt: async () => ({ interrupted: true }),
			remove: async (input) => {
				await options.remove?.(input.sessionID)
			},
		},
		tool: {
			hook: async (name, callback) => {
				assert.equal(name, "execute.before")
				toolHook = callback as unknown as (event: ExecuteBeforeEvent) => Promise<void> | void
				return {
					dispose: async () => {
						toolHookDisposed++
					},
				}
			},
		},
	}

	const callContext = {
		signal: new AbortController().signal,
		error: (() => {
			throw new Error("unexpected rpc error factory call")
		}) as Parameters<RpcHandlers<typeof BetterPromptRpc>["start"]>[1]["error"],
	}

	return {
		ctx,
		callContext,
		emitted,
		get rpcHandlers() {
			return rpcHandlers
		},
		get contextHook() {
			return contextHook
		},
		get toolHook() {
			return toolHook
		},
		get helperSystemAfterHook() {
			return helperSystemAfterHook
		},
		get helperToolsAfterHook() {
			return helperToolsAfterHook
		},
		get createdModels() {
			return createdModels
		},
		get disposed() {
			return { rpc: rpcDisposed, context: contextHookDisposed, tool: toolHookDisposed }
		},
	}
}

type Harness = ReturnType<typeof createHarness>

function deferred() {
	let resolve: () => void = () => {}
	const promise = new Promise<void>((next) => {
		resolve = next
	})
	return { promise, resolve }
}

// Waits for a started run to finish. The result stays stored until `ack`, so later polls still see it.
async function waitForDone(h: Harness, sessionID = "ses_parent") {
	for (let attempt = 0; attempt < 200; attempt++) {
		const polled = await h.rpcHandlers!.poll({ sessionID }, h.callContext)
		if (polled.state === "done") return polled
		if (polled.state === "gone") break
		await new Promise((resolve) => setTimeout(resolve, 5))
	}
	throw new Error(`run did not finish for ${sessionID}`)
}

async function finishedRun(h: Harness, sessionID = "ses_parent", prompt = "deepen") {
	const started = await h.rpcHandlers!.start({ sessionID, prompt }, h.callContext)
	assert.equal(started.started, true)
	return waitForDone(h, sessionID)
}

test("registers BetterPromptRpc, hooks, strips helper instructions, and cleans up on dispose", async () => {
	assert.equal(plugin.id, "better-prompt")
	assert.equal(typeof plugin.setup, "function")

	const h = createHarness()
	const cleanup = await boot(h.ctx)
	assert.ok(h.rpcHandlers)
	assert.ok(h.contextHook, "expected plugin to register session context hook")
	assert.ok(h.toolHook, "expected plugin to register tool execute.before hook")

	// Non-helper sessions must keep their instructions untouched
	const parentReq = makeContextRequest("ses_parent", "AGENTS.md")
	await h.contextHook(parentReq)
	assert.equal(parentReq.system.length, 2)

	const result = await finishedRun(h)
	assert.deepEqual(result.result, { ok: true, improved: "Improved.", helperSessionID: "helper_1" })
	assert.deepEqual(h.emitted, [
		{ event: "started", data: { sessionID: "ses_parent", helperSessionID: "helper_1" } },
		{ event: "finished", data: { sessionID: "ses_parent", runID: result.runID } },
	])
	assert.deepEqual(h.helperSystemAfterHook, [{ type: "text", text: "base system prompt" }])

	// Cancelling a finished result dismisses the waiting review and reports that something was cancelled.
	assert.deepEqual(await h.rpcHandlers.cancel({ sessionID: "ses_parent" }, h.callContext), { cancelled: true })
	assert.deepEqual(await h.rpcHandlers.poll({ sessionID: "ses_parent" }, h.callContext), { state: "gone" })

	await cleanup()
	assert.deepEqual(h.disposed, { rpc: 1, context: 1, tool: 1 })
})

test("start returns before the helper finishes, and poll keeps the result until it is acknowledged", async () => {
	let release: () => void = () => {}
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const h = createHarness({ onWait: () => gate })
	const cleanup = await boot(h.ctx)

	const started = await h.rpcHandlers!.start({ sessionID: "ses_parent", prompt: "deepen" }, h.callContext)
	assert.equal(started.started, true)
	assert.equal(typeof started.runID, "string")
	assert.ok(started.startedAt! > 0)
	const busy = await h.rpcHandlers!.start({ sessionID: "ses_parent", prompt: "deepen" }, h.callContext)
	assert.equal(busy.started, false)
	const running = await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext)
	assert.equal(running.state, "running")
	assert.deepEqual(running, { state: "running", startedAt: started.startedAt })

	release()
	let done: { state: string; runID?: string; result?: unknown } | undefined
	for (let attempt = 0; attempt < 100; attempt++) {
		const polled = await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext)
		if (polled.state === "done") {
			done = polled
			break
		}
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	assert.deepEqual(done && { state: done.state, result: done.result }, {
		state: "done",
		result: { ok: true, improved: "Improved.", helperSessionID: "helper_1" },
	})
	assert.ok(done?.runID)

	// A reloaded surface polls the same result again instead of losing it.
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), done)
	// A stale acknowledgement must not delete the current result.
	assert.deepEqual(
		await h.rpcHandlers!.ack({ sessionID: "ses_parent", runID: "stale" }, h.callContext),
		{ acknowledged: false },
	)
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), done)
	assert.deepEqual(await h.rpcHandlers!.ack({ sessionID: "ses_parent", runID: done!.runID! }, h.callContext), {
		acknowledged: true,
	})
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), { state: "gone" })

	await cleanup()
})

test("keeps a started run when the surface that requested it disconnects", async () => {
	let release: () => void = () => {}
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const h = createHarness({ onWait: () => gate })
	const cleanup = await boot(h.ctx)
	const surface = new AbortController()

	const started = await h.rpcHandlers!.start({ sessionID: "ses_parent", prompt: "deepen" }, {
		...h.callContext,
		signal: surface.signal,
	})
	assert.equal(started.started, true)
	// Closing the terminal aborts its request, but a detached run must continue on the server.
	surface.abort()
	release()

	let done: { state: string; result?: unknown } | undefined
	for (let attempt = 0; attempt < 100; attempt++) {
		const polled = await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext)
		if (polled.state === "done") {
			done = polled
			break
		}
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	assert.deepEqual(done?.result, { ok: true, improved: "Improved.", helperSessionID: "helper_1" })
	await cleanup()
})

test("cancel leaves no result behind for a reloaded surface", async () => {
	const h = createHarness({ onWait: () => new Promise(() => {}) })
	const cleanup = await boot(h.ctx)

	const started = await h.rpcHandlers!.start({ sessionID: "ses_parent", prompt: "deepen" }, h.callContext)
	assert.equal(started.started, true)
	assert.deepEqual(await h.rpcHandlers!.cancel({ sessionID: "ses_parent" }, h.callContext), { cancelled: true })
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), { state: "gone" })
	assert.deepEqual(h.emitted, [
		{ event: "finished", data: { sessionID: "ses_parent", runID: started.runID } },
	])

	await cleanup()
})

test("active reports running runs and unacknowledged results, then forgets acknowledged ones", async () => {
	const gate = deferred()
	const h = createHarness({ onWait: () => gate.promise })
	const cleanup = await boot(h.ctx)

	const started = await h.rpcHandlers!.start({ sessionID: "ses_parent", prompt: "deepen" }, h.callContext)
	assert.equal(started.started, true)
	assert.deepEqual(await h.rpcHandlers!.active({}, h.callContext), {
		sessions: [
			{ sessionID: "ses_parent", runID: started.runID, startedAt: started.startedAt, state: "running" },
		],
	})

	gate.resolve()
	const done = await waitForDone(h)
	assert.deepEqual(await h.rpcHandlers!.active({}, h.callContext), {
		sessions: [{ sessionID: "ses_parent", runID: done.runID, startedAt: done.startedAt, state: "done" }],
	})

	assert.deepEqual(await h.rpcHandlers!.ack({ sessionID: "ses_parent", runID: done.runID }, h.callContext), {
		acknowledged: true,
	})
	assert.deepEqual(await h.rpcHandlers!.active({}, h.callContext), { sessions: [] })

	await cleanup()
})

test("cancel removes an active run from poll before the runner finishes cleanup", async () => {
	const entered = deferred()
	const removeGate = deferred()
	const h = createHarness({
		onWait: () => {
			entered.resolve()
			return new Promise(() => {})
		},
		remove: async () => {
			await removeGate.promise
		},
	})
	const cleanup = await boot(h.ctx)

	const started = await h.rpcHandlers!.start({ sessionID: "ses_parent", prompt: "deepen" }, h.callContext)
	assert.equal(started.started, true)
	await entered.promise

	const cancelling = h.rpcHandlers!.cancel({ sessionID: "ses_parent" }, h.callContext)
	// `poll` must not observe a run that is already being cancelled, even before interrupt/remove returns.
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), { state: "gone" })
	assert.deepEqual(await h.rpcHandlers!.active({}, h.callContext), { sessions: [] })

	removeGate.resolve()
	assert.deepEqual(await cancelling, { cancelled: true })
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), { state: "gone" })
	// The late completion must not store a cancelled result or emit a second finished event.
	assert.deepEqual(h.emitted, [
		{ event: "started", data: { sessionID: "ses_parent", helperSessionID: "helper_1" } },
		{ event: "finished", data: { sessionID: "ses_parent", runID: started.runID } },
	])

	await cleanup()
})

test("cancel dismisses a finished review and reports it as cancelled", async () => {
	const h = createHarness()
	const cleanup = await boot(h.ctx)

	const done = await finishedRun(h)
	const eventsBeforeCancel = [...h.emitted]
	assert.deepEqual(await h.rpcHandlers!.cancel({ sessionID: "ses_parent" }, h.callContext), { cancelled: true })
	assert.deepEqual(await h.rpcHandlers!.poll({ sessionID: "ses_parent" }, h.callContext), { state: "gone" })
	// Dismissing an already-finished review does not fire a second finished event.
	assert.deepEqual(h.emitted, eventsBeforeCancel)
	assert.deepEqual(await h.rpcHandlers!.active({}, h.callContext), { sessions: [] })
	assert.ok(done.runID)

	await cleanup()
})

test("reads the helper model from OPENCODE_CONFIG_DIR through the default loader", async () => {
	const dir = mkdtempSync(join(tmpdir(), "bp-plugin-config-"))
	const previous = process.env.OPENCODE_CONFIG_DIR
	try {
		writeFileSync(join(dir, "better-prompt-config.json"), '{"model":"cfg/model","variant":"low","timeout":5}')
		process.env.OPENCODE_CONFIG_DIR = dir
		const h = createHarness()
		const cleanup = await setupPlugin(h.ctx)

		const result = await finishedRun(h)
		assert.equal(result.result.ok, true)
		assert.deepEqual(h.createdModels, [{ providerID: "cfg", id: "model", variant: "low" }])

		await cleanup()
	} finally {
		if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
		else process.env.OPENCODE_CONFIG_DIR = previous
		rmSync(dir, { recursive: true, force: true })
	}
})

test("filters helper requests down to read, glob, grep and list while leaving the parent unfiltered", async () => {
	const h = createHarness()
	const cleanup = await boot(h.ctx)
	assert.ok(h.contextHook)

	const result = await finishedRun(h)
	assert.equal(result.result.ok, true)
	assert.deepEqual(Object.keys(h.helperToolsAfterHook!).sort(), ["glob", "grep", "list", "read"])

	const parentReq = makeContextRequest("ses_parent", "AGENTS.md", { ...ALL_TOOLS })
	await h.contextHook(parentReq)
	assert.deepEqual(Object.keys(parentReq.tools).sort(), ["execute", "glob", "grep", "list", "read", "shell", "webfetch"])

	await cleanup()
})

test("guards helper realpaths and grep visibility while leaving non-helper sessions unaffected", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "bp-guard-"))
	try {
		const outside = join(tmp, "outside")
		// A hidden ancestor above the project root must not make every absolute path look hidden. A `.git` ancestor
		// must not make every file named `config` look like a credential file either.
		const project = join(tmp, ".hidden-parent", ".git", "project")
		const projectLink = join(tmp, "project-link")
		mkdirSync(outside)
		mkdirSync(join(project, "src"), { recursive: true })
		mkdirSync(join(project, ".secret"))
		mkdirSync(join(project, ".git"))
		mkdirSync(join(project, ".github", "workflows"), { recursive: true })
		writeFileSync(join(outside, "secret.txt"), "OUTSIDE_SECRET_MARKER")
		writeFileSync(join(project, "src", "app.ts"), "export const ok = true\n")
		writeFileSync(join(project, ".secret", "creds.json"), "TOKEN=hidden\n")
		writeFileSync(join(project, ".npmrc"), "TOKEN=npm\n")
		writeFileSync(join(project, ".netrc"), "machine example.invalid password netrc\n")
		writeFileSync(join(project, ".pypirc"), "[pypi]\npassword = pypi\n")
		writeFileSync(join(project, ".git-credentials"), "https://user:token@example.invalid\n")
		writeFileSync(join(project, ".git", "config"), "[remote]\nurl = https://user:token@example.invalid\n")
		writeFileSync(join(project, ".github", "workflows", "ci.yml"), "on: push\n")
		writeFileSync(join(project, ".eslintrc.json"), "{}\n")
		writeFileSync(join(project, ".gitignore"), "node_modules/\n")
		writeFileSync(join(project, "config"), "not a credential file\n")
		writeFileSync(join(project, "secrets.txt"), "FAKE_STAGING=5678\n")
		writeFileSync(join(project, ".env"), "FAKE_TOKEN=1234")
		writeFileSync(join(project, ".env.local"), "FAKE_LOCAL=5678")
		writeFileSync(join(project, ".envrc"), "export FAKE_DIRENV=9999")
		writeFileSync(join(project, ".env-prod"), "FAKE_PROD=0000")
		writeFileSync(join(project, ".env.example"), "PORT=3000")
		// A `.env*` name pointing at an in-repo non-env file must still be refused by its lexical name.
		symlinkSync(join(project, "secrets.txt"), join(project, ".env.staging"))
		symlinkSync(join(outside, "secret.txt"), join(project, "ext-file-link"))
		symlinkSync(outside, join(project, "ext-dir-link"))
		symlinkSync(join(project, ".env"), join(project, "notes.txt"))
		symlinkSync(join(project, ".env.local"), join(project, "local-alias.txt"))
		symlinkSync(join(project, ".envrc"), join(project, "direnv-alias.txt"))
		symlinkSync(join(project, ".env.example"), join(project, "sample.txt"))
		symlinkSync(join(project, ".secret"), join(project, "visible-dir"))
		symlinkSync(join(project, ".npmrc"), join(project, "npmrc-alias.txt"))
		symlinkSync(join(project, "src"), join(project, "src-link"))
		symlinkSync(project, projectLink)

		let checked = false
		const h = createHarness({
			directory: projectLink,
			onWait: async (helperID) => {
				const hook = h.toolHook
				assert.ok(hook)

				const allow = async (sessionID: string, tool: string, input: unknown) => {
					await assert.doesNotReject(async () => {
						await hook(makeToolEvent(sessionID, tool, input))
					}, `expected ${sessionID} ${tool} ${JSON.stringify(input)} to be allowed`)
				}
				const deny = async (sessionID: string, tool: string, input: unknown, pattern: RegExp) => {
					await assert.rejects(
						async () => {
							await hook(makeToolEvent(sessionID, tool, input))
						},
						pattern,
						`expected ${sessionID} ${tool} ${JSON.stringify(input)} to be rejected`,
					)
				}

				// Allowed helper calls
				await allow(helperID, "read", { path: join(project, "src", "app.ts") })
				await allow(helperID, "read", { filePath: "./src/app.ts" })
				await allow(helperID, "read", { path: "src/app.ts" })
				await allow(helperID, "read", { path: ".env.example" })
				await allow(helperID, "read", { path: "sample.txt" })
				await allow(helperID, "read", { path: ".github/workflows/ci.yml" })
				await allow(helperID, "read", { path: ".eslintrc.json" })
				await allow(helperID, "read", { path: ".gitignore" })
				// A `.git` segment above the project root is not a credential path.
				await allow(helperID, "read", { path: "config" })
				await allow(helperID, "read", { path: "missing.txt" })
				await allow(helperID, "read", { path: "src/does-not-exist.ts" })
				await allow(helperID, "glob", { path: "src", pattern: "**/*.ts" })
				await allow(helperID, "list", { path: "src" })
				await allow(helperID, "todo", { path: join(outside, "secret.txt") })
				await allow(helperID, "grep", { path: "src", pattern: "export" })
				await allow(helperID, "grep", { path: "src-link", pattern: "export" })
				// Hidden ancestors above the project root must not reject a visible absolute path.
				await allow(helperID, "grep", { path: join(project, "src"), pattern: "export" })
				// A space before a wildcard is part of a filename, not whitespace padding on a helper path.
				await allow(helperID, "glob", { pattern: "my *.txt" })

				// Grep always gets the dotfile exclusion, even when the model asks for its own include.
				const grepEvent = makeToolEvent(helperID, "grep", { path: "src", pattern: "export" })
				await hook(grepEvent)
				assert.equal((grepEvent.input as Record<string, unknown>).include, "!.*")
				const narrowedGrep = makeToolEvent(helperID, "grep", { path: "src", pattern: "export", include: "*.ts" })
				await hook(narrowedGrep)
				assert.equal((narrowedGrep.input as Record<string, unknown>).include, "!.*")
				const parentGrep = makeToolEvent("ses_parent", "grep", { path: ".env", pattern: "SECRET" })
				await hook(parentGrep)
				assert.equal((parentGrep.input as Record<string, unknown>).include, undefined)

				// Rejected helper calls: outside paths, symlink escapes, .env* aliases, ../ escapes, bad glob patterns
				await deny(helperID, "read", { path: join(outside, "secret.txt") }, /outside project root/)
				await deny(helperID, "read", { path: "ext-file-link" }, /outside project root/)
				await deny(helperID, "read", { filePath: join(projectLink, "ext-file-link") }, /outside project root/)
				await deny(helperID, "read", { path: "ext-dir-link/secret.txt" }, /outside project root/)
				await deny(helperID, "read", { path: "ext-dir-link/missing.txt" }, /outside project root/)
				await deny(helperID, "read", { path: "../outside/secret.txt" }, /outside project root/)
				await deny(helperID, "read", { path: " src/app.ts" }, /leading or trailing whitespace/)
				await deny(helperID, "read", { path: "src/app.ts " }, /leading or trailing whitespace/)
				await deny(helperID, "read", { filePath: "   " }, /leading or trailing whitespace/)
				await deny(helperID, "grep", { path: "   ", pattern: "TOKEN" }, /leading or trailing whitespace/)
				await deny(helperID, "read", { path: "src/../../outside/secret.txt" }, /outside project root/)
				await deny(helperID, "read", { path: "notes.txt" }, /secret env file/)
				await deny(helperID, "read", { path: "local-alias.txt" }, /secret env file/)
				await deny(helperID, "read", { path: ".env" }, /secret env file/)
				await deny(helperID, "read", { path: ".env.local" }, /secret env file/)
				await deny(helperID, "read", { path: ".envrc" }, /secret env file/)
				await deny(helperID, "read", { path: "direnv-alias.txt" }, /secret env file/)
				await deny(helperID, "read", { path: ".env-prod" }, /secret env file/)
				await deny(helperID, "read", { path: ".env_local" }, /secret env file/)
				await deny(helperID, "read", { path: ".env.staging" }, /secret env file/)
				await deny(helperID, "read", { path: ".npmrc" }, /secret credential file/)
				await deny(helperID, "read", { path: "npmrc-alias.txt" }, /secret credential file/)
				await deny(helperID, "read", { path: ".netrc" }, /secret credential file/)
				await deny(helperID, "read", { path: ".pypirc" }, /secret credential file/)
				await deny(helperID, "read", { path: ".git-credentials" }, /secret credential file/)
				await deny(helperID, "read", { path: ".git/config" }, /secret credential file/)
				await deny(helperID, "glob", { path: ".git", pattern: "config" }, /secret credential file/)
				await deny(helperID, "read", { path: "~/.env" }, /shell-expanded prefix/)
				await deny(helperID, "read", { path: "$HOME/.env" }, /shell-expanded prefix/)
				await deny(helperID, "list", { path: "ext-dir-link" }, /outside project root/)
				await deny(helperID, "glob", { path: "ext-dir-link", pattern: "**/*" }, /outside project root/)
				await deny(helperID, "grep", { path: "../outside", pattern: "SECRET" }, /outside project root/)
				await deny(helperID, "grep", { path: ".env", pattern: "SECRET" }, /must not be hidden/)
				await deny(helperID, "grep", { path: ".npmrc", pattern: "TOKEN" }, /must not be hidden/)
				await deny(helperID, "grep", { path: "src/.env", pattern: "SECRET" }, /must not be hidden/)
				await deny(helperID, "grep", { path: ".github", pattern: "on" }, /must not be hidden/)
				// Visible symlinks must not launder a hidden directory or file.
				await deny(helperID, "grep", { path: "visible-dir", pattern: "TOKEN" }, /must not be hidden/)
				await deny(helperID, "grep", { path: "visible-dir/creds.json", pattern: "TOKEN" }, /must not be hidden/)
				await deny(helperID, "grep", { path: "visible-dir/missing.txt", pattern: "TOKEN" }, /must not be hidden/)
				await deny(helperID, "grep", { path: "npmrc-alias.txt", pattern: "TOKEN" }, /must not be hidden/)
				await deny(helperID, "glob", { pattern: "/etc/*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "../outside/*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "src/../../outside/*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "{..,src}/*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "~/.env*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "$HOME/*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "${HOME}/**/*" }, /stay within the project root/)
				await deny(helperID, "glob", { pattern: "ext-dir-link/**/*" }, /outside project root/)

				// Non-helper (parent) session must remain completely unaffected
				await allow("ses_parent", "read", { path: join(outside, "secret.txt") })
				await allow("ses_parent", "read", { path: "ext-file-link" })
				await allow("ses_parent", "read", { path: "notes.txt" })
				await allow("ses_parent", "read", { path: ".env" })
				await allow("ses_parent", "glob", { pattern: "../outside/*" })
				await allow("ses_parent", "glob", { pattern: "/etc/*" })
				await allow("ses_parent", "list", { path: "ext-dir-link" })
				await allow("ses_parent", "grep", { path: "npmrc-alias.txt", pattern: "TOKEN" })

				checked = true
			},
		})

		const cleanup = await boot(h.ctx)
		const result = await finishedRun(h)
		assert.equal(result.result.ok, true)
		assert.equal(checked, true)
		await cleanup()
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
})

test("keeps context and tool guards active for retained helpers after ParseError or remove failure until dispose", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "bp-retain-guard-"))
	try {
		const outside = join(tmp, "outside")
		const project = join(tmp, "project")
		mkdirSync(outside)
		mkdirSync(project)
		writeFileSync(join(outside, "secret.txt"), "OUTSIDE_SECRET_MARKER")
		symlinkSync(join(outside, "secret.txt"), join(project, "ext-file-link"))

		// Case 1: ParseError retains helper session; hooks must remain active after run() finishes
		const parseHarness = createHarness({ directory: project, reply: "(1) forgot marked prompt block." })
		const parseCleanup = await boot(parseHarness.ctx)
		const parseResult = await finishedRun(parseHarness)
		assert.equal(parseResult.result.ok, false)

		await assert.rejects(
			async () => {
				await parseHarness.toolHook!(makeToolEvent("helper_1", "read", { path: "ext-file-link" }))
			},
			/outside project root/,
			"retained helper after ParseError must still be realpath-guarded",
		)
		const retainedCtxReq = makeContextRequest("helper_1", "AGENTS.md")
		await parseHarness.contextHook!(retainedCtxReq)
		assert.equal(retainedCtxReq.system.length, 1, "retained helper after ParseError must still be context-stripped")

		await parseCleanup()
		await assert.doesNotReject(async () => {
			await parseHarness.toolHook!(makeToolEvent("helper_1", "read", { path: "ext-file-link" }))
		})

		// Case 2: cleanupWarning (remove failure) also retains guard until dispose
		const warnHarness = createHarness({
			directory: project,
			remove: async () => {
				throw new Error("db locked")
			},
		})
		const warnCleanup = await boot(warnHarness.ctx)
		const warnResult = await finishedRun(warnHarness)
		assert.equal(warnResult.result.ok, true)
		await assert.rejects(
			async () => {
				await warnHarness.toolHook!(makeToolEvent("helper_1", "read", { path: "ext-file-link" }))
			},
			/outside project root/,
			"helper retained after remove failure must still be realpath-guarded",
		)
		await warnCleanup()
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
})
