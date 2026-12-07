import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { elapsedSeconds, type RunState } from "../client/run-state.ts"
import { formatElapsed } from "../shared/format.ts"
import { rainbowBlocks } from "./rainbow.ts"

export function Status(props: { state: RunState }) {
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

	const clock = () => formatElapsed(elapsedSeconds(props.state, now()))
	const colors = createMemo(() => rainbowBlocks(frame()))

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
