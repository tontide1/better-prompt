import type { FlowSession } from "../client/flow.ts"

export const labelFor = (directory: string): string =>
	directory.split(/[\\/]/).filter(Boolean).pop() ?? directory

// The parts of a shell tab and its session this helper reads. Structural types keep the GUI host out of the tests.
export interface DraftTabSession {
	readonly id: string
	readonly key: string
	readonly server: { readonly id: string }
	readonly location?: { readonly directory: string } | undefined
}

export interface DraftTab {
	readonly key: string
	readonly session?: DraftTabSession | undefined
}

export type DraftTabTarget =
	| { readonly state: "session"; readonly session: FlowSession }
	| { readonly state: "draft" }
	| { readonly state: "closed" }

/**
 * Resolves the tab a draft prompt came from. A tab that still shows a draft or has been closed no longer identifies a
 * session, so the caller must not fall back to whichever session is current when the retry runs.
 */
export function resolveDraftTab(tabs: readonly DraftTab[], key: string): DraftTabTarget {
	const tab = tabs.find((candidate) => candidate.key === key)
	if (!tab) return { state: "closed" }
	const session = tab.session
	if (!session) return { state: "draft" }
	return {
		state: "session",
		session: {
			id: session.id,
			key: session.key,
			serverID: session.server.id,
			...(session.location ? { label: labelFor(session.location.directory) } : {}),
		},
	}
}
