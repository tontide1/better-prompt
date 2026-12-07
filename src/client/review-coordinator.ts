import { createReviewQueue } from "./review-queue.ts"
import type { FlowReviewOutcome } from "./flow.ts"

/**
 * The UI adapters show one review dialog at a time, but a run can finish while its session is in the background. The
 * coordinator keeps those reviews deferred instead of holding the ready queue open, opens them when the session becomes
 * current, and never wedges another session's review on a toast the user dismissed.
 */
export interface ReviewCoordinatorOptions {
	/** Whether the surface is currently showing the session behind `key`. */
	isCurrent(key: string): boolean
	/** Called with the deferred keys after they change, so a pill or footer can advertise a ready review. */
	onChange?(keys: readonly string[]): void
}

export interface ReviewCoordinator {
	/** Deferred until `focus(key)` when the session is not current; null means the surface went away. */
	present(
		key: string,
		signal: AbortSignal,
		show: () => Promise<FlowReviewOutcome | null>,
	): Promise<FlowReviewOutcome | null>
	/** Opens the deferred review for a session that just became current. */
	focus(key: string): void
	/** Settles a deferred or queued review as discarded; a dialog that is already showing is left to its signal. */
	discard(key: string): void
	/** Deferred keys, for a ready pill or status line. */
	pending(): readonly string[]
	dispose(): void
}

type Phase = "deferred" | "queued" | "showing"

interface Entry {
	readonly key: string
	readonly signal: AbortSignal
	readonly show: () => Promise<FlowReviewOutcome | null>
	readonly resolve: (outcome: FlowReviewOutcome | null) => void
	readonly reject: (error: unknown) => void
	readonly onAbort: () => void
	phase: Phase
	settled: boolean
}

// A queued review that loses the current session goes back to `deferred` without settling. The queue sees this token,
// releases its slot, and pumps the next review instead of blocking it behind a dialog that must not open.
const DEFERRED = Symbol("deferred")
type QueuedOutcome = FlowReviewOutcome | null | typeof DEFERRED

export function createReviewCoordinator(options: ReviewCoordinatorOptions): ReviewCoordinator {
	const queue = createReviewQueue<QueuedOutcome>()
	const entries = new Map<string, Entry>()
	const deferred = new Map<string, Entry>()
	let disposed = false

	const emit = () => {
		if (disposed) return
		options.onChange?.([...deferred.keys()])
	}

	const finish = (entry: Entry, outcome: FlowReviewOutcome | null) => {
		if (entry.settled) return
		entry.settled = true
		entry.signal.removeEventListener("abort", entry.onAbort)
		const wasDeferred = deferred.get(entry.key) === entry
		if (wasDeferred) deferred.delete(entry.key)
		if (entries.get(entry.key) === entry) entries.delete(entry.key)
		if (wasDeferred) emit()
		entry.resolve(outcome)
	}

	const fail = (entry: Entry, error: unknown) => {
		if (entry.settled) return
		entry.settled = true
		entry.signal.removeEventListener("abort", entry.onAbort)
		if (entries.get(entry.key) === entry) entries.delete(entry.key)
		entry.reject(error)
	}

	const defer = (entry: Entry) => {
		if (entry.settled || disposed) return
		if (entries.get(entry.key) !== entry) return
		entry.phase = "deferred"
		if (deferred.get(entry.key) === entry) return
		deferred.set(entry.key, entry)
		emit()
	}

	// Only a review for the session the user is looking at enters the FIFO. Deferred reviews stay out of it, so they
	// never hold up a session that is ready to open. A queued review rechecks the session when its turn arrives: a user
	// who moved on in the meantime must not get its dialog over the session they are now reading.
	const open = (entry: Entry) => {
		if (entry.settled || disposed) return
		if (!options.isCurrent(entry.key)) {
			defer(entry)
			return
		}
		if (deferred.delete(entry.key)) emit()
		entry.phase = "queued"
		void queue
			.enqueue(entry.key, () => {
				if (entry.settled || disposed) return Promise.resolve<QueuedOutcome>(null)
				if (!options.isCurrent(entry.key)) {
					defer(entry)
					return Promise.resolve<QueuedOutcome>(DEFERRED)
				}
				entry.phase = "showing"
				return entry.show()
			})
			.then(
				(outcome) => {
					if (outcome === DEFERRED) return
					finish(entry, outcome)
				},
				(error) => fail(entry, error),
			)
	}

	const present = (key: string, signal: AbortSignal, show: () => Promise<FlowReviewOutcome | null>) => {
		if (disposed || signal.aborted) return Promise.resolve<FlowReviewOutcome | null>(null)
		// Two runs cannot normally finish in one session, but never leave an older promise hanging if they do. An open
		// dialog is left alone; the duplicate is the one that has to wait for a fresh surface.
		const previous = entries.get(key)
		if (previous && !previous.settled) {
			if (previous.phase === "showing") return Promise.resolve<FlowReviewOutcome | null>(null)
			if (previous.phase === "queued") queue.cancel(key)
			finish(previous, null)
		}
		return new Promise<FlowReviewOutcome | null>((resolve, reject) => {
			const entry: Entry = {
				key,
				signal,
				show,
				resolve,
				reject,
				phase: "deferred",
				settled: false,
				onAbort: () => {
					// A dialog that is already showing is settled by its own signal handling; only a waiting review is
					// removed here. Null tells the flow the surface went away, so it must not acknowledge the result.
					if (entry.settled || entry.phase === "showing") return
					if (entry.phase === "queued") queue.cancel(key)
					finish(entry, null)
				},
			}
			entries.set(key, entry)
			signal.addEventListener("abort", entry.onAbort, { once: true })
			if (options.isCurrent(key)) open(entry)
			else defer(entry)
		})
	}

	const focus = (key: string) => {
		if (disposed) return
		const entry = deferred.get(key)
		if (entry && !entry.settled) open(entry)
	}

	const discard = (key: string) => {
		const entry = entries.get(key)
		if (!entry || entry.settled) return
		if (entry.phase === "showing") return
		if (entry.phase === "queued") queue.cancel(key)
		finish(entry, "discarded")
	}

	return {
		present,
		focus,
		discard,
		pending: () => [...deferred.keys()],
		dispose() {
			if (disposed) return
			const hadPending = deferred.size > 0
			disposed = true
			for (const entry of [...entries.values()]) {
				if (entry.settled || entry.phase === "showing") continue
				if (entry.phase === "queued") queue.cancel(entry.key)
				finish(entry, null)
			}
			queue.dispose()
			if (hadPending) options.onChange?.([])
		},
	}
}
