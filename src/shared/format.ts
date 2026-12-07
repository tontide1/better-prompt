// No Node builtin import: the GUI bundle evaluates this module in the browser, where `process` may not exist. Reading
// HOME/USERPROFILE at call time preserves TUI path shortening without pulling `node:os` into the bundle.
declare const process: { readonly env: Readonly<Record<string, string | undefined>> } | undefined

function homeDirectory(): string | undefined {
	if (typeof process === "undefined") return undefined
	return process.env.HOME || process.env.USERPROFILE || undefined
}

export function oneLine(value: string): string {
	return value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()
}

export function formatElapsed(seconds: number): string {
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
}

export function shortPath(path: string, projectDir?: string, home = homeDirectory()): string {
	if (projectDir) {
		const prefix = projectDir.endsWith("/") ? projectDir : `${projectDir}/`
		if (path.startsWith(prefix)) return path.slice(prefix.length)
	}
	if (!home) return path
	if (path === home) return "~"
	if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
	return path
}

export function toolLabel(name: string, input: unknown, projectDir?: string): string {
	const args = (input !== null && typeof input === "object" ? input : {}) as Record<string, unknown>
	const text = (value: unknown) => (typeof value === "string" && value ? value : undefined)
	let label = name
	if (name === "grep" || name === "glob") {
		const pattern = text(args.pattern)
		if (pattern) label = `${name} ${pattern}`
	} else {
		const path = text(args.filePath) ?? text(args.path)
		const pattern = text(args.pattern)
		if (path) label = `${name} ${shortPath(path, projectDir)}`
		else if (pattern) label = `${name} ${pattern}`
	}
	return oneLine(label) || name
}
