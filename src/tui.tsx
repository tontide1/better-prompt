import type { OpenCodeEvent } from "@opencode/client/promise"
import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createRoot, createSignal, onCleanup, Show } from "solid-js"
import { BetterPromptRpc } from "./rpc.ts"
import { failureMessage } from "./failure.ts"
import { createFlow, type FlowReviewInput, type FlowReviewOutcome } from "./flow.ts"
import { createReviewCoordinator } from "./review-coordinator.ts"
import { runWhenReady } from "./plugin-ready.ts"
import { rainbowBlocks } from "./rainbow.ts"
import { needsHomeSession } from "./tui/home.ts"
import {
	beginTool,
	callTool,
	clearSessionRun,
	emptyRuns,
	elapsedSeconds,
	finishRun,
	finishTool,
	parentForHelper,
	sessionRun,
	setRunHelper,
	startSessionRun,
	type RunMap,
	type RunState,
} from "./run-state.ts"

// Plugin RPC events arrive on the same synced event bus as tool events; subscribing there survives an SSE reconnect,
// unlike an async client subscription that dies with the connection.
type RpcEvent = Extract<OpenCodeEvent, { type: `rpc.${string}` }>

export default Plugin.define({
	id: "better-prompt.tui",
	setup(context) {
		const [state, setState] = context.storage.memory<RunMap>("better-prompt.runs", { initial: emptyRuns() })
		const projectDir = () => context.location?.directory ?? context.data.location.default().directory
		// `renderer.height` is a mutable number, not a signal; the dialog needs a resize event to recompute its rows.
		const [rows, setRows] = createSignal(context.renderer.height)
		const onResize = (_width: number, height: number) => setRows(height)
		context.renderer.on("resize", onResize)

		// A hot reload shares the memory store but loses every in-flight continuation, so leftover runs are stale.
		if (Object.keys(state).length > 0) {
			setState((draft) => {
				for (const sessionID of Object.keys(draft)) delete draft[sessionID]
			})
		}

		const toast = (variant: "info" | "success" | "warning" | "error", message: string) =>
			context.ui.toast.show({ title: "better-prompt", message, variant })

		const updateRun = (helperSessionID: string, update: (run: RunState) => void) => {
			const sessionID = parentForHelper(state, helperSessionID)
			if (!sessionID) return
			setState((draft) => {
				const run = draft[sessionID]
				if (run) update(run)
			})
		}

		const offs = [
			context.data.on("session.tool.input.started", (event) => {
				updateRun(event.data.sessionID, (run) => beginTool(run, { id: event.data.id, name: event.data.name }))
			}),
			context.data.on("session.tool.called", (event) => {
				updateRun(event.data.sessionID, (run) =>
					callTool(run, { id: event.data.id, input: event.data.input }, projectDir()),
				)
			}),
			context.data.on("session.tool.success", (event) => {
				updateRun(event.data.sessionID, (run) => finishTool(run, event.data.id, "ok"))
			}),
			context.data.on("session.tool.failed", (event) => {
				updateRun(event.data.sessionID, (run) => finishTool(run, event.data.id, "failed"))
			}),
		]

		// Subscribed once for the plugin lifetime: subscribing at `start()` time races the event the server emits first.
		offs.push(
			context.data.on("rpc.better-prompt.started", (event: RpcEvent) => {
				const sessionID = event.data.sessionID
				const helperSessionID = event.data.helperSessionID
				if (typeof sessionID !== "string" || typeof helperSessionID !== "string") return
				setState((draft) => {
					setRunHelper(draft, sessionID, helperSessionID)
				})
			}),
		)

		const currentSessionID = () => {
			const route = context.ui.router.current()
			return route.type === "session" ? route.sessionID : undefined
		}

		// A review that finishes while another session is open stays deferred until the router visits its session. The
		// coordinator owns that queue, so a dialog never opens over an unrelated session and a discard never wedges others.
		const coordinator = createReviewCoordinator({
			isCurrent: (key) => currentSessionID() === key,
		})

		// The coordinator holds a review while its session is in the background, so this runs only for the current
		// session. The promise settles once: "sent", "discarded", or null when the surface went away without deciding.
		// The flow then leaves the stored result for the next surface instead of acknowledging it.
		const showReview = (input: FlowReviewInput) =>
			new Promise<FlowReviewOutcome | null>((resolve) => {
				let settled = false
				let sending = false
				let open = false
				let submitted = input.improved

				const settle = (outcome: FlowReviewOutcome | null) => {
					if (settled) return
					settled = true
					input.signal.removeEventListener("abort", onAbort)
					resolve(outcome)
					if (open) {
						open = false
						context.ui.dialog.clear()
					}
				}
				const onAbort = () => settle(null)

				const present = (text: string, error: string) => {
					if (settled) return
					open = true
					try {
						context.ui.dialog.show(
							() => (
								<Review
									text={text}
									initialError={error}
									rows={() => rows()}
									send={async (value) => {
										sending = true
										submitted = value
										try {
											await input.send(value)
										} catch (cause) {
											sending = false
											if (settled) return
											// A host close during the send must not discard the result. Reopen with the submitted
											// text and the failure so the user can retry without the result being acknowledged.
											if (!open) {
												if (currentSessionID() === input.sessionID) {
													present(submitted, failureMessage(cause))
												} else {
													// The user moved on before the send failed. Do not open Session A's dialog over
													// Session B: toast the error and leave the result for when they return.
													context.ui.toast.show({
														title: "better-prompt",
														message: failureMessage(cause),
														variant: "error",
														sessionID: input.sessionID,
													})
													settle(null)
												}
											}
											throw cause
										}
										sending = false
										settle("sent")
									}}
								/>
							),
							() => {
								open = false
								if (settled) return
								// A close while sending is not a decision: the send outcome decides, and a failure reopens.
								if (sending) return
								settle("discarded")
							},
						)
						// show() resets presentation options, so this has to run after it.
						context.ui.dialog.set({ size: "large", centered: true })
					} catch {
						open = false
						settle(null)
					}
				}

				input.signal.addEventListener("abort", onAbort, { once: true })
				if (input.signal.aborted) {
					settle(null)
					return
				}
				present(input.improved, "")
			})

		const review = (input: FlowReviewInput) => {
			// The notification is best-effort and belongs to the review's arrival, not the dialog opening: a review that
			// finishes while another session is open still has to reach the user.
			try {
				void context.attention
					.notify({
						title: "better-prompt",
						message: `Improved prompt ready for review in session ${input.sessionID}.`,
					})
					.catch(() => {})
			} catch {
				// A synchronous throw from a best-effort notification must not block the dialog.
			}
			if (currentSessionID() !== input.sessionID) {
				// A notification is usually suppressed while the app is focused, so a review that finishes in the
				// background also needs an in-app entry point that names its session.
				// No explicit title: the host then uses the session's title, which says which background session
				// finished, and still offers to open it.
				context.ui.toast.show({
					message: "better-prompt: improved prompt ready for review.",
					variant: "info",
					sessionID: input.sessionID,
				})
			}
			return coordinator.present(input.sessionID, input.signal, () => showReview(input))
		}

		const flow = createFlow({
			currentSession: () => {
				const sessionID = currentSessionID()
				return sessionID ? { id: sessionID } : undefined
			},
			start: (input, options) =>
				runWhenReady(
					() =>
						context.client
							.rpc(BetterPromptRpc)
							.start({ sessionID: input.sessionID, prompt: input.prompt }, options),
					options.signal,
				),
			poll: (input, options) =>
				runWhenReady(
					() => context.client.rpc(BetterPromptRpc).poll({ sessionID: input.sessionID }, options),
					options.signal,
				),
			ack: (input, options) =>
				runWhenReady(
					() =>
						context.client
							.rpc(BetterPromptRpc)
							.ack({ sessionID: input.sessionID, runID: input.runID }, options),
					options.signal,
				),
			cancel: (input, options) =>
				runWhenReady(
					() => context.client.rpc(BetterPromptRpc).cancel({ sessionID: input.sessionID }, options),
					options.signal,
				),
			send: async (input, options) => {
				await context.client.session.prompt({ sessionID: input.sessionID, text: input.text }, options)
			},
			review,
			toast,
			started: (session, at) => setState((draft) => startSessionRun(draft, session.id, at)),
			finished: (session) =>
				setState((draft) => {
					const run = draft[session.id]
					if (run) finishRun(run)
				}),
			cleared: (session) => setState((draft) => clearSessionRun(draft, session.id)),
		})

		// The TUI home screen has a directory but no session until its first message. A slash command runs before that
		// message, so create the session here and run the flow on it. Inside a session the routed one is used.
		let creatingHomeSession = false
		const start = async (prompt: string) => {
			if (!needsHomeSession(context.ui.router.current(), prompt)) return flow.start(prompt)
			if (creatingHomeSession) {
				toast("info", "/better-prompt is already creating a session.")
				return
			}
			creatingHomeSession = true
			try {
				const model = context.ui.model.current()
				const created = await context.client.session.create({
					location: { directory: projectDir() },
					...(model
						? {
								model: {
									id: model.modelID,
									providerID: model.providerID,
									...(model.variant ? { variant: model.variant } : {}),
								},
							}
						: {}),
				})
				context.ui.router.navigate({ type: "session", sessionID: created.id })
				await flow.start(prompt, { id: created.id })
			} catch (error) {
				toast("error", failureMessage(error))
			} finally {
				creatingHomeSession = false
			}
		}

		// Pushed completion wakes the fallback wait at once; the adaptive poll still covers a missed or reconnected event.
		// Subscribed once for the plugin lifetime, like `started`.
		offs.push(
			context.data.on("rpc.better-prompt.finished", (event: RpcEvent) => {
				const sessionID = event.data.sessionID
				if (typeof sessionID === "string") flow.notify(sessionID)
			}),
		)

		// A run started before this TUI opened (or before a hot reload) lives on the server; entering its session picks
		// it up so closing the terminal mid-run no longer loses the review. The server result stays until it is reviewed.
		const disposeAdopt = createRoot((dispose) => {
			createEffect(() => {
				const route = context.ui.router.current()
				if (route.type !== "session") return
				void flow.adopt({ id: route.sessionID, key: route.sessionID })
				// A review deferred while another session was open opens as soon as its session is routed.
				coordinator.focus(route.sessionID)
			})
			return dispose
		})

		// Runs the server already knows (started from another surface or before a reload) are adopted once at setup.
		// This does not block setup; a failed probe is quiet because the per-route adopt still covers later runs.
		const boot = new AbortController()
		void runWhenReady(() => context.client.rpc(BetterPromptRpc).active({}, { signal: boot.signal }), boot.signal)
			.then((active) => {
				if (boot.signal.aborted) return
				for (const session of active.sessions) {
					void flow.adopt({ id: session.sessionID, key: session.sessionID })
				}
			})
			.catch(() => {})

		context.keymap.layer(() => ({
			mode: "global",
			commands: [
				{
					id: "better-prompt.run",
					title: "Deepen a prompt",
					group: "Better prompt",
					slash: { name: "better-prompt", arguments: true },
					run: (input) => start(input ?? ""),
				},
				{
					id: "better-prompt.cancel",
					title: "Stop the running /better-prompt",
					group: "Better prompt",
					slash: { name: "better-prompt-cancel" },
					// The abort reaches every deferred/queued review through its signal, so the coordinator settles it
					// without a separate discard (which would also toast "discarded" before "cancelled").
					run: () => void flow.cancel(),
				},
			],
		}))

		offs.push(
			context.ui.slot({
				append: "prompt.footer.status",
				render: (input) => {
					const run = () => sessionRun(state, input.sessionID)
					return (
						<Show when={run()?.started ? run() : undefined}>
							{(current) => <Status state={current()} />}
						</Show>
					)
				},
			}),
		)

		return () => {
			boot.abort()
			context.renderer.off("resize", onResize)
			disposeAdopt()
			// Abort controllers first so a deferred review resolved by the coordinator sees an aborted life signal and
			// leaves the server result unacknowledged for the next surface.
			flow.dispose()
			coordinator.dispose()
			for (const off of offs) off()
		}
	},
})

