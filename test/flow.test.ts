import assert from "node:assert/strict"
import test from "node:test"
import { createFlow, type FlowDeps, type FlowReviewInput, type FlowSession } from "../src/client/flow.ts"
import {
	BUSY,
	CANCELLED,
	LOST_CONNECTION,
	MISSING_PROMPT,
	NO_SESSION,
	NOTHING_TO_CANCEL,
	RESULT_GONE,
	SERVER_UNAVAILABLE,
	cancelFailure,
	unexpectedFailure,
} from "../src/shared/messages.ts"
import type { PollResult, StartResult } from "../src/shared/rpc.ts"

const DONE: PollResult = {
	state: "done",
	runID: "run_1",
	startedAt: 1000,
	result: { ok: true, improved: "improved", helperSessionID: "ses_helper" },
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

function harness(overrides: Partial<FlowDeps> = {}, { autoNotify = true }: { autoNotify?: boolean } = {}) {
	const toasts: Array<{ variant: string; message: string; kind?: string }> = []
	const calls = {
		started: [] as Array<{ id: string; key?: string; serverID?: string; at: number }>,
		finished: [] as string[],
		cleared: [] as string[],
	}
	const acks: Array<{ sessionID: string; runID: string; key?: string; serverID?: string }> = []
	let session: FlowSession | undefined = { id: "ses_1", label: "project" }
	let lastPrompt = "improved"
	const baseStart: FlowDeps["start"] =
		overrides.start ??
		(async (input) => {
			lastPrompt = `improved: ${input.prompt}`
			return { started: true, runID: "run_1", startedAt: 1000 }
		})
	let flow!: ReturnType<typeof createFlow>
	const deps: FlowDeps = {
		currentSession: () => session,
		poll: async () => ({
			state: "done",
			runID: "run_1",
			startedAt: 1000,
			result: { ok: true, improved: lastPrompt, helperSessionID: "ses_helper" },
		}),
		ack: async (input) => {
			acks.push(input)
			return { acknowledged: true }
		},
		cancel: async () => ({ cancelled: true }),
		send: async () => {},
		review: async (input) => {
			await input.send(input.improved)
			return "sent"
		},
		toast: (variant, message, kind) => toasts.push({ variant, message, ...(kind ? { kind } : {}) }),
		started: (session, at) =>
			calls.started.push({
				id: session.id,
				...(session.key ? { key: session.key } : {}),
				...(session.serverID ? { serverID: session.serverID } : {}),
				at,
			}),
		finished: (session) => calls.finished.push(session.id),
		cleared: (session) => calls.cleared.push(session.id),
		...overrides,
		start: async (input, options) => {
			const result = await baseStart(input, options)
			// Simulate the server's pushed `finished` event so tests unrelated to fallback timers do not sleep 1 s.
			if (autoNotify && result.started) queueMicrotask(() => flow.notify(input.sessionID))
			return result
		},
	}
	flow = createFlow(deps)
	return {
		flow,
		toasts,
		acks,
		calls,
		setSession: (next: FlowSession | undefined) => {
			session = next
		},
	}
}

test("runs the helper, reviews, and sends the edited prompt", async () => {
	const sent: Array<{ sessionID: string; text: string }> = []
	const reviews: FlowReviewInput[] = []
	const h = harness({
		send: async (input) => {
			sent.push(input)
		},
		review: async (input) => {
			reviews.push(input)
			await input.send("edited prompt")
			return "sent"
		},
	})

	await h.flow.start("  hello  ")

	assert.equal(reviews.length, 1)
	assert.equal(reviews[0]?.improved, "improved: hello")
	assert.equal(reviews[0]?.runID, "run_1")
	assert.equal(reviews[0]?.sessionLabel, "project")
	assert.deepEqual(sent, [{ sessionID: "ses_1", text: "edited prompt" }])
	assert.deepEqual(
		h.calls.started.map((call) => call.id),
		["ses_1"],
	)
	assert.ok((h.calls.started[0]?.at ?? 0) > 0)
	assert.deepEqual(h.calls.finished, ["ses_1"])
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(h.acks, [{ sessionID: "ses_1", runID: "run_1" }])
	assert.deepEqual(h.toasts, [{ variant: "success", message: "Improved prompt sent.", kind: "outcome" }])
})

test("starts the explicit session instead of a different current session", async () => {
	const target: FlowSession = { id: "ses_target", key: "s2\nses_target", serverID: "s2", label: "target" }
	const seen: string[] = []
	const h = harness({
		currentSession: () => ({ id: "ses_current", key: "s1\nses_current", serverID: "s1" }),
		start: async (input) => {
			seen.push(`start:${input.serverID}:${input.key}:${input.sessionID}`)
			return { started: true, runID: "run_1", startedAt: 1000 }
		},
		poll: async () => DONE,
		review: async (input) => {
			seen.push(`review:${input.serverID}:${input.key}:${input.sessionID}`)
			await input.send("edited")
			return "sent"
		},
		send: async (input) => {
			seen.push(`send:${input.serverID}:${input.key}:${input.sessionID}`)
		},
		started: (session) => {
			seen.push(`started:${session.serverID}:${session.key}:${session.id}`)
		},
	})

	await h.flow.start("hello", target)

	assert.deepEqual(seen, [
		"started:s2:s2\nses_target:ses_target",
		"start:s2:s2\nses_target:ses_target",
		"review:s2:s2\nses_target:ses_target",
		"send:s2:s2\nses_target:ses_target",
	])
})

test("starts the explicit session when no session is current", async () => {
	const target: FlowSession = { id: "ses_target", key: "s2\nses_target", serverID: "s2" }
	const seen: string[] = []
	const h = harness({
		currentSession: () => undefined,
		start: async (input) => {
			seen.push(`start:${input.serverID}:${input.key}:${input.sessionID}`)
			return { started: true, runID: "run_1", startedAt: 1000 }
		},
		poll: async () => ({ state: "gone" }),
		started: (session) => {
			seen.push(`started:${session.serverID}:${session.key}:${session.id}`)
		},
	})

	await h.flow.start("hello", target)

	assert.deepEqual(seen, [
		"started:s2:s2\nses_target:ses_target",
		"start:s2:s2\nses_target:ses_target",
	])
})

test("rejects an empty prompt before calling the helper", async () => {
	let ran = false
	const h = harness({
		start: async () => {
			ran = true
			return { started: true, runID: "run_1", startedAt: 1000 }
		},
	})

	await h.flow.start("   ")

	assert.equal(ran, false)
	assert.deepEqual(h.calls.started, [])
	assert.equal(h.toasts[0]?.variant, "error")
	assert.equal(h.toasts[0]?.message, MISSING_PROMPT)
	assert.match(h.toasts[0]?.message ?? "", /\/better-prompt <prompt>/)
})

test("needs an open session", async () => {
	const h = harness()
	h.setSession(undefined)

	await h.flow.start("hello")

	assert.deepEqual(h.calls.started, [])
	assert.equal(h.toasts[0]?.variant, "error")
	assert.equal(h.toasts[0]?.message, NO_SESSION)
	assert.match(h.toasts[0]?.message ?? "", /open a session/)
})

test("rejects an empty prompt before needing a session", async () => {
	const h = harness()
	h.setSession(undefined)

	await h.flow.start("   ")

	assert.deepEqual(h.calls.started, [])
	assert.equal(h.toasts[0]?.variant, "error")
	assert.equal(h.toasts[0]?.message, MISSING_PROMPT)
})

test("reports a start refused by the server without waiting for a result", async () => {
	const h = harness({
		start: async () => ({ started: false, message: BUSY }),
	})

	await h.flow.start("hello")

	assert.equal(h.toasts.at(-1)?.variant, "warning")
	assert.equal(h.toasts.at(-1)?.message, BUSY)
	assert.match(h.toasts.at(-1)?.message ?? "", /\/better-prompt-cancel/)
	assert.deepEqual(h.calls.cleared, ["ses_1"])
})

test("does not start a second run in the same session", async () => {
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	let runs = 0
	const h = harness({
		start: async (): Promise<StartResult> => {
			runs++
			await gate
			return { started: true, runID: "run_1", startedAt: 1000 }
		},
	})

	const first = h.flow.start("one")
	await Promise.resolve()
	await h.flow.start("two")

	assert.equal(runs, 1)
	assert.equal(h.toasts.at(-1)?.variant, "warning")
	assert.equal(h.toasts.at(-1)?.message, BUSY)
	release()
	await first
})

test("cancels the local run and the server helper", async () => {
	let signal: AbortSignal | undefined
	let cancelled = 0
	const h = harness({
		start: (_input, options) =>
			new Promise<StartResult>((resolve) => {
				signal = options.signal
				options.signal.addEventListener("abort", () => resolve({ started: true, runID: "run_1", startedAt: 1000 }), { once: true })
			}),
		cancel: async () => {
			cancelled++
			return { cancelled: true }
		},
	})

	const run = h.flow.start("one")
	await Promise.resolve()
	await h.flow.cancel()

	assert.equal(signal?.aborted, true)
	assert.equal(cancelled, 1)
	await run
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.equal(h.toasts.at(-1)?.message, CANCELLED)
})

test("discards the review without sending", async () => {
	let sent = false
	const h = harness({
		send: async () => {
			sent = true
		},
		review: async () => "discarded",
	})

	await h.flow.start("one")

	assert.equal(sent, false)
	assert.equal(h.toasts.at(-1)?.message, "Improved prompt discarded.")
	assert.equal(h.toasts.at(-1)?.kind, "outcome")
	assert.deepEqual(h.acks, [{ sessionID: "ses_1", runID: "run_1" }])
})

test("reports a failed send", async () => {
	const h = harness({
		send: async () => {
			throw new Error("network down")
		},
	})

	await h.flow.start("one")

	assert.equal(h.toasts.at(-1)?.variant, "error")
	assert.equal(h.toasts.at(-1)?.message, unexpectedFailure(new Error("network down")))
	assert.match(h.toasts.at(-1)?.message ?? "", /network down/)
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	// The unacknowledged result stays on the server, so the review can be offered again instead of being lost.
	assert.deepEqual(h.acks, [])
})

test("reports an unavailable server with a recovery step", async () => {
	const h = harness({
		start: async () => {
			throw new Error(SERVER_UNAVAILABLE)
		},
	})

	await h.flow.start("one")

	assert.equal(h.toasts.at(-1)?.variant, "error")
	assert.equal(h.toasts.at(-1)?.message, unexpectedFailure(new Error(SERVER_UNAVAILABLE)))
	assert.match(h.toasts.at(-1)?.message ?? "", /reconnect the server/)
	assert.match(h.toasts.at(-1)?.message ?? "", /the server that owns this session is unavailable/)
})

test("keeps different sessions independent", async () => {
	let current: FlowSession = { id: "ses_1" }
	const h = harness({
		currentSession: () => current,
	})

	const first = h.flow.start("one")
	current = { id: "ses_2" }
	await Promise.resolve()
	await h.flow.start("two")
	await first

	assert.deepEqual(
		h.calls.started.map((call) => call.id),
		["ses_1", "ses_2"],
	)
	assert.deepEqual(h.calls.cleared, ["ses_1", "ses_2"])
})

test("dispose aborts an in-flight run", async () => {
	let signal: AbortSignal | undefined
	const h = harness({
		start: (_input, options) => {
			signal = options.signal
			return new Promise<StartResult>((resolve) => {
				options.signal.addEventListener("abort", () => resolve({ started: true, runID: "run_1", startedAt: 1000 }), { once: true })
			})
		},
	})

	const run = h.flow.start("one")
	await Promise.resolve()
	h.flow.dispose()
	await run

	assert.equal(signal?.aborted, true)
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(h.acks, [])
})

test("a start after dispose is a no-op", async () => {
	let starts = 0
	let polls = 0
	let reads = 0
	const h = harness({
		currentSession: () => {
			reads++
			return { id: "ses_1" }
		},
		start: async () => {
			starts++
			return { started: true, runID: "run_1", startedAt: 1000 }
		},
		poll: async () => {
			polls++
			return DONE
		},
	})

	h.flow.dispose()
	await h.flow.start("x", { id: "ses_1" })
	// Without the guard, resolving the default session would still reach the helper.
	await h.flow.start("x")

	assert.equal(starts, 0)
	assert.equal(polls, 0)
	assert.equal(reads, 0)
	assert.deepEqual(h.calls.started, [])
	assert.deepEqual(h.toasts, [])
})

test("adopts a stored result after the surface reopens", async () => {
	const sent: Array<{ sessionID: string; text: string }> = []
	const h = harness({
		poll: async () => ({
			state: "done",
			runID: "run_9",
			startedAt: 4321,
			result: { ok: true, improved: "kept", helperSessionID: "ses_helper" },
		}),
		send: async (input) => {
			sent.push(input)
		},
		review: async (input) => {
			await input.send("edited")
			return "sent"
		},
	})

	await h.flow.adopt({ id: "ses_1", label: "project" })

	assert.deepEqual(h.calls.started, [{ id: "ses_1", at: 4321 }])
	assert.deepEqual(h.calls.finished, ["ses_1"])
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(sent, [{ sessionID: "ses_1", text: "edited" }])
	assert.deepEqual(h.acks, [{ sessionID: "ses_1", runID: "run_9" }])
	assert.deepEqual(h.toasts, [{ variant: "success", message: "Improved prompt sent.", kind: "outcome" }])
})

test("adopt stays silent when the session has no stored run", async () => {
	const h = harness({ poll: async () => ({ state: "gone" }) })

	await h.flow.adopt({ id: "ses_1" })

	assert.deepEqual(h.calls.started, [])
	assert.deepEqual(h.calls.cleared, [])
	assert.deepEqual(h.acks, [])
	assert.deepEqual(h.toasts, [])
})

test("a surface that closes during review leaves the result unacknowledged for the next one", async () => {
	let startedReview!: () => void
	const reviewing = new Promise<void>((resolve) => {
		startedReview = resolve
	})
	const h = harness({
		review: (input) =>
			new Promise((resolve) => {
				startedReview()
				input.signal.addEventListener("abort", () => resolve("discarded"), { once: true })
			}),
	})

	const run = h.flow.start("one")
	await reviewing
	h.flow.dispose()
	await run

	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(h.acks, [])
	assert.equal(h.toasts.some((toast) => /discarded/.test(toast.message)), false)
})

test("a review that goes away without aborting leaves the result unacknowledged", async () => {
	const h = harness({ review: async () => null })

	await h.flow.start("one")

	assert.deepEqual(h.calls.finished, ["ses_1"])
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(h.acks, [])
	assert.equal(h.toasts.some((toast) => /discarded|sent/.test(toast.message)), false)
})

test("notify wakes the fallback wait before its interval", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	let polls = 0
	const h = harness(
		{
			poll: async () => {
				polls++
				return polls === 1 ? { state: "running", startedAt: 1000 } : DONE
			},
		},
		{ autoNotify: false },
	)

	const run = h.flow.start("one")
	await flush()
	// A start that already knows the run waits for the push or the interval instead of polling at t=0.
	assert.equal(polls, 0)

	// The 1 s fallback timer has not fired; the pushed finished event must wake the wait immediately.
	h.flow.notify("ses_1")
	await flush()
	assert.equal(polls, 1)
	assert.equal(h.flow.busy("ses_1"), true)

	h.flow.notify("ses_1")
	await flush()
	assert.equal(polls, 2)
	await run

	assert.deepEqual(h.acks, [{ sessionID: "ses_1", runID: "run_1" }])
})

