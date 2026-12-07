import type { Context } from "@opencode/plugin/gui"
import type { Flow } from "../client/flow.ts"
import { resolveDraftTab } from "./draft.ts"

export interface DraftPromptToastOptions {
	readonly ctx: Pick<Context, "toast" | "system" | "tabs">
	readonly flow: Flow
}

// A Desktop draft has no server session until its first message is sent, and a slash command does not create one. The
// host keeps the draft's directory private, so the flow cannot start there. Keep the prompt and the tab's key in the
// toast: Retry must target the session that tab grew into, not whichever tab is open then.
export function createDraftPromptToast({ ctx, flow }: DraftPromptToastOptions) {
	const copyPrompt = (prompt: string) => {
		void ctx.system.copy(prompt).then(
			() => ctx.toast.show({ title: "Prompt copied.", variant: "success" }),
			() => ctx.toast.show({ title: "Could not copy the prompt.", variant: "error" }),
		)
	}

	const show = (prompt: string, tabKey: string, retried = false): void => {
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
							setTimeout(() => show(prompt, tabKey, true), 0)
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

	return { show }
}
