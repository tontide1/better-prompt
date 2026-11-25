import assert from "node:assert/strict"
import { homedir } from "node:os"
import test from "node:test"
import { oneLine, shortPath, toolLabel } from "../src/format.ts"

test("labels tools from their real input", () => {
	assert.equal(toolLabel("bash", { command: "cd repo && rg -n TODO src" }, "/home/me/repo"), "rg -n TODO src")
	assert.equal(toolLabel("shell", { command: "FOO=1 rg TODO" }), "rg TODO")
	assert.equal(toolLabel("grep", { pattern: "wasAborted=true" }), "grep wasAborted=true")
	assert.equal(toolLabel("glob", { pattern: "src/**/*.ts" }), "glob src/**/*.ts")
	assert.equal(toolLabel("read", { filePath: "/home/me/repo/src/index.ts" }, "/home/me/repo"), "read src/index.ts")
	assert.equal(toolLabel("mystery", {}), "mystery")
	assert.equal(toolLabel("mystery", "not an object"), "mystery")
})

test("flattens whitespace and shortens paths", () => {
	assert.equal(oneLine("  two\tlines\nhere  "), "two lines here")
	assert.equal(shortPath("/home/me/repo/src/index.ts", "/home/me/repo"), "src/index.ts")
	assert.equal(shortPath(`${homedir()}/notes.md`), "~/notes.md")
	assert.equal(shortPath(homedir()), "~")
	assert.equal(shortPath("/elsewhere/file.ts", "/home/me/repo"), "/elsewhere/file.ts")
})
