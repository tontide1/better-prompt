import assert from "node:assert/strict"
import test from "node:test"
import { fallbackFailureMessage, failureMessage } from "../src/shared/failure.ts"

test("uses an Error message", () => {
	assert.equal(failureMessage(new Error("boom")), "boom")
})

test("uses a thrown string as is", () => {
	assert.equal(failureMessage("plain failure"), "plain failure")
})

test("uses the message of an RPC failure object", () => {
	assert.equal(failureMessage({ type: "rpc.unavailable", message: "RPC is unavailable: better-prompt" }), "RPC is unavailable: better-prompt")
})

test("falls back to the type when the message is missing or empty", () => {
	assert.equal(failureMessage({ type: "rpc.invalid_input" }), "rpc.invalid_input")
	assert.equal(failureMessage({ type: "rpc.invalid_input", message: "  " }), "rpc.invalid_input")
})

test("serializes an object without a message or type", () => {
	assert.equal(failureMessage({ code: 500 }), '{"code":500}')
})

test("falls back to a readable unknown value for primitives and unserializable values", () => {
	assert.equal(failureMessage(null), "null")
	assert.equal(failureMessage(undefined), "undefined")
	assert.equal(failureMessage(42), "42")
	const circular: Record<string, unknown> = {}
	circular.self = circular
	assert.equal(failureMessage(circular), fallbackFailureMessage)
	assert.doesNotMatch(failureMessage(circular), /\[object Object\]/)
})
