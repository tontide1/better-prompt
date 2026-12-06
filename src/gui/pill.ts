import { elapsedSeconds, toolSummary, type RunState } from "../run-state.ts"

// Pure view data for the composer pill, kept free of GUI imports so it typechecks in the TUI config and runs under
// `node --test`. The host turns these rows into its popover.
export type PillTone = "success" | "warning" | "danger"

// Every name here is one of the app's own icons; the narrow union is still assignable to `IconName`.
export type PillIcon = "terminal" | "stop"

export interface PillRow {
	readonly id: string
	readonly label: string
	readonly icon?: PillIcon
	readonly tone?: PillTone
	readonly detail?: string
	run?(): void
}

export interface PillView {
	readonly label: string
	readonly title?: string
	readonly rows?: readonly PillRow[]
}

export function formatElapsed(seconds: number): string {
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
}

export function runningPill(run: RunState, now: number, cancel: () => void): PillView {
	const rows: PillRow[] = []
	if (run.toolCount > 0) {
		rows.push({ id: "activity", label: toolSummary(run), icon: "terminal" })
		for (const tool of run.tools.slice(-2)) {
			// `tone` colors the row's icon, so it only belongs on a row that has one.
			rows.push({
				id: `tool.${tool.id}`,
				label: tool.label,
				detail: tool.state,
			})
		}
	}
	rows.push({ id: "cancel", label: "Cancel", icon: "stop", tone: "warning", run: cancel })
	return { label: `better-prompt · ${formatElapsed(elapsedSeconds(run, now))}`, title: "better-prompt", rows }
}