test("a pushed start skips the redundant first poll", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	let polls = 0
	const h = harness(
		{
			start: async () => ({ started: true, runID: "run_1", startedAt: 1000 }),
			poll: async () => {
				polls++
				return DONE
			},
		},
		{ autoNotify: false },
	)

	const run = h.flow.start("one")
	await flush()
	assert.equal(polls, 0)

	h.flow.notify("ses_1")
	await flush()
	assert.equal(polls, 1)
	await run

	assert.deepEqual(h.acks, [{ sessionID: "ses_1", runID: "run_1" }])
})

test("retries transient poll failures without dropping the run", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	let polls = 0
	const h = harness(
		{
			poll: async () => {
				polls++
				if (polls < 3) throw new TypeError("fetch failed")
				return DONE
			},
		},
		{ autoNotify: false },
	)

	const run = h.flow.start("one")
	await flush()
	assert.equal(polls, 0)
	assert.equal(h.flow.busy("ses_1"), true)
	assert.deepEqual(h.calls.cleared, [])
	assert.equal(h.toasts.some((toast) => toast.variant === "error"), false)

	// The start already knows the run, so wake the wait once; the retry backoff then takes over.
	h.flow.notify("ses_1")
	await flush()
	assert.equal(polls, 1)
	assert.equal(h.flow.busy("ses_1"), true)

	t.mock.timers.tick(500)
	await flush()
	assert.equal(polls, 2)
	assert.equal(h.flow.busy("ses_1"), true)

	t.mock.timers.tick(1000)
	await flush()
	assert.equal(polls, 3)
	await run

	assert.equal(h.flow.busy("ses_1"), false)
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(h.toasts, [{ variant: "success", message: "Improved prompt sent.", kind: "outcome" }])
})

