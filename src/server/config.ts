import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { failureMessage } from "../shared/failure.ts"
import { errnoCode } from "./guard.ts"

export const CONFIG_FILENAME = "better-prompt-config.json"
export const DEFAULT_TIMEOUT_MINUTES = 20
export const MIN_TIMEOUT_MINUTES = 1
export const MAX_TIMEOUT_MINUTES = 24 * 60

const CONFIG_KEYS = new Set(["model", "variant", "timeout"])

/** `providerID/modelID` with an optional variant; matches the shape `session.create` accepts. */
export interface HelperModel {
	readonly providerID: string
	readonly id: string
	readonly variant?: string
}

export interface HelperConfig {
	readonly model?: HelperModel
	readonly variant?: string
	readonly timeoutMinutes: number
}

export const DEFAULT_HELPER_CONFIG: HelperConfig = { timeoutMinutes: DEFAULT_TIMEOUT_MINUTES }

// Mirrors OpenCode's own global config directory: OPENCODE_CONFIG_DIR wins, then $XDG_CONFIG_HOME/opencode, then
// ~/.config/opencode. The file is resolved on every run so edits apply without restarting OpenCode.
export function helperConfigPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	const base = env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode")
	return join(base, CONFIG_FILENAME)
}

export function loadHelperConfig(file = helperConfigPath()): HelperConfig {
	let source: string
	try {
		source = readFileSync(file, "utf8")
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return DEFAULT_HELPER_CONFIG
		throw new Error(
			`the config file ${file} could not be read and was not changed; check its permissions or remove it: ${failureMessage(error)}`,
		)
	}
	return parseHelperConfig(source, file)
}

export function parseHelperConfig(source: string, file = CONFIG_FILENAME): HelperConfig {
	let value: unknown
	try {
		value = JSON.parse(source)
	} catch (error) {
		throw new Error(
			`the config file ${file} is not valid JSON and was not changed; fix the JSON: ${failureMessage(error)}`,
		)
	}
	const fail = (detail: string): never => {
		throw new Error(`the config file ${file} ${detail}`)
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail("is not a JSON object and was not changed; replace it with an object or remove it")
	}
	const record = value as Record<string, unknown>
	for (const key of Object.keys(record)) {
		if (!CONFIG_KEYS.has(key)) {
			fail(
				`has unknown key ${JSON.stringify(key)} and was not changed; valid keys are "model", "variant" and "timeout"`,
			)
		}
	}

	const model = record.model === undefined ? undefined : parseModel(record.model, fail)
	const variant = record.variant === undefined ? undefined : parseVariant(record.variant, fail)
	const timeoutMinutes =
		record.timeout === undefined ? DEFAULT_TIMEOUT_MINUTES : parseTimeout(record.timeout, fail)
	return {
		...(model ? { model } : {}),
		...(variant ? { variant } : {}),
		timeoutMinutes,
	}
}

// Split at the first slash: provider IDs never contain one, while model IDs can (`openrouter/anthropic/x`).
function parseModel(value: unknown, fail: (detail: string) => never): HelperModel {
	if (typeof value !== "string") {
		fail('has an invalid "model" and was not changed; set it to a "providerID/modelID" string')
	}
	const text = value.trim()
	const slash = text.indexOf("/")
	if (slash <= 0 || slash === text.length - 1) {
		fail(`has an invalid "model" value ${JSON.stringify(text)} and was not changed; set it to "providerID/modelID"`)
	}
	const providerID = text.slice(0, slash).trim()
	const id = text.slice(slash + 1).trim()
	if (!providerID || !id || id.startsWith("/")) {
		fail(`has an invalid "model" value ${JSON.stringify(text)} and was not changed; set it to "providerID/modelID"`)
	}
	return { providerID, id }
}

function parseVariant(value: unknown, fail: (detail: string) => never): string {
	if (typeof value !== "string" || !value.trim()) {
		fail('has an invalid "variant" and was not changed; set it to a non-empty string')
	}
	return value.trim()
}

function parseTimeout(value: unknown, fail: (detail: string) => never): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < MIN_TIMEOUT_MINUTES ||
		value > MAX_TIMEOUT_MINUTES
	) {
		fail(
			`has an invalid "timeout" and was not changed; set it to an integer from ${MIN_TIMEOUT_MINUTES} to ${MAX_TIMEOUT_MINUTES} minutes`,
		)
	}
	return value
}
