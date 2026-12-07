// The desktop shell identifies a session by server and id; `SessionRef.key` joins them. A bare id can collide when two
// servers have sessions with the same id, so flow keys and status maps compose them here in one place.
export function sessionKey(serverID: string | undefined, sessionID: string): string {
	return `${serverID ?? ""}\n${sessionID}`
}

/** A flow's local controller key: the surface-specific key when present, else the bare session id. */
export function keyOfSession(session: { readonly id: string; readonly key?: string }): string {
	return session.key ?? session.id
}

/** A flow target's local key: its explicit key, its composed server key, or the bare session id. */
export function keyOfTarget(target: {
	readonly sessionID: string
	readonly key?: string
	readonly serverID?: string
}): string {
	return target.key ?? (target.serverID ? sessionKey(target.serverID, target.sessionID) : target.sessionID)
}

/** Whether a local key belongs to `sessionID`, including composed `server\nsession` keys. */
export function isKeyForSession(key: string, sessionID: string): boolean {
	return key === sessionID || key.endsWith(`\n${sessionID}`)
}
