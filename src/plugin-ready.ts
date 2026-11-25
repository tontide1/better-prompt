import type { RunResult } from "./rpc.ts"

// The server boots a location before it finishes registering its plugins, so the first RPC call in a fresh directory can
// fail with rpc.unavailable even though the same call succeeds a moment later. Only that system error is retried.
export const PLUGIN_READY_ATTEMPTS = 6
export const PLUGIN_READY_DELAY_MS = 250

function isPluginUnavailable(error: unknown): boolean {
	return typeof error === "object" && error !== null && (error as { readonly type?: unknown }).type === "rpc.unavailable"
}

export async function runWhenReady(
	call: () => Promise<RunResult>,
	signal: AbortSignal,
	wait: (ms: number) => Promise<void> = delay,
): Promise<RunResult> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await call()
		} catch (error) {
			if (attempt >= PLUGIN_READY_ATTEMPTS || signal.aborted || !isPluginUnavailable(error)) throw error
			await wait(PLUGIN_READY_DELAY_MS)
			if (signal.aborted) throw error
		}
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}
