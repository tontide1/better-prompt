import type { OpenCodeEvent } from "@opencode/client/promise"
import { createEffect, createRoot, createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { Command, ComposerPill, Plugin, Style, type ToastHandle } from "@opencode/plugin/gui"
import { BetterPromptRpc } from "./rpc.ts"
import {
	createFlow,
	type FlowReviewInput,
	type FlowReviewOutcome,
	type FlowSession,
	type FlowTarget,
} from "./flow.ts"
import { createReviewCoordinator } from "./review-coordinator.ts"
import { labelFor, resolveDraftTab } from "./gui/draft.ts"
import { runningPill } from "./gui/pill.ts"
import { ReviewDialog } from "./gui/review.tsx"
import { deferredReviewDescription } from "./gui/toast.ts"
import { runWhenReady } from "./plugin-ready.ts"
import {
	beginTool,
	callTool,
	clearSessionRun,
	emptyRuns,
	finishRun,
	finishTool,
	sessionRun,
	setRunHelper,
	startSessionRun,
	type RunMap,
	type RunState,
} from "./run-state.ts"

const RUNNING_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none">
<circle cx="8" cy="8" r="6.5" stroke="currentColor" opacity="0.3"/>
<path d="M8 1.5a6.5 6.5 0 0 1 4.6 1.9" stroke="currentColor" stroke-linecap="round">
<animateTransform attributeName="transform" type="rotate" from="0 8 8" to="360 8 8" dur="1.2s" repeatCount="indefinite"/>
</path>
</svg>`

const STYLE = `
.better-prompt-form {
	display: flex;
	flex-direction: column;
	gap: 8px;
	flex: 1;
	height: 100%;
	min-height: 0;
	width: 100%;
	box-sizing: border-box;
}
.better-prompt-toolbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	width: 100%;
}
.better-prompt-modes {
	display: flex;
	gap: 4px;
}
/* The shell's small button is 4px with a 0.5px ring and a downward shadow, which makes the top corners look sharper
   than the bottom ones. Both mode buttons share a 6px radius, and the selected one gets an inset ring that follows the
   radius instead of the offset shell shadow. */
