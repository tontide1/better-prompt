import { createEffect, createRoot, createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { Command, ComposerPill, Plugin, Style, type ToastHandle } from "@opencode/plugin/gui"
import {
	createFlow,
	type FlowReviewInput,
	type FlowReviewOutcome,
	type FlowSession,
	type FlowTarget,
} from "../client/flow.ts"
import { createReviewCoordinator } from "../client/review-coordinator.ts"
import { createReviewLifecycle } from "../client/review-lifecycle.ts"
import { createRpcTransport } from "../client/rpc-transport.ts"
import {
	clearSessionRun,
	emptyRuns,
	finishRun,
	sessionRun,
	startSessionRun,
	type RunMap,
} from "../client/run-state.ts"
import { keyOfSession, keyOfTarget } from "../client/session-key.ts"
import { SERVER_UNAVAILABLE } from "../shared/messages.ts"
import { labelFor } from "./draft.ts"
import { createDraftPromptToast } from "./draft-toast.ts"
import { createGuiEvents } from "./events.ts"
import { runningPill } from "./pill.ts"
import { ReviewDialog } from "./review.tsx"
import { deferredReviewDescription } from "./toast.ts"
import { RUNNING_ICON, STYLE } from "./styles.ts"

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

		// A deferred review's toast is a shortcut, not its owner: dismissing it must leave the review pending.
		const reviewToasts = new Map<string, ToastHandle>()

		// The flow carries the server with every RPC, so a bare session id is never resolved against another server.
		// A session always has a server; the local client is only a fallback for a caller that omitted one.
		const clientFor = (serverID: string | undefined) => {
			if (!serverID) return ctx.client
			const client = ctx.servers.get(serverID)?.client
			if (!client) throw new Error(SERVER_UNAVAILABLE)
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
				const lifecycle = createReviewLifecycle(input.improved)
				const roots = new Set<() => void>()

				const settle = (outcome: FlowReviewOutcome | null) => {
					if (!lifecycle.settle(outcome)) return
					input.signal.removeEventListener("abort", onAbort)
					dismissReviewToast(key)
					for (const dispose of roots) dispose()
					roots.clear()
					resolve(outcome)
				}
				const onAbort = () => settle(null)

				const mount = (text: string, error: string) => {
					if (lifecycle.settled) return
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
										lifecycle.beginSend(value)
										await input.send(value)
									}}
									onSent={() => {
										lifecycle.endSend()
										settle("sent")
									}}
									onDiscard={() => settle("discarded")}
									onClosed={() => {
										// Escape and a backdrop click close the host dialog either way. While a send is in
										// flight that is not a decision: the send may still succeed, so wait for its outcome.
										if (lifecycle.close() === "discard") settle("discarded")
									}}
									onSendError={(message) => {
										// The send only fails after a host close; a dialog that is still open shows it itself.
										if (lifecycle.sendFailed() === "ignore") return
										if (ctx.sessions.current()?.key === key) {
											mount(lifecycle.text, message)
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

		const transport = createRpcTransport(clientFor)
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
			...transport,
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
				events.forgetParent(key)
				reconcileTicker()
			},
		})

		const events = createGuiEvents({
			ctx,
			flow: () => flow,
			runs,
			setRuns,
			directoryFor,
			labelFor,
		})
		events.subscribe()
		events.bootstrap()

		const draftPrompt = createDraftPromptToast({ ctx, flow })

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
							draftPrompt.show(prompt, active.key)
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
				run: () => void flow.cancel(),
			})),
			ctx.add(ComposerPill, {
				id: "status",
				show: (input) => {
					const run = sessionRun(runs, input.session.key)
					if (!run?.active) return undefined
					return {
						icon: ctx.icons.running,
						...runningPill(run, now(), () =>
							void flow.cancel({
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
			// Abort flow work before disposing the coordinator so a review it resolves as "surface went away" sees an
			// aborted controller and never acknowledges the stored result.
			events.dispose()
			flow.dispose()
			coordinator.dispose()
			for (const toast of reviewToasts.values()) toast.dismiss()
			reviewToasts.clear()
			stopTicker()
			for (const off of offs) off()
		}
	},
})
