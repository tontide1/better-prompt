import assert from "node:assert/strict"
import test from "node:test"
import { PLUGIN_READY_ATTEMPTS, PLUGIN_READY_DELAY_MS, runWhenReady } from "../src/shared/plugin-ready.ts"

const MARKED: Awaited<ReturnType<typeof runWhenReady>> = { ok: true, improved: "Do it.", helperSessionID: "helper" }
const unavailable = { type: "rpc.unavailable", message: "RPC is unavailable: better-prompt" }
const noWait = async () => {}

test("returns the first result without waiting", async () => {
	let calls = 0
	const result = await runWhenReady(async () => {
		calls++
		return MARKED
	}, new AbortController().signal, noWait)
	assert.deepEqual(result, MARKED)
	assert.equal(calls, 1)
})

test("retries while the plugin is unavailable", async () => {
	let calls = 0
	const delays: number[] = []
	const result = await runWhenReady(
		async () => {
			calls++
			if (calls < 3) throw unavailable
			return MARKED
		},
		new AbortController().signal,
		async (ms) => {
			delays.push(ms)
		},
	)
	assert.deepEqual(result, MARKED)
	assert.equal(calls, 3)
	assert.deepEqual(delays, [PLUGIN_READY_DELAY_MS, PLUGIN_READY_DELAY_MS])
})

test("rethrows any other failure immediately", async () => {
	let calls = 0
	await assert.rejects(
		runWhenReady(async () => {
			calls++
			throw { type: "rpc.invalid_input", message: "Expected object" }
		}, new AbortController().signal, noWait),
		{ type: "rpc.invalid_input" },
	)
	assert.equal(calls, 1)
})

test("gives up after the attempt budget", async () => {
	let calls = 0
	await assert.rejects(
		runWhenReady(async () => {
			calls++
			throw unavailable
		}, new AbortController().signal, noWait),
		unavailable,
	)
	assert.equal(calls, PLUGIN_READY_ATTEMPTS)
})

test("stops retrying when the signal is already aborted", async () => {
	const controller = new AbortController()
	controller.abort()
	let calls = 0
	await assert.rejects(
		runWhenReady(async () => {
			calls++
			throw unavailable
		}, controller.signal, noWait),
		unavailable,
	)
	assert.equal(calls, 1)
})

test("retries generic RPC calls such as cancel while the plugin is unavailable", async () => {
	let calls = 0
	const result = await runWhenReady(
		async () => {
			calls++
			if (calls === 1) throw unavailable
			return { cancelled: false }
		},
		new AbortController().signal,
		noWait,
	)
	assert.deepEqual(result, { cancelled: false })
	assert.equal(calls, 2)
})

test("stops retrying when the signal aborts during the wait", async () => {
	const controller = new AbortController()
	let calls = 0
	await assert.rejects(
		runWhenReady(async () => {
			calls++
			throw unavailable
		}, controller.signal, async () => {
			controller.abort()
		}),
		unavailable,
	)
	assert.equal(calls, 1)
})

test("aborts the default retry delay immediately instead of waiting for its timer", { timeout: 1000 }, async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	const controller = new AbortController()
	let calls = 0
	const pending = runWhenReady(async () => {
		calls++
		throw unavailable
	}, controller.signal)
	// Let the first failure reach the delay before aborting it.
	for (let i = 0; i < 5; i++) await Promise.resolve()
	controller.abort()
	await assert.rejects(pending, unavailable)
	assert.equal(calls, 1)
	// The timer was cleared: advancing past the delay cannot schedule another attempt.
	t.mock.timers.tick(PLUGIN_READY_DELAY_MS)
	assert.equal(calls, 1)
})
