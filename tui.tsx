import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createSignal, onCleanup, Show } from "solid-js"
import { replyProgress, toolLabel } from "./better-prompt.ts"
import { BetterPromptRpc, type RunResult } from "./rpc.ts"

const ANSWERS = [
	"working out what a pro would do",
	"finding the rawest material",
	"picking the methods and tools",
	"deciding what would prove it right",
]

type ToolState = "running" | "ok" | "failed"

interface HelperTool {
	id: string
	name: string
	label: string
	state: ToolState
}

interface RunState {
	sessionID: string
	helper: string
	text: string
	started: number
	tools: HelperTool[]
}

const emptyRun = (): RunState => ({ sessionID: "", helper: "", text: "", started: 0, tools: [] })

export default Plugin.define({
	id: "better-prompt.tui",
	setup(context) {
		const [state, setState] = context.storage.memory<RunState>("better-prompt.run", { initial: emptyRun() })
		const projectDir = () => context.location?.directory ?? context.data.location.default().directory
		let busy = false

		const toast = (variant: "info" | "success" | "warning" | "error", message: string) =>
			context.ui.toast.show({ title: "better-prompt", message, variant })

		const track = (sessionID: string) => state.helper !== "" && state.helper === sessionID

		const offs = [
			context.data.on("session.text.started", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => {
					draft.text = ""
				})
			}),
			context.data.on("session.text.delta", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => {
					draft.text += event.data.delta
				})
			}),
			context.data.on("session.tool.input.started", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => {
					draft.tools.push({ id: event.data.id, name: event.data.name, label: event.data.name, state: "running" })
				})
			}),
			context.data.on("session.tool.called", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => {
					const tool = draft.tools.find((candidate) => candidate.id === event.data.id)
					if (tool) tool.label = toolLabel(tool.name, event.data.input, projectDir())
				})
			}),
			context.data.on("session.tool.success", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => {
					const tool = draft.tools.find((candidate) => candidate.id === event.data.id)
					if (tool) tool.state = "ok"
				})
			}),
			context.data.on("session.tool.failed", (event) => {
				if (!track(event.data.sessionID)) return
				setState((draft) => {
					const tool = draft.tools.find((candidate) => candidate.id === event.data.id)
					if (tool) tool.state = "failed"
				})
			}),
		]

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
				context.ui.dialog.set({ size: "large", centered: true })
				context.ui.dialog.show(
					() => <Review text={text} finish={finish} />,
					() => settle(false),
				)
			})

		const start = async (prompt: string) => {
			if (busy) {
				toast("warning", "/better-prompt is already running; /better-prompt-cancel stops it.")
				return
			}
			const route = context.ui.router.current()
			if (route.type !== "session") {
				toast("error", "/better-prompt needs an open session.")
				return
			}
			const sessionID = route.sessionID
			busy = true
			setState((draft) => {
				Object.assign(draft, emptyRun())
				draft.sessionID = sessionID
				draft.started = Date.now()
			})

			const client = context.client
			const off = client.rpc(BetterPromptRpc).events.on("started", (event) => {
				const data = event.data as { sessionID: string; helperSessionID: string }
				if (data.sessionID !== sessionID) return
				setState((draft) => {
					draft.helper = data.helperSessionID
				})
			})
			try {
				const result = (await client.rpc(BetterPromptRpc).run({ sessionID, prompt: prompt.trim() })) as RunResult
				if (!result.ok) {
					if (result.reason !== "cancelled") toast("error", `better-prompt failed: ${result.message ?? "unknown error"}`)
					return
				}
				if (!result.improved) return
				if (!(await review(result.improved))) {
					toast("info", "Improved prompt discarded.")
					return
				}
				await client.session.prompt({ sessionID, text: result.improved })
				toast("success", "Improved prompt sent.")
			} catch (error) {
				toast("error", `better-prompt failed: ${error instanceof Error ? error.message : String(error)}`)
			} finally {
				off()
				busy = false
				setState((draft) => {
					Object.assign(draft, emptyRun())
				})
			}
		}

		const cancel = async () => {
			const route = context.ui.router.current()
			if (route.type !== "session") return
			const result = (await context.client.rpc(BetterPromptRpc).cancel({ sessionID: route.sessionID })) as {
				cancelled: boolean
			}
			toast("info", result.cancelled ? "/better-prompt cancelled." : "No /better-prompt is running.")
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
			bindings: ["better-prompt.run", "better-prompt.cancel"],
		}))

		context.ui.slot({
			append: "prompt.footer.status",
			render: (input) => (
				<Show when={Boolean(input.sessionID) && input.sessionID === state.sessionID && state.started > 0}>
					<Status state={state} />
				</Show>
			),
		})

		return () => {
			for (const off of offs) off()
		}
	},
})

function Status(props: { state: RunState }) {
	const [now, setNow] = createSignal(Date.now())
	const timer = setInterval(() => setNow(Date.now()), 1000)
	onCleanup(() => clearInterval(timer))

	const line = () => {
		const progress = replyProgress(props.state.text)
		const stage = progress.writingPrompt ? 6 : progress.answered
		const meter = Array.from({ length: 6 }, (_, index) => (index < stage ? "▰" : "▱")).join("")
		const phase = progress.writingPrompt
			? "writing the prompt"
			: progress.answered > 0
				? `${ANSWERS[progress.answered - 1]} (${progress.answered} of 4)`
				: "reading your code and files"
		const seconds = Math.max(0, Math.floor((now() - props.state.started) / 1000))
		const clock = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
		const tools = props.state.tools
		const failed = tools.filter((tool) => tool.state === "failed").length
		const last = tools[tools.length - 1]
		const suffix = last
			? ` · ${last.state === "failed" ? "✗" : last.state === "ok" ? "✓" : "•"} ${last.label.slice(0, 32)}`
			: ""
		return `better-prompt ${meter} ${phase} · ${clock} · ${tools.length} tool${tools.length === 1 ? "" : "s"}${failed ? ` · ${failed} failed` : ""}${suffix}`
	}

	return <text>{line()}</text>
}

function Review(props: { text: string; finish: (send: boolean) => void }) {
	const context = usePlugin()
	let done = false
	const finish = (send: boolean) => {
		if (done) return
		done = true
		props.finish(send)
	}

	context.keymap.layer(() => ({
		mode: "global",
		priority: 100,
		commands: [
			{ id: "better-prompt.review.send", title: "Send the improved prompt", bind: "return", run: () => finish(true) },
			{
				id: "better-prompt.review.discard",
				title: "Discard the improved prompt",
				bind: "escape",
				run: () => finish(false),
			},
		],
		bindings: ["better-prompt.review.send", "better-prompt.review.discard"],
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
