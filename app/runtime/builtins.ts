import { createHash } from "node:crypto"
import { ok } from "../../core/result.ts"
import { NewId, Now } from "../../core/workflow/index.ts"
import { combineHandlers, handler, type Handlers } from "./handler.ts"

/** A UUID-shaped (version 8) id derived from `key`, so the same step key always yields the same id. */
export const idFromKey = (key: string): string => {
  const hex = createHash("sha256").update(key).digest("hex")
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * Real-world answers to the framework's own requests; a caller's handlers override them.
 * `NewId` is derived from the step's idempotency key, so retrying a run with the same workflow id
 * generates the same ids and the writes that follow stay idempotent.
 */
export const builtinHandlers: Handlers = combineHandlers(
  handler(Now, async () => ok({ epochMillis: Date.now() })),
  handler(NewId, async (_payload, { idempotencyKey }) => ok(idFromKey(idempotencyKey))),
)
