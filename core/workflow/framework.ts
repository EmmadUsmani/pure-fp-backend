import { defineRequest, type Request } from "./request.ts"

/**
 * Several requests run concurrently as one step. Item `i` of step `p` is keyed with path `${p}.${i}`
 * (nested `All` items nest further) and `value` holds each item's outcome, aligned by index.
 */
export const All = defineRequest<{ readonly requests: readonly Request[] }, never, readonly unknown[]>()("framework/All")

/** Durably waits until the given instant. */
export const SleepUntil = defineRequest<{ readonly epochMillis: number }>()("framework/SleepUntil")

export type AwaitAnyTimeout = { readonly tag: "Timeout" }

/** Waits for the first of several named signals, or fails with `Timeout` once the deadline passes. */
export const AwaitAny = defineRequest<
  { readonly signals: readonly string[]; readonly deadlineEpochMillis?: number },
  AwaitAnyTimeout,
  { readonly signal: string; readonly payload: unknown }
>()("framework/AwaitAny")

/** Registers an undo request with the enclosing `saga`. Only `saga` consumes it; no interpreter ever sees it from inside one. */
export const Compensate = defineRequest<{ readonly undo: Request }>()("framework/Compensate")

export type CompensateRequest = ReturnType<typeof Compensate.make>

export const isCompensate = (request: Request): request is CompensateRequest => request.type === Compensate.type
