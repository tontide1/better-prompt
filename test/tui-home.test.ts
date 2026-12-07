import assert from "node:assert/strict"
import test from "node:test"
import { needsHomeSession } from "../src/tui/home.ts"

test("starts from the TUI home screen when a prompt is present", () => {
	assert.equal(needsHomeSession({ type: "home" }, "fix it"), true)
})

test("does not create a session from home without a prompt", () => {
	assert.equal(needsHomeSession({ type: "home" }, "   "), false)
	assert.equal(needsHomeSession({ type: "home" }, ""), false)
})

test("uses the routed session when one is open", () => {
	assert.equal(needsHomeSession({ type: "session" }, "fix it"), false)
})

test("does not create a session from a plugin page", () => {
	assert.equal(needsHomeSession({ type: "plugin" }, "fix it"), false)
})
