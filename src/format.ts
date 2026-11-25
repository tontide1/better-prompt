import { homedir } from "node:os"

export function oneLine(value: string): string {
	return value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()
}

export function shortPath(path: string, projectDir?: string): string {
	if (projectDir) {
		const prefix = projectDir.endsWith("/") ? projectDir : `${projectDir}/`
		if (path.startsWith(prefix)) return path.slice(prefix.length)
	}
	const home = homedir()
	if (path === home) return "~"
	if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
	return path
}

function firstCommand(command: string): string {
	const parts = command
		.split(/&&|\|\||[;|\n]/)
		.map((part) => part.trim())
		.filter(Boolean)
	const first = parts.find((part) => !/^cd(\s|$)/.test(part) && !/^\w+=\S*$/.test(part)) ?? parts[0] ?? command
	return first.replace(/^(\w+=\S*\s+)+/, "") || command
}

export function toolLabel(name: string, input: unknown, projectDir?: string): string {
	const args = (input !== null && typeof input === "object" ? input : {}) as Record<string, unknown>
	const text = (value: unknown) => (typeof value === "string" && value ? value : undefined)
	let label = name
	if (name === "bash" || name === "shell") {
		const command = text(args.command)
		if (command) label = firstCommand(command)
	} else if (name === "grep" || name === "glob") {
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