test("warns once after repeated poll failures and keeps the run alive", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	let polls = 0
	const h = harness(
		{
			poll: async () => {
				polls++
				throw new TypeError("fetch failed")
			},
		},
		{ autoNotify: false },
	)

	const run = h.flow.start("one")
	await flush()
	assert.equal(polls, 0)
	h.flow.notify("ses_1")
	await flush()
	assert.equal(polls, 1)
	t.mock.timers.tick(500)
	await flush()
	t.mock.timers.tick(1000)
	await flush()

	assert.equal(polls, 3)
	assert.deepEqual(h.toasts, [{ variant: "warning", message: LOST_CONNECTION }])
	assert.equal(h.flow.busy("ses_1"), true)
	assert.deepEqual(h.calls.cleared, [])

	t.mock.timers.tick(2000)
	await flush()
	assert.equal(polls, 4)
	assert.equal(h.toasts.filter((toast) => toast.variant === "warning").length, 1)

	h.flow.dispose()
	await run

	assert.equal(h.flow.busy("ses_1"), false)
	assert.deepEqual(h.calls.cleared, ["ses_1"])
})

test("a gone result still reports the result is gone", async () => {
	const h = harness({ poll: async () => ({ state: "gone" }) })

	await h.flow.start("one")

	assert.deepEqual(h.toasts, [
		{ variant: "error", message: RESULT_GONE },
	])
	assert.deepEqual(h.calls.cleared, ["ses_1"])
	assert.deepEqual(h.acks, [])
})

