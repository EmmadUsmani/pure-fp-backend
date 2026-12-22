import { err } from "@pure-fp-backend/framework"
import type { Handler, Handlers } from "@pure-fp-backend/framework/runtime"
import { chooseFault, injectedFault, type FaultOptions } from "./fault.ts"

type AnyHandler = Handler<unknown, unknown, unknown>

const expectedVersionOf = (payload: unknown): number | undefined =>
  typeof payload === "object" && payload !== null && "expectedVersion" in payload && typeof payload.expectedVersion === "number"
    ? payload.expectedVersion
    : undefined

const inject =
  (type: string, run: AnyHandler, options: FaultOptions): AnyHandler =>
  async (payload, context) => {
    const kind = chooseFault(type, options)
    if (kind !== "pass") options.onFault?.(type, kind)
    switch (kind) {
      case "rejectBefore":
        throw injectedFault(kind, type)
      case "rejectAfter":
        await run(payload, context)
        throw injectedFault(kind, type)
      case "conflict": {
        const expected = expectedVersionOf(payload)
        // Only a versioned save can lose a race; for any other request there is nothing to conflict with.
        return expected === undefined ? run(payload, context) : err({ tag: "VersionConflict", expected, actual: expected + 1 })
      }
      case "stall":
        options.stall?.()
        return run(payload, context)
      case "pass":
        return run(payload, context)
    }
  }

/**
 * Wraps every handler so that, call by call, the dice may reject it before it runs, reject it after its effect
 * stands (the caller sees no answer for work that was done), answer a conflict for a versioned save, or let time pass
 * first. The same seeded `random` gives the same faults in the same order.
 */
export const faulty = (handlers: Handlers, options: FaultOptions): Handlers =>
  Object.fromEntries(Object.entries(handlers).map(([type, run]) => [type, inject(type, run as AnyHandler, options)]))
