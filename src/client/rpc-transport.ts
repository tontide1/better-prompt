import type { OpenCodeClient } from "@opencode/client/promise"
import { runWhenReady } from "../shared/plugin-ready.ts"
import { BetterPromptRpc } from "../shared/rpc.ts"
import type { FlowDeps } from "./flow.ts"

/** The desktop app resolves a client per server; the TUI always uses its one client. */
export type ClientResolver = (serverID: string | undefined) => OpenCodeClient

export type RpcTransport = Pick<FlowDeps, "start" | "poll" | "ack" | "cancel" | "send">

// Both frontends call the plugin through one client, retrying only while the server is still registering its plugins.
export function createRpcTransport(resolveClient: ClientResolver): RpcTransport {
	return {
		start: (input, options) =>
			runWhenReady(
				() =>
					resolveClient(input.serverID)
						.rpc(BetterPromptRpc)
						.start({ sessionID: input.sessionID, prompt: input.prompt }, options),
				options.signal,
			),
		poll: (input, options) =>
			runWhenReady(
				() => resolveClient(input.serverID).rpc(BetterPromptRpc).poll({ sessionID: input.sessionID }, options),
				options.signal,
			),
		ack: (input, options) =>
			runWhenReady(
				() =>
					resolveClient(input.serverID)
						.rpc(BetterPromptRpc)
						.ack({ sessionID: input.sessionID, runID: input.runID }, options),
				options.signal,
			),
		cancel: (input, options) =>
			runWhenReady(
				() => resolveClient(input.serverID).rpc(BetterPromptRpc).cancel({ sessionID: input.sessionID }, options),
				options.signal,
			),
		send: async (input, options) => {
			await resolveClient(input.serverID).session.prompt(
				{ sessionID: input.sessionID, text: input.text },
				options,
			)
		},
	}
}
