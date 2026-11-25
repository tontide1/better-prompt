import assert from "node:assert/strict"
import test from "node:test"
import type { Context } from "@opencode/plugin/promise/plugin"
import { createRunner, HELPER_TIMEOUT_MS } from "../src/runner.ts"

const MARKED = "<improved-prompt>\nDo it.\n</improved-prompt>"

interface FixtureOptions {
	reply?: string
	replyError?: unknown
	parent?: unknown[]
	wait?: (signal: AbortSignal) => Promise<void>
	onHelperContext?: (signal: AbortSignal) => void
	getError?: unknown
}

function fixture(options: FixtureOptions = {}) {
	const calls = { create: 0, prompt: 0, remove: 0, interrupt: 0, wait: 0 }
	const parent = options.parent ?? [{ type: "user", text: "fix the docs" }]
	const reply = options.reply ?? MARKED
	const wait = options.wait ?? (async () => {})

	const messages = (sessionID: string) => {
		if (sessionID !== "helper") return parent
		if (options.replyError !== undefined) {
			return [{ type: "assistant", content: [{ type: "text", text: "partial" }], error: options.replyError }]
		}
		return [{ type: "assistant", content: [{ type: "text", text: reply }] }]
	}

	const ctx = {
		session: {
			context: async (input: { sessionID: string }, request: { signal: AbortSignal }) => {
				if (input.sessionID === "helper") options.onHelperContext?.(request.signal)
				return messages(input.sessionID)
			},
			get: async () => {
				if (options.getError !== undefined) throw options.getError
				return { agent: "build", model: { providerID: "p", modelID: "m" }, location: { directory: "/repo" } }
			},
			create: async () => {
				calls.create++
				return { id: "helper" }
			},
			prompt: async () => {
				calls.prompt++
			},
			wait: async (_input: { sessionID: string }, request: { signal: AbortSignal }) => {
				calls.wait++
				return wait(request.signal)
			},
			interrupt: async () => {
				calls.interrupt++
			},
			remove: async () => {
				calls.remove++
			},
		},
	} as unknown as Context

	return { ctx, calls }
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
		message: "/better-prompt is already running; /better-prompt-cancel stops it.",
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
		message: "/better-prompt was cancelled; nothing was sent.",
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
		message: "/better-prompt was cancelled; nothing was sent.",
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
		message: "/better-prompt was cancelled; nothing was sent.",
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
	assert.match(result.message, /no <improved-prompt> … <\/improved-prompt> block/)
	assert.match(result.message, /session helper/)
	assert.equal(fx.calls.remove, 0)
})

test("removes the helper session when the reply is empty", async () => {
	const fx = fixture({ reply: "" })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, { ok: false, reason: "failed", message: "The helper finished without replying." })
	assert.equal(fx.calls.remove, 1)
})

test("formats a non-Error failure thrown by the session interface", async () => {
	const fx = fixture({ getError: { type: "session.failed", message: "disk full" } })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.deepEqual(result, { ok: false, reason: "failed", message: "disk full" })
	assert.equal(fx.calls.create, 0)
})

test("reports a failed model call and removes the helper session", async () => {
	const fx = fixture({ replyError: { message: "boom" } })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "go", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.equal(result.message, "The helper's model call failed: boom")
	assert.equal(fx.calls.remove, 1)
})

test("refuses to run without a prompt or conversation", async () => {
	const fx = fixture({ parent: [] })
	const runner = createRunner(fx.ctx, () => {})

	const result = await runner.run("ses_1", "", new AbortController().signal)

	assert.equal(result.ok, false)
	if (result.ok) return
	assert.match(result.message, /has no task to deepen yet/)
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
	assert.match(result.message, /timed out after 20 minutes/)
	assert.equal(fx.calls.interrupt, 1)
	assert.equal(fx.calls.remove, 1)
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
		message: "/better-prompt was cancelled; nothing was sent.",
	})
	assert.equal(fx.calls.remove, 1)
})
