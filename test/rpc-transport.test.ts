import assert from "node:assert/strict"
import test from "node:test"
import type { OpenCodeClient } from "@opencode/client/promise"
import { createRpcTransport } from "../src/client/rpc-transport.ts"

const signal = new AbortController().signal

function fakeClient(seen: string[]) {
	const rpc = {
		start: async (input: { sessionID: string; prompt: string }) => {
			seen.push(`start:${input.sessionID}:${input.prompt}`)
			return { started: true as const, runID: "run_1", startedAt: 1000 }
		},
		poll: async (input: { sessionID: string }) => {
			seen.push(`poll:${input.sessionID}`)
			return { state: "gone" as const }
		},
		ack: async (input: { sessionID: string; runID: string }) => {
			seen.push(`ack:${input.sessionID}:${input.runID}`)
			return { acknowledged: true }
		},
		cancel: async (input: { sessionID: string }) => {
			seen.push(`cancel:${input.sessionID}`)
			return { cancelled: true }
		},
	}
	return {
		rpc: () => rpc,
		session: {
			prompt: async (input: { sessionID: string; text: string }) => {
				seen.push(`send:${input.sessionID}:${input.text}`)
			},
		},
	} as unknown as OpenCodeClient
}

test("routes every call to the client resolved for its server", async () => {
	const seen: string[] = []
	const resolved: Array<string | undefined> = []
	const transport = createRpcTransport((serverID) => {
		resolved.push(serverID)
		return fakeClient(seen)
	})

	assert.deepEqual(await transport.start({ sessionID: "ses_1", serverID: "s1", prompt: "go" }, { signal }), {
		started: true,
		runID: "run_1",
		startedAt: 1000,
	})
	assert.deepEqual(await transport.poll({ sessionID: "ses_1", serverID: "s1" }, { signal }), { state: "gone" })
	assert.deepEqual(await transport.ack({ sessionID: "ses_1", serverID: "s1", runID: "run_1" }, { signal }), {
		acknowledged: true,
	})
	assert.deepEqual(await transport.cancel({ sessionID: "ses_1", serverID: "s1" }, { signal }), { cancelled: true })
	await transport.send({ sessionID: "ses_1", serverID: "s1", text: "edited" }, { signal })

	assert.deepEqual(seen, [
		"start:ses_1:go",
		"poll:ses_1",
		"ack:ses_1:run_1",
		"cancel:ses_1",
		"send:ses_1:edited",
	])
	assert.deepEqual(resolved, ["s1", "s1", "s1", "s1", "s1"])
})

test("passes an absent server through for the local client", async () => {
	const seen: string[] = []
	const resolved: Array<string | undefined> = []
	const transport = createRpcTransport((serverID) => {
		resolved.push(serverID)
		return fakeClient(seen)
	})

	await transport.poll({ sessionID: "ses_1" }, { signal })
	assert.deepEqual(resolved, [undefined])
})

test("retries only while the plugin is still registering", async () => {
	let attempts = 0
	const client = {
		rpc: () => ({
			poll: async () => {
				attempts++
				if (attempts < 2) throw { type: "rpc.unavailable", message: "not ready" }
				return { state: "gone" as const }
			},
		}),
	} as unknown as OpenCodeClient
	const transport = createRpcTransport(() => client)

	assert.deepEqual(await transport.poll({ sessionID: "ses_1" }, { signal }), { state: "gone" })
	assert.equal(attempts, 2)
})
