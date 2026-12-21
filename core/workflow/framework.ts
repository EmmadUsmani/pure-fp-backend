import type { Result } from "../result.ts"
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

/**
 * An undo: a sub-workflow that reverses an earlier step and returns `ok` once it has. `saga` re-runs it from
 * the start until it returns `ok`, so it must be deterministic and idempotent. It is a thunk because the
 * compensation stack is never persisted: on replay the body runs again and registers the same undos.
 */
export type Undo = () => Generator<Request, Result<unknown, unknown>, unknown>

/** Registers an undo with the enclosing `saga`. Only `saga` consumes it; no interpreter ever sees it from inside one. */
export const Compensate = defineRequest<{ readonly undo: Undo }>()("framework/Compensate")

export type CompensateRequest = ReturnType<typeof Compensate.make>

export const isCompensate = (request: Request): request is CompensateRequest => request.type === Compensate.type
