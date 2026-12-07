import { failureMessage } from "./failure.ts"
import type { AckResult, CancelResult, PollResult, RunResult, StartResult } from "./rpc.ts"

export type FlowToastVariant = "info" | "success" | "warning" | "error"

/** A review says whether it sent the edited prompt or the user discarded it. Null means the surface went away. */
export type FlowReviewOutcome = "sent" | "discarded"

export interface FlowSession {
	readonly id: string
	/**
	 * Local identity for controllers and status. The terminal UI uses the session id; the desktop app composites the
	 * server id with the session id so two servers cannot collide. RPC payloads always carry `id`.
	 */
	readonly key?: string
	readonly label?: string
	/** The desktop server that owns the session; the GUI needs it to open the session from a notification. */
	readonly serverID?: string
}

/**
 * A session's RPC identity. `key` and `serverID` are local routing data for the desktop app; the server only receives
 * `sessionID`. Passing the whole target through the flow keeps a bare session id from being resolved against the wrong
 * server when two servers happen to use the same id.
 */
export interface FlowTarget {
	readonly sessionID: string
	readonly key?: string
	readonly serverID?: string
}

export interface FlowRunInput extends FlowTarget {
	readonly prompt: string
}

export interface FlowReviewInput extends FlowTarget {
	readonly runID: string
	readonly sessionLabel?: string
	readonly improved: string
	readonly signal: AbortSignal
	readonly send: (text: string) => Promise<void>
}

/** Marks a toast as the result of the review decision rather than a warning or error. */
export type FlowToastKind = "outcome"

export interface FlowDeps {
	currentSession(): FlowSession | undefined
	start(input: FlowRunInput, options: { readonly signal: AbortSignal }): Promise<StartResult>
	poll(input: FlowTarget, options: { readonly signal: AbortSignal }): Promise<PollResult>
	/** Drops the stored result once its review settled; without it a reopened surface would offer the review again. */
	ack(input: FlowTarget & { readonly runID: string }, options: { readonly signal: AbortSignal }): Promise<AckResult>
	cancel(input: FlowTarget, options: { readonly signal: AbortSignal }): Promise<CancelResult>
	send(input: FlowTarget & { readonly text: string }, options: { readonly signal: AbortSignal }): Promise<void>
	/** Resolves null when the surface went away without deciding; the result then survives for the next surface. */
	review(input: FlowReviewInput): Promise<FlowReviewOutcome | null>
	toast(variant: FlowToastVariant, message: string, kind?: FlowToastKind): void
	started(session: FlowSession, at: number): void
	finished(session: FlowSession): void
	cleared(session: FlowSession): void
}

export interface Flow {
	/** Starts on the explicit session when given, otherwise on the current session. */
	start(prompt: string, session?: FlowSession): Promise<void>
	/** Picks up a run or a finished result left behind by a closed window or an earlier process. */
	adopt(session: FlowSession): Promise<void>
	/** Cancels the current session, or the explicit session a composer pill belongs to. */
	cancel(session?: FlowSession): Promise<void>
	busy(key: string): boolean
	/** Wakes the fallback wait for `sessionID` so a pushed finished event fetches the result at once. */
	notify(sessionID: string): void
	dispose(): void
}

// The fallback wait grows so a long healthy run costs a handful of polls. A pushed `finished` event races the timer;
// the intervals only bound how late a missed event can be noticed.
const POLL_INTERVALS_MS = [1000, 3000, 6000, 12000, 15000]
// A transient transport failure must not kill a run whose helper is still alive on the server. Back off, but keep
// asking until a poll succeeds or the surface goes away.
const POLL_RETRY_MS = [500, 1000, 2000, 4000, 15000]
const RESULT_GONE = "The helper result is no longer available; run /better-prompt again."
const LOST_CONNECTION = "Lost connection; still trying."
const MISSING_PROMPT = "Give /better-prompt a prompt: /better-prompt <prompt>"

interface FoundResult {
	readonly runID: string
	readonly result: RunResult
}