test("keys controllers by FlowSession.key while RPCs keep the session id", async () => {
	let current: FlowSession = { id: "ses_1", key: "s1\nses_1", serverID: "s1" }
	const polled: string[] = []
	const reviews: FlowReviewInput[] = []
	const h = harness(
		{
			currentSession: () => current,
			start: async () => ({ started: true, runID: "run_1", startedAt: 1000 }),
			poll: async (input) => {
				polled.push(input.sessionID)
				if (polled.length === 1) return { state: "running", startedAt: 1000 }
				if (polled.length === 2) {
					return {
						state: "done",
						runID: "run_b",
						startedAt: 1000,
						result: { ok: true, improved: "b", helperSessionID: "helper_b" },
					}
				}
				return {
					state: "done",
					runID: "run_a",
					startedAt: 1000,
					result: { ok: true, improved: "a", helperSessionID: "helper_a" },
				}
			},
			review: async (input) => {
				reviews.push(input)
				return "discarded"
			},
		},
		{ autoNotify: false },
	)

	const first = h.flow.start("one")
	await flush()
	assert.equal(h.flow.busy("s1\nses_1"), true)

	current = { id: "ses_1", key: "s2\nses_1", serverID: "s2" }
	const second = h.flow.start("two")
	await flush()
	h.flow.notify("ses_1")
	await second

	assert.equal(h.flow.busy("s2\nses_1"), false)
	assert.equal(h.flow.busy("s1\nses_1"), true)
	assert.deepEqual(
		reviews.map((review) => review.serverID),
		["s2"],
	)

	h.flow.notify("ses_1")
	await first

	assert.deepEqual(
		reviews.map((review) => review.serverID),
		["s2", "s1"],
	)
	assert.deepEqual(
		h.acks.map((ack) => ack.runID),
		["run_b", "run_a"],
	)
	assert.deepEqual(polled, ["ses_1", "ses_1", "ses_1"])
	assert.equal(h.flow.busy("s1\nses_1"), false)
})

