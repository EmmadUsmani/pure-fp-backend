import { ok } from "../../core/result.ts"
import { NewId, Now } from "../../core/workflow/index.ts"
import { combineHandlers, handler, type Handlers } from "./handler.ts"

/** Real-world answers to the framework's own requests; a caller's handlers override them. */
export const builtinHandlers: Handlers = combineHandlers(
  handler(Now, async () => ok({ epochMillis: Date.now() })),
  handler(NewId, async () => ok(crypto.randomUUID())),
)
