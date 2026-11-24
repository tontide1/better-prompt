import { Plugin } from "@opencode/plugin"
import { BetterPromptRpc } from "./rpc.ts"
import { createRunner } from "./runner.ts"

export default Plugin.define({
	id: "better-prompt",
	async setup(ctx) {
		let emitStarted: ((sessionID: string, helperSessionID: string) => void) | undefined

		const runner = createRunner(ctx, (sessionID, helperSessionID) => emitStarted?.(sessionID, helperSessionID))

		const registration = await ctx.rpc.register(BetterPromptRpc, {
			run: (input, call) => runner.run(input.sessionID, input.prompt, call.signal),
			cancel: (input) => runner.cancel(input.sessionID),
		})

		emitStarted = (sessionID, helperSessionID) => {
			void registration.events.emit("started", { sessionID, helperSessionID }).catch(() => {})
		}

		return runner.dispose
	},
})
