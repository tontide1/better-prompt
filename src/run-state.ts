import { toolLabel } from "./format.ts"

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
	toolCount: number
	failedCount: number
	lastLabel: string
	lastState: ToolState | ""
	tools: HelperTool[]
	started: number
	/** Set when the helper stops, so an inactive footer keeps the elapsed time it froze at. */
	finished: number
	/** True while the RPC run is in flight; the footer animation stops once the helper replies. */
	active: boolean
}

export const emptyRun = (): RunState => ({
	sessionID: "",
	helper: "",
	toolCount: 0,
	failedCount: 0,
	lastLabel: "",
	lastState: "",
	tools: [],
	started: 0,
	finished: 0,
	active: false,
})

/** Footer state keyed by the parent session that started the run. */
export type RunMap = Record<string, RunState>

export const emptyRuns = (): RunMap => ({})

export function resetRun(state: RunState, sessionID: string, started: number): void {
	Object.assign(state, emptyRun())
	state.sessionID = sessionID
	state.started = started
	state.active = true
}

export function startSessionRun(runs: RunMap, sessionID: string, started: number): void {
	const state = runs[sessionID] ?? emptyRun()
	resetRun(state, sessionID, started)
	runs[sessionID] = state
}

export function sessionRun(runs: RunMap, sessionID: string | undefined): RunState | undefined {
	return sessionID ? runs[sessionID] : undefined
}

export function clearSessionRun(runs: RunMap, sessionID: string): void {
	delete runs[sessionID]
}

/** Freeze the elapsed clock when the helper stops; the review dialog may keep the footer mounted. */
export function finishRun(state: RunState, finished = Date.now()): void {
	state.active = false
	state.finished = finished
}

/** Elapsed seconds: live while active, frozen at `finished` once the run stops. */
export function elapsedSeconds(state: RunState, now: number): number {
	const end = state.active ? now : state.finished || now
	return Math.max(0, Math.floor((end - state.started) / 1000))
}

/** Returns false when the event belongs to a run this TUI is no longer tracking. */
export function setRunHelper(runs: RunMap, sessionID: string, helperSessionID: string): boolean {
	const state = runs[sessionID]
	if (!state) return false
	state.helper = helperSessionID
	return true
}

/** Tool events carry the helper session, so resolve it back to the parent run that owns it. */
export function parentForHelper(runs: RunMap, helperSessionID: string): string | undefined {
	if (!helperSessionID) return undefined
	for (const [sessionID, state] of Object.entries(runs)) {
		if (state.helper === helperSessionID) return sessionID
	}
	return undefined
}

/** Tracked tool entries kept for the footer and pill; older finished tools are dropped once this many remain. */
const MAX_TRACKED_TOOLS = 8

function upsert(state: RunState, id: string, name: string): HelperTool {
	const existing = state.tools.find((tool) => tool.id === id)
	if (existing) return existing
	// A tool event can arrive without its input-started event; keep tracking instead of dropping it.
	const tool: HelperTool = { id, name, label: name, state: "running" }
	state.tools.push(tool)
	state.toolCount++
	return tool
}

/**
 * Drop the oldest finished tools once the list exceeds its cap. A running tool is never dropped, so the list can stay
 * above the cap while that many tools are in flight. Events for a finished, evicted tool are not expected again; if one
 * arrives, `upsert` treats it as a new tool.
 */
function evictFinishedTools(state: RunState): void {
	while (state.tools.length > MAX_TRACKED_TOOLS) {
		const index = state.tools.findIndex((tool) => tool.state !== "running")
		if (index === -1) return
		state.tools.splice(index, 1)
	}
}

export function beginTool(state: RunState, tool: { id: string; name: string }): void {
	const entry = upsert(state, tool.id, tool.name)
	state.lastLabel = entry.label
	state.lastState = entry.state
	evictFinishedTools(state)
}

export function callTool(state: RunState, tool: { id: string; name?: string; input: unknown }, projectDir?: string): void {
	const entry = upsert(state, tool.id, tool.name ?? "tool")
	entry.label = toolLabel(entry.name, tool.input, projectDir)
	state.lastLabel = entry.label
	state.lastState = entry.state
	evictFinishedTools(state)
}

export function finishTool(state: RunState, id: string, result: "ok" | "failed"): void {
	const entry = upsert(state, id, "tool")
	const wasFailed = entry.state === "failed"
	entry.state = result
	if (result === "failed" && !wasFailed) state.failedCount++
	else if (result !== "failed" && wasFailed) state.failedCount--
	// Failed tools are counted for the run, so eviction keeps `failedCount` unchanged.
	state.lastLabel = entry.label
	state.lastState = entry.state
	evictFinishedTools(state)
}

/** One footer line: tool count, failure count, then the most recent tool and how it ended. */
export function toolSummary(state: RunState, labelMax = 24): string {
	const count = `${state.toolCount} tool${state.toolCount === 1 ? "" : "s"}`
	const failed = state.failedCount ? ` · ${state.failedCount} failed` : ""
	if (!state.lastLabel || !state.lastState) return `${count}${failed}`
	const label =
		state.lastLabel.length > labelMax ? `${state.lastLabel.slice(0, labelMax - 1)}…` : state.lastLabel
	return `${count} · ${label} ${state.lastState}${failed}`
}