test("cancelling an adopted run does not report an abort failure", async () => {
	let polls = 0
	const h = harness({
		poll: async (_input, options) => {
			polls++
			if (polls === 1) return { state: "running", startedAt: 1000 }
			return new Promise<never>((_, reject) => {
				const fail = () => reject(options.signal.reason ?? new Error("aborted"))
				if (options.signal.aborted) fail()
				else options.signal.addEventListener("abort", fail, { once: true })
			})
		},
	})

	const adopted = h.flow.adopt({ id: "ses_1" })
	await flush()
	await h.flow.cancel()
	await adopted

	assert.deepEqual(h.toasts, [{ variant: "info", message: CANCELLED }])
	assert.deepEqual(h.acks, [])
})

test("cancel aborts an in-flight adopt poll before it can open a review", async () => {
	let pollStarted!: () => void
	const started = new Promise<void>((resolve) => {
		pollStarted = resolve
	})
	const h = harness({
		poll: (_input, options) =>
			new Promise<never>((_, reject) => {
				pollStarted()
				const fail = () => reject(options.signal.reason ?? new Error("aborted"))
				if (options.signal.aborted) fail()
				else options.signal.addEventListener("abort", fail, { once: true })
			}),
	})

	const adopted = h.flow.adopt({ id: "ses_1" })
	await started
	await h.flow.cancel()
	await adopted

	assert.deepEqual(h.calls.started, [])
	assert.deepEqual(h.toasts, [{ variant: "info", message: CANCELLED }])
})

