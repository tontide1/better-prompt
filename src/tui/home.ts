/** The part of the TUI route this decision reads; structural so tests do not import the host. */
export interface TuiRoute {
	readonly type: "home" | "session" | "plugin"
}

/** Whether `/better-prompt` must create the session it will run in. Only the home screen has a directory but no session. */
export function needsHomeSession(route: TuiRoute, prompt: string): boolean {
	return route.type === "home" && prompt.trim().length > 0
}
