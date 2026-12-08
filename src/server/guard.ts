import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path"

// Deny rules block execution, but helper requests still carry every enabled tool's schema on each turn. Removing the
// others saves input tokens and stops the model from attempting denied tools. `list` is forward compatibility: no such
// tool exists in 2.4.x, so its entry is a no-op there.
export const HELPER_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "glob", "list"])
// OpenCode's grep passes `include` straight to ripgrep as `--glob=` and always runs with `--hidden`. One `--glob` field
// cannot combine a positive include with a negative glob (`{*.ts,!.*}` is parsed as a positive pattern), so every helper
// grep call gets this exclusion instead and loses its own `include`.
export const GREP_INCLUDE = "!.*"
const DOTDOT_SEGMENT = /(?:^|[/\\{,])\.\.(?:$|[/\\},])/

// Repo-local credential files that are not `.env*`: package manager and VCS tokens usually live here even though the
// file is not hidden from a lexical path check. `.github/**`, `.eslintrc*`, `.gitignore` and `.env.example` stay readable.
export const BLOCKED_SECRET_FILES: ReadonlySet<string> = new Set([
	".npmrc",
	".netrc",
	".pypirc",
	".git-credentials",
])

export interface HelperPermission {
	readonly action: string
	readonly resource: string
	readonly effect: "allow" | "deny"
}

// Default-deny: the helper may read within the project, nothing else. Global and agent rules run first, and the last
// matching rule wins, so this closes external directories, MCP, skills, browser, todo and plugin tools too.
// `grep` is safe only because the plugin's tool hook forces ripgrep to skip hidden files (`include = "!.*"`) and rejects
// explicitly hidden paths; OpenCode's own grep runs with `--hidden` and would otherwise expose `.env*` and other dotfiles.
export const HELPER_PERMISSIONS: readonly HelperPermission[] = [
	{ action: "*", resource: "*", effect: "deny" },
	{ action: "read", resource: "*", effect: "allow" },
	// Dotfile-anchored: OpenCode's wildcard `*` also matches `/`, so `*/.env*` covers nested and absolute paths while
	// `.env*` covers root-relative ones. A file such as `src/app.env.ts` is not a dotfile and stays readable.
	{ action: "read", resource: ".env*", effect: "deny" },
	{ action: "read", resource: "*/.env*", effect: "deny" },
	// Credential files are denied here too: these rules survive a plugin reload that drops the in-memory tool guard.
	// Dotfile-anchored like the env rules, and `.git` configs are covered at any depth for linked worktrees.
	...[...BLOCKED_SECRET_FILES].flatMap<HelperPermission>((file) => [
		{ action: "read", resource: file, effect: "deny" },
		{ action: "read", resource: `*/${file}`, effect: "deny" },
	]),
	{ action: "read", resource: ".git/config", effect: "deny" },
	{ action: "read", resource: "*/.git/config", effect: "deny" },
	{ action: "read", resource: ".git/*/config", effect: "deny" },
	{ action: "read", resource: "*/.git/*/config", effect: "deny" },
	// The explicit template allow runs last and keeps `.env.example` readable.
	{ action: "read", resource: ".env.example", effect: "allow" },
	{ action: "read", resource: "*/.env.example", effect: "allow" },
	...[...HELPER_TOOLS]
		.filter((tool) => tool !== "read")
		.map<HelperPermission>((action) => ({ action, resource: "*", effect: "allow" })),
]

export function isInstructionPart(part: { readonly metadata?: Readonly<Record<string, unknown>> }): boolean {
	const experimental = part.metadata?.experimental
	return typeof experimental === "object" && experimental !== null && "instructions" in experimental
}