test("passes the server and key through every RPC target", async () => {
	let current: FlowSession = { id: "ses_1", key: "s1\nses_1", serverID: "s1" }
	const seen: Array<{ op: string; sessionID: string; key?: string; serverID?: string }> = []
	const polls = new Map<string, number>()
	const h = harness(
		{
			currentSession: () => current,
			start: async (input) => {
				seen.push({ op: "start", ...input })
				return { started: true, runID: `run_${input.serverID}`, startedAt: 1000 }
			},
			poll: async (input) => {
				seen.push({ op: "poll", ...input })
				const count = (polls.get(input.serverID ?? "") ?? 0) + 1
				polls.set(input.serverID ?? "", count)
				if (input.serverID === "s1" && count === 1) return { state: "running", startedAt: 1000 }
				return {
					state: "done",
					runID: `run_${input.serverID}`,
					startedAt: 1000,
					result: { ok: true, improved: input.serverID ?? "", helperSessionID: `helper_${input.serverID}` },
				}
			},
			ack: async (input) => {
				seen.push({ op: "ack", ...input })
				return { acknowledged: true }
			},
			review: async (input) => {
				seen.push({ op: "review", ...input })
				return "discarded"
			},
			started: (session, at) => {
				seen.push({
					op: "started",
					sessionID: session.id,
					...(session.key ? { key: session.key } : {}),
					...(session.serverID ? { serverID: session.serverID } : {}),
				})
				assert.ok(at > 0)
			},
		},
		{ autoNotify: false },
	)

	const first = h.flow.start("one")
	await flush()
	current = { id: "ses_1", key: "s2\nses_1", serverID: "s2" }
	const second = h.flow.start("two")
	await flush()
	h.flow.notify("ses_1")
	await flush()
	h.flow.notify("ses_1")
	await Promise.all([first, second])

	assert.deepEqual(
		seen.filter((call) => call.op === "started").map((call) => call.key),
		["s1\nses_1", "s2\nses_1"],
	)
	assert.deepEqual(
		seen.filter((call) => call.op === "poll").map((call) => call.serverID),
		["s1", "s2", "s1"],
	)
	assert.deepEqual(
		seen.filter((call) => call.op === "review").map((call) => call.serverID).sort(),
		["s1", "s2"],
	)
	assert.deepEqual(
		seen.filter((call) => call.op === "ack").map((call) => call.serverID).sort(),
		["s1", "s2"],
	)
})

