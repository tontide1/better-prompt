import assert from "node:assert/strict"
import test from "node:test"
import type { ToastOptions } from "@opencode/plugin/gui"
import type { FlowSession } from "../src/client/flow.ts"
import type { DraftTab } from "../src/gui/draft.ts"
import { createDraftPromptToast } from "../src/gui/draft-toast.ts"
import { COPY_FAILED, DRAFT_TAB_CLOSED, draftStillDraft } from "../src/shared/messages.ts"

function harness(tabs: readonly DraftTab[], copy: (text: string) => Promise<void> = async () => {}) {
	const toasts: ToastOptions[] = []
	const copied: string[] = []
	const started: Array<{ prompt: string; session?: FlowSession }> = []
	const ctx = {
		toast: {
			show(options: ToastOptions) {
				toasts.push(options)
				return { dismiss() {} }
			},
		},
		system: {
			copy: async (text: string) => {
				copied.push(text)
				await copy(text)
			},
		},
		tabs: { list: () => tabs },
	}
	const flow = {
		start: async (prompt: string, session?: FlowSession) => {
			started.push({ prompt, ...(session ? { session } : {}) })
		},
	}
	return { toast: createDraftPromptToast({ ctx, flow }), toasts, copied, started }
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

test("a draft tab keeps Retry and Copy prompt with a clear message", () => {
	const h = harness([])

	h.toast.show("deepen this", "draft")

	assert.equal(h.toasts[0]?.description, draftStillDraft(false))
	assert.deepEqual(
		h.toasts[0]?.actions?.map((action) => action.label),
		["Retry", "Copy prompt"],
	)
	assert.equal(h.toasts[0]?.variant, "error")
	assert.equal(h.toasts[0]?.persistent, true)
})

test("Retry starts the prompt on the session the draft tab grew into", async () => {
	const session: FlowSession = { id: "ses_1", key: "s2\nses_1", serverID: "s2" }
	const h = harness([{ key: "draft", session: { id: "ses_1", key: "s2\nses_1", server: { id: "s2" } } }])

	h.toast.show("deepen this", "draft")
	h.toasts[0]?.actions?.find((action) => action.label === "Retry")?.run()
	await nextTick()

	assert.deepEqual(h.started, [{ prompt: "deepen this", session }])
	assert.equal(h.toasts.length, 1)
})

test("Retry on a tab that is still a draft reports the retried message", async () => {
	const h = harness([{ key: "draft" }])

	h.toast.show("deepen this", "draft")
	h.toasts[0]?.actions?.find((action) => action.label === "Retry")?.run()
	await nextTick()

	assert.equal(h.started.length, 0)
	assert.equal(h.toasts.length, 2)
	assert.equal(h.toasts[1]?.description, draftStillDraft(true))
})

test("Retry on a closed tab keeps Copy prompt and explains the way forward", async () => {
	const h = harness([])

	h.toast.show("deepen this", "draft")
	h.toasts[0]?.actions?.find((action) => action.label === "Retry")?.run()
	await nextTick()

	assert.equal(h.toasts.length, 2)
	assert.equal(h.toasts[1]?.description, DRAFT_TAB_CLOSED)
	assert.deepEqual(
		h.toasts[1]?.actions?.map((action) => action.label),
		["Copy prompt"],
	)
})

test("Copy prompt copies the drafted prompt", async () => {
	const h = harness([])

	h.toast.show("deepen this", "draft")
	h.toasts[0]?.actions?.find((action) => action.label === "Copy prompt")?.run()
	await nextTick()

	assert.deepEqual(h.copied, ["deepen this"])
	assert.equal(h.toasts[1]?.title, "Prompt copied.")
	assert.equal(h.toasts[1]?.variant, "success")
})

test("a failed copy keeps the failure clear", async () => {
	const h = harness([], async () => {
		throw new Error("clipboard denied")
	})

	h.toast.show("deepen this", "draft")
	h.toasts[0]?.actions?.find((action) => action.label === "Copy prompt")?.run()
	await nextTick()

	assert.equal(h.toasts[1]?.description, COPY_FAILED)
	assert.equal(h.toasts[1]?.variant, "error")
})