function Status(props: { state: RunState }) {
	const [now, setNow] = createSignal(Date.now())
	const [frame, setFrame] = createSignal(0)
	// Only animate while the helper is running; the effect's cleanup also stops both timers when it finishes.
	createEffect(() => {
		if (!props.state.active) return
		// Setting the clock immediately avoids showing the previous run's value for up to a second after a switch.
		setNow(Date.now())
		const clockTimer = setInterval(() => setNow(Date.now()), 1000)
		const rainbowTimer = setInterval(() => setFrame((value) => value + 1), 120)
		onCleanup(() => {
			clearInterval(clockTimer)
			clearInterval(rainbowTimer)
		})
	})

	const clock = () => {
		const seconds = elapsedSeconds(props.state, now())
		return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
	}
	const colors = () => rainbowBlocks(frame())

	return (
		<text>
			better-prompt{" "}
			{/* Static nodes with a reactive color: no span teardown every animation frame. Solid reads text-node colors
			    from `style`, not from a direct `fg` prop. */}
			<span style={{ fg: colors()[0] }}>▱</span>
			<span style={{ fg: colors()[1] }}>▱</span>
			<span style={{ fg: colors()[2] }}>▱</span>
			{" · "}
			{clock()}
		</text>
	)
}

function Review(props: {
	text: string
	rows: () => number
	initialError?: string
	send: (value: string) => Promise<void>
}) {
	const [error, setError] = createSignal(props.initialError ?? "")
	const [sending, setSending] = createSignal(false)
	let editor: { readonly plainText: string; focus(): void } | undefined
	let live = true
	onCleanup(() => {
		live = false
	})

	const submit = async () => {
		if (sending()) return
		const value = editor?.plainText ?? props.text
		if (!value.trim()) {
			setError("Prompt is empty; add text or press Esc to discard.")
			return
		}
		setSending(true)
		try {
			await props.send(value)
		} catch (cause) {
			// A dialog reopened after a host close during the send owns the failure; this instance is already unmounted.
			if (!live) return
			// The dialog stays mounted with the edited buffer; only the failure is shown.
			setError(failureMessage(cause))
			setSending(false)
			editor?.focus()
		}
	}

	// The dialog panel takes its height from this box, so a bounded row count keeps its
	// background tight around the border instead of stretching to the renderer.
	const height = () => Math.max(8, Math.min(28, Math.floor(props.rows() * 0.7)))

	return (
		<box
			width="100%"
			height={height()}
			padding={1}
			border
			borderStyle="rounded"
			title="Improved prompt"
			titleAlignment="center"
			flexDirection="column"
			gap={1}
		>
			<textarea
				ref={(node) => {
					editor = node
				}}
				flexGrow={1}
				minHeight={0}
				focused
				initialValue={props.text}
				onContentChange={() => {
					if (error()) setError("")
				}}
				onSubmit={() => void submit()}
				keyBindings={[
					{ name: "return", action: "submit" },
					{ name: "return", shift: true, action: "newline" },
				]}
			/>
			<text>{error() || "Enter send · Shift+Enter newline · Esc discard"}</text>
		</box>
	)
}
