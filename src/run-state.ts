import { toolLabel } from "./format.ts"
import { replyProgress } from "./prompt-protocol.ts"

export type ToolState = "running" | "ok" | "failed"

export interface HelperTool {
	id: string
	name: string
	label: string
	state: ToolState
}

export interface RunState {
	sessionID: string
	helper: string
	/** Bounded tail of the streaming reply: enough to spot fresh markers without storing the whole reply. */
	tail: string
	/** Highest answer marker seen so far; monotonic across text parts so the footer never regresses. */
	answered: number
	writingPrompt: boolean
	toolCount: number
	failedCount: number
	lastLabel: string
	lastState: ToolState | ""
	tools: HelperTool[]
	started: number
	/** True while the RPC run is in flight; the footer animation stops once the helper replies. */
	active: boolean
}

const TAIL_MAX_CHARS = 512

export const emptyRun = (): RunState => ({
	sessionID: "",
	helper: "",
	tail: "",
	answered: 0,
	writingPrompt: false,
	toolCount: 0,
	failedCount: 0,
	lastLabel: "",
	lastState: "",
	tools: [],
	started: 0,
	active: false,
})

export function resetRun(state: RunState, sessionID: string, started: number): void {
	Object.assign(state, emptyRun())
	state.sessionID = sessionID
	state.started = started
	state.active = true
}

// A new assistant text part continues the answer; a separator keeps markers from gluing onto the previous part.
export function beginText(state: RunState): void {
	state.tail = `${state.tail}\n`.slice(-TAIL_MAX_CHARS)
}

export function pushDelta(state: RunState, delta: string): void {
	state.tail = `${state.tail}${delta}`.slice(-TAIL_MAX_CHARS)
	const progress = replyProgress(state.tail)
	state.answered = Math.max(state.answered, progress.answered)
	state.writingPrompt ||= progress.writingPrompt
}

function recount(state: RunState): void {
	state.toolCount = state.tools.length
	state.failedCount = state.tools.filter((tool) => tool.state === "failed").length
	const last = state.tools[state.tools.length - 1]
	state.lastLabel = last?.label ?? ""
	state.lastState = last?.state ?? ""
}

function upsert(state: RunState, id: string, name: string): HelperTool {
	const existing = state.tools.find((tool) => tool.id === id)
	if (existing) return existing
	// A tool event can arrive without its input-started event; keep tracking instead of dropping it.
	const tool: HelperTool = { id, name, label: name, state: "running" }
	state.tools.push(tool)
	return tool
}

export function beginTool(state: RunState, tool: { id: string; name: string }): void {
	upsert(state, tool.id, tool.name)
	recount(state)
}

export function callTool(state: RunState, tool: { id: string; name?: string; input: unknown }, projectDir?: string): void {
	const entry = upsert(state, tool.id, tool.name ?? "tool")
	entry.label = toolLabel(entry.name, tool.input, projectDir)
	recount(state)
}

export function finishTool(state: RunState, id: string, result: "ok" | "failed"): void {
	const entry = upsert(state, id, "tool")
	entry.state = result
	recount(state)
}
