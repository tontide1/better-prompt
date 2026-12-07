import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
	CONFIG_FILENAME,
	DEFAULT_HELPER_CONFIG,
	helperConfigPath,
	loadHelperConfig,
	parseHelperConfig,
} from "../src/server/config.ts"

test("resolves the config file from the OpenCode config directory", () => {
	const home = "/home/user"
	assert.equal(
		helperConfigPath({}, home),
		join(home, ".config", "opencode", CONFIG_FILENAME),
	)
	assert.equal(
		helperConfigPath({ XDG_CONFIG_HOME: "/xdg" }, home),
		join("/xdg", "opencode", CONFIG_FILENAME),
	)
	assert.equal(
		helperConfigPath({ XDG_CONFIG_HOME: "/xdg", OPENCODE_CONFIG_DIR: "/cfg" }, home),
		join("/cfg", CONFIG_FILENAME),
	)
})

test("uses defaults when the config file is absent", () => {
	const dir = mkdtempSync(join(tmpdir(), "bp-config-"))
	try {
		assert.deepEqual(loadHelperConfig(join(dir, CONFIG_FILENAME)), DEFAULT_HELPER_CONFIG)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("parses a model, variant and timeout", () => {
	assert.deepEqual(
		parseHelperConfig(
			JSON.stringify({ model: "anthropic/claude-sonnet-4", variant: "high", timeout: 30 }),
			"cfg.json",
		),
		{
			model: { providerID: "anthropic", id: "claude-sonnet-4" },
			variant: "high",
			timeoutMinutes: 30,
		},
	)
})

test("keeps the part of a model ID after the first slash", () => {
	assert.deepEqual(parseHelperConfig('{"model":"openrouter/anthropic/claude-sonnet-4"}'), {
		model: { providerID: "openrouter", id: "anthropic/claude-sonnet-4" },
		timeoutMinutes: 20,
	})
})

test("accepts a variant without a model and defaults the rest", () => {
	assert.deepEqual(parseHelperConfig('{"variant":"low"}'), {
		variant: "low",
		timeoutMinutes: 20,
	})
	assert.deepEqual(parseHelperConfig("{}"), DEFAULT_HELPER_CONFIG)
})

test("accepts the timeout bounds", () => {
	assert.equal(parseHelperConfig('{"timeout":1}').timeoutMinutes, 1)
	assert.equal(parseHelperConfig('{"timeout":1440}').timeoutMinutes, 1440)
})

test("rejects invalid config with a message naming the file", () => {
	const cases: Array<[string, string, RegExp]> = [
		["invalid JSON", "{", /not valid JSON/],
		["non-object", "[]", /expected a JSON object/],
		["null", "null", /expected a JSON object/],
		["unknown key", '{"timeoutMs":1000}', /unknown key "timeoutMs"/],
		["non-string model", '{"model":1}', /must be a "providerID\/modelID" string/],
		["model without provider", '{"model":"gpt"}', /providerID\/modelID/],
		["model with empty id", '{"model":"p/"}', /providerID\/modelID/],
		["model with empty provider", '{"model":"/m"}', /providerID\/modelID/],
		["empty variant", '{"variant":""}', /non-empty string/],
		["zero timeout", '{"timeout":0}', /integer from 1 to 1440/],
		["fractional timeout", '{"timeout":1.5}', /integer from 1 to 1440/],
		["string timeout", '{"timeout":"20"}', /integer from 1 to 1440/],
		["timeout too large", '{"timeout":1441}', /integer from 1 to 1440/],
	]
	for (const [label, source, expected] of cases) {
		assert.throws(
			() => parseHelperConfig(source, "cfg.json"),
			(error: unknown) => {
				assert.ok(error instanceof Error, label)
				assert.match(error.message, /^cfg\.json: /, label)
				assert.match(error.message, expected, label)
				return true
			},
			label,
		)
	}
})

test("loads a valid file and reports unreadable files", () => {
	const dir = mkdtempSync(join(tmpdir(), "bp-config-"))
	try {
		const file = join(dir, CONFIG_FILENAME)
		writeFileSync(file, '{"timeout":5}')
		assert.deepEqual(loadHelperConfig(file), { timeoutMinutes: 5 })

		// Reading a directory fails with EISDIR rather than ENOENT, so it must surface instead of falling back.
		assert.throws(() => loadHelperConfig(dir), /Could not read .*bp-config-/)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
