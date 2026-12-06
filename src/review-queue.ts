// The TUI and the desktop app each show one review dialog, so runs from different sessions finish into one FIFO queue.
// A queued review that is cancelled or removed before its turn is resolved with null without ever opening a dialog.
export interface ReviewQueue<T = string | null> {
	enqueue(sessionID: string, show: () => Promise<T>): Promise<T | null>
	cancel(sessionID: string): void
	dispose(): void
}

interface Entry<T> {
	readonly sessionID: string
	readonly show: () => Promise<T>
	readonly resolve: (value: T | null) => void
	readonly reject: (error: unknown) => void
}

export function createReviewQueue<T = string | null>(): ReviewQueue<T> {
	const waiting: Entry<T>[] = []
	let current: Entry<T> | undefined
	let disposed = false

	const pump = (): void => {
		if (disposed || current) return
		const entry = waiting.shift()
		if (!entry) return
		current = entry
		let result: Promise<T | null>
		try {
			result = entry.show()
		} catch (error) {
			result = Promise.reject(error)
		}
		result
			// A failing dialog must not wedge every review behind it: reject its caller, then move on.
			.then(
				(value) => entry.resolve(value),
				(error) => entry.reject(error),
			)
			.finally(() => {
				current = undefined
				pump()
			})
	}

	return {
		enqueue(sessionID, show) {
			if (disposed) return Promise.resolve(null)
			return new Promise<T | null>((resolve, reject) => {
				waiting.push({ sessionID, show, resolve, reject })
				pump()
			})
		},
		cancel(sessionID) {
			for (let index = waiting.length - 1; index >= 0; index--) {
				const entry = waiting[index]!
				if (entry.sessionID !== sessionID) continue
				waiting.splice(index, 1)
				entry.resolve(null)
			}
		},
		dispose() {
			disposed = true
			for (const entry of waiting.splice(0)) entry.resolve(null)
		},
	}
}
