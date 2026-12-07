// The server boots a location before it finishes registering its plugins, so the first RPC call in a fresh directory can
// fail with rpc.unavailable even though the same call succeeds a moment later. Only that system error is retried.
export const PLUGIN_READY_ATTEMPTS = 6
export const PLUGIN_READY_DELAY_MS = 250

function isPluginUnavailable(error: unknown): boolean {
	return typeof error === "object" && error !== null && (error as { readonly type?: unknown }).type === "rpc.unavailable"
}

export async function runWhenReady<T>(
	call: () => Promise<T>,
	signal: AbortSignal,
	wait: (ms: number, signal: AbortSignal) => Promise<void> = delay,
): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await call()
		} catch (error) {
			if (attempt >= PLUGIN_READY_ATTEMPTS || signal.aborted || !isPluginUnavailable(error)) throw error
			await wait(PLUGIN_READY_DELAY_MS, signal)
			if (signal.aborted) throw error
		}
	}
}

// Aborting resolves the wait immediately after clearing the timer, so the retry loop can rethrow the original error
// without waiting out the backoff.
function delay(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve()
		let timer: ReturnType<typeof setTimeout>
		const onAbort = () => {
			clearTimeout(timer)
			resolve()
		}
		timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort)
			resolve()
		}, ms)
		signal.addEventListener("abort", onAbort, { once: true })
	})
}
