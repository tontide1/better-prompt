import { createSignal, onCleanup } from "solid-js"
import { failureMessage } from "../shared/failure.ts"

export function Review(props: {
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
			await props.send(value.trim())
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