test("a finished event that lands during start does not wait for the first interval", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] })
	let polls = 0
	const h = harness(
		{
			start: async () => {
				h.flow.notify("ses_1")
				return { started: true, runID: "run_1", startedAt: 1000 }
			},
			poll: async () => {
				polls++
				return DONE
			},
		},
		{ autoNotify: false },
	)

	const run = h.flow.start("one")
	await flush()
	assert.equal(polls, 1)
	await run
})

test("reports a cancel RPC failure after stopping the local run", async () => {
	let signal: AbortSignal | undefined
	const h = harness({
		start: (_input, options) =>
			new Promise<StartResult>((resolve) => {
				signal = options.signal
				options.signal.addEventListener("abort", () => resolve({ started: true, runID: "run_1", startedAt: 1000 }), {
					once: true,
				})
			}),
		cancel: async () => {
			throw new Error("rpc down")
		},
	})

	const run = h.flow.start("one")
	await Promise.resolve()
	await h.flow.cancel()

	assert.equal(signal?.aborted, true)
	assert.deepEqual(h.toasts, [{ variant: "error", message: cancelFailure(true, new Error("rpc down")) }])
	assert.match(h.toasts[0]?.message ?? "", /stopped locally/)
	await run
})

test("reports a cancel RPC failure when no run is active", async () => {
	const h = harness({
		cancel: async () => {
			throw new Error("rpc down")
		},
	})

	await h.flow.cancel()

	assert.deepEqual(h.toasts, [{ variant: "error", message: cancelFailure(false, new Error("rpc down")) }])
	assert.match(h.toasts[0]?.message ?? "", /nothing was stopped/)
	assert.match(h.toasts[0]?.message ?? "", /rpc down/)
})

test("cancel during an idle adopt probe reports nothing running", async () => {	let pollStarted!: () => void
	const started = new Promise<void>((resolve) => {
		pollStarted = resolve
	})
	const h = harness({
		poll: (_input, options) =>
			new Promise<never>((_, reject) => {
				pollStarted()
				const fail = () => reject(options.signal.reason ?? new Error("aborted"))
				if (options.signal.aborted) fail()
				else options.signal.addEventListener("abort", fail, { once: true })
			}),
		cancel: async () => ({ cancelled: false }),
	})

	const adopted = h.flow.adopt({ id: "ses_1" })
	await started
	await h.flow.cancel()
	await adopted

	assert.deepEqual(h.toasts, [{ variant: "info", message: NOTHING_TO_CANCEL }])
})

test("cancel and cleared carry the explicit session target", async () => {
	const current: FlowSession = { id: "ses_1", key: "s1\nses_1", serverID: "s1" }
	const seen: string[] = []
	const h = harness({
		currentSession: () => current,
		start: async () => ({ started: true, runID: "run_1", startedAt: 1000 }),
		poll: async () => ({ state: "running", startedAt: 1000 }),
		cancel: async (input) => {
			seen.push(`cancel:${input.serverID}:${input.key}`)
			return { cancelled: true }
		},
		finished: (session) => seen.push(`finished:${session.serverID}:${session.key}`),
		cleared: (session) => seen.push(`cleared:${session.serverID}:${session.key}`),
	})

	const run = h.flow.start("one")
	await flush()
	await h.flow.cancel()
	await run

	assert.deepEqual(seen, ["cancel:s1:s1\nses_1", "cleared:s1:s1\nses_1"])
})

test("send and finished carry the explicit session target", async () => {
	const current: FlowSession = { id: "ses_1", key: "s1\nses_1", serverID: "s1" }
	const sent: Array<{ sessionID: string; key?: string; serverID?: string; text: string }> = []
	const seen: string[] = []
	const h = harness({
		currentSession: () => current,
		send: async (input) => {
			sent.push(input)
		},
		review: async (input) => {
			await input.send("edited")
			return "sent"
		},
		finished: (session) => seen.push(`finished:${session.serverID}:${session.key}`),
		cleared: (session) => seen.push(`cleared:${session.serverID}:${session.key}`),
	})

	await h.flow.start("one")

	assert.deepEqual(sent, [{ sessionID: "ses_1", key: "s1\nses_1", serverID: "s1", text: "edited" }])
	assert.deepEqual(seen, ["finished:s1:s1\nses_1", "cleared:s1:s1\nses_1"])
})
