import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

// Standard Schema wrappers keep the definition portable for the client while retaining the decoded types.
const portable = Schema.toStandardSchemaV1

const RunInput = portable(Schema.Struct({ sessionID: Schema.String, prompt: Schema.String }))

const RunOutput = portable(
	Schema.Union([
		Schema.Struct({
			ok: Schema.Literal(true),
			improved: Schema.String,
			helperSessionID: Schema.String,
		}),
		Schema.Struct({
			ok: Schema.Literal(false),
			reason: Schema.Literals(["cancelled", "busy", "failed"]),
			message: Schema.String,
		}),
	]),
)

const CancelInput = portable(Schema.Struct({ sessionID: Schema.String }))
const CancelOutput = portable(Schema.Struct({ cancelled: Schema.Boolean }))
const StartedEventSchema = portable(Schema.Struct({ sessionID: Schema.String, helperSessionID: Schema.String }))

// System failures (rpc.unavailable, rpc.invalid_input, ...) cannot be declared in a method's `errors` map: the schema
// forbids `rpc.*` names there. The client normalizes and retries them instead (failure.ts, plugin-ready.ts).
export const BetterPromptRpc = Rpc.define({
	id: "better-prompt",
	methods: {
		run: { input: RunInput, output: RunOutput },
		cancel: { input: CancelInput, output: CancelOutput },
	},
	events: {
		started: { schema: StartedEventSchema },
	},
})

export type RunResult = (typeof RunOutput)["Type"]
export type CancelResult = (typeof CancelOutput)["Type"]
export type StartedEvent = (typeof StartedEventSchema)["Type"]
