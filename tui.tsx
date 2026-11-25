import { Plugin } from "@opencode/plugin/tui"
import { createSignal, onCleanup, Show } from "solid-js"
import { BetterPromptRpc } from "./rpc.ts"
import { failureMessage } from "./failure.ts"
import { runWhenReady } from "./plugin-ready.ts"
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

const RAINBOW = ["#ff4d4d", "#ff9f1a", "#ffe74c", "#3ddc84", "#2ec4ff", "#4f7cff", "#b06cff"]
const BLOCKS = 3

// Six-to-seven-color band: each frame shifts every block one palette step to the right.
const rainbowBlocks = (frame: number): string[] =>
	Array.from({ length: BLOCKS }, (_, index) => RAINBOW[(index - frame + RAINBOW.length * 100) % RAINBOW.length]!)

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
			new Promise<string | null>((resolve) => {
				let settled = false
				const settle = (value: string | null) => {
					if (settled) return
					settled = true
					resolve(value)
				}
				const finish = (value: string | null) => {
					if (settled) return
					settle(value)
					context.ui.dialog.clear()
				}
				context.ui.dialog.show(
					() => <Review text={text} finish={finish} />,
					() => settle(null),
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
				const result = await runWhenReady(
					() => client.rpc(BetterPromptRpc).run({ sessionID, prompt: prompt.trim() }, { signal: controller.signal }),
					controller.signal,
				)
				// The helper stopped; freeze the footer while the review dialog is open.
				setState((draft) => {
					draft.active = false
				})
				if (!result.ok) {
					if (result.reason !== "cancelled") toast("error", `better-prompt failed: ${result.message}`)
					return
				}
				const edited = await review(result.improved)
				if (edited === null) {
					toast("info", "Improved prompt discarded.")
					return
				}
				await client.session.prompt({ sessionID, text: edited })
				toast("success", "Improved prompt sent.")
			} catch (error) {
				if (controller.signal.aborted) return
				toast("error", `better-prompt failed: ${failureMessage(error)}`)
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
				toast("error", `better-prompt cancel failed: ${failureMessage(error)}`)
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
	const [frame, setFrame] = createSignal(0)
	const clockTimer = setInterval(() => setNow(Date.now()), 1000)
	const rainbowTimer = setInterval(() => {
		if (props.state.active) setFrame((value) => value + 1)
	}, 120)
	onCleanup(() => {
		clearInterval(clockTimer)
		clearInterval(rainbowTimer)
	})

	const clock = () => {
		const seconds = Math.max(0, Math.floor((now() - props.state.started) / 1000))
		return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
	}

	const tools = () => {
		const progress = props.state
		return `${progress.toolCount} tool${progress.toolCount === 1 ? "" : "s"}${progress.failedCount ? ` · ${progress.failedCount} failed` : ""}`
	}

	return (
		<text>
			better-prompt{" "}
			{rainbowBlocks(frame()).map((color) => (
				// @ts-expect-error SpanProps omits fg, but SpanRenderable forwards TextNodeOptions at runtime.
				<span fg={color}>▱</span>
			))}
			{" · "}
			{clock()}
			{" · "}
			{tools()}
		</text>
	)
}

function Review(props: { text: string; finish: (value: string | null) => void }) {
	const [error, setError] = createSignal("")
	let editor: { readonly plainText: string } | undefined
	let done = false
	const finish = (next: string | null) => {
		if (done) return
		if (next !== null && !next.trim()) {
			setError("Prompt is empty; add text or press Esc to discard.")
			return
		}
		done = true
		props.finish(next)
	}

	return (
		<box width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				width="80%"
				maxWidth={110}
				height="70%"
				maxHeight={28}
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
					onSubmit={() => finish(editor?.plainText ?? props.text)}
					keyBindings={[{ name: "return", ctrl: true, action: "submit" }]}
				/>
				<text>{error() || "Ctrl+Enter send · Esc discard · ↑↓ scroll"}</text>
			</box>
		</box>
	)
}
