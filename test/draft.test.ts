import assert from "node:assert/strict"
import test from "node:test"
import { resolveDraftTab } from "../src/gui/draft.ts"

test("resolves a tab that became a session to its own session", () => {
	const target = resolveDraftTab(
		[
			{ key: "other", session: { id: "ses_other", key: "s1\nses_other", server: { id: "s1" } } },
			{
				key: "draft",
				session: {
					id: "ses_1",
					key: "s2\nses_1",
					server: { id: "s2" },
					location: { directory: "/work/project" },
				},
			},
		],
		"draft",
	)

	assert.deepEqual(target, {
		state: "session",
		session: { id: "ses_1", key: "s2\nses_1", serverID: "s2", label: "project" },
	})
})

test("resolves a session whose location is not known yet", () => {
	const target = resolveDraftTab(
		[{ key: "draft", session: { id: "ses_1", key: "s2\nses_1", server: { id: "s2" } } }],
		"draft",
	)

	assert.deepEqual(target, {
		state: "session",
		session: { id: "ses_1", key: "s2\nses_1", serverID: "s2" },
	})
})

test("keeps a tab that is still a draft", () => {
	const target = resolveDraftTab([{ key: "draft" }], "draft")

	assert.deepEqual(target, { state: "draft" })
})

test("reports a tab that was closed", () => {
	const target = resolveDraftTab([{ key: "other" }], "draft")

	assert.deepEqual(target, { state: "closed" })
})
