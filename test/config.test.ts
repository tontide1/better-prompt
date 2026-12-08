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
		["invalid JSON", "{", /the config file cfg\.json is not valid JSON and was not changed; fix the JSON/],
		["non-object", "[]", /is not a JSON object and was not changed; replace it with an object or remove it/],
		["null", "null", /is not a JSON object and was not changed; replace it with an object or remove it/],
		[
			"unknown key",
			'{"timeoutMs":1000}',
			/has unknown key "timeoutMs" and was not changed; valid keys are "model", "variant" and "timeout"/,
		],
		[
			"non-string model",
			'{"model":1}',
			/has an invalid "model" and was not changed; set it to a "providerID\/modelID" string/,
		],
		["model without provider", '{"model":"gpt"}', /has an invalid "model" value "gpt" and was not changed/],
		["model with empty id", '{"model":"p/"}', /has an invalid "model" value "p\/"/],
		["model with empty provider", '{"model":"/m"}', /has an invalid "model" value "\/m"/],
		["empty variant", '{"variant":""}', /has an invalid "variant" and was not changed; set it to a non-empty string/],
		[
			"zero timeout",
			'{"timeout":0}',
			/has an invalid "timeout" and was not changed; set it to an integer from 1 to 1440 minutes/,
		],
		["fractional timeout", '{"timeout":1.5}', /has an invalid "timeout" and was not changed/],
		["string timeout", '{"timeout":"20"}', /has an invalid "timeout" and was not changed/],
		["timeout too large", '{"timeout":1441}', /has an invalid "timeout" and was not changed/],
	]
	for (const [label, source, expected] of cases) {
		assert.throws(
			() => parseHelperConfig(source, "cfg.json"),
			(error: unknown) => {
				assert.ok(error instanceof Error, label)
				assert.match(error.message, /^the config file cfg\.json /, label)
				assert.match(error.message, /was not changed/, label)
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
		assert.throws(
			() => loadHelperConfig(dir),
			/the config file .*bp-config-.* could not be read and was not changed; check its permissions or remove it/,
		)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
