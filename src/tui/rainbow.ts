export const RAINBOW = ["#ff4d4d", "#ff9f1a", "#ffe74c", "#3ddc84", "#2ec4ff", "#4f7cff", "#b06cff"] as const
export const BLOCKS = 3

// A color advances one position to the right every frame, wrapping around the seven-color palette.
export function rainbowBlocks(frame: number): string[] {
	const size = RAINBOW.length
	return Array.from({ length: BLOCKS }, (_, index) => RAINBOW[(((index - frame) % size) + size) % size]!)
}
