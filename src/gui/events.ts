import type { OpenCodeEvent } from "@opencode/client/promise"
import type { Context } from "@opencode/plugin/gui"
import { createEffect } from "solid-js"
import { produce, type SetStoreFunction } from "solid-js/store"
import type { Flow } from "../client/flow.ts"
import {
	beginTool,
	callTool,
	finishTool,
	setRunHelper,
	type RunMap,
	type RunState,
} from "../client/run-state.ts"
import { sessionKey } from "../client/session-key.ts"
import { runWhenReady } from "../shared/plugin-ready.ts"
import { BetterPromptRpc } from "../shared/rpc.ts"

// Event payloads come from the server's synced data; naming them keeps the per-server handlers checked even where the
// generic `Data.on` overload narrows through a template-literal event type.
type EventOf<T extends OpenCodeEvent["type"]> = Extract<OpenCodeEvent, { type: T }>
type RpcEvent = Extract<OpenCodeEvent, { type: `rpc.${string}` }>

export interface GuiEventsOptions {
	readonly ctx: Pick<Context, "servers" | "sessions">
	readonly flow: () => Flow
	readonly runs: RunMap
	readonly setRuns: SetStoreFunction<RunMap>
	readonly directoryFor: (key: string) => string | undefined
	readonly labelFor: (directory: string) => string
}

export interface GuiEvents {
	/** Subscribes every live server and re-subscribes after the server list changes. */
	subscribe(): void
	/** Seeds running and unanswered sessions once per server connection. */
	bootstrap(): void
	/** Drops helper mappings that pointed at a parent run this window no longer tracks. */
	forgetParent(parentKey: string): void
	dispose(): void
}

export function createGuiEvents({ ctx, flow, runs, setRuns, directoryFor, labelFor }: GuiEventsOptions): GuiEvents {
	const helperParents = new Map<string, string>()
	const eventOffs: Array<() => void> = []
	const bootstrap = new AbortController()
	const bootstrapped = new Set<string>()

	const forgetParent = (parentKey: string) => {
		for (const [helperKey, parent] of helperParents) {
			if (parent === parentKey) helperParents.delete(helperKey)
		}
	}

	const updateTool = (
		serverID: string,
		helperSessionID: string,
		update: (run: RunState, parentKey: string) => void,
	) => {
		const parentKey = helperParents.get(sessionKey(serverID, helperSessionID))
		if (!parentKey) return
		setRuns(
			produce((draft) => {
				const run = draft[parentKey]
				if (run) update(run, parentKey)
			}),
		)
	}

	const adoptActive = async (serverID: string) => {
		const server = ctx.servers.get(serverID)
		if (!server) return
		try {
			const active = await runWhenReady(
				() => server.client.rpc(BetterPromptRpc).active({}, { signal: bootstrap.signal }),
				bootstrap.signal,
			)
			if (bootstrap.signal.aborted) return
			const open = ctx.sessions.list()
			for (const entry of active.sessions) {
				const session = open.find(
					(candidate) => candidate.id === entry.sessionID && candidate.server.id === serverID,
				)
				void flow().adopt({
					id: entry.sessionID,
					key: sessionKey(serverID, entry.sessionID),
					...(session?.location ? { label: labelFor(session.location.directory) } : {}),
					serverID,
				})
			}
		} catch {
			// A plugin that is still registering or a server that went away is routine; a later run reseeds it.
		}
	}

	return {
		// Pushed events replace the poll wait and map helper tool calls back to the parent run. A server restarted with
		// the same id keeps its subscription; a server list change re-subscribes every server and drops old listeners.
		subscribe() {
			createEffect(() => {
				const serverIDs = ctx.servers.list()
				for (const off of eventOffs.splice(0)) off()
				for (const serverID of serverIDs) {
					const server = ctx.servers.get(serverID)
					if (!server) continue
					const data = server.data
					eventOffs.push(
						data.on("rpc.better-prompt.finished", (event: RpcEvent) => {
							const sessionID = event.data.sessionID
							if (typeof sessionID !== "string") return
							// A foreign run this window never adopted has no flow `cleared` to drop its helper mapping, so
							// clean it here instead of leaving it for the life of the window.
							const parentKey = sessionKey(serverID, sessionID)
							if (!runs[parentKey]) forgetParent(parentKey)
							flow().notify(sessionID)
						}),
						data.on("rpc.better-prompt.started", (event: RpcEvent) => {
							const sessionID = event.data.sessionID
							const helperSessionID = event.data.helperSessionID
							if (typeof sessionID !== "string" || typeof helperSessionID !== "string") return
							const parentKey = sessionKey(serverID, sessionID)
							// Record every start, including one this window has not adopted yet: the run may be adopted
							// later and then needs the mapping. The finished handler drops it if adoption never happens.
							helperParents.set(sessionKey(serverID, helperSessionID), parentKey)
							setRuns(produce((draft) => setRunHelper(draft, parentKey, helperSessionID)))
						}),
						data.on("session.tool.input.started", (event: EventOf<"session.tool.input.started">) => {
							updateTool(serverID, event.data.sessionID, (run) => {
								beginTool(run, { id: event.data.id, name: event.data.name })
							})
						}),
						data.on("session.tool.called", (event: EventOf<"session.tool.called">) => {
							updateTool(serverID, event.data.sessionID, (run, parentKey) => {
								callTool(run, { id: event.data.id, input: event.data.input }, directoryFor(parentKey))
							})
						}),
						data.on("session.tool.success", (event: EventOf<"session.tool.success">) => {
							updateTool(serverID, event.data.sessionID, (run) => {
								finishTool(run, event.data.id, "ok")
							})
						}),
						data.on("session.tool.failed", (event: EventOf<"session.tool.failed">) => {
							updateTool(serverID, event.data.sessionID, (run) => {
								finishTool(run, event.data.id, "failed")
							})
						}),
					)
				}
			})
		},
		// Visiting a session still adopts it as a fallback for a run started in another window after this seed ran.
		bootstrap() {
			createEffect(() => {
				if (bootstrap.signal.aborted) return
				const serverIDs = ctx.servers.list()
				// Forget servers that left the list, or the seed set grows for the life of the window.
				const live = new Set(serverIDs)
				for (const serverID of bootstrapped) {
					if (!live.has(serverID)) bootstrapped.delete(serverID)
				}
				for (const serverID of serverIDs) {
					const server = ctx.servers.get(serverID)
					if (!server) continue
					// Seed once per connection: a server that reconnects may have finished a run while offline.
					if (!server.connected) {
						bootstrapped.delete(serverID)
						continue
					}
					if (bootstrapped.has(serverID)) continue
					bootstrapped.add(serverID)
					void adoptActive(serverID)
				}
			})
		},
		forgetParent,
		dispose() {
			bootstrap.abort()
			for (const off of eventOffs.splice(0)) off()
			helperParents.clear()
		},
	}
}
