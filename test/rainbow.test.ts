import assert from "node:assert/strict"
import test from "node:test"
import { RAINBOW, rainbowBlocks } from "../src/tui/rainbow.ts"

test("starts on the first three colors", () => {
	assert.deepEqual(rainbowBlocks(0), [RAINBOW[0], RAINBOW[1], RAINBOW[2]])
})

test("moves the band one position to the right each frame", () => {
	const first = rainbowBlocks(0)
	const next = rainbowBlocks(1)
	assert.equal(next[1], first[0])
	assert.equal(next[2], first[1])
	assert.equal(next[0], RAINBOW[RAINBOW.length - 1])
})

test("wraps around the seven-color palette", () => {
	assert.deepEqual(rainbowBlocks(RAINBOW.length), rainbowBlocks(0))
})

test("keeps adjacent blocks on consecutive palette colors", () => {
	for (let frame = 0; frame < RAINBOW.length * 2; frame++) {
		const colors = rainbowBlocks(frame)
		const start = RAINBOW.indexOf(colors[0] as (typeof RAINBOW)[number])
		assert.notEqual(start, -1)
		assert.deepEqual(colors, [0, 1, 2].map((offset) => RAINBOW[(start + offset) % RAINBOW.length]))
	}
})