.better-prompt-modes button.better-prompt-mode {
	border-radius: 6px;
	box-shadow: none;
}
.better-prompt-modes button.better-prompt-mode[data-variant="neutral"] {
	box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 14%, transparent);
}
.better-prompt-editor {
	box-sizing: border-box;
	width: 100%;
	flex: 1;
	min-height: 160px;
	padding: 10px 12px;
	border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	border-radius: 8px;
	background: color-mix(in srgb, currentColor 4%, transparent);
	color: inherit;
	font: inherit;
	line-height: 1.5;
	resize: none;
}
.better-prompt-editor:focus {
	border-color: color-mix(in srgb, currentColor 45%, transparent);
	outline: none;
}
.better-prompt-editor:focus-visible {
	outline: 2px solid color-mix(in srgb, currentColor 45%, transparent);
	outline-offset: 2px;
}
.better-prompt-editor:disabled {
	opacity: 0.65;
}
.better-prompt-preview {
	box-sizing: border-box;
	width: 100%;
	flex: 1;
	min-height: 160px;
	overflow-y: auto;
	padding: 10px 12px;
	border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	border-radius: 8px;
	background: color-mix(in srgb, currentColor 4%, transparent);
}
.better-prompt-actions {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	width: 100%;
}
.better-prompt-buttons {
	display: flex;
	gap: 8px;
}
.better-prompt-hint {
	margin: 0;
	font-size: 12px;
	opacity: 0.65;
}
.better-prompt-error {
	margin: 0;
	color: var(--v2-state-fg-danger, #e5484d);
	font-size: 12px;
}
`

// The shell identifies a session by server and id, and `SessionRef.key` joins them. A bare id can collide when two
// servers have sessions with the same id, so flow keys and status maps use this.
const sessionKey = (serverID: string, sessionID: string): string => `${serverID}\n${sessionID}`

// Event payloads come from the server's synced data; naming them keeps the per-server handlers checked even where the
// generic `Data.on` overload narrows through a template-literal event type.
type EventOf<T extends OpenCodeEvent["type"]> = Extract<OpenCodeEvent, { type: T }>
type RpcEvent = Extract<OpenCodeEvent, { type: `rpc.${string}` }>

export default Plugin.define({
	icons: { running: RUNNING_ICON },
	setup(ctx) {
		const [runs, setRuns] = createStore<RunMap>(emptyRuns())
		const [now, setNow] = createSignal(Date.now())
		let ticker: ReturnType<typeof setInterval> | undefined

		const ensureTicker = () => {
			if (ticker) return
			setNow(Date.now())
			ticker = setInterval(() => setNow(Date.now()), 1000)
		}
		const stopTicker = () => {
			if (!ticker) return
			clearInterval(ticker)
			ticker = undefined
		}
		const reconcileTicker = () => {
			if (Object.values(runs).some((run) => run.active)) ensureTicker()
			else stopTicker()
		}

		const helperParents = new Map<string, string>()
		// A deferred review's toast is a shortcut, not its owner: dismissing it must leave the review pending.
		const reviewToasts = new Map<string, ToastHandle>()

		const keyOfSession = (session: FlowSession): string => session.key ?? session.id
		const keyOfTarget = (target: FlowTarget): string =>
			target.key ?? (target.serverID ? sessionKey(target.serverID, target.sessionID) : target.sessionID)
		// The flow carries the server with every RPC, so a bare session id is never resolved against another server.
		// A session always has a server; the local client is only a fallback for a caller that omitted one.
		const clientFor = (serverID: string | undefined) => {
			if (!serverID) return ctx.client
			const client = ctx.servers.get(serverID)?.client
			if (!client) throw new Error("The server that owns this session is not available.")
			return client
		}
		const sessionRef = (target: FlowTarget) => {
			if (target.serverID) return { server: target.serverID, id: target.sessionID }
			const open = ctx.sessions.list().find((session) => session.id === target.sessionID)
			return open ? { server: open.server.id, id: open.id } : undefined
		}
		const directoryFor = (key: string) =>
			ctx.sessions.list().find((session) => session.key === key)?.location?.directory

		const dismissReviewToast = (key: string) => {
			reviewToasts.get(key)?.dismiss()
			reviewToasts.delete(key)
		}

		const coordinator = createReviewCoordinator({
			isCurrent: (key) => ctx.sessions.current()?.key === key,
		})

		// The coordinator only calls this while the session is current. Each dialog gets its own owner root, kept alive
		// until the review settles: the navigation effect may rerun while the route settles, and a dialog opened in its
		// scope would be disposed with that run.
		const showReview = (input: FlowReviewInput) =>
			new Promise<FlowReviewOutcome | null>((resolve) => {
				const key = keyOfTarget(input)
				let settled = false
				let sending = false
				let closedWhileSending = false
				let lastText = input.improved
				const roots = new Set<() => void>()

				function onAbort() {
					settle(null)
				}

				function settle(outcome: FlowReviewOutcome | null) {
					if (settled) return
					settled = true
					input.signal.removeEventListener("abort", onAbort)
					dismissReviewToast(key)
					for (const dispose of roots) dispose()
					roots.clear()
					resolve(outcome)
				}

				const mount = (text: string, error: string) => {
					if (settled) return
					dismissReviewToast(key)
					try {
						const root = createRoot((dispose) => {
							ctx.dialogs.open((dialog) => (
								<ReviewDialog
									ui={ctx.ui}
									dialog={dialog}
									text={text}
									initialError={error}
									copy={(value) => ctx.system.copy(value)}
									onSend={async (value) => {
										lastText = value
										await input.send(value)
									}}
									onSent={() => settle("sent")}
									onDiscard={() => settle("discarded")}
									onClosed={() => {
										if (settled) return
										// Escape and a backdrop click close the host dialog either way. While a send is in
										// flight that is not a decision: the send may still succeed, so wait for its outcome.
										if (sending) {
											closedWhileSending = true
											return
										}
										settle("discarded")
									}}
									onSendingChange={(value) => {
										sending = value
										if (value) closedWhileSending = false
									}}
									onSendError={(message) => {
										sending = false
										if (!closedWhileSending || settled) return
										closedWhileSending = false
										if (ctx.sessions.current()?.key === key) {
											mount(lastText, message)
											return
										}
										// The user moved on before the send failed. Do not acknowledge the result: the next
										// surface that visits the session adopts it again instead of losing it.
										ctx.toast.show({ title: "better-prompt", description: message, variant: "error" })
										settle(null)
									}}
								/>
							))
							return dispose
						})
						roots.add(root)
					} catch {
						// A dialog that cannot open leaves the result stored for the next surface instead of acknowledging it.
						settle(null)
					}
				}

				input.signal.addEventListener("abort", onAbort, { once: true })
				if (input.signal.aborted) {
					settle(null)
					return
				}
				// Defensive: a coordinator race must not draw one session's review over another. Null keeps the result.
				if (ctx.sessions.current()?.key !== key) {
					settle(null)
					return
				}
				mount(input.improved, "")
			})

		const review = (input: FlowReviewInput) => {
			const key = keyOfTarget(input)
			if (input.signal.aborted) return coordinator.present(key, input.signal, () => showReview(input))

			// System notification: the app shows it only while no window has focus, and a click opens the session.
			// `runID` makes the id stable across every open window, so only one notification and sound play.
			try {
				const session = sessionRef(input)
				void ctx.attention
					.notify({
						title: "better-prompt",
						message: input.sessionLabel
							? `Improved prompt ready for ${input.sessionLabel}.`
							: "Improved prompt ready for review.",
						...(session ? { session } : {}),
						id: `better-prompt:${input.runID}`,
					})
					.catch(() => {})
			} catch {
				// A synchronous throw from a best-effort notification must not block the review.
			}

			if (ctx.sessions.current()?.key !== key) {
				// The app is focused elsewhere, where system notifications are suppressed, so the in-app toast carries
				// the entry point. Review only opens the tab; the coordinator's focus call on arrival shows the dialog.
				const toast = ctx.toast.show({
					title: "Improved prompt ready",
					// The host deduplicates equal toasts. The short suffix keeps two background sessions from replacing
					// each other's entry point without showing the raw session id or server.
					description: deferredReviewDescription(input),
					persistent: true,
					actions: [
						{
							label: "Review",
							run: () => {
								const session = sessionRef(input)
								if (session) ctx.tabs.open(session, { focus: true })
							},
						},
						{ label: "Discard", run: () => coordinator.discard(key) },
					],
				})
				reviewToasts.get(key)?.dismiss()
				reviewToasts.set(key, toast)
				const result = coordinator.present(key, input.signal, () => showReview(input))
				// A deferred review keeps the toast as a shortcut for as long as it waits. Dismissing the toast by hand
				// does not settle anything; the review stays reachable when its session is visited.
				void result
					.finally(() => {
						if (reviewToasts.get(key) !== toast) return
						toast.dismiss()
						reviewToasts.delete(key)
					})
					.catch(() => {})
				return result
			}

			return coordinator.present(key, input.signal, () => showReview(input))
		}

		const flow = createFlow({
			currentSession: () => {
				const session = ctx.sessions.current()
				if (!session) return undefined
				return {
					id: session.id,
					key: session.key,
					label: labelFor(session.directory),
					serverID: session.server.id,
				}
			},
			start: (input, options) =>
				runWhenReady(
					() =>
						clientFor(input.serverID)
							.rpc(BetterPromptRpc)
							.start({ sessionID: input.sessionID, prompt: input.prompt }, options),
					options.signal,
				),
			poll: (input, options) =>
				runWhenReady(
					() =>
						clientFor(input.serverID)
							.rpc(BetterPromptRpc)
							.poll({ sessionID: input.sessionID }, options),
					options.signal,
				),
			ack: (input, options) =>
				runWhenReady(
					() =>
						clientFor(input.serverID)
							.rpc(BetterPromptRpc)
							.ack({ sessionID: input.sessionID, runID: input.runID }, options),
					options.signal,
				),
			cancel: (input, options) =>
				runWhenReady(
					() =>
						clientFor(input.serverID)
							.rpc(BetterPromptRpc)
							.cancel({ sessionID: input.sessionID }, options),
					options.signal,
				),
			send: async (input, options) => {
				await clientFor(input.serverID).session.prompt(
					{ sessionID: input.sessionID, text: input.text },
					options,
				)
			},
			review,
			toast: (variant, message, kind) => {
				// The review dialog and the timeline already confirm a send or discard. A host toast would sit in
				// the bottom-right corner next to the composer, so Desktop keeps this decision quiet.
				if (kind === "outcome") return
				const tone = variant === "success" || variant === "error" ? variant : "default"
				// Keep short outcomes to one line: the host gives a toast a fixed width, so a separate description row only
				// adds height. Long warnings and errors still get the description.
				if (variant === "success" || variant === "info") {
					ctx.toast.show({ title: message, variant: tone })
					return
				}
				ctx.toast.show({ title: "better-prompt", description: message, variant: tone })
			},
			started: (session, at) => {
				setRuns(produce((draft) => startSessionRun(draft, keyOfSession(session), at)))
				reconcileTicker()
			},
			finished: (session) => {
				setRuns(
					produce((draft) => {
						const run = draft[keyOfSession(session)]
						if (run) finishRun(run)
					}),
				)
				reconcileTicker()
			},
			cleared: (session) => {
				const key = keyOfSession(session)
				setRuns(produce((draft) => clearSessionRun(draft, key)))
				for (const [helperKey, parentKey] of helperParents) {
					if (parentKey === key) helperParents.delete(helperKey)
				}
				reconcileTicker()
			},
		})

		// A Desktop draft has no server session until its first message is sent, and a slash command does not create
		// one. The host keeps the draft's directory private, so the flow cannot start there. Keep the prompt and the
		// tab's key in the toast: Retry must target the session that tab grew into, not whichever tab is open then.
		const copyPrompt = (prompt: string) => {
			void ctx.system.copy(prompt).then(
				() => ctx.toast.show({ title: "Prompt copied.", variant: "success" }),
				() => ctx.toast.show({ title: "Could not copy the prompt.", variant: "error" }),
			)
		}
		const showDraftPrompt = (prompt: string, tabKey: string, retried = false) => {
			ctx.toast.show({
				title: "better-prompt",
				description: retried
					? "This session is still a draft. Send a message to create it, then retry."
					: "This new session is a draft. Send a message to create it, then retry, or copy the prompt.",
				variant: "error",
				persistent: true,
				actions: [
					{
						label: "Retry",
						run: () => {
							const target = resolveDraftTab(ctx.tabs.list(), tabKey)
							if (target.state === "session") {
								void flow.start(prompt, target.session)
								return
							}
							if (target.state === "draft") {
								// The host closes this toast once the action returns; show the next one after it.
								setTimeout(() => showDraftPrompt(prompt, tabKey, true), 0)
								return
							}
							// The host closes this toast once the action returns; show the next one after it.
							setTimeout(() => {
								ctx.toast.show({
									title: "better-prompt",
									description:
										"That draft tab was closed. Open a session and run /better-prompt again, or copy the prompt.",
									variant: "error",
									persistent: true,
									actions: [{ label: "Copy prompt", run: () => copyPrompt(prompt) }],
								})
							}, 0)
						},
					},
					{ label: "Copy prompt", run: () => copyPrompt(prompt) },
				],
			})
		}

		// The abort reaches every deferred/queued review through its signal, so the coordinator settles it without a
		// separate discard (which would also toast "discarded" before "cancelled").
		const cancel = async (session?: FlowSession) => {
			await flow.cancel(session)
		}

		// A reload mid-run or mid-review loses this window's local flow, but the server keeps the result until it is
		// acknowledged. Entering (or being on) the session adopts it, so the pill and review come back after Ctrl+R.
		// Runs started by this window are already tracked, and `adopt` skips a session with a live controller.
		createEffect(() => {
			const session = ctx.sessions.current()
			if (!session) return
			// Arriving at a session opens a review that finished while the user was elsewhere, including after an OS
			// notification click, without relying on the toast still being around.
			coordinator.focus(session.key)
			// A draft has no server-side session yet, so there is nothing to adopt and its id can still change.
			if (session.pending) return
			void flow.adopt({
				id: session.id,
				key: session.key,
				label: labelFor(session.directory),
				serverID: session.server.id,
			})
		})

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

		// Pushed events replace the poll wait and map helper tool calls back to the parent run. A server restarted with
		// the same id keeps its subscription; a server list change re-subscribes every server and drops old listeners.
		const eventOffs: Array<() => void> = []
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
						if (!runs[parentKey]) {
							for (const [helperKey, parent] of helperParents) {
								if (parent === parentKey) helperParents.delete(helperKey)
							}
						}
						flow.notify(sessionID)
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

		// Seed running and unanswered sessions once per server at startup. Visiting a session still adopts it as a
		// fallback for a run started in another window after this seed ran.
		const bootstrap = new AbortController()
		const bootstrapped = new Set<string>()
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
					void flow.adopt({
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
				// Seed once per connection: a server that reconnects may have finished a run while the window was offline.
				if (!server.connected) {
					bootstrapped.delete(serverID)
					continue
				}
				if (bootstrapped.has(serverID)) continue
				bootstrapped.add(serverID)
				void adoptActive(serverID)
			}
		})

		const offs = [
			ctx.add(Command, (): Command => ({
				id: "run",
				title: "Deepen a prompt",
				group: "Better prompt",
				section: "prompt",
				hidden: true,
				slash: { name: "better-prompt", arguments: true },
				run: (input) => {
					const prompt = input ?? ""
					if (!ctx.sessions.current()) {
						const active = ctx.tabs.list().find((tab) => tab.active)
						if (active && !active.session && prompt.trim()) {
							showDraftPrompt(prompt, active.key)
							return
						}
					}
					return flow.start(prompt)
				},
			})),
			ctx.add(Command, (): Command => ({
				id: "cancel",
				title: "Stop the running /better-prompt",
				group: "Better prompt",
				section: "prompt",
				hidden: true,
				slash: { name: "better-prompt-cancel" },
				run: () => void cancel(),
			})),
			ctx.add(ComposerPill, {
				id: "status",
				show: (input) => {
					const run = sessionRun(runs, input.session.key)
					if (!run?.active) return undefined
					return {
						icon: ctx.icons.running,
						...runningPill(run, now(), () =>
							void cancel({
								id: input.session.id,
								key: input.session.key,
								label: labelFor(input.session.directory),
								serverID: input.session.server.id,
							}),
						),
					}
				},
			}),
			ctx.add(Style, STYLE),
		]

		return () => {
			bootstrap.abort()
			for (const off of eventOffs.splice(0)) off()
			// Abort flow work before disposing the coordinator so a review it resolves as "surface went away" sees an
			// aborted controller and never acknowledges the stored result.
			flow.dispose()
			coordinator.dispose()
			for (const toast of reviewToasts.values()) toast.dismiss()
			reviewToasts.clear()
			helperParents.clear()
			stopTicker()
			for (const off of offs) off()
		}
	},
})
