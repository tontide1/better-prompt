import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createSignal, onCleanup, Show } from "solid-js"
import { BetterPromptRpc } from "./rpc.ts"
import {
	beginText,
	beginTool,
	callTool,
	emptyRun,
	finishTool,
	pushDelta,
	resetRun,
	type RunState,
} from "./run-state.ts"

const ANSWERS = [
	"working out what a pro would do",
	"finding the rawest material",
	"picking the methods and tools",
	"deciding what would prove it right",
]

export default Plugin.define({
	id: "better-prompt.tui",
	setup(context) {
		const [state, setState] = context.storage.memory<RunState>("better-prompt.run", { initial: emptyRun() })
		const projectDir = () => context.location?.directory ?? context.data.location.default().directory
		const controller = new AbortController()

		// A hot reload shares the memory store but loses the in-flight continuation, so a leftover run is stale.
		if (state.started > 0) setState((draft) => Object.assign(draft, emptyRun()))

		const toast = (variant: "info" | "success" | "warning" | "error", message: string) =>
			context.ui.toast.show({ title: "better-prompt", message, variant })

		const busy = () => state.started > 0
		const track = (sessionID: string) => state.helper !== "" && state.helper === sessionID

		const offs = [
			context.data.on("session.text.started", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => beginText(draft))
			}),
			context.data.on("session.text.delta", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => pushDelta(draft, event.data.delta))
			}),
			context.data.on("session.tool.input.started", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => beginTool(draft, { id: event.data.id, name: event.data.name }))
			}),
			context.data.on("session.tool.called", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => callTool(draft, { id: event.data.id, input: event.data.input }, projectDir()))
			}),
			context.data.on("session.tool.success", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => finishTool(draft, event.data.id, "ok"))
			}),
			context.data.on("session.tool.failed", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => finishTool(draft, event.data.id, "failed"))
			}),
		]

		// Subscribed once for the plugin lifetime: subscribing at `run()` time races the event the server emits first.
		offs.push(
			context.client.rpc(BetterPromptRpc).events.on("started", (event) => {
				if (event.data.sessionID !== state.sessionID) return
				setState((draft) => {
					draft.helper = event.data.helperSessionID
				})
			}),
		)

		const review = (text: string) =>
			new Promise<boolean>((resolve) => {
				let settled = false
				const settle = (send: boolean) => {
					if (settled) return
					settled = true
					resolve(send)
				}
				const finish = (send: boolean) => {
					if (settled) return
					settle(send)
					context.ui.dialog.clear()
				}
				context.ui.dialog.show(
					() => <Review text={text} finish={finish} />,
					() => settle(false),
				)
				// show() resets presentation options, so this has to run after it.
				context.ui.dialog.set({ size: "large", centered: true })
			})

		const start = async (prompt: string) => {
			if (busy()) {
				toast("warning", "/better-prompt is already running; /better-prompt-cancel stops it.")
				return
			}
			const route = context.ui.router.current()
			if (route.type !== "session") {
				toast("error", "/better-prompt needs an open session.")
				return
			}
			const sessionID = route.sessionID
			setState((draft) => resetRun(draft, sessionID, Date.now()))

			const client = context.client
			try {
				const result = await client
					.rpc(BetterPromptRpc)
					.run({ sessionID, prompt: prompt.trim() }, { signal: controller.signal })
				if (!result.ok) {
					if (result.reason !== "cancelled") toast("error", `better-prompt failed: ${result.message}`)
					return
				}
				if (!(await review(result.improved))) {
					toast("info", "Improved prompt discarded.")
					return
				}
				await client.session.prompt({ sessionID, text: result.improved })
				toast("success", "Improved prompt sent.")
			} catch (error) {
				if (controller.signal.aborted) return
				toast("error", `better-prompt failed: ${error instanceof Error ? error.message : String(error)}`)
			} finally {
				setState((draft) => Object.assign(draft, emptyRun()))
			}
		}

		const cancel = async () => {
			const route = context.ui.router.current()
			if (route.type !== "session") return
			try {
				const result = await context.client.rpc(BetterPromptRpc).cancel({ sessionID: route.sessionID })
				toast("info", result.cancelled ? "/better-prompt cancelled." : "No /better-prompt is running.")
			} catch (error) {
				toast("error", `better-prompt cancel failed: ${error instanceof Error ? error.message : String(error)}`)
			}
		}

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
					run: () => cancel(),
				},
			],
		}))

		offs.push(
			context.ui.slot({
				append: "prompt.footer.status",
				render: (input) => (
					<Show when={Boolean(input.sessionID) && input.sessionID === state.sessionID && state.started > 0}>
						<Status state={state} />
					</Show>
				),
			}),
		)

		return () => {
			controller.abort()
			for (const off of offs) off()
		}
	},
})

function Status(props: { state: RunState }) {
	const [now, setNow] = createSignal(Date.now())
	const timer = setInterval(() => setNow(Date.now()), 1000)
	onCleanup(() => clearInterval(timer))

	const header = () => {
		const progress = props.state
		const stage = progress.writingPrompt ? 6 : progress.answered
		const meter = Array.from({ length: 6 }, (_, index) => (index < stage ? "▰" : "▱")).join("")
		const phase = progress.writingPrompt
			? "writing the prompt"
			: progress.answered > 0
				? `${ANSWERS[progress.answered - 1]} (${progress.answered} of 4)`
				: "reading your code and files"
		return `better-prompt ${meter} ${phase}`
	}

	const clock = () => {
		const seconds = Math.max(0, Math.floor((now() - props.state.started) / 1000))
		return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
	}

	const tools = () => {
		const progress = props.state
		const suffix = progress.lastLabel
			? ` · ${progress.lastState === "failed" ? "✗" : progress.lastState === "ok" ? "✓" : "•"} ${progress.lastLabel.slice(0, 32)}`
			: ""
		return `${progress.toolCount} tool${progress.toolCount === 1 ? "" : "s"}${progress.failedCount ? ` · ${progress.failedCount} failed` : ""}${suffix}`
	}

	return (
		<text>
			{header()} · {clock()} · {tools()}
		</text>
	)
}

function Review(props: { text: string; finish: (send: boolean) => void }) {
	const context = usePlugin()
	let done = false
	const finish = (send: boolean) => {
		if (done) return
		done = true
		props.finish(send)
	}

	// Let the dialog host own Esc: it clears a text selection before it closes the dialog.
	context.keymap.layer(() => ({
		mode: "modal",
		commands: [
			{ id: "better-prompt.review.send", title: "Send the improved prompt", bind: "return", run: () => finish(true) },
		],
	}))

	return (
		<box flexDirection="column" width="100%" height="100%">
			<text>Improved prompt. Press Enter to send it to this session.</text>
			<scrollbox flexGrow={1} minHeight={0} focused>
				<text>{props.text}</text>
			</scrollbox>
			<text>Enter send · Esc discard · ↑↓ scroll · select text to copy</text>
		</box>
	)
}
