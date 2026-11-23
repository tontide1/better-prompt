import { Rpc } from "@opencode/plugin/rpc"
import type { JsonSchema } from "effect"

type Schema = JsonSchema.JsonSchema

const object = (properties: Record<string, Schema>, required: readonly string[]): Schema & { type: "object" } => ({
	type: "object",
	properties,
	required,
	additionalProperties: false,
})

export const BetterPromptRpc = Rpc.define({
	id: "better-prompt",
	methods: {
		run: {
			input: object({ sessionID: { type: "string" }, prompt: { type: "string" } }, ["sessionID", "prompt"]),
			output: object(
				{
					ok: { type: "boolean" },
					improved: { type: "string" },
					helperSessionID: { type: "string" },
					reason: { type: "string", enum: ["cancelled", "busy", "failed"] },
					message: { type: "string" },
				},
				["ok"],
			),
		},
		cancel: {
			input: object({ sessionID: { type: "string" } }, ["sessionID"]),
			output: object({ cancelled: { type: "boolean" } }, ["cancelled"]),
		},
	},
	events: {
		started: {
			schema: object({ sessionID: { type: "string" }, helperSessionID: { type: "string" } }, [
				"sessionID",
				"helperSessionID",
			]),
		},
	},
})

export interface RunResult {
	readonly ok: boolean
	readonly improved?: string
	readonly helperSessionID?: string
	readonly reason?: "cancelled" | "busy" | "failed"
	readonly message?: string
}