// The desktop app aborts a request after 60 seconds when no response headers arrive, so both frontends start the run and
// poll for its result instead of awaiting one long request. The wait must stop when the run is cancelled or the app exits.
export function createFlow(deps: FlowDeps): Flow {
	const controllers = new Map<string, AbortController>()
	// The initial `adopt` poll runs before a run controller exists; cancelling must be able to stop it too.
	const adopting = new Map<string, AbortController>()
	const life = new AbortController()
	// Wake state is keyed by session id because pushed events only carry the session id. The local controller key may be
	// wider (server + session), but waking an extra waiter for a colliding id only costs one harmless poll.
	const wakeEpoch = new Map<string, number>()
	const wakeListeners = new Map<string, Set<() => void>>()

	const keyOf = (session: FlowSession) => session.key ?? session.id
	const targetOf = (session: FlowSession): FlowTarget => ({
		sessionID: session.id,
		...(session.key ? { key: session.key } : {}),
		...(session.serverID ? { serverID: session.serverID } : {}),
	})
	const epochOf = (sessionID: string) => wakeEpoch.get(sessionID) ?? 0

	// A pushed event can name a session this flow never watches (another server, an old window). Recording an epoch for
	// it would grow the map forever, so only wake a pending listener or a live controller for that session id.
	const watching = (sessionID: string) => {
		if (wakeListeners.has(sessionID)) return true
		for (const key of controllers.keys()) {
			if (key === sessionID || key.endsWith(`\n${sessionID}`)) return true
		}
		return false
	}

	const dropWakeEpoch = (sessionID: string) => {
		if (watching(sessionID)) return
		wakeEpoch.delete(sessionID)
	}

	const notify = (sessionID: string) => {
		if (!watching(sessionID)) return
		wakeEpoch.set(sessionID, epochOf(sessionID) + 1)
		const listeners = wakeListeners.get(sessionID)
		if (!listeners) return
		for (const fire of [...listeners]) fire()
	}

	const waitFor = (ms: number, signal: AbortSignal, sessionID: string, epoch: number): Promise<void> =>
		new Promise((resolve, reject) => {
			if (signal.aborted) {
				reject(signal.reason ?? new Error("aborted"))
				return
			}
			// A finished event that landed between the last poll and this wait must not sleep through the interval.
			if (epochOf(sessionID) !== epoch) {
				resolve()
				return
			}
			let timer: ReturnType<typeof setTimeout> | undefined
			let done = false
			const listeners = wakeListeners.get(sessionID) ?? new Set<() => void>()
			const finish = (settle: () => void) => {
				if (done) return
				done = true
				if (timer !== undefined) clearTimeout(timer)
				signal.removeEventListener("abort", onAbort)
				listeners.delete(fire)
				if (listeners.size === 0 && wakeListeners.get(sessionID) === listeners) wakeListeners.delete(sessionID)
				settle()
			}
			const fire = () => finish(resolve)
			const onAbort = () => finish(() => reject(signal.reason ?? new Error("aborted")))
			wakeListeners.set(sessionID, listeners)
			listeners.add(fire)
			timer = setTimeout(fire, ms)
			signal.addEventListener("abort", onAbort, { once: true })
		})

	const pollWithRetry = async (target: FlowTarget, signal: AbortSignal, warn: () => void): Promise<PollResult> => {
		let failures = 0
		for (;;) {
			if (signal.aborted) throw signal.reason ?? new Error("aborted")
			// Capture before the attempt so a finished event that lands during the request still wakes the backoff.
			const epoch = epochOf(target.sessionID)
			try {
				return await deps.poll(target, { signal })
			} catch (error) {
				if (signal.aborted) throw signal.reason ?? error
				failures++
				if (failures === 3) warn()
				const delay = POLL_RETRY_MS[Math.min(failures - 1, POLL_RETRY_MS.length - 1)]
				await waitFor(delay, signal, target.sessionID, epoch)
			}
		}
	}

	// Polls the first state (unless a pushed start made it redundant), then on the adaptive interval until the run
	// settles, disappears, or the surface goes away.
	const awaitResult = async (
		target: FlowTarget,
		first: PollResult | undefined,
		signal: AbortSignal,
		immediate: boolean,
		initialEpoch = epochOf(target.sessionID),
	): Promise<FoundResult | undefined> => {
		let state = first
		let warned = false
		const warn = () => {
			if (warned) return
			warned = true
			deps.toast("warning", LOST_CONNECTION)
		}
		let nextInterval = 0
		// `epoch` tracks the last notification this wait loop consumed. Leaving it stale across a poll makes the next
		// wait return at once if a finished event landed while that poll was in flight.
		let epoch = initialEpoch
		for (;;) {
			if (state) {
				if (state.state === "done") return { runID: state.runID, result: state.result }
				if (state.state === "gone") return undefined
			} else if (immediate) {
				immediate = false
				state = await pollWithRetry(target, signal, warn)
				continue
			}
			const interval = POLL_INTERVALS_MS[Math.min(nextInterval, POLL_INTERVALS_MS.length - 1)]
			nextInterval++
			await waitFor(interval, signal, target.sessionID, epoch)
			epoch = epochOf(target.sessionID)
			state = await pollWithRetry(target, signal, warn)
		}
	}

	const ack = async (session: FlowSession, runID: string) => {
		try {
			await deps.ack({ ...targetOf(session), runID }, { signal: life.signal })
		} catch {
			// A lost acknowledgement only means the result can be offered again after a restart.
		}
	}

	const settle = async (session: FlowSession, found: FoundResult, controller: AbortController) => {
		if (controller.signal.aborted) return
		// Freeze the status while the review is open or waiting behind another review.
		deps.finished(session)
		const result = found.result
		if (!result.ok) {
			if (result.reason !== "cancelled") deps.toast("error", `better-prompt failed: ${result.message}`)
			await ack(session, found.runID)
			return
		}
		if (result.cleanupWarning) deps.toast("warning", result.cleanupWarning)
		const outcome = await deps.review({
			...targetOf(session),
			runID: found.runID,
			...(session.label ? { sessionLabel: session.label } : {}),
			improved: result.improved,
			signal: controller.signal,
			send: (text) => deps.send({ ...targetOf(session), text }, { signal: controller.signal }),
		})
		if (controller.signal.aborted || life.signal.aborted) return
		// Null means the surface went away without deciding (a closed window, a dialog the host dismissed mid-send).
		// Leave the stored result for the next surface; only a real decision may acknowledge it.
		if (outcome === null) return
		if (outcome === "discarded") deps.toast("info", "Improved prompt discarded.", "outcome")
		else deps.toast("success", "Improved prompt sent.", "outcome")
		// An aborted surface settles the review without acknowledging: the result must survive for the surface that
		// reopens. Only a real decision (or a failed run) drops it.
		await ack(session, found.runID)
	}

	const start = async (prompt: string, explicit?: FlowSession) => {
		if (life.signal.aborted) return
		const session = explicit ?? deps.currentSession()
		if (!session) {
			deps.toast("error", prompt.trim() ? "/better-prompt needs an open session." : MISSING_PROMPT)
			return
		}
		const key = keyOf(session)
		if (controllers.has(key)) {
			deps.toast("warning", "/better-prompt is already running; /better-prompt-cancel stops it.")
			return
		}
		const trimmed = prompt.trim()
		if (!trimmed) {
			deps.toast("error", MISSING_PROMPT)
			return
		}
		const target = targetOf(session)
		const controller = new AbortController()
		controllers.set(key, controller)
		deps.started(session, Date.now())
		try {
			// Capture before the request: a fast failure can emit `finished` before `start` resolves, and the wait must
			// notice that notification instead of sleeping through the first fallback interval.
			const epoch = epochOf(session.id)
			const began = await deps.start({ ...target, prompt: trimmed }, { signal: controller.signal })
			if (controller.signal.aborted) return
			if (!began.started) {
				deps.toast("warning", began.message ?? "/better-prompt is already running; /better-prompt-cancel stops it.")
				return
			}
			// A start that already knows the run can skip the redundant t=0 poll and wait for the push or the interval.
			const pushed = began.runID !== undefined && began.startedAt !== undefined
			const found = await awaitResult(target, undefined, controller.signal, !pushed, epoch)
			if (controller.signal.aborted) return
			if (!found) {
				deps.toast("error", RESULT_GONE)
				return
			}
			await settle(session, found, controller)
		} catch (error) {
			if (controller.signal.aborted || life.signal.aborted) return
			deps.toast("error", `better-prompt failed: ${failureMessage(error)}`)
		} finally {
			if (controllers.get(key) === controller) controllers.delete(key)
			dropWakeEpoch(session.id)
			deps.cleared(session)
		}
	}

	const adopt = async (session: FlowSession) => {
		const key = keyOf(session)
		if (controllers.has(key) || adopting.has(key) || life.signal.aborted) return
		const target = targetOf(session)
		// The first poll has no run controller yet, but a cancel must still stop it before it can open a dialog for a
		// result the user just cancelled.
		const adoption = new AbortController()
		const signal = AbortSignal.any([life.signal, adoption.signal])
		adopting.set(key, adoption)
		let announced = false
		let controller: AbortController | undefined
		try {
			const first = await deps.poll(target, { signal })
			// The probe is over; from here the run controller, not the adoption entry, owns cancellation.
			adopting.delete(key)
			if (signal.aborted || controllers.has(key) || first.state === "gone") return
			controller = new AbortController()
			controllers.set(key, controller)
			deps.started(session, first.startedAt)
			announced = true
			try {
				const found = await awaitResult(target, first, controller.signal, false)
				if (!found) {
					if (!controller.signal.aborted) deps.toast("error", RESULT_GONE)
					return
				}
				await settle(session, found, controller)
			} finally {
				if (controllers.get(key) === controller) controllers.delete(key)
				dropWakeEpoch(session.id)
				deps.cleared(session)
			}
		} catch (error) {
			// A failed first poll is routine (nothing stored here) and must stay quiet on every session switch. Once the
			// run is adopted, a real failure is worth the same error a fresh run would show, but a cancel is not a
			// failure: its controller is already aborted.
			if (announced && !controller?.signal.aborted && !life.signal.aborted) {
				deps.toast("error", `better-prompt failed: ${failureMessage(error)}`)
			}
		} finally {
			adopting.delete(key)
		}
	}

	const cancel = async (session?: FlowSession) => {
		const targetSession = session ?? deps.currentSession()
		if (!targetSession) return
		const key = keyOf(targetSession)
		const local = controllers.get(key)
		const adoption = adopting.get(key)
		// An adoption probe is not a confirmed run: only a live controller or the server's answer may say one existed.
		const live = local !== undefined
		// Stop local work first: the RPC may be slow or fail once the helper already finished.
		if (local) local.abort()
		if (adoption) adoption.abort()
		try {
			const result = await deps.cancel(targetOf(targetSession), { signal: life.signal })
			if (life.signal.aborted) return
			deps.toast("info", result.cancelled || live ? "/better-prompt cancelled." : "No /better-prompt is running.")
		} catch (error) {
			if (life.signal.aborted) return
			deps.toast(
				"error",
				live
					? `better-prompt stopped locally; server cancel failed: ${failureMessage(error)}`
					: `better-prompt cancel failed: ${failureMessage(error)}`,
			)
		}
	}

	return {
		start,
		adopt,
		cancel,
		busy: (key) => controllers.has(key),
		notify,
		dispose() {
			life.abort()
			for (const controller of controllers.values()) controller.abort()
			for (const controller of adopting.values()) controller.abort()
			controllers.clear()
			adopting.clear()
			wakeEpoch.clear()
			wakeListeners.clear()
		},
	}
}