function isOutsideRoot(target: string, root: string): boolean {
	const rel = relative(root, target)
	return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

export function isBlockedEnvFile(target: string): boolean {
	const name = basename(target).toLowerCase()
	return name.startsWith(".env") && name !== ".env.example"
}

export function isBlockedSecretFile(target: string, root: string): boolean {
	// Judge only the path inside the project: a project that itself lives under a `.git` directory (a worktree
	// fixture, for example) must not turn every file named `config` into a credential file.
	const rel = relative(root, target)
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
	const segments = rel.split(/[\\/]+/).filter(Boolean)
	const name = segments[segments.length - 1]?.toLowerCase()
	if (!name) return false
	if (BLOCKED_SECRET_FILES.has(name)) return true
	return name === "config" && segments.some((segment) => segment.toLowerCase() === ".git")
}

export function errnoCode(error: unknown): string | undefined {
	return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
		? error.code
		: undefined
}

function nearestExistingRealpath(candidate: string): string {
	let current = dirname(candidate)
	while (true) {
		try {
			return realpathSync(current)
		} catch (error) {
			const code = errnoCode(error)
			if (code !== "ENOENT" && code !== "ENOTDIR") throw error
			const parent = dirname(current)
			if (parent === current) return current
			current = parent
		}
	}
}

function hasHiddenSegment(fromRoot: string): boolean {
	return fromRoot
		.split(/[\\/]+/)
		.some((segment) => segment !== "" && segment !== "." && segment !== ".." && segment.startsWith("."))
}

// `visible` is grep-only: ripgrep cannot see dotfiles through its forced `!.*` include, but a symlink can still point
// into one. Both the requested lexical path and its realpath are checked, so a hidden alias or a visible alias to a
// hidden target is refused; the check is relative to the project root so hidden ancestors above it are harmless.
export function assertAllowedPath(rawPath: string, root: string, visible = false): void {
	const trimmed = rawPath.trim()
	if (trimmed !== rawPath) {
		throw new Error(
			`Helper tool path must not have leading or trailing whitespace; retry with the path exactly as it appears: ${JSON.stringify(rawPath)}`,
		)
	}
	if (trimmed.startsWith("~") || trimmed.startsWith("$")) {
		throw new Error(
			`Helper tool path cannot use shell-expanded prefix; retry with a path inside the project root: ${rawPath}`,
		)
	}
	const assertVisible = (candidate: string): void => {
		if (!visible || isOutsideRoot(candidate, root)) return
		if (hasHiddenSegment(relative(root, candidate))) {
			throw new Error(
				`Helper grep path must not be hidden or resolve to a hidden path; retry with a visible path inside the project root: ${rawPath}`,
			)
		}
	}
	const resolved = resolve(root, rawPath)
	let real: string
	try {
		real = realpathSync(resolved)
	} catch (error) {
		const code = errnoCode(error)
		if (code === "ENOENT" || code === "ENOTDIR") {
			const ancestor = nearestExistingRealpath(resolved)
			if (isOutsideRoot(resolved, root) || isOutsideRoot(ancestor, root)) {
				throw new Error(`Helper tool path is outside project root; retry with a path inside the project root: ${rawPath}`)
			}
			assertVisible(resolved)
			assertVisible(ancestor)
			if (isBlockedEnvFile(resolved)) {
				throw new Error(`Helper tool cannot access secret env file; choose a file that is not a secret env file: ${rawPath}`)
			}
			if (isBlockedSecretFile(resolved, root)) {
				throw new Error(
					`Helper tool cannot access secret credential file; choose a file that is not a credential file: ${rawPath}`,
				)
			}
			return
		}
		throw new Error(
			`Helper tool path could not be verified; retry with an existing path inside the project root: ${rawPath}`,
		)
	}
	if (isOutsideRoot(real, root)) {
		throw new Error(
			`Helper tool path resolves outside project root; retry with a path inside the project root: ${rawPath}`,
		)
	}
	assertVisible(resolved)
	assertVisible(real)
	// A `.env` symlink to an in-repo non-env file must be refused by its lexical name, while a visible alias to a
	// hidden target is refused by its realpath.
	if (isBlockedEnvFile(resolved) || isBlockedEnvFile(real)) {
		throw new Error(`Helper tool cannot access secret env file; choose a file that is not a secret env file: ${rawPath}`)
	}
	if (isBlockedSecretFile(resolved, root) || isBlockedSecretFile(real, root)) {
		throw new Error(
			`Helper tool cannot access secret credential file; choose a file that is not a credential file: ${rawPath}`,
		)
	}
}

export function assertAllowedGlobPattern(pattern: string, base: string, root: string): void {
	const trimmed = pattern.trim()
	if (
		isAbsolute(trimmed) ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("~") ||
		trimmed.startsWith("$") ||
		DOTDOT_SEGMENT.test(trimmed)
	) {
		throw new Error(
			`Helper glob pattern must stay within the project root; retry with a relative pattern inside the project root: ${pattern}`,
		)
	}
	const wildcard = trimmed.search(/[*?[{!]/)
	const literal = (wildcard === -1 ? trimmed : trimmed.slice(0, wildcard)).replace(/[/\\]+$/, "")
	// The literal is only a lexical prefix, not a helper path: spaces before a wildcard are valid in a filename, so
	// trim the edges before the containment/realpath check instead of rejecting the whole pattern as whitespace-padded.
	if (literal.trim()) assertAllowedPath(resolve(base, literal.trim()), root)
}

export function guardHelperToolCall(tool: string, input: unknown, root: string): void {
	if (!HELPER_TOOLS.has(tool)) return
	const args = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : undefined
	if (!args) return
	const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined)
	// Keep whitespace-only paths so assertAllowedPath rejects them instead of silently skipping the guard.
	const pathArg = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined)

	const paths: string[] = []
	if (tool === "read") {
		const filePath = pathArg(args.filePath)
		const path = pathArg(args.path)
		if (filePath) paths.push(filePath)
		if (path && path !== filePath) paths.push(path)
	} else {
		const path = pathArg(args.path)
		if (path) paths.push(path)
	}

	// ripgrep applies the forced `!.*` glob to directory searches, but an explicitly named path bypasses it and an
	// explicit symlink is followed, so grep validates visibility against the realpath as well.
	for (const path of paths) assertAllowedPath(path, root, tool === "grep")

	if (tool === "grep") args.include = GREP_INCLUDE

	if (tool === "glob") {
		const pattern = text(args.pattern)
		if (pattern) {
			const base = paths[0] ? resolve(root, paths[0]) : root
			assertAllowedGlobPattern(pattern, base, root)
		}
	}
}
