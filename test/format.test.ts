import assert from "node:assert/strict"
import test from "node:test"
import { oneLine, shortPath, toolLabel } from "../src/shared/format.ts"

test("labels tools from their real input", () => {
	assert.equal(toolLabel("grep", { pattern: "wasAborted=true" }), "grep wasAborted=true")
	assert.equal(toolLabel("glob", { pattern: "src/**/*.ts" }), "glob src/**/*.ts")
	assert.equal(toolLabel("read", { filePath: "/home/me/repo/src/index.ts" }, "/home/me/repo"), "read src/index.ts")
	assert.equal(toolLabel("mystery", {}), "mystery")
	assert.equal(toolLabel("mystery", "not an object"), "mystery")
	// The helper is denied shell, so shell commands are no longer parsed into a label.
	assert.equal(toolLabel("bash", { command: "cd repo && rg -n TODO src" }, "/home/me/repo"), "bash")
	assert.equal(toolLabel("shell", { command: "FOO=1 rg TODO" }), "shell")
})

test("flattens whitespace and shortens paths", () => {
	assert.equal(oneLine("  two\tlines\nhere  "), "two lines here")
	assert.equal(shortPath("/home/me/repo/src/index.ts", "/home/me/repo", "/home/me"), "src/index.ts")
	assert.equal(shortPath("/home/me/notes.md", undefined, "/home/me"), "~/notes.md")
	assert.equal(shortPath("/home/me", undefined, "/home/me"), "~")
	assert.equal(shortPath("/elsewhere/file.ts", "/home/me/repo", "/home/me"), "/elsewhere/file.ts")
	assert.equal(shortPath("/home/me/notes.md", undefined, undefined), "/home/me/notes.md")
})

test("falls back to HOME or USERPROFILE when no home is passed", () => {
	const previousHome = process.env.HOME
	const previousProfile = process.env.USERPROFILE
	try {
		process.env.HOME = "/env/home"
		delete process.env.USERPROFILE
		assert.equal(shortPath("/env/home/notes.md"), "~/notes.md")
		assert.equal(shortPath("/env/home"), "~")

		delete process.env.HOME
		process.env.USERPROFILE = "/profile/user"
		assert.equal(shortPath("/profile/user/notes.md"), "~/notes.md")
	} finally {
		if (previousHome === undefined) delete process.env.HOME
		else process.env.HOME = previousHome
		if (previousProfile === undefined) delete process.env.USERPROFILE
		else process.env.USERPROFILE = previousProfile
	}
})
