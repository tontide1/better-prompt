import type { AckResult, ActiveResult, PollResult, RunResult } from "../shared/rpc.ts"

/** A finished run kept until its surface acknowledges it. */
interface StoredResult {
	readonly runID: string
	readonly startedAt: number
	readonly at: number
	readonly result: RunResult
}

/** What `cancel` captured before the runner's interrupt/remove await. */
export interface CancelledRun {
	readonly runID?: string
	readonly stored: boolean
}

export interface StartedRun {
	readonly runID: string
	readonly startedAt: number
}

export interface RunStore {
	/** Tracks a new run and drops an unread result from an earlier run in the same session. */
	start(sessionID: string, startedAt?: number): StartedRun
	/** Stores a run's result only while that run is still tracked, so a cancelled run leaves nothing behind. */
	store(sessionID: string, runID: string, startedAt: number, result: RunResult, at?: number): boolean
	poll(sessionID: string): PollResult
	ack(sessionID: string, runID: string): AckResult
	active(): ActiveResult
	/** Captures and removes both entries synchronously, so a settling run cannot store a cancelled result. */
	cancel(sessionID: string): CancelledRun
	/** Deletes a result only when it still belongs to `runID`; a newer run may have stored one in the meantime. */
	removeIfRun(sessionID: string, runID: string): void
}

const RESULT_LIFETIME_MS = 2 * 60 * 60 * 1000

// Frontends cannot keep one request open for the whole run (Desktop aborts after 60 seconds, and TUI must survive
// closing), so `start` returns at once and every surface polls for the stored result. `poll` does not consume it: a
// window that reloads mid-run or mid-review asks again, and `ack` drops the result once the review settled. Results are
// pruned by age because a surface that never acknowledges (crashed, uninstalled) cannot clean up.
export function createRunStore(lifetimeMs = RESULT_LIFETIME_MS): RunStore {
	const results = new Map<string, StoredResult>()
	// A run being tracked from `start` to its stored result. The runID makes a late store from a cancelled run a no-op
	// and keeps an old review's `ack` from deleting a newer result in the same session.
	const starts = new Map<string, { readonly runID: string; readonly at: number }>()
	let sequence = 0
	const newRunID = () => `${Date.now().toString(36)}-${++sequence}`

	const pruneResults = (now: number) => {
		for (const [sessionID, entry] of results) {
			if (now - entry.at > lifetimeMs) results.delete(sessionID)
		}
	}

	return {
		start(sessionID, startedAt = Date.now()) {
			pruneResults(startedAt)
			results.delete(sessionID)
			const runID = newRunID()
			starts.set(sessionID, { runID, at: startedAt })
			return { runID, startedAt }
		},
		store(sessionID, runID, startedAt, result, at = Date.now()) {
			// A cancel removed the tracking entry, so a cancelled run must not leave a review behind.
			if (starts.get(sessionID)?.runID !== runID) return false
			starts.delete(sessionID)
			results.set(sessionID, { runID, startedAt, at, result })
			return true
		},
		poll(sessionID) {
			pruneResults(Date.now())
			const entry = results.get(sessionID)
			if (entry) {
				return { state: "done", runID: entry.runID, startedAt: entry.startedAt, result: entry.result }
			}
			const started = starts.get(sessionID)
			if (started) return { state: "running", startedAt: started.at }
			return { state: "gone" }
		},
		ack(sessionID, runID) {
			const entry = results.get(sessionID)
			if (!entry || entry.runID !== runID) return { acknowledged: false }
			results.delete(sessionID)
			return { acknowledged: true }
		},
		// A reloaded surface seeds its active and pending sessions from one bootstrap query. `starts` holds running runs,
		// `results` holds finished ones still awaiting review.
		active() {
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
		cancel(sessionID) {
			const started = starts.get(sessionID)
			const stored = results.get(sessionID)
			const runID = started?.runID ?? stored?.runID
			starts.delete(sessionID)
			results.delete(sessionID)
			return { ...(runID ? { runID } : {}), stored: stored !== undefined }
		},
		removeIfRun(sessionID, runID) {
			if (results.get(sessionID)?.runID === runID) results.delete(sessionID)
		},
	}
}
