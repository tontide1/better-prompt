import { createSignal, onCleanup, onMount, Show } from "solid-js"
import type { DialogHandle, Ui } from "@opencode/plugin/gui"
import { EMPTY_REVIEW_PROMPT, sendFailure } from "../shared/messages.ts"

export function ReviewDialog(props: {
	ui: Ui
	dialog: DialogHandle
	text: string
	initialError?: string
	copy: (text: string) => Promise<void>
	onSend: (text: string) => Promise<void>
	onSent: () => void
	onDiscard: () => void
	onClosed: () => void
	onSendingChange?: (sending: boolean) => void
	onSendError?: (message: string) => void
}) {
	const [value, setValue] = createSignal(props.text)
	const [error, setError] = createSignal(props.initialError ?? "")
	const [sending, setSending] = createSignal(false)
	const [preview, setPreview] = createSignal(false)
	const [copied, setCopied] = createSignal(false)
	let editor: HTMLTextAreaElement | undefined
	let closed = false
	let copyTimer: ReturnType<typeof setTimeout> | undefined

	onMount(() => editor?.focus())
	// The host closes the dialog on Escape, on a click outside, and from its close button. A dialog closed that way
	// is a discard unless a send is in flight; the parent then waits for that send to settle.
	onCleanup(() => {
		if (copyTimer !== undefined) clearTimeout(copyTimer)
		if (closed) return
		closed = true
		props.onClosed()
	})

	const discard = () => {
		if (closed || sending()) return
		closed = true
		props.onDiscard()
		props.dialog.close()
	}

	const copy = async () => {
		try {
			await props.copy(value())
		} catch {
			return
		}
		setCopied(true)
		if (copyTimer !== undefined) clearTimeout(copyTimer)
		copyTimer = setTimeout(() => setCopied(false), 1500)
	}

	const send = async () => {
		if (closed || sending()) return
		const text = value().trim()
		if (!text) {
			setError(EMPTY_REVIEW_PROMPT)
			return
		}
		setError("")
		setSending(true)
		props.onSendingChange?.(true)
		try {
			await props.onSend(text)
			// Mark the dialog closed before settling so its cleanup does not read the success as a discard.
			closed = true
			props.dialog.close()
			props.onSent()
		} catch (cause) {
			const message = sendFailure(cause, true)
			setError(message)
			setSending(false)
			props.onSendingChange?.(false)
			props.onSendError?.(message)
			if (!closed) editor?.focus()
		}
	}

	return (
		<props.ui.Dialog
			title="Improved prompt"
			size="large"
			footer={
				<div class="better-prompt-actions">
					<span class="better-prompt-hint">
						{preview()
							? "Preview · Esc discards"
							: "Enter sends · Shift+Enter new line · Esc discards"}
					</span>
					<div class="better-prompt-buttons">
						<props.ui.Button variant="ghost" onClick={discard} disabled={sending()}>
							Discard
						</props.ui.Button>
						<props.ui.Button
							variant="contrast"
							busy={sending()}
							disabled={!value().trim()}
							onClick={() => void send()}
						>
							Send
						</props.ui.Button>
					</div>
				</div>
			}
		>
			<div class="better-prompt-form">
				<div class="better-prompt-toolbar">
					<div class="better-prompt-modes">
						<props.ui.Button
							class="better-prompt-mode"
							variant={preview() ? "ghost" : "neutral"}
							size="small"
							onClick={() => setPreview(false)}
						>
							Edit
						</props.ui.Button>
						<props.ui.Button
							class="better-prompt-mode"
							variant={preview() ? "neutral" : "ghost"}
							size="small"
							onClick={() => setPreview(true)}
						>
							Preview
						</props.ui.Button>
					</div>
					<props.ui.Button variant="ghost" size="small" icon="copy" disabled={!value().trim()} onClick={() => void copy()}>
						{copied() ? "Copied" : "Copy"}
					</props.ui.Button>
				</div>
				<Show
					when={preview()}
					fallback={
						<textarea
							ref={(node) => {
								editor = node
								if (!sending()) node.focus()
							}}
							class="better-prompt-editor"
							value={value()}
							disabled={sending()}
							aria-label="Improved prompt"
							onInput={(event) => {
								setValue(event.currentTarget.value)
								if (error()) setError("")
							}}
							onKeyDown={(event) => {
								if (event.isComposing) return
								if (event.key === "Enter" && !event.shiftKey) {
									event.preventDefault()
									void send()
								}
							}}
						/>
					}
				>
					<div class="better-prompt-preview">
						<props.ui.Markdown text={value()} />
					</div>
				</Show>
				<Show when={error()}>
					<p class="better-prompt-error" role="alert">
						{error()}
					</p>
				</Show>
			</div>
		</props.ui.Dialog>
	)
}
