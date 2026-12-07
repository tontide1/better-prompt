import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

// Standard Schema wrappers keep the definition portable for the client while retaining the decoded types.
const portable = Schema.toStandardSchemaV1

const StartInput = portable(Schema.Struct({ sessionID: Schema.String, prompt: Schema.String }))

const RunResultSchema = Schema.Union([
	Schema.Struct({
		ok: Schema.Literal(true),
		improved: Schema.String,
		helperSessionID: Schema.String,
		cleanupWarning: Schema.optional(Schema.String),
	}),
	Schema.Struct({
		ok: Schema.Literal(false),
		reason: Schema.Literals(["cancelled", "busy", "failed"]),
		message: Schema.String,
	}),
])
const RunOutput = portable(RunResultSchema)

const CancelInput = portable(Schema.Struct({ sessionID: Schema.String }))
const CancelOutput = portable(Schema.Struct({ cancelled: Schema.Boolean }))
const StartedEventSchema = portable(Schema.Struct({ sessionID: Schema.String, helperSessionID: Schema.String }))

// Desktop requests are aborted by the app after 60 seconds, so the frontends start a run and poll for its result instead
// of holding one request open for the whole helper run. TUI closing also abandons its request, which must not cancel the
// run. `poll` is deliberately non-destructive: a window that reloads mid-run or mid-review can ask again, and `ack`
// settles the stored result once the review is sent or discarded. `finished` wakes a waiting surface at once instead of
// waiting for the next fallback poll, and `active` seeds that state after a window reload or a reconnect.
const StartOutput = portable(
	Schema.Union([
		Schema.Struct({
			started: Schema.Literal(true),
			runID: Schema.String,
			startedAt: Schema.Number,
		}),
		Schema.Struct({
			started: Schema.Literal(false),
			message: Schema.String,
		}),
	]),
)
const PollInput = portable(Schema.Struct({ sessionID: Schema.String }))
const PollOutput = portable(
	Schema.Union([
		Schema.Struct({ state: Schema.Literal("running"), startedAt: Schema.Number }),
		Schema.Struct({
			state: Schema.Literal("done"),
			runID: Schema.String,
			startedAt: Schema.Number,
			result: RunResultSchema,
		}),
		Schema.Struct({ state: Schema.Literal("gone") }),
	]),
)
const AckInput = portable(Schema.Struct({ sessionID: Schema.String, runID: Schema.String }))
const AckOutput = portable(Schema.Struct({ acknowledged: Schema.Boolean }))
const ActiveInput = portable(Schema.Struct({}))
const ActiveOutput = portable(
	Schema.Struct({
		sessions: Schema.Array(
			Schema.Struct({
				sessionID: Schema.String,
				runID: Schema.String,
				startedAt: Schema.Number,
				state: Schema.Literals(["running", "done"]),
			}),
		),
	}),
)
const FinishedEventSchema = portable(Schema.Struct({ sessionID: Schema.String, runID: Schema.String }))

// System failures (rpc.unavailable, rpc.invalid_input, ...) cannot be declared in a method's `errors` map: the schema
// forbids `rpc.*` names there. The client normalizes and retries them instead (failure.ts, plugin-ready.ts).
export const BetterPromptRpc = Rpc.define({
	id: "better-prompt",
	methods: {
		start: { input: StartInput, output: StartOutput },
		poll: { input: PollInput, output: PollOutput },
		ack: { input: AckInput, output: AckOutput },
		active: { input: ActiveInput, output: ActiveOutput },
		cancel: { input: CancelInput, output: CancelOutput },
	},
	events: {
		started: { schema: StartedEventSchema },
		finished: { schema: FinishedEventSchema },
	},
})

export type RunResult = (typeof RunOutput)["Type"]
export type StartResult = (typeof StartOutput)["Type"]
export type PollResult = (typeof PollOutput)["Type"]
export type AckResult = (typeof AckOutput)["Type"]
export type ActiveResult = (typeof ActiveOutput)["Type"]
export type CancelResult = (typeof CancelOutput)["Type"]
export type StartedEvent = (typeof StartedEventSchema)["Type"]
export type FinishedEvent = (typeof FinishedEventSchema)["Type"]
