import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
	assertAllowedGlobPattern,
	assertAllowedPath,
	guardHelperToolCall,
	isBlockedEnvFile,
	isBlockedSecretFile,
} from "../src/server/guard.ts"

test("blocks env files except the example template", () => {
	assert.equal(isBlockedEnvFile("/repo/.env"), true)
	assert.equal(isBlockedEnvFile("/repo/.env.local"), true)
	assert.equal(isBlockedEnvFile("/repo/src/.env.prod"), true)
	assert.equal(isBlockedEnvFile("/repo/.env.example"), false)
	assert.equal(isBlockedEnvFile("/repo/src/app.env.ts"), false)
})

test("blocks credential files by name and .git config at any depth", () => {
	const root = "/repo"
	assert.equal(isBlockedSecretFile("/repo/.npmrc", root), true)
	assert.equal(isBlockedSecretFile("/repo/sub/.netrc", root), true)
	assert.equal(isBlockedSecretFile("/repo/.pypirc", root), true)
	assert.equal(isBlockedSecretFile("/repo/.git-credentials", root), true)
	assert.equal(isBlockedSecretFile("/repo/.git/config", root), true)
	assert.equal(isBlockedSecretFile("/repo/.git/worktrees/wt/config", root), true)
	assert.equal(isBlockedSecretFile("/repo/config", root), false)
	assert.equal(isBlockedSecretFile("/outside/.npmrc", root), false)
})

test("refuses glob patterns that escape the project root", () => {
	const root = "/repo"
	assert.throws(() => assertAllowedGlobPattern("/etc/*", root, root), /stay within the project root/)
	assert.throws(() => assertAllowedGlobPattern("../outside/*", root, root), /stay within the project root/)
	assert.throws(() => assertAllowedGlobPattern("{..,src}/*", root, root), /stay within the project root/)
	assert.throws(() => assertAllowedGlobPattern("~/.env*", root, root), /stay within the project root/)
})

test("guard denials tell the helper how to retry without weakening the check", () => {
	const dir = mkdtempSync(join(tmpdir(), "bp-guard-action-"))
	try {
		assert.throws(
			() => assertAllowedPath("../outside", dir),
			/outside project root; retry with a path inside the project root/,
		)
		assert.throws(
			() => assertAllowedPath("~/secret", dir),
			/cannot use shell-expanded prefix; retry with a path inside the project root/,
		)
		assert.throws(
			() => assertAllowedGlobPattern("/etc/*", dir, dir),
			/stay within the project root; retry with a relative pattern inside the project root/,
		)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("guards helper paths, forces the grep dotfile exclusion, and ignores other tools", () => {
	const dir = mkdtempSync(join(tmpdir(), "bp-guard-unit-"))
	try {
		mkdirSync(join(dir, "src"))
		assert.doesNotThrow(() => assertAllowedGlobPattern("src/**/*.ts", dir, dir))
		assert.throws(() => assertAllowedPath(" ../outside", dir), /leading or trailing whitespace/)
		assert.throws(() => assertAllowedPath("../outside", dir), /outside project root/)

		const grep = { path: "src", pattern: "export", include: "*.ts" }
		guardHelperToolCall("grep", grep, dir)
		assert.equal(grep.include, "!.*")

		const read = { path: "   " }
		assert.throws(() => guardHelperToolCall("read", read, dir), /leading or trailing whitespace/)

		const other = { path: "../outside", include: "*.ts" }
		assert.doesNotThrow(() => guardHelperToolCall("shell", other, dir))
		assert.equal(other.include, "*.ts")
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
