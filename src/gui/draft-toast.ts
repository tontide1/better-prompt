import type { ToastHandle, ToastOptions } from "@opencode/plugin/gui"
import type { Flow } from "../client/flow.ts"
import { COPY_FAILED, DRAFT_TAB_CLOSED, draftStillDraft } from "../shared/messages.ts"
import { resolveDraftTab, type DraftTab } from "./draft.ts"

// Structural slices keep the GUI host out of the tests and make the Retry/Copy behavior easy to exercise.
export interface DraftPromptToastContext {
	readonly toast: { show(options: ToastOptions): ToastHandle }
	readonly system: { copy(text: string): Promise<void> }
	readonly tabs: { list(): readonly DraftTab[] }
}

export interface DraftPromptToastOptions {
	readonly ctx: DraftPromptToastContext
	readonly flow: Pick<Flow, "start">
}

// A Desktop draft has no server session until its first message is sent, and a slash command does not create one. The
// host keeps the draft's directory private, so the flow cannot start there. Keep the prompt and the tab's key in the
// toast: Retry must target the session that tab grew into, not whichever tab is open then.
export function createDraftPromptToast({ ctx, flow }: DraftPromptToastOptions) {
	const copyPrompt = (prompt: string) => {
		void ctx.system.copy(prompt).then(
			() => ctx.toast.show({ title: "Prompt copied.", variant: "success" }),
			() => ctx.toast.show({ title: "better-prompt", description: COPY_FAILED, variant: "error" }),
		)
	}

	const show = (prompt: string, tabKey: string, retried = false): void => {
		ctx.toast.show({
			title: "better-prompt",
			description: draftStillDraft(retried),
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
							setTimeout(() => show(prompt, tabKey, true), 0)
							return
						}
						// The host closes this toast once the action returns; show the next one after it.
						setTimeout(() => {
							ctx.toast.show({
								title: "better-prompt",
								description: DRAFT_TAB_CLOSED,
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

	return { show }
}
