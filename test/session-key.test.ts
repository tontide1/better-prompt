import assert from "node:assert/strict"
import test from "node:test"
import { isKeyForSession, keyOfSession, keyOfTarget, sessionKey } from "../src/client/session-key.ts"

test("composes a server and session into one key", () => {
	assert.equal(sessionKey("s1", "ses_1"), "s1\nses_1")
	assert.equal(sessionKey(undefined, "ses_1"), "\nses_1")
})

test("a session key prefers its explicit key over the bare id", () => {
	assert.equal(keyOfSession({ id: "ses_1", key: "s1\nses_1" }), "s1\nses_1")
	assert.equal(keyOfSession({ id: "ses_1" }), "ses_1")
})

test("a target key falls back from explicit key to server key to bare id", () => {
	assert.equal(keyOfTarget({ sessionID: "ses_1", key: "local", serverID: "s1" }), "local")
	assert.equal(keyOfTarget({ sessionID: "ses_1", serverID: "s1" }), "s1\nses_1")
	assert.equal(keyOfTarget({ sessionID: "ses_1" }), "ses_1")
})

test("matches bare and composed keys for a session", () => {
	assert.equal(isKeyForSession("ses_1", "ses_1"), true)
	assert.equal(isKeyForSession("s1\nses_1", "ses_1"), true)
	assert.equal(isKeyForSession("s1\nses_10", "ses_1"), false)
	assert.equal(isKeyForSession("s1\nother", "ses_1"), false)
})
